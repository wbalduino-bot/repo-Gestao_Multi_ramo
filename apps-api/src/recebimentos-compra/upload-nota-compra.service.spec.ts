import { ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { AuditoriaService } from '../auditoria/auditoria.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  registrarUploadNotaCompraLocal,
} from './registrar-upload-nota-compra.js';

import {
  UploadNotaCompraService,
} from './upload-nota-compra.service.js';

/**
 * Simula o registro transacional para testar exclusivamente
 * as regras de configuração do serviço HTTP.
 *
 * Não inicia processos Python nem acessa banco de dados,
 * armazenamento físico ou serviços da AWS.
 */
vi.mock('./registrar-upload-nota-compra.js', () => ({
  registrarUploadNotaCompraLocal: vi.fn(),
}));

const registrarMock = vi.mocked(
  registrarUploadNotaCompraLocal,
);

describe('UploadNotaCompraService', () => {
  const empresaId = randomUUID();
  const usuarioId = randomUUID();
  const arquivoId = randomUUID();

  const nomeOriginal = 'nota-sintetica.pdf';
  const conteudo = Buffer.from('%PDF-1.4\nTeste sintetico');

  const prisma = {} as PrismaService;
  const auditoria = {} as AuditoriaService;

  let servico: UploadNotaCompraService;

  /**
   * Configura somente variáveis fictícias para cada teste.
   * A raiz não precisa existir porque o registro é simulado.
   */
  beforeEach(() => {
    vi.resetAllMocks();

    vi.stubEnv('NODE_ENV', 'test');

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_RAIZ',
      resolve(process.cwd(), '.tmp-upload-e2e'),
    );

    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_REPOSITORIO',
      'repositorio_e2e',
    );

    vi.stubEnv('NOTAS_COMPRA_PYTHON', 'python-teste');

    servico = new UploadNotaCompraService(
      prisma,
      auditoria,
    );

    registrarMock.mockResolvedValue({
      id: arquivoId,
      status: 'PENDENTE',
    });
  });

  afterEach(() => {
    // Restaura o ambiente original após cada cenário.
    vi.unstubAllEnvs();
  });

  /**
   * Centraliza os argumentos utilizados nos testes.
   * Empresa e usuário são identidades fictícias.
   */
  function enviar() {
    return servico.registrar(
      empresaId,
      usuarioId,
      nomeOriginal,
      conteudo,
    );
  }

  it('deve bloquear armazenamento local em producao', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    await expect(enviar()).rejects.toThrow(
      ServiceUnavailableException,
    );

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve bloquear ambientes nao autorizados', async () => {
    vi.stubEnv('NODE_ENV', 'staging');

    await expect(enviar()).rejects.toThrow(
      ServiceUnavailableException,
    );

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve exigir configuracao completa', async () => {
    const variaveis = [
      'NOTAS_COMPRA_UPLOAD_RAIZ',
      'NOTAS_COMPRA_UPLOAD_REPOSITORIO',
      'NOTAS_COMPRA_PYTHON',
    ];

    for (const variavel of variaveis) {
      const valorOriginal = process.env[variavel];

      vi.stubEnv(variavel, '');

      await expect(enviar()).rejects.toThrow(
        ServiceUnavailableException,
      );

      vi.stubEnv(variavel, valorOriginal);
    }

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar diretorio relativo', async () => {
    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_RAIZ',
      'diretorio-relativo',
    );

    await expect(enviar()).rejects.toThrow(
      ServiceUnavailableException,
    );

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve encaminhar identificacao e arquivo corretamente', async () => {
    const resultado = await enviar();

    expect(resultado).toEqual({
      id: arquivoId,
      status: 'PENDENTE',
    });

    expect(registrarMock).toHaveBeenCalledOnce();

    expect(registrarMock).toHaveBeenCalledWith(
      empresaId,
      usuarioId,
      nomeOriginal,
      conteudo,
      expect.any(ArmazenamentoLocalNotasCompra),
      prisma,
      auditoria,
      'python-teste',
    );
  });

  it('deve permitir configuracao em desenvolvimento', async () => {
    vi.stubEnv('NODE_ENV', 'development');

    await expect(enviar()).resolves.toEqual({
      id: arquivoId,
      status: 'PENDENTE',
    });

    expect(registrarMock).toHaveBeenCalledOnce();
  });
});
