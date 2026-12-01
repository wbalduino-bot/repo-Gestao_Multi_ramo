import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';

import {
  DURACAO_RESERVA_UPLOAD_OCR_MS,
  MAX_TENTATIVAS_UPLOAD_OCR,
  reservarProximoUploadNotaCompra,
} from '../src/recebimentos-compra/reservar-upload-nota-compra.js';

/**
 * Protege o ambiente de homologação.
 *
 * Este teste executa operações de escrita e exclusão.
 * Portanto, somente pode utilizar o PostgreSQL E2E
 * local, na porta 5435 e no banco gestao_test.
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
      'E2E BLOQUEADO: exige NODE_ENV=test ' +
      'e 127.0.0.1:5435/gestao_test.',
    );
  }
}

validarDestinoE2E();

/**
 * Homologa a reserva atômica com operações reais
 * do Prisma e do PostgreSQL.
 *
 * Não executa extração OCR, não lê documentos,
 * não altera estoque e não utiliza AWS.
 */
describe('Reserva concorrente de upload OCR - E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let bancoConfirmado = false;
  let empresaId: string | undefined;

  let documentosDoTeste: string[] = [];

  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Confirma também o nome do banco conectado,
   * não apenas a variável de ambiente.
   */
  async function confirmarBanco(): Promise<void> {
    validarDestinoE2E();

    if (!prisma) {
      throw new Error('Prisma indisponível.');
    }

    const resultado = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (resultado[0]?.nome !== 'gestao_test') {
      throw new Error(
        'Operação bloqueada: banco conectado incorreto.',
      );
    }
  }

  /**
   * Cria somente metadados sintéticos da fila.
   *
   * Não cria arquivos físicos: a função de reserva
   * consulta apenas o registro do banco.
   */
  async function criarDocumento(
    opcoes: {
      origemArquivo?: 'UPLOAD_WEB' | 'MONITOR_LOCAL' | null;
      status?: 'PENDENTE' | 'AGUARDANDO_CONFERENCIA';
      processamentoDisponivelEm?: Date | null;
      processamentoToken?: string | null;
      processamentoExpiraEm?: Date | null;
      tentativasProcessamento?: number;
    } = {},
  ) {
    const identificador = randomUUID();

    const sha256 = createHash('sha256')
      .update(identificador)
      .digest('hex');

    const registro = await prisma!.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal: `nota-ficticia-${identificador}.pdf`,
        sha256,
        tamanhoBytes: 100,

        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        repositorioArmazenamento: 'e2e-fila-ocr',
        chaveArmazenamento: `${identificador}.pdf`,

        status: 'PENDENTE',

        processamentoDisponivelEm: new Date(
          Date.now() - 60_000,
        ),

        tentativasProcessamento: 0,
        processamentoToken: null,
        processamentoExpiraEm: null,

        ...opcoes,
      },
    });

    documentosDoTeste.push(registro.id);

    return registro;
  }

  /**
   * Inicia a aplicação existente para reutilizar
   * a configuração real do Prisma.
   */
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
     * A empresa pertence exclusivamente a esta
     * execução e não representa cliente real.
     */
    const empresa = await prisma.empresa.create({
      data: {
        nome: `Empresa Ficticia Fila OCR ${sufixo}`,
        cnpj: `E2E-FILA-${sufixo}`,
      },
    });

    empresaId = empresa.id;
  }, 120000);

  beforeEach(() => {
    documentosDoTeste = [];
  });

  /**
   * Remove apenas registros criados pelo teste atual.
   * Assim, uma nota elegível não interfere nos
   * cenários executados posteriormente.
   */
  afterEach(async () => {
    if (
      !prisma ||
      !bancoConfirmado ||
      !empresaId ||
      documentosDoTeste.length === 0
    ) {
      return;
    }

    await confirmarBanco();

    await prisma.arquivoNotaCompra.deleteMany({
      where: {
        empresaId,
        id: {
          in: documentosDoTeste,
        },
      },
    });
  });

  /**
   * Limpeza defensiva restrita à empresa fictícia.
   * Também cobre eventuais falhas durante os testes.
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

  it('deve conceder somente uma reserva em disputa simultanea', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    /**
     * Ambas as operações disputam a mesma nota.
     * A decisão ocorre no PostgreSQL, por meio
     * do updateMany condicional.
     */
    const resultados = await Promise.all([
      reservarProximoUploadNotaCompra(prisma!, agora),
      reservarProximoUploadNotaCompra(prisma!, agora),
    ]);

    const vencedores = resultados.filter(
      (resultado) => resultado !== null,
    );

    expect(vencedores).toHaveLength(1);
    expect(vencedores[0]?.arquivoId).toBe(documento.id);
    expect(vencedores[0]?.empresaId).toBe(empresaId);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: {
          id: documento.id,
        },
      });

    // Somente a reserva concedida incrementa tentativas.
    expect(registro.tentativasProcessamento).toBe(1);
    expect(registro.processamentoToken).toBe(
      vencedores[0]?.token,
    );

    expect(registro.processamentoExpiraEm).toEqual(
      vencedores[0]?.expiraEm,
    );

    expect(registro.status).toBe('PENDENTE');
  });

  it('deve impedir nova reserva enquanto a anterior estiver valida', async () => {
    const documento = await criarDocumento();
    const agora = new Date();

    const primeira = await reservarProximoUploadNotaCompra(
      prisma!,
      agora,
    );

    const segunda = await reservarProximoUploadNotaCompra(
      prisma!,
      agora,
    );

    expect(primeira?.arquivoId).toBe(documento.id);
    expect(segunda).toBeNull();

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: {
          id: documento.id,
        },
      });

    expect(registro.tentativasProcessamento).toBe(1);
    expect(registro.processamentoToken).toBe(
      primeira?.token,
    );
  });

  it('deve recuperar reserva expirada', async () => {
    const agora = new Date();
    const tokenAnterior = randomUUID();

    const documento = await criarDocumento({
      processamentoToken: tokenAnterior,
      processamentoExpiraEm: new Date(
        agora.getTime() - 60_000,
      ),
      tentativasProcessamento: 1,
    });

    const novaReserva = await reservarProximoUploadNotaCompra(
      prisma!,
      agora,
    );

    expect(novaReserva?.arquivoId).toBe(documento.id);

    expect(novaReserva?.token).not.toBe(
      tokenAnterior,
    );

    expect(novaReserva?.expiraEm).toEqual(
      new Date(
        agora.getTime() +
        DURACAO_RESERVA_UPLOAD_OCR_MS,
      ),
    );

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: {
          id: documento.id,
        },
      });

    expect(registro.tentativasProcessamento).toBe(2);
    expect(registro.processamentoToken).toBe(
      novaReserva?.token,
    );
  });

  it('deve impedir quarta tentativa apos atingir o limite', async () => {
    const agora = new Date();

    const documento = await criarDocumento({
      tentativasProcessamento:
        MAX_TENTATIVAS_UPLOAD_OCR - 1,

      processamentoToken: randomUUID(),

      processamentoExpiraEm: new Date(
        agora.getTime() - 60_000,
      ),
    });

    // A terceira tentativa ainda pode ser concedida.
    const terceira = await reservarProximoUploadNotaCompra(
      prisma!,
      agora,
    );

    expect(terceira?.arquivoId).toBe(documento.id);

    /**
     * Simula o momento posterior à expiração
     * da terceira tentativa, sem aguardar
     * quatro minutos reais.
     */
    const depoisDaExpiracao = new Date(
      agora.getTime() +
      DURACAO_RESERVA_UPLOAD_OCR_MS +
      60_000,
    );

    const quarta = await reservarProximoUploadNotaCompra(
      prisma!,
      depoisDaExpiracao,
    );

    expect(quarta).toBeNull();

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: {
          id: documento.id,
        },
      });

    expect(registro.tentativasProcessamento).toBe(
      MAX_TENTATIVAS_UPLOAD_OCR,
    );
  });

  it('deve ignorar documentos legados, nao agendados e conferiveis', async () => {
    const agora = new Date();

    await criarDocumento({
      origemArquivo: 'MONITOR_LOCAL',
    });

    await criarDocumento({
      processamentoDisponivelEm: null,
    });

    await criarDocumento({
      processamentoDisponivelEm: new Date(
        agora.getTime() + 60_000,
      ),
    });

    await criarDocumento({
      status: 'AGUARDANDO_CONFERENCIA',
    });

    const resultado = await reservarProximoUploadNotaCompra(
      prisma!,
      agora,
    );

    expect(resultado).toBeNull();
  });

  it('deve permitir reservar documentos diferentes em paralelo', async () => {
    const primeiro = await criarDocumento();
    const segundo = await criarDocumento();

    const agora = new Date();

    const resultados = await Promise.all([
      reservarProximoUploadNotaCompra(prisma!, agora),
      reservarProximoUploadNotaCompra(prisma!, agora),
    ]);

    expect(resultados.every(
      (resultado) => resultado !== null,
    )).toBe(true);

    const idsReservados = resultados.map(
      (resultado) => resultado?.arquivoId,
    );

    expect(new Set(idsReservados).size).toBe(2);

    expect(idsReservados).toContain(primeiro.id);
    expect(idsReservados).toContain(segundo.id);

    const registros = await prisma!.arquivoNotaCompra.findMany({
      where: {
        id: {
          in: [primeiro.id, segundo.id],
        },
        empresaId,
      },
    });

    expect(registros).toHaveLength(2);

    for (const registro of registros) {
      expect(registro.tentativasProcessamento).toBe(1);
      expect(registro.processamentoToken).toBeTruthy();
      expect(registro.processamentoExpiraEm).not.toBeNull();
    }
  });
});
