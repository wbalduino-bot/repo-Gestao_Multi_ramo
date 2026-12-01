import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  validarEstruturaAnexoNotaCompra,
} from './validar-estrutura-anexo-nota-compra.js';

/**
 * Testes da comunicação entre NestJS e o validador Python.
 *
 * O subprocesso é simulado para verificar os contratos,
 * tratamentos de falha e limites de execução.
 *
 * Nenhum teste acessa banco, AWS ou documentos reais.
 */
vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
}));

const executarMock = vi.mocked(execFile);
const enviarEntradaMock = vi.fn();

const pdfSintetico = Buffer.from(
  '%PDF-1.4\nDocumento sintetico',
);

/**
 * Simula a conclusão do processo Python.
 *
 * A simulação preserva o formato do callback de execFile
 * e permite verificar tanto o sucesso quanto os erros.
 */
function simularPython(
  saida: string,
  erro: (Error & { code?: number | string }) | null = null,
) {
  executarMock.mockImplementation(
    ((...argumentos: unknown[]) => {
      const ultimo = argumentos[argumentos.length - 1];

      if (typeof ultimo !== 'function') {
        throw new Error('Callback de execFile ausente.');
      }

      const callback = ultimo as (
        erro: Error | null,
        stdout: string,
        stderr: string,
      ) => void;

      queueMicrotask(() => {
        callback(erro, saida, '');
      });

      return {
        stdin: {
          on: vi.fn(),
          end: enviarEntradaMock,
        },
      };
    }) as typeof execFile,
  );
}

describe('validarEstruturaAnexoNotaCompra', () => {
  beforeEach(() => {
    executarMock.mockReset();
    enviarEntradaMock.mockReset();
  });

  it('deve aceitar resposta estrutural válida', async () => {
    simularPython(JSON.stringify({
      mimeType: 'application/pdf',
      paginas: 1,
    }));

    const resultado = await validarEstruturaAnexoNotaCompra(
      'nota.pdf',
      pdfSintetico,
      'python',
    );

    expect(resultado.mimeType).toBe('application/pdf');
    expect(resultado.paginas).toBe(1);
    expect(resultado.tamanhoBytes).toBe(pdfSintetico.length);
    expect(resultado.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('deve enviar os bytes originais ao Python', async () => {
    simularPython(JSON.stringify({
      mimeType: 'application/pdf',
      paginas: 1,
    }));

    await validarEstruturaAnexoNotaCompra(
      'nota.pdf',
      pdfSintetico,
      'python',
    );

    expect(enviarEntradaMock).toHaveBeenCalledWith(
      pdfSintetico,
    );
  });

  it('deve configurar timeout e executar sem shell', async () => {
    simularPython(JSON.stringify({
      mimeType: 'application/pdf',
      paginas: 1,
    }));

    await validarEstruturaAnexoNotaCompra(
      'nota.pdf',
      pdfSintetico,
      'python',
    );

    expect(executarMock).toHaveBeenCalledOnce();

    const chamada = executarMock.mock.calls[0];

    expect(chamada[0]).toBe('python');
    expect(chamada[1]).toEqual([
      '-X',
      'utf8',
      expect.stringContaining(
        'validar-anexo-nota-compra.py',
      ),
    ]);

    expect(chamada[2]).toEqual(
      expect.objectContaining({
        timeout: 30000,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024,
      }),
    );

    expect(chamada[2]).not.toHaveProperty('shell', true);
  });

  it('deve rejeitar arquivo inválido antes do subprocesso', async () => {
    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        Buffer.from('arquivo invalido'),
        'python',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar documento recusado pelo Python', async () => {
    simularPython(
      '',
      Object.assign(new Error('Documento inválido'), {
        code: 1,
      }),
    );

    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        'python',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve tratar falha operacional do Python', async () => {
    simularPython(
      '',
      Object.assign(new Error('Falha operacional'), {
        code: 2,
      }),
    );

    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        'python',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar resposta JSON inválida', async () => {
    simularPython('resposta nao e JSON');

    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        'python',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar MIME divergente', async () => {
    simularPython(JSON.stringify({
      mimeType: 'image/png',
      paginas: 1,
    }));

    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        'python',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar quantidade de páginas inválida', async () => {
    simularPython(JSON.stringify({
      mimeType: 'application/pdf',
      paginas: 6,
    }));

    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        'python',
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve exigir interpretador configurado', async () => {
    await expect(
      validarEstruturaAnexoNotaCompra(
        'nota.pdf',
        pdfSintetico,
        '',
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(executarMock).not.toHaveBeenCalled();
  });
});
