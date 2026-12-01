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
  publicarPreviaUploadNotaCompra,
} from '../src/recebimentos-compra/publicar-previa-upload-nota-compra.js';

/**
 * Bloqueia qualquer gravação fora do banco E2E.
 *
 * A validação ocorre antes de importar AppModule.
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

validarDestinoE2E();

/**
 * Testa a publicação com operações reais do Prisma.
 *
 * Somente cria e altera registros fictícios da
 * empresa exclusiva desta execução.
 *
 * Não executa OCR, não confirma recebimento
 * e não movimenta produtos ou estoque.
 */
describe('Publicacao segura da previa OCR - E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let empresaId: string | undefined;

  let bancoConfirmado = false;

  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Confirma que a conexão estabelecida realmente
   * utiliza o banco gestao_test.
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
   * Prévia inteiramente fictícia para homologar
   * somente a persistência do resultado.
   */
  function criarPrevia(versao = 'A') {
    return {
      fornecedorNome: 'Fornecedor Ficticio E2E',
      numeroNota: '123456',
      totalItens: 1,
      versaoTeste: versao,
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
  }

  /**
   * Cria somente o registro da fila.
   *
   * Não existe arquivo físico nem documento
   * fiscal real associado a este registro.
   */
  async function criarDocumento(
    opcoes: {
      token?: string;
      expiraEm?: Date;
      origemArquivo?: 'UPLOAD_WEB' | 'MONITOR_LOCAL';
    } = {},
  ) {
    const identificador = randomUUID();

    const token = opcoes.token ?? randomUUID();

    const expiraEm = opcoes.expiraEm ??
      new Date(Date.now() + 4 * 60_000);

    const sha256 = createHash('sha256')
      .update(identificador)
      .digest('hex');

    const registro = await prisma!.arquivoNotaCompra.create({
      data: {
        empresaId: empresaId!,
        nomeOriginal: `nota-ficticia-${identificador}.pdf`,
        sha256,
        tamanhoBytes: 100,

        origemArquivo: opcoes.origemArquivo ?? 'UPLOAD_WEB',

        armazenamento: 'LOCAL_PRIVADO',
        repositorioArmazenamento: 'e2e-publicacao-ocr',
        chaveArmazenamento: `${identificador}.pdf`,

        status: 'PENDENTE',
        tentativasProcessamento: 1,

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
      expiraEm,
    };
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
        nome: `Empresa Ficticia Publicacao OCR ${sufixo}`,
        cnpj: `E2E-PUBOCR-${sufixo}`,
      },
    });

    empresaId = empresa.id;
  }, 120000);

  /**
   * Limpeza restrita à empresa fictícia criada
   * exclusivamente por esta suíte.
   *
   * Não realiza exclusões globais.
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

  it('deve publicar previa com reserva valida', async () => {
    const documento = await criarDocumento();

    await publicarPreviaUploadNotaCompra(
      prisma!,
      {
        arquivoId: documento.id,
        empresaId: empresaId!,
        token: documento.token,
        previa: criarPrevia(),
      },
    );

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.extracao).toEqual({
      ...criarPrevia(),
      aptoParaConfirmacaoAutomatica: false,
    });

    expect(registro.processamentoToken).toBeNull();
    expect(registro.processamentoExpiraEm).toBeNull();
    expect(registro.processamentoDisponivelEm).toBeNull();
    expect(registro.tentativasProcessamento).toBe(1);
  });

  it('deve rejeitar token antigo sem alterar registro', async () => {
    const documento = await criarDocumento();

    const tokenAntigo = randomUUID();

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: tokenAntigo,
          previa: criarPrevia(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();
    expect(registro.processamentoToken).toBe(
      documento.token,
    );
  });

  it('deve rejeitar reserva expirada', async () => {
    const documento = await criarDocumento({
      expiraEm: new Date(Date.now() - 60_000),
    });

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: documento.token,
          previa: criarPrevia(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();
  });

  it('deve preservar nota que ja esta em conferencia', async () => {
    const documento = await criarDocumento();

    const previaExistente = {
      versao: 'PREVIA_PRESERVADA',
    };

    await prisma!.arquivoNotaCompra.update({
      where: { id: documento.id },
      data: {
        status: 'AGUARDANDO_CONFERENCIA',
        extracao: previaExistente,
      },
    });

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: documento.token,
          previa: criarPrevia(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.extracao).toEqual(previaExistente);
    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );
  });

  it('deve rejeitar empresa diferente', async () => {
    const documento = await criarDocumento();

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: randomUUID(),
          token: documento.token,
          previa: criarPrevia(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.empresaId).toBe(empresaId);
    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();
  });

  it('deve permitir somente uma publicacao simultanea', async () => {
    const documento = await criarDocumento();

    /**
     * Duas tentativas publicam resultados diferentes
     * usando a mesma reserva.
     *
     * O PostgreSQL deve aceitar apenas uma atualização
     * porque a vencedora limpa o token e muda o status.
     */
    const resultados = await Promise.allSettled([
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: documento.token,
          previa: criarPrevia('A'),
        },
      ),

      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: documento.token,
          previa: criarPrevia('B'),
        },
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

    const erro = rejeitadas[0];

    if (erro?.status !== 'rejected') {
      throw new Error('Resultado concorrente inesperado.');
    }

    expect(erro.reason).toBeInstanceOf(
      ConflictException,
    );

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.status).toBe(
      'AGUARDANDO_CONFERENCIA',
    );

    expect(registro.processamentoToken).toBeNull();

    const versaoVencedora =
      resultados[0].status === 'fulfilled'
        ? 'A'
        : 'B';

    expect(registro.extracao).toEqual({
      ...criarPrevia(versaoVencedora),
      aptoParaConfirmacaoAutomatica: false,
    });
  });

  it('deve preservar documentos do monitor legado', async () => {
    const documento = await criarDocumento({
      origemArquivo: 'MONITOR_LOCAL',
    });

    await expect(
      publicarPreviaUploadNotaCompra(
        prisma!,
        {
          arquivoId: documento.id,
          empresaId: empresaId!,
          token: documento.token,
          previa: criarPrevia(),
        },
      ),
    ).rejects.toThrow(ConflictException);

    const registro = await prisma!.arquivoNotaCompra
      .findUniqueOrThrow({
        where: { id: documento.id },
      });

    expect(registro.status).toBe('PENDENTE');
    expect(registro.extracao).toBeNull();
    expect(registro.origemArquivo).toBe('MONITOR_LOCAL');
  });
});
