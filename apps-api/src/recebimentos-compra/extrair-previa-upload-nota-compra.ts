import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { execFile } from 'node:child_process';
import { join } from 'node:path';

import {
  LIMITE_ANEXO_NOTA_COMPRA,
} from './validar-anexo-nota-compra.js';

/**
 * Executa o extrator fiscal existente para documentos
 * enviados pelo navegador.
 *
 * Não utiliza o monitor de diretórios, não acessa o
 * PostgreSQL e não movimenta estoque.
 *
 * O documento original já deve ter passado pelas
 * validações de formato e integridade do upload.
 */
export async function extrairPreviaUploadNotaCompra(
  conteudo: Buffer,
  python: string,
  ocrPilotoHabilitado: boolean,
): Promise<Prisma.InputJsonObject | null> {
  if (
    !Buffer.isBuffer(conteudo) ||
    conteudo.length === 0 ||
    conteudo.length > LIMITE_ANEXO_NOTA_COMPRA
  ) {
    throw new BadRequestException(
      'Conteúdo da nota fiscal inválido.',
    );
  }

  if (typeof python !== 'string' || !python.trim()) {
    throw new ServiceUnavailableException(
      'Extrator de notas não configurado.',
    );
  }

  const script = join(
    process.cwd(),
    'scripts',
    'extrair-nota-compra.py',
  );

  /**
   * Mantém os limites operacionais já utilizados
   * pelo monitor OCR.
   *
   * A execução ocorre sem shell. O interpretador
   * é definido pela configuração interna do servidor.
   */
  const saida = await new Promise<string>((resolve, reject) => {
    const processo = execFile(
      python,
      ['-X', 'utf8', script],
      {
        encoding: 'utf8',
        timeout: ocrPilotoHabilitado ? 180000 : 15000,
        killSignal: 'SIGKILL',
        maxBuffer: 512 * 1024,
        windowsHide: true,
        shell: false,

        // A opção do OCR pertence à configuração do servidor,
        // nunca ao conteúdo enviado pelo navegador.
        env: {
          ...process.env,
          NOTAS_COMPRA_OCR_PILOTO:
            ocrPilotoHabilitado ? '1' : '0',
        },
      },
      (erro, stdout) => {
        if (erro) {
          reject(
            new ServiceUnavailableException(
              'Não foi possível concluir a extração da nota.',
            ),
          );
          return;
        }

        resolve(stdout);
      },
    );

    // Evita erro não tratado se o Python terminar antes
    // de consumir todo o conteúdo enviado pelo processo.
    processo.stdin?.on('error', () => undefined);
    processo.stdin?.end(conteudo);
  });

  let resultado: unknown;

  try {
    resultado = JSON.parse(saida);
  } catch {
    throw new ServiceUnavailableException(
      'O extrator retornou uma resposta inválida.',
    );
  }

  /**
   * O extrator existente retorna null quando não
   * reconhece o leiaute fiscal.
   *
   * O processador futuro tratará esse resultado
   * sem liberar a nota para confirmação.
   */
  if (resultado === null) {
    return null;
  }

  if (
    typeof resultado !== 'object' ||
    Array.isArray(resultado) ||
    !('itens' in resultado) ||
    !Array.isArray(resultado.itens) ||
    resultado.itens.length < 1 ||
    resultado.itens.length > 100 ||
    !('totalItens' in resultado) ||
    resultado.totalItens !== resultado.itens.length
  ) {
    throw new ServiceUnavailableException(
      'A extração retornou uma prévia inconsistente.',
    );
  }

  /**
   * O OCR piloto nunca poderá autorizar confirmação
   * automática de estoque.
   *
   * Uma prévia válida continuará exigindo a ação
   * de conferência do usuário autorizado.
   */
  if (
    'modoExtracao' in resultado &&
    resultado.modoExtracao === 'OCR_PILOTO' &&
    (
      !('aptoParaConfirmacaoAutomatica' in resultado) ||
      resultado.aptoParaConfirmacaoAutomatica !== false
    )
  ) {
    throw new ServiceUnavailableException(
      'A prévia OCR não atende às regras de segurança.',
    );
  }

  return resultado as Prisma.InputJsonObject;
}
