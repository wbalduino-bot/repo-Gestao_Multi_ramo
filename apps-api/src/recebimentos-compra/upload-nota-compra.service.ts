import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  registrarUploadNotaCompraLocal,
} from './registrar-upload-nota-compra.js';

/**
 * Serviço de entrada de anexos enviados pelo navegador.
 *
 * Reutiliza o registro transacional homologado, mantendo
 * a validação estrutural, a auditoria e o isolamento
 * dos documentos por empresa.
 *
 * O armazenamento local somente é autorizado nos
 * ambientes de desenvolvimento e teste.
 *
 * A produção permanecerá bloqueada até a implantação
 * de um adaptador seguro para o Amazon S3.
 */
@Injectable()
export class UploadNotaCompraService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Recebe os dados identificados pela camada HTTP.
   *
   * Os identificadores de empresa e usuário deverão
   * vir exclusivamente da sessão JWT autenticada.
   *
   * O nome e os bytes do arquivo serão validados
   * pelo fluxo de preparação já implementado.
   *
   * Nenhuma entrada de estoque é realizada aqui.
   */
  async registrar(
    empresaId: string,
    usuarioId: string,
    nomeOriginal: string,
    conteudo: Buffer,
  ): Promise<{ id: string; status: 'PENDENTE' }> {
    const ambiente = process.env.NODE_ENV;

    /**
     * Bloqueia a utilização do armazenamento em disco
     * quando o ambiente não for explicitamente local
     * ou de testes.
     *
     * Essa restrição impede que a AWS utilize
     * acidentalmente o disco temporário da EC2.
     */
    if (
      ambiente !== 'development' &&
      ambiente !== 'test'
    ) {
      throw new ServiceUnavailableException(
        'Armazenamento de uploads não disponível neste ambiente.',
      );
    }

    /**
     * Exige uma raiz privada configurada explicitamente.
     *
     * Não utiliza diretórios públicos do frontend,
     * pastas monitoradas ou caminhos padrão.
     */
    const raiz =
      process.env.NOTAS_COMPRA_UPLOAD_RAIZ?.trim();

    const repositorio =
      process.env.NOTAS_COMPRA_UPLOAD_REPOSITORIO?.trim();

    const python =
      process.env.NOTAS_COMPRA_PYTHON?.trim();

    if (!raiz || !repositorio || !python) {
      throw new ServiceUnavailableException(
        'Configuração de upload de notas incompleta.',
      );
    }

    let armazenamento: ArmazenamentoLocalNotasCompra;

    try {
      /**
       * O construtor valida o formato da raiz e do
       * identificador lógico do repositório.
       *
       * A gravação também verificará a existência
       * e a segurança dos diretórios utilizados.
       */
      armazenamento = new ArmazenamentoLocalNotasCompra(
        raiz,
        repositorio,
      );
    } catch {
      throw new ServiceUnavailableException(
        'Armazenamento privado configurado incorretamente.',
      );
    }

    /**
     * Executa o fluxo já homologado:
     * identificação, validação, armazenamento,
     * transação Prisma e auditoria.
     */
    return registrarUploadNotaCompraLocal(
      empresaId,
      usuarioId,
      nomeOriginal,
      conteudo,
      armazenamento,
      this.prisma,
      this.auditoria,
      python,
    );
  }
}
