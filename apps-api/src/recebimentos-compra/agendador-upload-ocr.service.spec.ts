import {
  mkdtemp,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  ExecutorCicloUploadOcr,
  type ResultadoCicloUploadOcr,
} from './executar-ciclo-upload-ocr.js';

import {
  AgendadorUploadOcrService,
} from './agendador-upload-ocr.service.js';

/**
 * Testa o agendador real com o executor simulado.
 *
 * Não utiliza PostgreSQL, Python nem AWS.
 * Os temporizadores são controlados pelo Vitest.
 */
describe('AgendadorUploadOcrService', () => {
  let raiz: string;
  let servico: AgendadorUploadOcrService;

  const prisma = {} as PrismaService;

  const semPendencias: ResultadoCicloUploadOcr = {
    situacao: 'SEM_PENDENCIAS',
    reservasEsgotadasEncerradas: 0,
  };

  let executarMock: ReturnType<
    typeof vi.spyOn<
      typeof ExecutorCicloUploadOcr.prototype,
      'executar'
    >
  >;

  beforeAll(async () => {
    raiz = await mkdtemp(
      join(tmpdir(), 'agc-agendador-ocr-'),
    );
  });

  beforeEach(() => {
    vi.useFakeTimers();

    vi.stubEnv('NODE_ENV', 'development');

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_OCR_AUTOMATICO',
      '1',
    );

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_RAIZ',
      raiz,
    );

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_REPOSITORIO',
      'repositorio_teste',
    );

    vi.stubEnv(
      'NOTAS_COMPRA_PYTHON',
      'python',
    );

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_OCR_INTERVALO_MS',
      '3000',
    );

    vi.stubEnv('NOTAS_COMPRA_OCR_PILOTO', '0');

    /**
     * Intercepta o executor antes da criação
     * do agendador, impedindo operações externas.
     */
    executarMock = vi.spyOn(
      ExecutorCicloUploadOcr.prototype,
      'executar',
    ).mockResolvedValue(semPendencias);

    servico = new AgendadorUploadOcrService(prisma);
  });

  afterEach(async () => {
    /**
     * Encerra os ciclos antes de restaurar
     * os relógios e os mocks.
     */
    await servico.onModuleDestroy();

    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await rm(raiz, {
      recursive: true,
      force: true,
    });
  });

  it('deve permanecer desligado sem ativacao explicita', async () => {
    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_OCR_AUTOMATICO',
      '0',
    );

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve bloquear inicializacao em producao', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve impedir inicializacao automatica em testes', async () => {
    vi.stubEnv('NODE_ENV', 'test');

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve recusar configuracao sem Python', async () => {
    vi.stubEnv('NOTAS_COMPRA_PYTHON', '');

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it.each([
    '2999',
    '60001',
    'invalido',
  ])(
    'deve rejeitar intervalo invalido: %s',
    async (intervalo) => {
      vi.stubEnv(
        'NOTAS_COMPRA_UPLOAD_OCR_INTERVALO_MS',
        intervalo,
      );

      await servico.onApplicationBootstrap();

      await vi.advanceTimersByTimeAsync(10000);

      expect(executarMock).not.toHaveBeenCalled();
    },
  );

  it('deve rejeitar diretorio privado inexistente', async () => {
    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_RAIZ',
      join(raiz, 'diretorio-inexistente'),
    );

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve iniciar o primeiro ciclo no ambiente local', async () => {
    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(0);

    expect(executarMock).toHaveBeenCalledOnce();

    expect(executarMock).toHaveBeenCalledWith(
      prisma,
      expect.anything(),
      'python',
      false,
    );
  });

  it('deve transmitir a configuracao do OCR piloto', async () => {
    vi.stubEnv('NOTAS_COMPRA_OCR_PILOTO', '1');

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(0);

    expect(executarMock).toHaveBeenCalledWith(
      prisma,
      expect.anything(),
      'python',
      true,
    );
  });

  it('deve respeitar intervalo entre ciclos', async () => {
    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(0);

    expect(executarMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2999);

    expect(executarMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);

    expect(executarMock).toHaveBeenCalledTimes(2);
  });

  it('deve continuar apos falha operacional', async () => {
    executarMock.mockRejectedValueOnce(
      new Error('Falha operacional simulada'),
    );

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(0);

    expect(executarMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000);

    expect(executarMock).toHaveBeenCalledTimes(2);
  });

  it('deve cancelar ciclo agendado ao encerrar', async () => {
    await servico.onApplicationBootstrap();

    await servico.onModuleDestroy();

    await vi.advanceTimersByTimeAsync(10000);

    expect(executarMock).not.toHaveBeenCalled();
  });

  it('deve aguardar ciclo em andamento sem sobreposicao', async () => {
    /**
     * Mantém o processamento artificialmente
     * pendente para simular um OCR demorado.
     */
    let liberar!: (
      resultado: ResultadoCicloUploadOcr
    ) => void;

    const pendente = new Promise<
      ResultadoCicloUploadOcr
    >((resolve) => {
      liberar = resolve;
    });

    executarMock.mockReturnValueOnce(pendente);

    await servico.onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync(0);

    expect(executarMock).toHaveBeenCalledOnce();

    /**
     * Mesmo após vários intervalos, uma segunda
     * execução não pode começar enquanto a
     * primeira ainda estiver processando.
     */
    await vi.advanceTimersByTimeAsync(30000);

    expect(executarMock).toHaveBeenCalledOnce();

    let finalizado = false;

    const encerramento = servico
      .onModuleDestroy()
      .then(() => {
        finalizado = true;
      });

    await Promise.resolve();

    expect(finalizado).toBe(false);

    liberar(semPendencias);

    await encerramento;

    expect(finalizado).toBe(true);

    await vi.advanceTimersByTimeAsync(30000);

    expect(executarMock).toHaveBeenCalledOnce();
  });
});
