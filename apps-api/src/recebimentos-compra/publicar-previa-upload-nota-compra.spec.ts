import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  publicarPreviaUploadNotaCompra,
} from './publicar-previa-upload-nota-compra.js';

/**
 * Testes da publicação segura de prévias OCR.
 *
 * O Prisma é simulado para validar as condições
 * utilizadas na atualização atômica.
 *
 * A concorrência real será testada separadamente
 * no PostgreSQL E2E local.
 *
 * Não acessa banco, arquivos, Python ou AWS.
 */
describe('publicarPreviaUploadNotaCompra', () => {
  const agora = new Date('2026-11-25T20:00:00.000Z');

  const arquivoId = randomUUID();
  const empresaId = randomUUID();
  const token = randomUUID();

  const atualizarMock = vi.fn();

  const prisma = {
    arquivoNotaCompra: {
      updateMany: atualizarMock,
    },
  } as unknown as PrismaService;

  const previaValida = {
    fornecedorNome: 'Fornecedor ficticio',
    numeroNota: '12345',
    totalItens: 1,
    itens: [
      {
        codigoFornecedor: '001',
        descricaoNota: 'Produto ficticio',
        quantidadeNota: '2',
        valorUnitarioNota: '10.00',
        valorTotalItemNota: '20.00',
      },
    ],
  };

  function entrada(
    previa = previaValida,
  ) {
    return {
      arquivoId,
      empresaId,
      token,
      previa,
    };
  }

  beforeEach(() => {
    atualizarMock.mockReset();
    atualizarMock.mockResolvedValue({ count: 1 });
  });

  it('deve publicar previa valida para conferencia', async () => {
    await publicarPreviaUploadNotaCompra(
      prisma,
      entrada(),
      agora,
    );

    expect(atualizarMock).toHaveBeenCalledOnce();

    expect(atualizarMock).toHaveBeenCalledWith({
      where: {
        id: arquivoId,
        empresaId,
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',
        processamentoToken: token,
        processamentoExpiraEm: {
          gt: agora,
        },
      },
      data: {
        extracao: {
          ...previaValida,
          aptoParaConfirmacaoAutomatica: false,
        },
        status: 'AGUARDANDO_CONFERENCIA',
        processamentoToken: null,
        processamentoExpiraEm: null,
        processamentoDisponivelEm: null,
      },
    });
  });

  it('deve impedir liberacao automatica mesmo na extracao textual', async () => {
    await publicarPreviaUploadNotaCompra(
      prisma,
      {
        ...entrada(),
        previa: {
          ...previaValida,
          aptoParaConfirmacaoAutomatica: true,
        },
      },
      agora,
    );

    const atualizacao = atualizarMock.mock.calls[0][0];

    expect(
      atualizacao.data.extracao.aptoParaConfirmacaoAutomatica,
    ).toBe(false);
  });

  it('deve aceitar OCR piloto com bloqueio explicito', async () => {
    await publicarPreviaUploadNotaCompra(
      prisma,
      {
        ...entrada(),
        previa: {
          ...previaValida,
          modoExtracao: 'OCR_PILOTO',
          aptoParaConfirmacaoAutomatica: false,
        },
      },
      agora,
    );

    expect(atualizarMock).toHaveBeenCalledOnce();
  });

  it('deve rejeitar OCR piloto sem bloqueio de seguranca', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          previa: {
            ...previaValida,
            modoExtracao: 'OCR_PILOTO',
          },
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar OCR piloto com confirmacao automatica', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          previa: {
            ...previaValida,
            modoExtracao: 'OCR_PILOTO',
            aptoParaConfirmacaoAutomatica: true,
          },
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar previa sem itens', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          previa: {
            ...previaValida,
            totalItens: 0,
            itens: [],
          },
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar quantidade inconsistente de itens', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          previa: {
            ...previaValida,
            totalItens: 2,
          },
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar mais de cem itens', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          previa: {
            ...previaValida,
            totalItens: 101,
            itens: Array.from(
              { length: 101 },
              (_, indice) => ({
                descricaoNota: `Produto ${indice}`,
              }),
            ),
          },
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar identificacao de reserva ausente', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        {
          ...entrada(),
          token: '',
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar data de referencia invalida', async () => {
    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        entrada(),
        new Date(Number.NaN),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar publicacao quando a reserva nao corresponde', async () => {
    /**
     * O PostgreSQL retornará count = 0 caso:
     * - o token tenha sido substituído;
     * - a reserva tenha expirado;
     * - a empresa seja diferente;
     * - o status não seja mais PENDENTE.
     *
     * O teste real dessas situações será E2E.
     */
    atualizarMock.mockResolvedValue({ count: 0 });

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma,
        entrada(),
        agora,
      ),
    ).rejects.toThrow(ConflictException);

    expect(atualizarMock).toHaveBeenCalledOnce();

    const atualizacao = atualizarMock.mock.calls[0][0];

    expect(atualizacao.where.processamentoToken).toBe(
      token,
    );

    expect(
      atualizacao.where.processamentoExpiraEm,
    ).toEqual({
      gt: agora,
    });
  });
});
