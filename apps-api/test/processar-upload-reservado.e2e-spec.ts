import { ConflictException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from '../src/recebimentos-compra/armazenamento-notas-compra.service.js';

import {
  extrairPreviaUploadNotaCompra,
} from '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js';

import {
  processarUploadReservadoNotaCompra,
} from '../src/recebimentos-compra/processar-upload-reservado-nota-compra.js';

/**
 * Simula exclusivamente a extração Python.
 *
 * O processador, o PostgreSQL e a leitura dos
 * documentos privados permanecem reais.
 */
vi.mock(
  '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js',
  () => ({
    extrairPreviaUploadNotaCompra: vi.fn(),
  }),
);

/**
 * Bloqueia qualquer execução fora do ambiente E2E.
 */
function validarDestinoE2E(): void {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');

    const proibidos = new Set([
      'host',
      'hostaddr',
      'port',
      'dbname',
      'database',
      'service',
      'options',
    ]);

    if (
      process.env.NODE_ENV !== 'test' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5435' ||
      decodeURIComponent(url.pathname.slice(1)) !== 'gestao_test' ||
      [...url.searchParams.keys()].some(
        (chave) => proibidos.has(chave.toLowerCase()),
      ) ||
      ![null, 'public'].includes(
        url.searchParams.get('schema'),
      )
    ) {
      throw new Error();
    }
  } catch {
    throw new Error(
      'E2E BLOQUEADO: exige banco local ' +
      '127.0.0.1:5435/gestao_test.',
    );
  }
}

validarDestinoE2E();

/**
 * Homologa a integração do processador OCR.
 *
 * Não utiliza notas reais, não executa Python
 * e não movimenta produtos ou estoque.
 */
describe('Processador integrado OCR - PostgreSQL E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let armazenamento: ArmazenamentoLocalNotasCompra;
  let empresaId: string | undefined;
  let raiz: string | undefined;

  let bancoConfirmado = false;

  const sufixo = randomUUID().replaceAll('-', '');

  const extrairMock = vi.mocked(
    extrairPreviaUploadNotaCompra,
  );

  const previa = {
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

  /**
   * Confirma o banco efetivamente conectado
   * antes de qualquer operação de escrita.
   */
  async function confirmarBanco() {
    validarDestinoE2E();

    const resultado = await prisma!.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (resultado[0]?.nome !== 'gestao_test') {
      throw new Error(
        'E2E bloqueado: banco conectado incorreto.',
      );
    }
  }

  /**
   * Cria documento sintético em armazenamento privado
   * e registro correspondente no PostgreSQL E2E.
   */
  async function criarDocumento(
    opcoes: {
      tentativas?: number;
      expirada?: boolean;
    } = {},
  ) {
    const identificador = randomUUID();

    const conteudo = Buffer.from(
      '%PDF-1.4\nDocumento sintetico E2E ' +
      identificador,
    );

    const referencia = await armazenamento.gravar(
      empresaId!,
      conteudo,
    );

    const token = randomUUID();

    const expiraEm = new Date(
      Date.now() +
      (opcoes.expirada ? -60_000 : 4 * 60_000),
    );

    const arquivo = await prisma!.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal: 'nota-sintetica.pdf',
        sha256: createHash('sha256')
          .update(conteudo)
          .digest('hex'),
        tamanhoBytes: conteudo.length,

        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',

        repositorioArmazenamento:
          referencia.repositorioArmazenamento,

        chaveArmazenamento:
          referencia.chaveArmazenamento,

        status: 'PENDENTE',

        tentativasProcessamento:
          opcoes.tentativas ?? 1,

        processamentoDisponivelEm: new Date(
          Date.now() - 60_000,
        ),

        processamentoToken: token,
        processamentoExpiraEm: expiraEm,
      },
    });

    return {
      arquivoId: arquivo.id,
      empresaId: empresaId!,
      token,
      expiraEm,
      conteudo,
      referencia,
    };
  }

  /**
   * Executa o processador de produção sem
   * ativar agendamentos ou temporizadores.
   */
  async function processar(
    documento: Awaited<ReturnType<typeof criarDocumento>>,
  ) {
    return processarUploadReservadoNotaCompra(
      prisma!,
      armazenamento,
      {
        arquivoId: documento.arquivoId,
        empresaId: documento.empresaId,
        token: documento.token,
        expiraEm: documento.expiraEm,
      },
      'python',
      false,
    );
  }

  async function consultarDocumento(id: string) {
    return prisma!.arquivoNotaCompra.findFirstOrThrow({
      where: {
        id,
        empresaId: empresaId!,
      },
    });
  }

  beforeAll(async () => {
    validarDestinoE2E();

    const { AppModule } = await import(
      '../src/app.module.js'
    );

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);

    await confirmarBanco();
    bancoConfirmado = true;

    raiz = await mkdtemp(
      join(tmpdir(), 'agc-processador-e2e-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    const empresa = await prisma.empresa.create({
      data: {
        nome: `Empresa E2E Processador ${sufixo}`,
        cnpj: `E2E-PROCESSADOR-${sufixo}`,
      },
    });

    empresaId = empresa.id;
  }, 120000);

  beforeEach(() => {
    extrairMock.mockReset();
    extrairMock.mockResolvedValue(previa);
  });

  /**
   * A limpeza atua somente sobre a empresa fictícia
   * desta suíte e seu diretório temporário.
   */
  afterAll(async () => {
    try {
      if (
        prisma &&
        bancoConfirmado &&
        empresaId
      ) {
        await confirmarBanco();

        await prisma.$transaction(async (tx) => {
          await tx.arquivoNotaCompra.deleteMany({
            where: { empresaId },
          });

          await tx.empresa.deleteMany({
            where: { id: empresaId },
          });
        });
      }
    } finally {
      try {
        await app?.close();
      } finally {
        if (raiz) {
          await rm(raiz, {
            recursive: true,
            force: true,
          });
        }
      }
    }
  }, 60000);

  it('deve publicar previa apos leitura privada', async () => {
    const documento = await criarDocumento();

    const resultado = await processar(documento);

    expect(resultado).toBe('PUBLICADO');

    expect(extrairMock).toHaveBeenCalledWith(
      documento.conteudo,
      'python',
      false,
    );

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.extracao).toEqual({
      ...previa,
      aptoParaConfirmacaoAutomatica: false,
    });

    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
  });

  it('deve encerrar documento nao reconhecido', async () => {
    const documento = await criarDocumento();

    extrairMock.mockResolvedValue(null);

    const resultado = await processar(documento);

    expect(resultado).toBe('FALHA');

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe('FALHA');

    expect(registro.extracao).toEqual(
      expect.objectContaining({
        falhaProcessamento:
          expect.objectContaining({
            codigo: 'DOCUMENTO_NAO_RECONHECIDO',
          }),
      }),
    );
  });

  it('deve reagendar erro temporario do extrator', async () => {
    const documento = await criarDocumento();

    extrairMock.mockRejectedValue(
      new Error('Falha simulada do Python.'),
    );

    const resultado = await processar(documento);

    expect(resultado).toBe('REAGENDADO');

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe('PENDENTE');
    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
    expect(registro.processamentoDisponivelEm).not.toBeNull();
    expect(registro.tentativasProcessamento).toBe(1);
  });

  it('deve reagendar arquivo original inacessivel', async () => {
    const documento = await criarDocumento();

    /**
     * Remove somente o arquivo fictício criado
     * no diretório temporário desta suíte.
     */
    await unlink(
      join(raiz!, documento.referencia.chaveArmazenamento),
    );

    const resultado = await processar(documento);

    expect(resultado).toBe('REAGENDADO');

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe('PENDENTE');
    expect(registro.processamentoToken).toBeNull();

    // O extrator não deve receber documento ausente.
    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar reserva expirada sem modificar nota', async () => {
    const documento = await criarDocumento({
      expirada: true,
    });

    await expect(
      processar(documento),
    ).rejects.toThrow(ConflictException);

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();

    expect(registro.processamentoToken).toBe(
      documento.token,
    );

    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve encerrar terceira falha do extrator', async () => {
    const documento = await criarDocumento({
      tentativas: 3,
    });

    extrairMock.mockRejectedValue(
      new Error('Falha simulada na terceira tentativa.'),
    );

    const resultado = await processar(documento);

    expect(resultado).toBe('FALHA');

    const registro = await consultarDocumento(
      documento.arquivoId,
    );

    expect(registro.status).toBe('FALHA');
    expect(registro.tentativasProcessamento).toBe(3);

    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();

    expect(registro.extracao).toEqual(
      expect.objectContaining({
        falhaProcessamento:
          expect.objectContaining({
            codigo: 'ERRO_EXTRATOR',
            tentativas: 3,
          }),
      }),
    );
  });
});
