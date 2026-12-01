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
  MAX_TENTATIVAS_UPLOAD_OCR,
} from './reservar-upload-nota-compra.js';

import {
  tratarFalhaUploadNotaCompra,
} from './tratar-falha-upload-nota-compra.js';

/**
 * Testes unitários do tratamento de falhas OCR.
 *
 * O Prisma é simulado para verificar:
 * - reagendamentos;
 * - encerramento definitivo;
 * - validade da reserva;
 * - proteção contra atualizações concorrentes.
 *
 * Não acessa PostgreSQL, Python, arquivos ou AWS.
 */
describe('tratarFalhaUploadNotaCompra', () => {
  const agora = new Date('2026-11-25T21:00:00.000Z');

  const arquivoId = randomUUID();
  const empresaId = randomUUID();
  const token = randomUUID();

  const buscarMock = vi.fn();
  const atualizarMock = vi.fn();

  const prisma = {
    arquivoNotaCompra: {
      findFirst: buscarMock,
      updateMany: atualizarMock,
    },
  } as unknown as PrismaService;

  const entrada = {
    arquivoId,
    empresaId,
    token,
    motivo: 'ERRO_EXTRATOR' as const,
  };

  beforeEach(() => {
    buscarMock.mockReset();
    atualizarMock.mockReset();

    buscarMock.mockResolvedValue({
      tentativasProcessamento: 1,
    });

    atualizarMock.mockResolvedValue({
      count: 1,
    });
  });

  it('deve reagendar primeira falha apos um minuto', async () => {
    const resultado = await tratarFalhaUploadNotaCompra(
      prisma,
      entrada,
      agora,
    );

    expect(resultado).toBe('REAGENDADO');

    expect(atualizarMock).toHaveBeenCalledWith({
      where: {
        AND: [
          {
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
          {
            tentativasProcessamento: 1,
          },
        ],
      },
      data: {
        status: 'PENDENTE',
        processamentoToken: null,
        processamentoExpiraEm: null,
        processamentoDisponivelEm: new Date(
          agora.getTime() + 60_000,
        ),
      },
    });
  });

  it('deve reagendar segunda falha apos cinco minutos', async () => {
    buscarMock.mockResolvedValue({
      tentativasProcessamento: 2,
    });

    const resultado = await tratarFalhaUploadNotaCompra(
      prisma,
      entrada,
      agora,
    );

    expect(resultado).toBe('REAGENDADO');

    const atualizacao = atualizarMock.mock.calls[0][0];

    expect(
      atualizacao.data.processamentoDisponivelEm,
    ).toEqual(
      new Date(agora.getTime() + 5 * 60_000),
    );

    expect(atualizacao.data.status).toBe('PENDENTE');

    // Erros temporários não substituem a prévia fiscal.
    expect(atualizacao.data.extracao).toBeUndefined();
  });

  it('deve encerrar terceira falha do extrator', async () => {
    buscarMock.mockResolvedValue({
      tentativasProcessamento:
        MAX_TENTATIVAS_UPLOAD_OCR,
    });

    const resultado = await tratarFalhaUploadNotaCompra(
      prisma,
      entrada,
      agora,
    );

    expect(resultado).toBe('FALHA');

    const atualizacao = atualizarMock.mock.calls[0][0];

    expect(atualizacao.data).toEqual({
      status: 'FALHA',
      processamentoToken: null,
      processamentoExpiraEm: null,
      processamentoDisponivelEm: null,
      extracao: {
        falhaProcessamento: {
          codigo: 'ERRO_EXTRATOR',
          tentativas: MAX_TENTATIVAS_UPLOAD_OCR,
          registradoEm: agora.toISOString(),
        },
      },
    });
  });

  it('deve encerrar documento nao reconhecido imediatamente', async () => {
    const resultado = await tratarFalhaUploadNotaCompra(
      prisma,
      {
        ...entrada,
        motivo: 'DOCUMENTO_NAO_RECONHECIDO',
      },
      agora,
    );

    expect(resultado).toBe('FALHA');

    const atualizacao = atualizarMock.mock.calls[0][0];

    expect(atualizacao.data.status).toBe('FALHA');

    expect(
      atualizacao.data.processamentoDisponivelEm,
    ).toBeNull();

    expect(atualizacao.data.extracao).toEqual({
      falhaProcessamento: {
        codigo: 'DOCUMENTO_NAO_RECONHECIDO',
        tentativas: 1,
        registradoEm: agora.toISOString(),
      },
    });
  });

  it('deve encerrar documento nao reconhecido mesmo na segunda tentativa', async () => {
    buscarMock.mockResolvedValue({
      tentativasProcessamento: 2,
    });

    const resultado = await tratarFalhaUploadNotaCompra(
      prisma,
      {
        ...entrada,
        motivo: 'DOCUMENTO_NAO_RECONHECIDO',
      },
      agora,
    );

    expect(resultado).toBe('FALHA');
    expect(
      atualizarMock.mock.calls[0][0].data.status,
    ).toBe('FALHA');
  });

  it('deve exigir uma reserva existente e valida', async () => {
    /**
     * Simula ausência de registro elegível:
     * token incorreto, reserva expirada, outra
     * empresa ou status alterado.
     */
    buscarMock.mockResolvedValue(null);

    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        entrada,
        agora,
      ),
    ).rejects.toThrow(ConflictException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar tentativa zero', async () => {
    buscarMock.mockResolvedValue({
      tentativasProcessamento: 0,
    });

    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        entrada,
        agora,
      ),
    ).rejects.toThrow(ConflictException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar contagem acima do limite', async () => {
    buscarMock.mockResolvedValue({
      tentativasProcessamento:
        MAX_TENTATIVAS_UPLOAD_OCR + 1,
    });

    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        entrada,
        agora,
      ),
    ).rejects.toThrow(ConflictException);

    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve impedir atualizacao quando a reserva mudou', async () => {
    /**
     * O updateMany retorna zero caso outro
     * processador tenha substituído a reserva
     * após a consulta inicial.
     */
    atualizarMock.mockResolvedValue({
      count: 0,
    });

    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        entrada,
        agora,
      ),
    ).rejects.toThrow(ConflictException);

    expect(buscarMock).toHaveBeenCalledOnce();
    expect(atualizarMock).toHaveBeenCalledOnce();
  });

  it('deve rejeitar identificadores invalidos', async () => {
    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        {
          ...entrada,
          token: 'token-invalido',
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar motivo desconhecido', async () => {
    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        {
          ...entrada,
          motivo: 'MOTIVO_DESCONHECIDO' as
            typeof entrada.motivo,
        },
        agora,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar data de referencia invalida', async () => {
    await expect(
      tratarFalhaUploadNotaCompra(
        prisma,
        entrada,
        new Date(Number.NaN),
      ),
    ).rejects.toThrow(BadRequestException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(atualizarMock).not.toHaveBeenCalled();
  });
});
