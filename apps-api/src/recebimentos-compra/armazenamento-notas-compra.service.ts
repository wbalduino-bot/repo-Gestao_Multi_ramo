import { BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  unlink,
} from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { LIMITE_ANEXO_NOTA_COMPRA } from './validar-anexo-nota-compra.js';

/**
 * Identificador interno de empresas e arquivos.
 *
 * A chave do armazenamento nunca deve ser construída
 * utilizando o nome original enviado pelo navegador.
 */
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type ReferenciaAnexoLocal = {
  armazenamento: 'LOCAL_PRIVADO';
  repositorioArmazenamento: string;
  chaveArmazenamento: string;
  sha256: string;
  tamanhoBytes: number;
};

/**
 * Armazenamento privado utilizado exclusivamente
 * na homologação local dos anexos de notas fiscais.
 *
 * Não acessa PostgreSQL nem AWS.
 * Não realiza OCR ou movimentações de estoque.
 *
 * A autorização empresarial continua sendo responsabilidade
 * da API. Este serviço também valida a identidade recebida
 * para impedir caminhos de arquivos arbitrários.
 */
export class ArmazenamentoLocalNotasCompra {
  constructor(
    private readonly diretorioRaiz: string,
    private readonly repositorio: string,
  ) {
    if (
      !isAbsolute(diretorioRaiz) ||
      !/^[a-zA-Z0-9_-]{3,60}$/.test(repositorio)
    ) {
      throw new Error(
        'Configuração de armazenamento local inválida.',
      );
    }
  }

  /**
   * Rejeita diretórios inexistentes, arquivos comuns
   * e links simbólicos.
   *
   * O diretório raiz precisa ser preparado previamente
   * com permissões restritas ao processo autorizado.
   */
  private async verificarDiretorio(caminho: string) {
    const informacoes = await lstat(caminho);

    if (
      !informacoes.isDirectory() ||
      informacoes.isSymbolicLink()
    ) {
      throw new Error(
        'Diretório de armazenamento não permitido.',
      );
    }
  }

  /**
   * Preserva os bytes originais do documento.
   *
   * O arquivo recebe um UUID independente do nome fiscal.
   * A abertura exclusiva impede sobrescrever um objeto.
   *
   * Uma futura camada de serviço deverá reconciliar
   * eventuais objetos órfãos após falhas no banco.
   */
  async gravar(
    empresaId: string,
    conteudo: Buffer,
  ): Promise<ReferenciaAnexoLocal> {
    if (!UUID.test(empresaId)) {
      throw new BadRequestException(
        'Identificador de empresa inválido.',
      );
    }

    if (
      !Buffer.isBuffer(conteudo) ||
      conteudo.length === 0 ||
      conteudo.length > LIMITE_ANEXO_NOTA_COMPRA
    ) {
      throw new BadRequestException(
        'Tamanho do anexo inválido.',
      );
    }

    await this.verificarDiretorio(this.diretorioRaiz);

    const pastaEmpresa = join(this.diretorioRaiz, empresaId);

    // Uma segunda operação concorrente pode criar a pasta antes.
    try {
      await mkdir(pastaEmpresa, { mode: 0o700 });
    } catch (erro) {
      if (
        !erro ||
        typeof erro !== 'object' ||
        !('code' in erro) ||
        erro.code !== 'EEXIST'
      ) {
        throw erro;
      }
    }

    await this.verificarDiretorio(pastaEmpresa);

    const nomeInterno = randomUUID() + '.bin';
    const chaveArmazenamento = empresaId + '/' + nomeInterno;
    const destino = join(pastaEmpresa, nomeInterno);

    // wx cria exclusivamente; não permite substituir um arquivo.
    const arquivo = await open(destino, 'wx', 0o600);
    let gravado = false;

    try {
      await arquivo.writeFile(conteudo);
      await arquivo.sync();
      gravado = true;
    } finally {
      await arquivo.close();

      if (!gravado) {
        await unlink(destino).catch(() => undefined);
      }
    }

    return {
      armazenamento: 'LOCAL_PRIVADO',
      repositorioArmazenamento: this.repositorio,
      chaveArmazenamento,
      tamanhoBytes: conteudo.length,
      sha256: createHash('sha256')
        .update(conteudo)
        .digest('hex'),
    };
  }

  /**
   * Recupera um documento somente pela referência interna.
   *
   * Confere empresa, repositório, formato da chave e hash.
   * A validação do usuário autenticado deve ocorrer antes
   * desta chamada, no controller e serviço de recebimentos.
   */
  async ler(
    empresaId: string,
    referencia: ReferenciaAnexoLocal,
  ): Promise<Buffer> {
    if (
      !UUID.test(empresaId) ||
      referencia.armazenamento !== 'LOCAL_PRIVADO' ||
      referencia.repositorioArmazenamento !== this.repositorio ||
      !/^[a-f0-9]{64}$/i.test(referencia.sha256)
    ) {
      throw new BadRequestException(
        'Referência de anexo inválida.',
      );
    }

    const partes = referencia.chaveArmazenamento.split('/');

    if (
      partes.length !== 2 ||
      partes[0] !== empresaId ||
      !UUID.test(partes[1].replace(/\.bin$/, '')) ||
      !partes[1].endsWith('.bin')
    ) {
      throw new BadRequestException(
        'Chave de armazenamento inválida.',
      );
    }

    await this.verificarDiretorio(this.diretorioRaiz);

    const pastaEmpresa = join(this.diretorioRaiz, empresaId);
    await this.verificarDiretorio(pastaEmpresa);

    const caminho = join(pastaEmpresa, partes[1]);
    const informacoes = await lstat(caminho);

    if (
      !informacoes.isFile() ||
      informacoes.isSymbolicLink() ||
      informacoes.size === 0 ||
      informacoes.size > LIMITE_ANEXO_NOTA_COMPRA ||
      informacoes.size !== referencia.tamanhoBytes
    ) {
      throw new BadRequestException(
        'Arquivo armazenado inválido.',
      );
    }

    const conteudo = await readFile(caminho);
    const hash = createHash('sha256')
      .update(conteudo)
      .digest('hex');

    if (hash !== referencia.sha256) {
      throw new BadRequestException(
        'Integridade do anexo comprometida.',
      );
    }

    return conteudo;
  }

  /**
   * Descarta um anexo recém-criado quando a persistência
   * correspondente não foi concluída.
   *
   * Esta operação é exclusiva da compensação interna.
   * Não deve ser utilizada para excluir notas já registradas
   * no banco de dados.
   *
   * Antes da exclusão, confirma a empresa, o repositório,
   * a chave interna, o tamanho e a integridade SHA-256.
   *
   * A raiz privada deve permanecer inacessível a processos
   * não confiáveis, inclusive durante operações concorrentes.
   */
  async descartar(
    empresaId: string,
    referencia: ReferenciaAnexoLocal,
  ): Promise<void> {
    // Reutiliza as verificações da leitura para evitar
    // excluir um objeto diferente do recém-armazenado.
    await this.ler(empresaId, referencia);

    const nomeInterno =
      referencia.chaveArmazenamento.split('/')[1];

    if (!nomeInterno) {
      throw new BadRequestException(
        'Chave de armazenamento inválida.',
      );
    }

    const caminho = join(
      this.diretorioRaiz,
      empresaId,
      nomeInterno,
    );

    // Falhas de exclusão devem chegar à camada responsável
    // para registro e reconciliação posterior.
    await unlink(caminho);
  }
}
