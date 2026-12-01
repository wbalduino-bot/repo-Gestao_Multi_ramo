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
  extrairPreviaUploadNotaCompra,
} from './extrair-previa-upload-nota-compra.js';

/**
 * Testes do executor de extração fiscal.
 *
 * Simulam somente o subprocesso Python para verificar
 * contratos, limites, respostas e bloqueios de segurança.
 *
 * Não utilizam banco, AWS ou documentos empresariais.
 */
vi.mock('node:child_process', () => ({
  execFile: vi.fn(),
}));

const executarMock = vi.mocked(execFile);
const enviarEntradaMock = vi.fn();

const documento = Buffer.from(
  '%PDF-1.4\nDocumento sintetico para testes',
);

const previaValida = {
  fornecedorNome: 'Fornecedor ficticio',
  numeroNota: '123',
  totalItens: 1,
  itens: [
    {
      descricaoNota: 'Produto ficticio',
    },
  ],
};

/**
 * Simula a conclusão do processo Python.
 *
 * Preserva a assinatura do callback de execFile,
 * permitindo verificar resultados e falhas operacionais.
 */
function simularPython(
  saida: string,
  erro: Error | null = null,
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

describe('extrairPreviaUploadNotaCompra', () => {
  beforeEach(() => {
    executarMock.mockReset();
    enviarEntradaMock.mockReset();
  });

  it('deve aceitar previa fiscal valida', async () => {
    simularPython(JSON.stringify(previaValida));

    const resultado = await extrairPreviaUploadNotaCompra(
      documento,
      'python',
      false,
    );

    expect(resultado).toEqual(previaValida);
  });

  it('deve aceitar OCR piloto com confirmacao automatica bloqueada', async () => {
    const previaOcr = {
      ...previaValida,
      modoExtracao: 'OCR_PILOTO',
      aptoParaConfirmacaoAutomatica: false,
    };

    simularPython(JSON.stringify(previaOcr));

    const resultado = await extrairPreviaUploadNotaCompra(
      documento,
      'python',
      true,
    );

    expect(resultado).toEqual(previaOcr);
  });

  it('deve devolver null quando o leiaute nao for reconhecido', async () => {
    simularPython('null');

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        false,
      ),
    ).resolves.toBeNull();
  });

  it('deve rejeitar OCR sem bloqueio explicito de estoque', async () => {
    simularPython(JSON.stringify({
      ...previaValida,
      modoExtracao: 'OCR_PILOTO',
    }));

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        true,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar OCR que autorize confirmacao automatica', async () => {
    simularPython(JSON.stringify({
      ...previaValida,
      modoExtracao: 'OCR_PILOTO',
      aptoParaConfirmacaoAutomatica: true,
    }));

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        true,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar quantidade inconsistente de itens', async () => {
    simularPython(JSON.stringify({
      ...previaValida,
      totalItens: 2,
    }));

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar resposta JSON invalida', async () => {
    simularPython('resposta-invalida');

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve tratar falha operacional do Python', async () => {
    simularPython(
      '',
      new Error('Falha simulada do processo.'),
    );

    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        'python',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('deve rejeitar documento vazio', async () => {
    await expect(
      extrairPreviaUploadNotaCompra(
        Buffer.alloc(0),
        'python',
        false,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve exigir interpretador Python configurado', async () => {
    await expect(
      extrairPreviaUploadNotaCompra(
        documento,
        '',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve aplicar os limites do OCR piloto e preservar bytes', async () => {
    simularPython(JSON.stringify({
      ...previaValida,
      modoExtracao: 'OCR_PILOTO',
      aptoParaConfirmacaoAutomatica: false,
    }));

    await extrairPreviaUploadNotaCompra(
      documento,
      'python',
      true,
    );

    expect(executarMock).toHaveBeenCalledOnce();

    const chamada = executarMock.mock.calls[0];

    expect(chamada[0]).toBe('python');

    expect(chamada[1]).toEqual([
      '-X',
      'utf8',
      expect.stringContaining(
        'extrair-nota-compra.py',
      ),
    ]);

    expect(chamada[2]).toEqual(
      expect.objectContaining({
        timeout: 180000,
        killSignal: 'SIGKILL',
        maxBuffer: 512 * 1024,
        shell: false,
      }),
    );

    const configuracao = chamada[2] as {
      env?: Record<string, string | undefined>;
    };

    expect(
      configuracao.env?.NOTAS_COMPRA_OCR_PILOTO,
    ).toBe('1');

    expect(enviarEntradaMock).toHaveBeenCalledWith(
      documento,
    );
  });

  it('deve utilizar timeout reduzido sem OCR piloto', async () => {
    simularPython(JSON.stringify(previaValida));

    await extrairPreviaUploadNotaCompra(
      documento,
      'python',
      false,
    );

    const configuracao = executarMock.mock.calls[0][2] as {
      timeout?: number;
      env?: Record<string, string | undefined>;
    };

    expect(configuracao.timeout).toBe(15000);

    expect(
      configuracao.env?.NOTAS_COMPRA_OCR_PILOTO,
    ).toBe('0');
  });
});
