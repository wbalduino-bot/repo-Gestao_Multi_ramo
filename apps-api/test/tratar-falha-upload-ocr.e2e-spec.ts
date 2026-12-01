import { ConflictException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';

import {
  MAX_TENTATIVAS_UPLOAD_OCR,
} from '../src/recebimentos-compra/reservar-upload-nota-compra.js';

import {
  tratarFalhaUploadNotaCompra,
} from '../src/recebimentos-compra/tratar-falha-upload-nota-compra.js';

/**
 * Impede operações fora do PostgreSQL E2E local.
 *
 * Não permite redirecionamento de host, banco,
 * porta ou esquema por parâmetros de conexão.
 */
function validarDestinoE2E(): void {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');

    const parametrosProibidos = new Set([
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
        parametrosProibidos.has(chave.toLowerCase()),
      );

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

// Bloqueia o teste antes de carregar a aplicação.
validarDestinoE2E();

/**
 * Homologa o tratamento de falhas com PostgreSQL real.
 *
 * Cria apenas registros sintéticos pertencentes
 * à empresa fictícia desta execução.
 *
 * Não executa Python, não realiza OCR,
 * não confirma recebimentos e não altera estoque.
 */
describe('Tratamento de falhas OCR - PostgreSQL E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let empresaId: string | undefined;

  let bancoConfirmado = false;

  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Confirma o nome do banco efetivamente conectado
   * antes da criação e exclusão de registros.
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
        'Operacao bloqueada: banco incorreto.',
      );
    }
  }

  /**
   * Cria um registro fictício já reservado
   * para simular a execução da fila OCR.
   *
   * Nenhum arquivo físico é criado.
   */
  async function criarDocumento(
    opcoes: {
      tentativas?: number;
      token?: string;
      expiraEm?: Date;
      status?: 'PENDENTE' | 'AGUARDANDO_CONFERENCIA';
      origemArquivo?: 'UPLOAD_WEB' | 'MONITOR_LOCAL';
    } = {},
  ) {
    const identificador = randomUUID();

    const token = opcoes.token ?? randomUUID();

    const expiraEm = opcoes.expiraEm ??
      new Date(Date.now() + 10 * 60_000);

    const origemArquivo =
      opcoes.origemArquivo ?? 'UPLOAD_WEB';

    const legado = origemArquivo === 'MONITOR_LOCAL';

    const registro = await prisma!.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal: `nota-ficticia-${identificador}.pdf`,

        sha256: createHash('sha256')
          .update(identificador)
          .digest('hex'),

        tamanhoBytes: 100,

        origemArquivo,

        armazenamento: legado
          ? null
          : 'LOCAL_PRIVADO',

        repositorioArmazenamento: legado
          ? null
          : 'e2e-falhas-ocr',

        chaveArmazenamento: legado
          ? null
          : `${identificador}.pdf`,

        status: opcoes.status ?? 'PENDENTE',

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
      id: registro.id,
      token,
    };
  }

  /**
   * Consulta a nota somente dentro da empresa
   * fictícia, para verificar os resultados.
   */
  async function consultarDocumento(id: string) {
    return prisma!.arquivoNotaCompra.findFirstOrThrow({
      where: {
        id,
        empresaId: empresaId!,
      },
    });
  }

  /**
   * Comunica uma falha utilizando os identificadores
   * internos da reserva informada.
   */
  async function comunicarFalha(
    arquivoId: string,
    token: string,
    agora: Date,
    opcoes: {
      empresa?: string;
      motivo?: 'DOCUMENTO_NAO_RECONHECIDO' | 'ERRO_EXTRATOR';
    } = {},
  ) {
    return tratarFalhaUploadNotaCompra(
      prisma!,
      {
        arquivoId,
        empresaId: opcoes.empresa ?? empresaId!,
        token,
        motivo: opcoes.motivo ?? 'ERRO_EXTRATOR',
      },
      agora,
    );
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

    /**
     * A empresa criada pertence exclusivamente
     * a esta execução do E2E.
     */
    const empresa = await prisma.empresa.create({
      data: {
        nome: `Empresa Ficticia Falhas OCR ${sufixo}`,
        cnpj: `E2E-FALHAS-OCR-${sufixo}`,
      },
    });

    empresaId = empresa.id;
  }, 120000);

  /**
   * Exclui somente os registros vinculados
   * à empresa criada por esta suíte.
   *
   * Não existem exclusões globais.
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

  it('deve reagendar primeira falha em um minuto', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    const resultado = await comunicarFalha(
      documento.id,
      documento.token,
      agora,
    );

    expect(resultado).toBe('REAGENDADO');

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.tentativasProcessamento).toBe(1);

    expect(registro.processamentoDisponivelEm).toEqual(
      new Date(agora.getTime() + 60_000),
    );

    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
    expect(registro.extracao).toBeNull();
  });

  it('deve reagendar segunda falha em cinco minutos', async () => {
    const documento = await criarDocumento({
      tentativas: 2,
    });

    const agora = new Date();

    const resultado = await comunicarFalha(
      documento.id,
      documento.token,
      agora,
    );

    expect(resultado).toBe('REAGENDADO');

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.tentativasProcessamento).toBe(2);

    expect(registro.processamentoDisponivelEm).toEqual(
      new Date(agora.getTime() + 5 * 60_000),
    );
  });

  it('deve encerrar terceira falha do extrator', async () => {
    const documento = await criarDocumento({
      tentativas: MAX_TENTATIVAS_UPLOAD_OCR,
    });

    const agora = new Date();

    const resultado = await comunicarFalha(
      documento.id,
      documento.token,
      agora,
    );

    expect(resultado).toBe('FALHA');

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('FALHA');
    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
    expect(registro.processamentoDisponivelEm).toBeNull();

    expect(registro.extracao).toEqual({
      falhaProcessamento: {
        codigo: 'ERRO_EXTRATOR',
        tentativas: MAX_TENTATIVAS_UPLOAD_OCR,
        registradoEm: agora.toISOString(),
      },
    });
  });

  it('deve encerrar documento nao reconhecido imediatamente', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    const resultado = await comunicarFalha(
      documento.id,
      documento.token,
      agora,
      {
        motivo: 'DOCUMENTO_NAO_RECONHECIDO',
      },
    );

    expect(resultado).toBe('FALHA');

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('FALHA');

    expect(registro.extracao).toEqual({
      falhaProcessamento: {
        codigo: 'DOCUMENTO_NAO_RECONHECIDO',
        tentativas: 1,
        registradoEm: agora.toISOString(),
      },
    });
  });

  it('deve rejeitar token substituido', async () => {
    const documento = await criarDocumento();

    await expect(
      comunicarFalha(
        documento.id,
        randomUUID(),
        new Date(),
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.processamentoToken).toBe(
      documento.token,
    );
    expect(registro.extracao).toBeNull();
  });

  it('deve rejeitar reserva expirada', async () => {
    const documento = await criarDocumento({
      expiraEm: new Date(Date.now() - 60_000),
    });

    await expect(
      comunicarFalha(
        documento.id,
        documento.token,
        new Date(),
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');

    // A recuperação da reserva expirada terá
    // uma rotina própria na próxima fase.
    expect(registro.processamentoToken).toBe(
      documento.token,
    );
  });

  it('deve rejeitar identificador de outra empresa', async () => {
    const documento = await criarDocumento();

    await expect(
      comunicarFalha(
        documento.id,
        documento.token,
        new Date(),
        {
          empresa: randomUUID(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();
  });

  it('deve preservar nota em conferencia e monitor legado', async () => {
    const conferencia = await criarDocumento({
      status: 'AGUARDANDO_CONFERENCIA',
    });

    const legado = await criarDocumento({
      origemArquivo: 'MONITOR_LOCAL',
    });

    await expect(
      comunicarFalha(
        conferencia.id,
        conferencia.token,
        new Date(),
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      comunicarFalha(
        legado.id,
        legado.token,
        new Date(),
      ),
    ).rejects.toThrow(ConflictException);

    const registroConferencia =
      await consultarDocumento(conferencia.id);

    const registroLegado =
      await consultarDocumento(legado.id);

    expect(registroConferencia.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registroLegado.status).toBe('PENDENTE');

    expect(registroConferencia.extracao).toBeNull();
    expect(registroLegado.extracao).toBeNull();
  });

  it('deve aceitar somente uma comunicacao de falha simultanea', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    /**
     * Duas operações tentam concluir a mesma reserva.
     *
     * A atualização vencedora limpa o token,
     * impedindo uma segunda atualização.
     */
    const resultados = await Promise.allSettled([
      comunicarFalha(
        documento.id,
        documento.token,
        agora,
      ),
      comunicarFalha(
        documento.id,
        documento.token,
        agora,
      ),
    ]);

    const aprovadas = resultados.filter(
      (resultado) => resultado.status === 'fulfilled',
    );

    const rejeitadas = resultados.filter(
      (resultado) => resultado.status === 'rejected',
    );

    expect(aprovadas).toHaveLength(1);
    expect(rejeitadas).toHaveLength(1);

    expect(
      (aprovadas[0] as PromiseFulfilledResult<string>).value,
    ).toBe('REAGENDADO');

    const erro = rejeitadas[0];

    if (erro?.status !== 'rejected') {
      throw new Error(
        'Resultado concorrente inesperado.',
      );
    }

    expect(erro.reason).toBeInstanceOf(
      ConflictException,
    );

    const registro = await consultarDocumento(documento.id);

    expect(registro.status).toBe('PENDENTE');
    expect(registro.processamentoToken).toBeNull();
    expect(registro.tentativasProcessamento).toBe(1);

    expect(registro.processamentoDisponivelEm).toEqual(
      new Date(agora.getTime() + 60_000),
    );
  });
});
