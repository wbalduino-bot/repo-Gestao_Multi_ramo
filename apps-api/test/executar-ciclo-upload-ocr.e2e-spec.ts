import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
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

import { PrismaService } from '../src/prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from '../src/recebimentos-compra/armazenamento-notas-compra.service.js';

import {
  ExecutorCicloUploadOcr,
} from '../src/recebimentos-compra/executar-ciclo-upload-ocr.js';

import {
  extrairPreviaUploadNotaCompra,
} from '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js';

/**
 * Simula exclusivamente o extrator Python.
 *
 * O coordenador, as reservas, a leitura privada,
 * as atualizacoes e as falhas utilizam os
 * componentes reais do backend.
 */
vi.mock(
  '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js',
  () => ({
    extrairPreviaUploadNotaCompra: vi.fn(),
  }),
);

/**
 * Bloqueia qualquer gravacao fora do banco E2E local.
 *
 * Valida o destino antes de carregar a aplicacao
 * e rejeita parametros de redirecionamento.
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

    const redirecionamento = [...url.searchParams.keys()]
      .some((chave) =>
        proibidos.has(chave.toLowerCase()),
      );

    if (
      process.env.NODE_ENV !== 'test' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5435' ||
      decodeURIComponent(url.pathname.slice(1)) !== 'gestao_test' ||
      redirecionamento ||
      ![null, 'public'].includes(
        url.searchParams.get('schema'),
      )
    ) {
      throw new Error();
    }
  } catch {
    throw new Error(
      'E2E BLOQUEADO: exige NODE_ENV=test e ' +
      '127.0.0.1:5435/gestao_test.',
    );
  }
}

validarDestinoE2E();

/**
 * Homologa um ciclo da fila OCR utilizando
 * PostgreSQL e armazenamento privado reais.
 *
 * Todas as notas pertencem a uma empresa ficticia
 * criada exclusivamente para esta suite.
 *
 * Nao executa OCR real, nao confirma recebimentos,
 * nao modifica estoque e nao acessa AWS.
 */
describe('Ciclo integrado OCR - PostgreSQL E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let prismaIsolado: PrismaService;
  let armazenamento: ArmazenamentoLocalNotasCompra;
  let executor: ExecutorCicloUploadOcr;

  let raiz: string | undefined;
  let empresaId: string | undefined;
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
   * Confirma o banco realmente conectado antes
   * da criacao e exclusao dos dados sinteticos.
   */
  async function confirmarBanco() {
    validarDestinoE2E();

    const resultado = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (resultado[0]?.nome !== 'gestao_test') {
      throw new Error(
        'Operacao bloqueada: banco E2E incorreto.',
      );
    }
  }

  /**
   * O executor normal trabalha com a fila global.
   *
   * Somente nesta suite, limitamos todas as
   * consultas e atualizacoes do processamento
   * aos documentos da empresa ficticia.
   *
   * Nao modifica o PrismaService de producao.
   */
  function criarPrismaIsolado(): PrismaService {
    function limitar(
      where?: Prisma.ArquivoNotaCompraWhereInput,
    ): Prisma.ArquivoNotaCompraWhereInput {
      return {
        AND: [
          where ?? {},
          { empresaId: empresaId! },
        ],
      };
    }

    return {
      arquivoNotaCompra: {
        findFirst: (
          args: Prisma.ArquivoNotaCompraFindFirstArgs,
        ) => prisma.arquivoNotaCompra.findFirst({
          ...args,
          where: limitar(args.where),
        }),

        updateMany: (
          args: Prisma.ArquivoNotaCompraUpdateManyArgs,
        ) => prisma.arquivoNotaCompra.updateMany({
          ...args,
          where: limitar(args.where),
        }),
      },
    } as unknown as PrismaService;
  }

  /**
   * Cria bytes ficticios e registra o documento
   * no armazenamento privado e no banco E2E.
   *
   * A data de disponibilidade e configurada
   * somente para a homologacao da fila.
   */
  async function criarDocumento(
    opcoes: {
      tentativas?: number;
      token?: string;
      expiraEm?: Date;
    } = {},
  ) {
    const conteudo = Buffer.from(
      '%PDF-1.4\nDocumento sintetico E2E ' +
      randomUUID(),
    );

    const referencia = await armazenamento.gravar(
      empresaId!,
      conteudo,
    );

    return prisma.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal: 'nota-e2e.pdf',
        sha256: referencia.sha256,
        tamanhoBytes: referencia.tamanhoBytes,

        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',

        repositorioArmazenamento:
          referencia.repositorioArmazenamento,

        chaveArmazenamento:
          referencia.chaveArmazenamento,

        status: 'PENDENTE',

        tentativasProcessamento:
          opcoes.tentativas ?? 0,

        processamentoDisponivelEm:
          new Date(Date.now() - 60_000),

        processamentoToken: opcoes.token ?? null,
        processamentoExpiraEm: opcoes.expiraEm ?? null,
      },
    });
  }

  function executar() {
    return executor.executar(
      prismaIsolado,
      armazenamento,
      'python',
      false,
    );
  }

  async function consultar(id: string) {
    return prisma.arquivoNotaCompra.findFirstOrThrow({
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
      join(tmpdir(), 'agc-ciclo-ocr-e2e-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    const empresa = await prisma.empresa.create({
      data: {
        nome: `Empresa Ficticia Ciclo OCR ${sufixo}`,
        cnpj: `E2E-CICLO-${sufixo}`,
      },
    });

    empresaId = empresa.id;
    prismaIsolado = criarPrismaIsolado();
  }, 120000);

  beforeEach(() => {
    executor = new ExecutorCicloUploadOcr();

    extrairMock.mockReset();
    extrairMock.mockResolvedValue(previa);
  });

  /**
   * Remove somente os documentos vinculados
   * a empresa ficticia desta suite.
   */
  afterEach(async () => {
    if (!bancoConfirmado || !empresaId) {
      return;
    }

    await confirmarBanco();

    await prisma.arquivoNotaCompra.deleteMany({
      where: { empresaId },
    });
  });

  /**
   * Remove a empresa ficticia e os arquivos
   * temporarios ao encerrar a homologacao.
   */
  afterAll(async () => {
    try {
      if (bancoConfirmado && empresaId) {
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

  it('deve retornar SEM_PENDENCIAS com fila vazia', async () => {
    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'SEM_PENDENCIAS',
      reservasEsgotadasEncerradas: 0,
    });

    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve reservar e publicar uma previa', async () => {
    const documento = await criarDocumento();

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'PROCESSADO',
      arquivoId: documento.id,
      resultado: 'PUBLICADO',
      reservasEsgotadasEncerradas: 0,
    });

    const registro = await consultar(documento.id);

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.tentativasProcessamento).toBe(1);
    expect(registro.processamentoToken).toBeNull();

    expect(registro.extracao).toEqual({
      ...previa,
      aptoParaConfirmacaoAutomatica: false,
    });
  });

  it('deve reagendar erro temporario do Python', async () => {
    const documento = await criarDocumento();

    extrairMock.mockRejectedValue(
      new Error('Falha sintetica do extrator'),
    );

    const resultado = await executar();

    expect(resultado.situacao).toBe('PROCESSADO');

    if (resultado.situacao !== 'PROCESSADO') {
      throw new Error('Ciclo inesperado.');
    }

    expect(resultado.resultado).toBe('REAGENDADO');

    const registro = await consultar(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.tentativasProcessamento).toBe(1);
    expect(registro.processamentoToken).toBeNull();

    expect(
      registro.processamentoDisponivelEm!.getTime(),
    ).toBeGreaterThan(Date.now());

    // Nao deve repetir a nota antes do reagendamento.
    expect((await executar()).situacao).toBe(
      'SEM_PENDENCIAS',
    );
  });

  it('deve encerrar documento nao reconhecido', async () => {
    const documento = await criarDocumento();

    extrairMock.mockResolvedValue(null);

    const resultado = await executar();

    expect(resultado.situacao).toBe('PROCESSADO');

    if (resultado.situacao !== 'PROCESSADO') {
      throw new Error('Ciclo inesperado.');
    }

    expect(resultado.resultado).toBe('FALHA');

    const registro = await consultar(documento.id);

    expect(registro.status).toBe('FALHA');

    expect(registro.extracao).toEqual(
      expect.objectContaining({
        falhaProcessamento: expect.objectContaining({
          codigo: 'DOCUMENTO_NAO_RECONHECIDO',
        }),
      }),
    );
  });

  it('deve recuperar terceira reserva expirada', async () => {
    const documento = await criarDocumento({
      tentativas: 3,
      token: randomUUID(),
      expiraEm: new Date(Date.now() - 60_000),
    });

    const resultado = await executar();

    expect(resultado).toEqual({
      situacao: 'SEM_PENDENCIAS',
      reservasEsgotadasEncerradas: 1,
    });

    const registro = await consultar(documento.id);

    expect(registro.status).toBe('FALHA');
    expect(registro.processamentoToken).toBeNull();

    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve processar duas notas em ciclos separados', async () => {
    const primeiro = await criarDocumento();
    const segundo = await criarDocumento();

    const cicloA = await executar();
    const cicloB = await executar();

    expect(cicloA.situacao).toBe('PROCESSADO');
    expect(cicloB.situacao).toBe('PROCESSADO');

    const registroA = await consultar(primeiro.id);
    const registroB = await consultar(segundo.id);

    expect(registroA.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registroB.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(extrairMock).toHaveBeenCalledTimes(2);
  });

  it('deve impedir ciclos simultaneos na mesma instancia', async () => {
    const documento = await criarDocumento();

    const resultados = await Promise.all([
      executar(),
      executar(),
    ]);

    const processados = resultados.filter(
      (resultado) =>
        resultado.situacao === 'PROCESSADO',
    );

    const ocupados = resultados.filter(
      (resultado) =>
        resultado.situacao === 'OCUPADO',
    );

    expect(processados).toHaveLength(1);
    expect(ocupados).toHaveLength(1);

    const registro = await consultar(documento.id);

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.tentativasProcessamento).toBe(1);
  });
});
