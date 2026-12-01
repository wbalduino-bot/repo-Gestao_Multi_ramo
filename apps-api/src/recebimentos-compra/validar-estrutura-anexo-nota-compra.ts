import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { join } from 'node:path';

import {
  validarAnexoNotaCompra,
  type AnexoNotaCompraValidado,
} from './validar-anexo-nota-compra.js';

/**
 * Resultado da validação inicial e estrutural de uma nota.
 *
 * A quantidade de páginas é verificada pelo parser Python.
 * O hash representa os bytes originais, sem conversões.
 */
export type AnexoNotaCompraInspecionado =
  AnexoNotaCompraValidado & {
    paginas: number;
  };

/**
 * Executa o validador estrutural Python sem utilizar shell.
 *
 * O interpretador deve ser configurado pelo administrador
 * da aplicação, nunca informado pelo usuário da API.
 *
 * O processo recebe o conteúdo diretamente pela entrada
 * padrão e não necessita gravar documentos em disco.
 *
 * Não realiza OCR, gravações no banco ou alterações
 * de estoque.
 */
export async function validarEstruturaAnexoNotaCompra(
  nomeOriginal: string,
  conteudo: Buffer,
  python = process.env.NOTAS_COMPRA_PYTHON?.trim(),
): Promise<AnexoNotaCompraInspecionado> {
  // Valida tamanho, formato e identidade dos bytes.
  const anexo = validarAnexoNotaCompra(
    nomeOriginal,
    conteudo,
  );

  if (!python) {
    throw new ServiceUnavailableException(
      'Validação estrutural não configurada.',
    );
  }

  const script = join(
    process.cwd(),
    'scripts',
    'validar-anexo-nota-compra.py',
  );

  const saida = await new Promise<string>((resolve, reject) => {
    const processo = execFile(
      python,
      ['-X', 'utf8', script],
      {
        encoding: 'utf8',
        timeout: 30000,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024,
        windowsHide: true,
      },
      (erro, stdout) => {
        if (erro) {
          // Código 1 indica rejeição controlada do documento.
          if (erro.code === 1 || erro.code === '1') {
            reject(
              new BadRequestException(
                'O documento não passou na validação estrutural.',
              ),
            );
            return;
          }

          // Timeout, dependências ausentes e falhas do processo
          // não devem ser apresentados como erros do usuário.
          reject(
            new ServiceUnavailableException(
              'Validador de documentos indisponível.',
            ),
          );
          return;
        }

        resolve(stdout);
      },
    );

    // O encerramento antecipado do Python pode fechar o pipe.
    // A falha será tratada pelo callback do processo.
    processo.stdin?.on('error', () => undefined);
    processo.stdin?.end(conteudo);
  });

  let resultado: unknown;

  try {
    resultado = JSON.parse(saida);
  } catch {
    throw new ServiceUnavailableException(
      'Resposta inválida do validador estrutural.',
    );
  }

  // Não aceita resultados incompletos ou divergentes
  // entre a validação TypeScript e o parser Python.
  if (
    !resultado ||
    typeof resultado !== 'object' ||
    !('mimeType' in resultado) ||
    !('paginas' in resultado) ||
    resultado.mimeType !== anexo.mimeType ||
    typeof resultado.paginas !== 'number' ||
    !Number.isInteger(resultado.paginas) ||
    resultado.paginas < 1 ||
    resultado.paginas > 5 ||
    (anexo.mimeType !== 'application/pdf' &&
      resultado.paginas !== 1)
  ) {
    throw new ServiceUnavailableException(
      'Resultado inconsistente da validação estrutural.',
    );
  }

  return {
    ...anexo,
    paginas: resultado.paginas,
  };
}
