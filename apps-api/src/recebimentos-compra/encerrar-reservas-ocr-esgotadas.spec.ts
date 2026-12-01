import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  MAX_TENTATIVAS_UPLOAD_OCR,
} from './reservar-upload-nota-compra.js';

import {
  encerrarReservasOcrEsgotadas,
} from './encerrar-reservas-ocr-esgotadas.js';

/**
 * Testes unitarios da recuperacao de reservas OCR
 * abandonadas apos esgotar as tentativas.
 *
 * O Prisma e simulado para verificar os filtros,
 * as atualizacoes e o tratamento de erros.
 *
 * Nao acessa PostgreSQL, Python, arquivos ou AWS.
 */
describe('encerrarReservasOcrEsgotadas', () => {
  const agora = new Date('2026-11-25T23:00:00.000Z');

  const atualizarMock = vi.fn();

  const prisma = {
    arquivoNotaCompra: {
      updateMany: atualizarMock,
    },
  } as unknown as PrismaService;

  beforeEach(() => {
    atualizarMock.mockReset();

    atualizarMock.mockResolvedValue({
      count: 1,
    });
  });

  it('deve encerrar somente reservas expiradas com tentativas esgotadas', async () => {
    const resultado = await encerrarReservasOcrEsgotadas(
      prisma,
      agora,
    );

    expect(resultado).toBe(1);
    expect(atualizarMock).toHaveBeenCalledOnce();

    expect(atualizarMock).toHaveBeenCalledWith({
      where: {
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',

        tentativasProcessamento: {
          gte: MAX_TENTATIVAS_UPLOAD_OCR,
        },

        processamentoToken: {
          not: null,
        },

        processamentoExpiraEm: {
          lte: agora,
        },

        processamentoDisponivelEm: {
          not: null,
        },

        extracao: {
          equals: Prisma.DbNull,
        },
      },

      data: {
        status: 'FALHA',

        extracao: {
          falhaProcessamento: {
            codigo:
              'RESERVA_EXPIRADA_TENTATIVAS_ESGOTADAS',
            tentativas: MAX_TENTATIVAS_UPLOAD_OCR,
            registradoEm: agora.toISOString(),
          },
        },

        processamentoToken: null,
        processamentoExpiraEm: null,
        processamentoDisponivelEm: null,
      },
    });
  });

  it('deve preservar as primeiras tentativas', async () => {
    await encerrarReservasOcrEsgotadas(prisma, agora);

    const consulta = atualizarMock.mock.calls[0][0];

    /**
     * O filtro exige pelo menos tres tentativas.
     * As anteriores permanecem fora da atualizacao.
     */
    expect(
      consulta.where.tentativasProcessamento,
    ).toEqual({
      gte: MAX_TENTATIVAS_UPLOAD_OCR,
    });
  });

  it('deve excluir documentos do monitor legado', async () => {
    await encerrarReservasOcrEsgotadas(prisma, agora);

    const consulta = atualizarMock.mock.calls[0][0];

    expect(consulta.where.origemArquivo).toBe(
      'UPLOAD_WEB',
    );

    expect(consulta.where.armazenamento).toBe(
      'LOCAL_PRIVADO',
    );
  });

  it('deve preservar notas que nao estao pendentes', async () => {
    await encerrarReservasOcrEsgotadas(prisma, agora);

    const consulta = atualizarMock.mock.calls[0][0];

    // Notas em conferencia ou processadas ficam fora.
    expect(consulta.where.status).toBe('PENDENTE');
  });

  it('deve preservar previas fiscais existentes', async () => {
    await encerrarReservasOcrEsgotadas(prisma, agora);

    const consulta = atualizarMock.mock.calls[0][0];

    /**
     * Somente a ausencia real de extracao no
     * PostgreSQL permite encerrar a reserva.
     */
    expect(consulta.where.extracao).toEqual({
      equals: Prisma.DbNull,
    });
  });

  it('deve exigir token e prazo de reserva expirada', async () => {
    await encerrarReservasOcrEsgotadas(prisma, agora);

    const consulta = atualizarMock.mock.calls[0][0];

    expect(consulta.where.processamentoToken).toEqual({
      not: null,
    });

    expect(consulta.where.processamentoExpiraEm).toEqual({
      lte: agora,
    });

    expect(
      consulta.where.processamentoDisponivelEm,
    ).toEqual({
      not: null,
    });
  });

  it('deve retornar zero quando nao houver documentos elegiveis', async () => {
    atualizarMock.mockResolvedValue({
      count: 0,
    });

    const resultado = await encerrarReservasOcrEsgotadas(
      prisma,
      agora,
    );

    expect(resultado).toBe(0);
    expect(atualizarMock).toHaveBeenCalledOnce();
  });

  it('deve retornar quantidade real de documentos encerrados', async () => {
    atualizarMock.mockResolvedValue({
      count: 3,
    });

    const resultado = await encerrarReservasOcrEsgotadas(
      prisma,
      agora,
    );

    expect(resultado).toBe(3);
  });

  it('deve rejeitar data invalida sem consultar o banco', async () => {
    await expect(
      encerrarReservasOcrEsgotadas(
        prisma,
        new Date(Number.NaN),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve propagar falhas operacionais do Prisma', async () => {
    atualizarMock.mockRejectedValue(
      new Error('Falha simulada do PostgreSQL'),
    );

    await expect(
      encerrarReservasOcrEsgotadas(
        prisma,
        agora,
      ),
    ).rejects.toThrow('Falha simulada do PostgreSQL');

    expect(atualizarMock).toHaveBeenCalledOnce();
  });
});
