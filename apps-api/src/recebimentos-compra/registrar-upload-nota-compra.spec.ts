import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  prepararAnexoNotaCompraLocal,
} from './preparar-anexo-nota-compra.js';

import {
  registrarUploadNotaCompraLocal,
} from './registrar-upload-nota-compra.js';

/**
 * Simula a preparação do anexo para testar o registro
 * transacional sem executar OCR ou processos Python.
 *
 * O armazenamento local permanece real e isolado
 * em diretórios temporários de cada teste.
 */
vi.mock('./preparar-anexo-nota-compra.js', () => ({
  prepararAnexoNotaCompraLocal: vi.fn(),
}));

const prepararMock = vi.mocked(prepararAnexoNotaCompraLocal);

describe('registrarUploadNotaCompraLocal', () => {
  const empresaId = randomUUID();
  const usuarioId = randomUUID();
  const arquivoId = randomUUID();

  const nomeOriginal = 'nota-sintetica.pdf';
  const conteudo = Buffer.from(
    '%PDF-1.4\nDocumento fiscal sintetico',
  );

  const sha256 = createHash('sha256')
    .update(conteudo)
    .digest('hex');

  let raiz: string;
  let armazenamento: ArmazenamentoLocalNotasCompra;

  const consultarMock = vi.fn();
  const criarMock = vi.fn();
  const registrarAuditoriaMock = vi.fn();

  const clienteTransacao = {
    arquivoNotaCompra: {
      create: criarMock,
    },
  };

  /**
   * Executa o callback transacional usando um cliente
   * simulado. A reversão efetiva do PostgreSQL será
   * verificada posteriormente no banco E2E.
   */
  const transacaoMock = vi.fn(
    async (
      operacao: (
        cliente: typeof clienteTransacao,
      ) => Promise<unknown>,
    ) => operacao(clienteTransacao),
  );

  const prisma = {
    arquivoNotaCompra: {
      findUnique: consultarMock,
    },
    $transaction: transacaoMock,
  } as unknown as PrismaService;

  const auditoria = {
    registrar: registrarAuditoriaMock,
  } as unknown as AuditoriaService;

  beforeEach(async () => {
    raiz = await mkdtemp(
      join(tmpdir(), 'agc-registro-upload-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    prepararMock.mockReset();
    consultarMock.mockReset();
    criarMock.mockReset();
    registrarAuditoriaMock.mockReset();
    transacaoMock.mockClear();

    consultarMock.mockResolvedValue(null);

    criarMock.mockResolvedValue({
      id: arquivoId,
      status: 'PENDENTE',
    });

    registrarAuditoriaMock.mockResolvedValue(undefined);

    /**
     * Simula apenas a validação estrutural.
     * A gravação física do arquivo é executada realmente.
     */
    prepararMock.mockImplementation(
      async (empresa, nome, bytes, armazenador) => {
        const referencia = await armazenador.gravar(
          empresa,
          bytes,
        );

        return {
          validacao: {
            nomeOriginal: nome,
            mimeType: 'application/pdf',
            tamanhoBytes: bytes.length,
            sha256: createHash('sha256')
              .update(bytes)
              .digest('hex'),
            paginas: 1,
          },
          referencia,
        };
      },
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();

    // Remove somente o diretório criado pelo teste.
    await rm(raiz, {
      recursive: true,
      force: true,
    });
  });

  it('deve registrar documento pendente com auditoria', async () => {
    const resultado = await registrarUploadNotaCompraLocal(
      empresaId,
      usuarioId,
      nomeOriginal,
      conteudo,
      armazenamento,
      prisma,
      auditoria,
      'python-teste',
    );

    expect(resultado).toEqual({
      id: arquivoId,
      status: 'PENDENTE',
    });

    expect(criarMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        empresaId,
        enviadoPorId: usuarioId,
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        sha256,
        status: 'PENDENTE',
        processamentoDisponivelEm: expect.any(Date),
      }),
      select: {
        id: true,
        status: true,
      },
    });

    expect(registrarAuditoriaMock).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId,
        atorId: usuarioId,
        modulo: 'COMPRAS',
        acao: 'ENVIAR_NOTA_COMPRA',
        entidadeId: arquivoId,
      }),
      clienteTransacao,
    );

    expect(transacaoMock).toHaveBeenCalledOnce();
    expect(
      await readdir(join(raiz, empresaId)),
    ).toHaveLength(1);
  });

  it('deve bloquear documento ja registrado', async () => {
    consultarMock.mockResolvedValue({
      id: randomUUID(),
    });

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow(ConflictException);

    expect(prepararMock).not.toHaveBeenCalled();
    expect(transacaoMock).not.toHaveBeenCalled();
    expect(await readdir(raiz)).toEqual([]);
  });

  it('deve rejeitar empresa ou usuario invalidos', async () => {
    for (const [empresa, usuario] of [
      ['../empresa', usuarioId],
      [empresaId, 'usuario-invalido'],
    ]) {
      await expect(
        registrarUploadNotaCompraLocal(
          empresa,
          usuario,
          nomeOriginal,
          conteudo,
          armazenamento,
          prisma,
          auditoria,
          'python-teste',
        ),
      ).rejects.toThrow(BadRequestException);
    }

    expect(consultarMock).not.toHaveBeenCalled();
    expect(prepararMock).not.toHaveBeenCalled();
  });

  it('nao deve persistir documento rejeitado', async () => {
    prepararMock.mockRejectedValue(
      new BadRequestException('Documento invalido.'),
    );

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(transacaoMock).not.toHaveBeenCalled();
    expect(await readdir(raiz)).toEqual([]);
  });

  it('deve compensar duplicidade concorrente P2002', async () => {
    criarMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Restricao unica violada.',
        {
          code: 'P2002',
          clientVersion: 'teste',
        },
      ),
    );

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow(ConflictException);

    expect(
      await readdir(join(raiz, empresaId)),
    ).toEqual([]);
  });

  it('deve descartar arquivo se a auditoria falhar', async () => {
    registrarAuditoriaMock.mockRejectedValue(
      new Error('Falha simulada na auditoria.'),
    );

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow('Falha simulada na auditoria.');

    expect(registrarAuditoriaMock).toHaveBeenCalledOnce();
    expect(
      await readdir(join(raiz, empresaId)),
    ).toEqual([]);
  });

  it('deve preservar outros arquivos durante compensacao', async () => {
    const anterior = Buffer.from(
      '%PDF-1.4\nDocumento anterior',
    );

    const referenciaAnterior = await armazenamento.gravar(
      empresaId,
      anterior,
    );

    criarMock.mockRejectedValue(
      new Error('Falha simulada no banco.'),
    );

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow('Falha simulada no banco.');

    const recuperado = await armazenamento.ler(
      empresaId,
      referenciaAnterior,
    );

    expect(recuperado.equals(anterior)).toBe(true);
    expect(
      await readdir(join(raiz, empresaId)),
    ).toHaveLength(1);
  });

  it('deve sinalizar falha de compensacao', async () => {
    criarMock.mockRejectedValue(
      new Error('Falha simulada no banco.'),
    );

    vi.spyOn(armazenamento, 'descartar')
      .mockRejectedValue(
        new Error('Exclusao indisponivel.'),
      );

    // Evita imprimir um erro propositalmente simulado.
    vi.spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      registrarUploadNotaCompraLocal(
        empresaId,
        usuarioId,
        nomeOriginal,
        conteudo,
        armazenamento,
        prisma,
        auditoria,
        'python-teste',
      ),
    ).rejects.toThrow(InternalServerErrorException);

    expect(armazenamento.descartar).toHaveBeenCalledOnce();
    expect(
      await readdir(join(raiz, empresaId)),
    ).toHaveLength(1);
  });
});
