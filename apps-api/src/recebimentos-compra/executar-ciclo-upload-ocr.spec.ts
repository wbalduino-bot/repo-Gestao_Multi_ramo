import { ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';

import type {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  encerrarReservasOcrEsgotadas,
} from './encerrar-reservas-ocr-esgotadas.js';

import {
  processarUploadReservadoNotaCompra,
} from './processar-upload-reservado-nota-compra.js';

import {
  reservarProximoUploadNotaCompra,
} from './reservar-upload-nota-compra.js';

import {
  ExecutorCicloUploadOcr,
} from './executar-ciclo-upload-ocr.js';

/**
 * Simula as operações individuais da fila OCR.
 *
 * A classe coordenadora permanece real.
 * Nenhum banco de dados ou arquivo é acessado.
 */
vi.mock('./encerrar-reservas-ocr-esgotadas.js', () => ({
  encerrarReservasOcrEsgotadas: vi.fn(),
}));

vi.mock('./reservar-upload-nota-compra.js', () => ({
  reservarProximoUploadNotaCompra: vi.fn(),
}));

vi.mock('./processar-upload-reservado-nota-compra.js', () => ({
  processarUploadReservadoNotaCompra: vi.fn(),
}));

describe('ExecutorCicloUploadOcr', () => {
  const reserva = {
    arquivoId: randomUUID(),
    empresaId: randomUUID(),
    token: randomUUID(),
    expiraEm: new Date('2026-11-26T00:00:00.000Z'),
  };

  const encerrarMock = vi.mocked(
    encerrarReservasOcrEsgotadas,
  );

  const reservarMock = vi.mocked(
    reservarProximoUploadNotaCompra,
  );

  const processarMock = vi.mocked(
    processarUploadReservadoNotaCompra,
  );

  /**
   * As dependências não são utilizadas diretamente
   * pelos testes porque todas as operações externas
   * estão simuladas.
   */
  const prisma = {} as PrismaService;

  const armazenamento = {
    ler: vi.fn(),
  } as unknown as ArmazenamentoLocalNotasCompra;

  let executor: ExecutorCicloUploadOcr;

  function executar() {
    return executor.executar(
      prisma,
      armazenamento,
      'python',
      false,
    );
  }

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');

    encerrarMock.mockReset();
    reservarMock.mockReset();
    processarMock.mockReset();

    executor = new ExecutorCicloUploadOcr();

    encerrarMock.mockResolvedValue(0);
    reservarMock.mockResolvedValue(null);
    processarMock.mockResolvedValue('PUBLICADO');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('deve retornar SEM_PENDENCIAS quando a fila estiver vazia', async () => {
    encerrarMock.mockResolvedValue(2);

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'SEM_PENDENCIAS',
      reservasEsgotadasEncerradas: 2,
    });

    expect(encerrarMock).toHaveBeenCalledOnce();
    expect(reservarMock).toHaveBeenCalledOnce();
    expect(processarMock).not.toHaveBeenCalled();
  });

  it('deve coordenar processamento bem-sucedido', async () => {
    encerrarMock.mockResolvedValue(1);
    reservarMock.mockResolvedValue(reserva);

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'PROCESSADO',
      arquivoId: reserva.arquivoId,
      resultado: 'PUBLICADO',
      reservasEsgotadasEncerradas: 1,
    });

    expect(processarMock).toHaveBeenCalledWith(
      prisma,
      armazenamento,
      reserva,
      'python',
      false,
    );
  });

  it('deve retornar REAGENDADO apos falha temporaria', async () => {
    reservarMock.mockResolvedValue(reserva);
    processarMock.mockResolvedValue('REAGENDADO');

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'PROCESSADO',
      arquivoId: reserva.arquivoId,
      resultado: 'REAGENDADO',
      reservasEsgotadasEncerradas: 0,
    });
  });

  it('deve retornar FALHA quando o processamento encerrar', async () => {
    reservarMock.mockResolvedValue(reserva);
    processarMock.mockResolvedValue('FALHA');

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'PROCESSADO',
      arquivoId: reserva.arquivoId,
      resultado: 'FALHA',
      reservasEsgotadasEncerradas: 0,
    });
  });

  it('deve impedir ciclos simultaneos na mesma instancia', async () => {
    reservarMock.mockResolvedValue(reserva);

    /**
     * Mantém a primeira execução em andamento
     * para verificar a proteção emExecucao.
     */
    let liberar!: (valor: 'PUBLICADO') => void;

    const processamentoPendente =
      new Promise<'PUBLICADO'>((resolve) => {
        liberar = resolve;
      });

    processarMock.mockReturnValueOnce(
      processamentoPendente,
    );

    const primeiraExecucao = executar();

    const segundaExecucao = await executar();

    expect(segundaExecucao).toEqual({
      situacao: 'OCUPADO',
    });

    // Apenas a primeira execução pode consultar a fila.
    expect(encerrarMock).toHaveBeenCalledOnce();

    liberar('PUBLICADO');

    const resultado = await primeiraExecucao;

    expect(resultado).toEqual({
      situacao: 'PROCESSADO',
      arquivoId: reserva.arquivoId,
      resultado: 'PUBLICADO',
      reservasEsgotadasEncerradas: 0,
    });

    expect(processarMock).toHaveBeenCalledOnce();
  });

  it('deve permitir novo ciclo depois de concluir o anterior', async () => {
    const primeiro = await executar();
    const segundo = await executar();

    expect(primeiro.situacao).toBe('SEM_PENDENCIAS');
    expect(segundo.situacao).toBe('SEM_PENDENCIAS');

    expect(encerrarMock).toHaveBeenCalledTimes(2);
    expect(reservarMock).toHaveBeenCalledTimes(2);
  });

  it('deve bloquear armazenamento local em producao', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    await expect(
      executar(),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(encerrarMock).not.toHaveBeenCalled();
    expect(reservarMock).not.toHaveBeenCalled();
    expect(processarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar interpretador Python nao configurado', async () => {
    await expect(
      executor.executar(
        prisma,
        armazenamento,
        '',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(encerrarMock).not.toHaveBeenCalled();
    expect(reservarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar armazenamento sem metodo de leitura', async () => {
    const armazenamentoInvalido =
      {} as ArmazenamentoLocalNotasCompra;

    await expect(
      executor.executar(
        prisma,
        armazenamentoInvalido,
        'python',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(encerrarMock).not.toHaveBeenCalled();
    expect(reservarMock).not.toHaveBeenCalled();
  });

  it('deve liberar o controle apos erro operacional', async () => {
    /**
     * Uma falha do PostgreSQL não pode deixar
     * o coordenador permanentemente ocupado.
     */
    encerrarMock.mockRejectedValueOnce(
      new Error('Falha simulada do PostgreSQL'),
    );

    await expect(
      executar(),
    ).rejects.toThrow(
      'Falha simulada do PostgreSQL',
    );

    const resultado = await executar();

    expect(resultado.situacao).toBe('SEM_PENDENCIAS');

    expect(encerrarMock).toHaveBeenCalledTimes(2);
    expect(reservarMock).toHaveBeenCalledOnce();
  });
});
