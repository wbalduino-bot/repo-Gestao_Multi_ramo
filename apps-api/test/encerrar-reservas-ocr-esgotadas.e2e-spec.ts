import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';

import {
  encerrarReservasOcrEsgotadas,
} from '../src/recebimentos-compra/encerrar-reservas-ocr-esgotadas.js';

import {
  publicarPreviaUploadNotaCompra,
} from '../src/recebimentos-compra/publicar-previa-upload-nota-compra.js';

/**
 * Impede qualquer escrita fora do PostgreSQL E2E.
 *
 * A verificação ocorre antes de carregar AppModule.
 * Parâmetros de redirecionamento são rejeitados.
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
      .some((chave) => proibidos.has(chave.toLowerCase()));

    const esquema = url.searchParams.get('schema');

    if (
      process.env.NODE_ENV !== 'test' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5435' ||
      decodeURIComponent(url.pathname.slice(1)) !== 'gestao_test' ||
      redirecionamento ||
      (esquema !== null && esquema !== 'public')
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
 * Homologa a recuperação de reservas abandonadas.
 *
 * Utiliza somente documentos sintéticos no
 * PostgreSQL de testes.
 *
 * Não executa OCR, não modifica estoque e
 * não acessa documentos ou serviços da AWS.
 */
describe('Recuperacao de reservas OCR esgotadas - E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let empresaId: string | undefined;

  let bancoConfirmado = false;

  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Confirma o banco conectado antes de gravar
   * ou excluir qualquer dado.
   */
  async function confirmarBanco(): Promise<void> {
    validarDestinoE2E();

    if (!prisma) {
      throw new Error('Prisma indisponivel.');
    }

    const resultado = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (resultado[0]?.nome !== 'gestao_test') {
      throw new Error(
        'Operacao bloqueada: banco conectado incorreto.',
      );
    }
  }

  /**
   * A rotina de produção atua sobre a fila inteira.
   *
   * Para esta homologação, impedimos sua execução
   * caso existam documentos elegíveis pertencentes
   * a outras empresas no banco de testes.
   *
   * Isso evita modificar registros preexistentes
   * durante os cenários sintéticos.
   */
  async function verificarIsolamento(agora: Date): Promise<void> {
    await confirmarBanco();

    const quantidade = await prisma!.arquivoNotaCompra.count({
      where: {
        empresaId: {
          not: empresaId!,
        },
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',
        tentativasProcessamento: {
          gte: 3,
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
    });

    if (quantidade !== 0) {
      throw new Error(
        'E2E BLOQUEADO: existem reservas elegiveis ' +
        'de outras empresas no banco de testes.',
      );
    }
  }

  /**
   * Executa a recuperação real somente após
   * conferir o isolamento dos registros.
   */
  async function recuperar(agora: Date): Promise<number> {
    await verificarIsolamento(agora);

    return encerrarReservasOcrEsgotadas(
      prisma!,
      agora,
    );
  }

  /**
   * Cria um registro de nota fictício.
   *
   * Nenhum documento fiscal ou arquivo físico
   * é utilizado nesta homologação.
   */
  async function criarDocumento(
    opcoes: {
      tentativas?: number;
      expiraEm?: Date;
      origemArquivo?: 'UPLOAD_WEB' | 'MONITOR_LOCAL';
      status?: 'PENDENTE' | 'AGUARDANDO_CONFERENCIA';
      previaExistente?: boolean;
    } = {},
  ) {
    const identificador = randomUUID();
    const token = randomUUID();

    const legado =
      opcoes.origemArquivo === 'MONITOR_LOCAL';

    const registro = await prisma!.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal:
          `nota-ficticia-${identificador}.pdf`,

        sha256: createHash('sha256')
          .update(identificador)
          .digest('hex'),

        tamanhoBytes: 100,

        origemArquivo: legado
          ? 'MONITOR_LOCAL'
          : 'UPLOAD_WEB',

        armazenamento: legado
          ? null
          : 'LOCAL_PRIVADO',

        repositorioArmazenamento: legado
          ? null
          : 'e2e-recuperacao-ocr',

        chaveArmazenamento: legado
          ? null
          : `${identificador}.pdf`,

        status: opcoes.status ?? 'PENDENTE',

        tentativasProcessamento:
          opcoes.tentativas ?? 3,

        processamentoDisponivelEm:
          new Date(Date.now() - 60_000),

        processamentoToken: token,

        processamentoExpiraEm:
          opcoes.expiraEm ??
          new Date(Date.now() - 60_000),

        ...(opcoes.previaExistente
          ? {
              extracao: {
                versaoTeste: 'PREVIA_PRESERVADA',
              },
            }
          : {}),
      },
    });

    return {
      id: registro.id,
      token,
    };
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

    const empresa = await prisma.empresa.create({
      data: {
        nome:
          `Empresa Ficticia Recuperacao OCR ${sufixo}`,
        cnpj: `E2E-RECUP-OCR-${sufixo}`,
      },
    });

    empresaId = empresa.id;
  }, 120000);

  /**
   * Limpa os documentos entre cenários.
   *
   * A exclusão é restrita à empresa fictícia
   * criada exclusivamente pela suíte.
   */
  afterEach(async () => {
    if (!prisma || !bancoConfirmado || !empresaId) {
      return;
    }

    await confirmarBanco();

    await prisma.arquivoNotaCompra.deleteMany({
      where: {
        empresaId,
      },
    });
  });

  /**
   * Limpeza defensiva da empresa de testes.
   * Não executa exclusões sem identificador.
   */
  afterAll(async () => {
    try {
      if (prisma && bancoConfirmado && empresaId) {
        await confirmarBanco();

        await prisma.$transaction(async (tx) => {
          await tx.arquivoNotaCompra.deleteMany({
            where: {
              empresaId,
            },
          });

          await tx.empresa.deleteMany({
            where: {
              id: empresaId,
            },
          });
        });
      }
    } finally {
      await app?.close();
    }
  }, 60000);

  it('deve encerrar terceira reserva expirada', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    const quantidade = await recuperar(agora);

    expect(quantidade).toBe(1);

    const registro = await consultarDocumento(
      documento.id,
    );

    expect(registro.status).toBe('FALHA');
    expect(registro.tentativasProcessamento).toBe(3);
    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
    expect(registro.processamentoDisponivelEm).toBeNull();

    expect(registro.extracao).toEqual({
      falhaProcessamento: {
        codigo:
          'RESERVA_EXPIRADA_TENTATIVAS_ESGOTADAS',
        tentativas: 3,
        registradoEm: agora.toISOString(),
      },
    });
  });

  it('deve preservar primeira e segunda tentativas', async () => {
    const primeira = await criarDocumento({
      tentativas: 1,
    });

    const segunda = await criarDocumento({
      tentativas: 2,
    });

    const quantidade = await recuperar(new Date());

    expect(quantidade).toBe(0);

    for (const documento of [primeira, segunda]) {
      const registro = await consultarDocumento(
        documento.id,
      );

      expect(registro.status).toBe('PENDENTE');
      expect(registro.processamentoToken).toBe(
        documento.token,
      );
    }
  });

  it('deve preservar terceira reserva ainda valida', async () => {
    const documento = await criarDocumento({
      expiraEm: new Date(
        Date.now() + 5 * 60_000,
      ),
    });

    expect(await recuperar(new Date())).toBe(0);

    const registro = await consultarDocumento(
      documento.id,
    );

    expect(registro.status).toBe('PENDENTE');
    expect(registro.processamentoToken).toBe(
      documento.token,
    );
  });

  it('deve preservar previa fiscal existente', async () => {
    const documento = await criarDocumento({
      previaExistente: true,
    });

    expect(await recuperar(new Date())).toBe(0);

    const registro = await consultarDocumento(
      documento.id,
    );

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toEqual({
      versaoTeste: 'PREVIA_PRESERVADA',
    });
  });

  it('deve preservar conferencia e monitor legado', async () => {
    const conferencia = await criarDocumento({
      status: 'AGUARDANDO_CONFERENCIA',
    });

    const legado = await criarDocumento({
      origemArquivo: 'MONITOR_LOCAL',
    });

    expect(await recuperar(new Date())).toBe(0);

    const registroConferencia =
      await consultarDocumento(conferencia.id);

    const registroLegado =
      await consultarDocumento(legado.id);

    expect(registroConferencia.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registroLegado.status).toBe('PENDENTE');
    expect(registroLegado.origemArquivo).toBe(
      'MONITOR_LOCAL',
    );
  });

  it('deve impedir encerramento duplicado em execucoes simultaneas', async () => {
    const primeiro = await criarDocumento();
    const segundo = await criarDocumento();

    const agora = new Date();

    await verificarIsolamento(agora);

    /**
     * Duas rotinas reais disputam os mesmos
     * documentos no PostgreSQL.
     *
     * A primeira atualização válida encerra
     * os registros e a outra não os altera.
     */
    const resultados = await Promise.all([
      encerrarReservasOcrEsgotadas(prisma!, agora),
      encerrarReservasOcrEsgotadas(prisma!, agora),
    ]);

    expect(
      resultados.reduce(
        (total, quantidade) => total + quantidade,
        0,
      ),
    ).toBe(2);

    const registroA = await consultarDocumento(
      primeiro.id,
    );

    const registroB = await consultarDocumento(
      segundo.id,
    );

    expect(registroA.status).toBe('FALHA');
    expect(registroB.status).toBe('FALHA');
    expect(registroA.processamentoToken).toBeNull();
    expect(registroB.processamentoToken).toBeNull();

    // Uma nova execução não deve alterar os encerrados.
    expect(await recuperar(agora)).toBe(0);
  });

  it('deve preservar previa publicada antes da recuperacao', async () => {
    const agora = new Date();

    const documento = await criarDocumento({
      expiraEm: new Date(
        agora.getTime() + 4 * 60_000,
      ),
    });

    const previa = {
      fornecedorNome: 'Fornecedor ficticio',
      numeroNota: '123',
      totalItens: 1,
      itens: [
        {
          descricaoNota: 'Produto ficticio',
          quantidadeNota: '2',
          valorUnitarioNota: '10.00',
          valorTotalItemNota: '20.00',
        },
      ],
    };

    /**
     * O processador publica o resultado enquanto
     * sua reserva ainda é válida.
     */
    await publicarPreviaUploadNotaCompra(
      prisma!,
      {
        arquivoId: documento.id,
        empresaId: empresaId!,
        token: documento.token,
        previa,
      },
      agora,
    );

    /**
     * Mesmo após ultrapassar o prazo original,
     * a recuperação não pode modificar uma nota
     * que já está aguardando conferência.
     */
    const depois = new Date(
      agora.getTime() + 5 * 60_000,
    );

    expect(await recuperar(depois)).toBe(0);

    const registro = await consultarDocumento(
      documento.id,
    );

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.extracao).toEqual({
      ...previa,
      aptoParaConfirmacaoAutomatica: false,
    });
  });
});
