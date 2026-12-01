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
  DURACAO_RESERVA_UPLOAD_OCR_MS,
  MAX_TENTATIVAS_UPLOAD_OCR,
  reservarProximoUploadNotaCompra,
} from './reservar-upload-nota-compra.js';

/**
 * Testes unitários da reserva de uploads para OCR.
 *
 * O Prisma é simulado para verificar os filtros,
 * a atualização condicional e o tratamento de disputas.
 *
 * A atomicidade efetiva será homologada separadamente
 * no PostgreSQL E2E local.
 *
 * Não acessa banco, AWS, OCR ou arquivos empresariais.
 */
describe('reservarProximoUploadNotaCompra', () => {
  const agora = new Date('2026-11-25T18:00:00.000Z');

  const candidatoA = {
    id: randomUUID(),
    empresaId: randomUUID(),
  };

  const candidatoB = {
    id: randomUUID(),
    empresaId: randomUUID(),
  };

  const buscarMock = vi.fn();
  const atualizarMock = vi.fn();

  const prisma = {
    arquivoNotaCompra: {
      findFirst: buscarMock,
      updateMany: atualizarMock,
    },
  } as unknown as PrismaService;

  beforeEach(() => {
    buscarMock.mockReset();
    atualizarMock.mockReset();

    buscarMock.mockResolvedValue(candidatoA);
    atualizarMock.mockResolvedValue({ count: 1 });
  });

  it('deve retornar null quando nao houver tarefa', async () => {
    buscarMock.mockResolvedValue(null);

    const resultado = await reservarProximoUploadNotaCompra(
      prisma,
      agora,
    );

    expect(resultado).toBeNull();
    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve selecionar somente uploads web pendentes e liberados', async () => {
    await reservarProximoUploadNotaCompra(prisma, agora);

    expect(buscarMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',
        processamentoDisponivelEm: {
          lte: agora,
        },
        tentativasProcessamento: {
          lt: MAX_TENTATIVAS_UPLOAD_OCR,
        },
      }),
      orderBy: [
        { processamentoDisponivelEm: 'asc' },
        { criadoEm: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        empresaId: true,
      },
    });
  });

  it('deve conceder reserva com token e validade', async () => {
    const resultado = await reservarProximoUploadNotaCompra(
      prisma,
      agora,
    );

    expect(resultado).not.toBeNull();
    expect(resultado?.arquivoId).toBe(candidatoA.id);
    expect(resultado?.empresaId).toBe(candidatoA.empresaId);

    expect(resultado?.token).toMatch(
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    );

    expect(resultado?.expiraEm).toEqual(
      new Date(
        agora.getTime() + DURACAO_RESERVA_UPLOAD_OCR_MS,
      ),
    );
  });

  it('deve usar atualizacao condicional e incrementar tentativas', async () => {
    const resultado = await reservarProximoUploadNotaCompra(
      prisma,
      agora,
    );

    expect(atualizarMock).toHaveBeenCalledOnce();

    expect(atualizarMock).toHaveBeenCalledWith({
      where: {
        id: candidatoA.id,
        AND: [
          expect.objectContaining({
            origemArquivo: 'UPLOAD_WEB',
            status: 'PENDENTE',
            processamentoDisponivelEm: {
              lte: agora,
            },
            tentativasProcessamento: {
              lt: MAX_TENTATIVAS_UPLOAD_OCR,
            },
          }),
        ],
      },
      data: {
        processamentoToken: resultado?.token,
        processamentoExpiraEm: resultado?.expiraEm,
        tentativasProcessamento: {
          increment: 1,
        },
      },
    });
  });

  it('deve permitir selecionar reservas expiradas', async () => {
    await reservarProximoUploadNotaCompra(prisma, agora);

    const consulta = buscarMock.mock.calls[0][0];

    expect(consulta.where.OR).toEqual([
      {
        processamentoToken: null,
        processamentoExpiraEm: null,
      },
      {
        processamentoExpiraEm: {
          lte: agora,
        },
      },
    ]);
  });

  it('deve tentar outro candidato apos perder uma disputa', async () => {
    buscarMock
      .mockResolvedValueOnce(candidatoA)
      .mockResolvedValueOnce(candidatoB);

    atualizarMock
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    const resultado = await reservarProximoUploadNotaCompra(
      prisma,
      agora,
    );

    expect(resultado?.arquivoId).toBe(candidatoB.id);
    expect(resultado?.empresaId).toBe(candidatoB.empresaId);

    expect(buscarMock).toHaveBeenCalledTimes(2);
    expect(atualizarMock).toHaveBeenCalledTimes(2);
  });

  it('deve retornar null depois de cinco disputas perdidas', async () => {
    atualizarMock.mockResolvedValue({ count: 0 });

    const resultado = await reservarProximoUploadNotaCompra(
      prisma,
      agora,
    );

    expect(resultado).toBeNull();

    expect(buscarMock).toHaveBeenCalledTimes(5);
    expect(atualizarMock).toHaveBeenCalledTimes(5);
  });

  it('deve rejeitar data de referencia invalida', async () => {
    await expect(
      reservarProximoUploadNotaCompra(
        prisma,
        new Date(Number.NaN),
      ),
    ).rejects.toThrow(
      'Data de referência inválida para reserva OCR.',
    );

    expect(buscarMock).not.toHaveBeenCalled();
    expect(atualizarMock).not.toHaveBeenCalled();
  });

  it('deve conceder apenas uma reserva na disputa simulada', async () => {
    /**
     * Dois processadores encontram o mesmo candidato.
     *
     * A simulação concede uma única atualização.
     * As demais tentativas recebem count = 0.
     *
     * Isso valida o comportamento da função, mas
     * não substitui a prova de concorrência no banco.
     */
    let reservaConcedida = false;

    atualizarMock.mockImplementation(async () => {
      if (!reservaConcedida) {
        reservaConcedida = true;
        return { count: 1 };
      }

      return { count: 0 };
    });

    const resultados = await Promise.all([
      reservarProximoUploadNotaCompra(prisma, agora),
      reservarProximoUploadNotaCompra(prisma, agora),
    ]);

    const reservas = resultados.filter(
      (resultado) => resultado !== null,
    );

    expect(reservas).toHaveLength(1);
    expect(reservas[0]?.arquivoId).toBe(candidatoA.id);
    expect(atualizarMock).toHaveBeenCalledTimes(6);
  });
});
