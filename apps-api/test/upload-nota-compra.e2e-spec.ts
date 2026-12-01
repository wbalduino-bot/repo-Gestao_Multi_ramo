import { BadRequestException, ConflictException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, ResultadoAuditoria } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as argon2 from 'argon2';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AuditoriaService } from '../src/auditoria/auditoria.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { ArmazenamentoLocalNotasCompra } from '../src/recebimentos-compra/armazenamento-notas-compra.service.js';
import { registrarUploadNotaCompraLocal } from '../src/recebimentos-compra/registrar-upload-nota-compra.js';
import { reservarProximoUploadNotaCompra } from '../src/recebimentos-compra/reservar-upload-nota-compra.js';
import { ExecutorCicloUploadOcr } from '../src/recebimentos-compra/executar-ciclo-upload-ocr.js';
import { extrairPreviaUploadNotaCompra } from '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js';

/**
 * Apenas o resultado do extrator Python é simulado.
 *
 * Upload, armazenamento, reserva, processamento
 * e publicação utilizam as implementações reais.
 */
vi.mock(
  '../src/recebimentos-compra/extrair-previa-upload-nota-compra.js',
  () => ({
    extrairPreviaUploadNotaCompra: vi.fn(),
  }),
);

/**
 * Impede qualquer gravação fora do PostgreSQL E2E local.
 *
 * Também bloqueia parâmetros capazes de redirecionar
 * a conexão para outro banco, host ou esquema.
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
      .some((chave) => parametrosProibidos.has(chave.toLowerCase()));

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

// Verifica o destino antes de importar ou inicializar AppModule.
validarDestinoE2E();

/**
 * Gera um PDF válido e sintético com uma página.
 *
 * Cada identificador resulta em um SHA-256 diferente.
 * Não contém informações fiscais nem empresariais.
 */
function gerarPdfSintetico(identificador: string): Buffer {
  let dados = `%PDF-1.4\n% E2E ${identificador}\n`;

  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>',
  ];

  const posicoes: number[] = [];

  for (const [indice, objeto] of objetos.entries()) {
    posicoes.push(Buffer.byteLength(dados));

    dados += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
  }

  const inicioXref = Buffer.byteLength(dados);

  dados += 'xref\n0 4\n0000000000 65535 f \n';

  for (const posicao of posicoes) {
    dados += `${String(posicao).padStart(10, '0')} 00000 n \n`;
  }

  dados +=
    'trailer\n<< /Size 4 /Root 1 0 R >>\n' +
    `startxref\n${inicioXref}\n%%EOF\n`;

  return Buffer.from(dados);
}

/**
 * Homologação real do registro de uploads.
 *
 * Utiliza apenas empresas e usuários criados pela suíte,
 * arquivos temporários e o banco gestao_test:5435.
 *
 * Não chama endpoints de confirmação de recebimento
 * e não modifica produtos ou estoque.
 */
describe('Upload de nota de compra - PostgreSQL E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let auditoria: AuditoriaService | undefined;
  let armazenamento: ArmazenamentoLocalNotasCompra | undefined;
  let raiz: string | undefined;

  let bancoConfirmado = false;

  const empresasCriadas: string[] = [];
  const usuariosCriados: string[] = [];

  let empresaA: string;
  let empresaB: string;
  let usuarioA: string;
  let usuarioB: string;

  const documentoPrincipal = gerarPdfSintetico(randomUUID());

  /**
   * Reutiliza o mesmo fluxo de registro que futuramente
   * será chamado pelo controller autenticado.
   */
  async function enviar(
    empresaId: string,
    usuarioId: string,
    conteudo: Buffer,
  ) {
    return registrarUploadNotaCompraLocal(
      empresaId,
      usuarioId,
      'nota-e2e.pdf',
      conteudo,
      armazenamento!,
      prisma!,
      auditoria!,
      'python',
    );
  }

  beforeAll(async () => {
    validarDestinoE2E();

    const { AppModule } = await import('../src/app.module.js');

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    auditoria = app.get(AuditoriaService);

    /**
     * Confirma o nome retornado pelo servidor conectado.
     * A validação da DATABASE_URL, isoladamente, não basta.
     */
    const banco = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (banco[0]?.nome !== 'gestao_test') {
      throw new Error(
        'BLOQUEADO: banco conectado diferente de gestao_test.',
      );
    }

    bancoConfirmado = true;

    // Confere os campos necessários antes de criar dados.
    const colunas = await prisma.$queryRaw<
      Array<{ total: number }>
    >`
      SELECT COUNT(*)::integer AS total
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'ArquivoNotaCompra'
        AND column_name IN (
          'origemArquivo',
          'armazenamento',
          'repositorioArmazenamento',
          'chaveArmazenamento',
          'enviadoPorId',
          'mimeType',
          'processamentoDisponivelEm'
        )
    `;

    if (colunas[0]?.total !== 7) {
      throw new Error(
        'E2E bloqueado: estrutura do upload incompleta.',
      );
    }

    raiz = await mkdtemp(
      join(tmpdir(), 'agc-upload-postgres-e2e-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    const sufixo = randomUUID().replaceAll('-', '');
    const hashSenha = await argon2.hash(
      'SenhaSinteticaE2E_' + randomUUID(),
    );

    /**
     * Os dois cadastros são exclusivamente fictícios.
     * Guardamos os IDs para limitar a limpeza a esta suíte.
     */
    for (const letra of ['A', 'B']) {
      const empresa = await prisma.empresa.create({
        data: {
          nome: `Empresa E2E Upload ${letra} ${sufixo}`,
          cnpj: `E2E-UPLOAD-${sufixo}-${letra}`,
        },
      });

      empresasCriadas.push(empresa.id);

      const usuario = await prisma.usuario.create({
        data: {
          empresaId: empresa.id,
          nome: `Usuario E2E Upload ${letra}`,
          email: `upload-${letra}-${sufixo}@exemplo.com`,
          hashSenha,
          perfil: 'ADMINISTRADOR',
          ativo: true,
        },
      });

      usuariosCriados.push(usuario.id);
    }

    [empresaA, empresaB] = empresasCriadas;
    [usuarioA, usuarioB] = usuariosCriados;
  }, 120000);

  afterAll(async () => {
    try {
      if (
        prisma &&
        bancoConfirmado &&
        empresasCriadas.length > 0
      ) {
        validarDestinoE2E();

        const banco = await prisma.$queryRaw<
          Array<{ nome: string }>
        >`SELECT current_database() AS nome`;

        if (banco[0]?.nome !== 'gestao_test') {
          throw new Error(
            'Limpeza bloqueada: banco diferente do E2E.',
          );
        }

        const filtroEmpresa = {
          empresaId: { in: empresasCriadas },
        };

        /**
         * Limpa somente registros pertencentes às empresas
         * criadas por esta execução, respeitando as FKs.
         *
         * Nunca executa exclusão global de tabelas.
         */
        await prisma.$transaction(async (tx) => {
          await tx.eventoAuditoria.deleteMany({
            where: filtroEmpresa,
          });

          await tx.arquivoNotaCompra.deleteMany({
            where: filtroEmpresa,
          });

          await tx.usuario.deleteMany({
            where: filtroEmpresa,
          });

          await tx.empresa.deleteMany({
            where: {
              id: { in: empresasCriadas },
            },
          });
        });
      }
    } finally {
      try {
        await app?.close();
      } finally {
        if (raiz) {
          // Remove somente a pasta temporária da suíte.
          await rm(raiz, {
            recursive: true,
            force: true,
          });
        }
      }
    }
  }, 60000);

  it('deve persistir nota pendente e auditoria real', async () => {
    const resultado = await enviar(
      empresaA,
      usuarioA,
      documentoPrincipal,
    );

    expect(resultado.status).toBe('PENDENTE');

    const registro = await prisma!.arquivoNotaCompra.findUnique({
      where: { id: resultado.id },
    });

    expect(registro).not.toBeNull();
    expect(registro?.empresaId).toBe(empresaA);
    expect(registro?.enviadoPorId).toBe(usuarioA);
    expect(registro?.origemArquivo).toBe('UPLOAD_WEB');
    expect(registro?.armazenamento).toBe('LOCAL_PRIVADO');
    expect(registro?.status).toBe('PENDENTE');
    expect(registro?.extracao).toBeNull();

    /**
     * A chamada de envio ja concluiu a transacao.
     * A nota deve estar disponivel para a fila,
     * mas ainda nao pode ter sido processada.
     */
    expect(
      registro?.processamentoDisponivelEm,
    ).toBeInstanceOf(Date);

    expect(
      registro?.processamentoDisponivelEm?.getTime(),
    ).toBeLessThanOrEqual(Date.now());

    expect(registro?.tentativasProcessamento).toBe(0);
    expect(registro?.processamentoToken).toBeNull();
    expect(registro?.processamentoExpiraEm).toBeNull();

    /**
     * Reproduz as condicoes da consulta de reserva,
     * limitando o resultado ao documento e empresa
     * ficticios desta suite.
     *
     * Esta verificacao nao concede uma reserva,
     * nao altera dados e nao executa OCR.
     */
    const elegivel = await prisma!.arquivoNotaCompra.findFirst({
      where: {
        id: resultado.id,
        empresaId: empresaA,
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',
        processamentoDisponivelEm: {
          lte: new Date(),
        },
        tentativasProcessamento: {
          lt: 3,
        },
        processamentoToken: null,
        processamentoExpiraEm: null,
      },
      select: {
        id: true,
      },
    });

    expect(elegivel?.id).toBe(resultado.id);

    const auditorias = await prisma!.eventoAuditoria.findMany({
      where: {
        empresaId: empresaA,
        entidade: 'ARQUIVO_NOTA_COMPRA',
        entidadeId: resultado.id,
        acao: 'ENVIAR_NOTA_COMPRA',
        resultado: ResultadoAuditoria.SUCESSO,
      },
    });

    expect(auditorias).toHaveLength(1);

    if (
      !registro?.repositorioArmazenamento ||
      !registro.chaveArmazenamento
    ) {
      throw new Error('Referência de armazenamento ausente.');
    }

    const recuperado = await armazenamento!.ler(empresaA, {
      armazenamento: 'LOCAL_PRIVADO',
      repositorioArmazenamento:
        registro.repositorioArmazenamento,
      chaveArmazenamento: registro.chaveArmazenamento,
      tamanhoBytes: registro.tamanhoBytes,
      sha256: registro.sha256,
    });

    expect(recuperado.equals(documentoPrincipal)).toBe(true);
  }, 30000);


  it('deve reservar upload real uma unica vez apos o commit', async () => {
    /**
     * Usa um novo documento sintético para manter o teste
     * independente dos outros cenários da suíte.
     */
    const documento = gerarPdfSintetico(randomUUID());

    const enviado = await enviar(
      empresaA,
      usuarioA,
      documento,
    );

    const antes = await prisma!.arquivoNotaCompra.findFirstOrThrow({
      where: {
        id: enviado.id,
        empresaId: empresaA,
      },
    });

    expect(antes.status).toBe('PENDENTE');
    expect(antes.tentativasProcessamento).toBe(0);
    expect(antes.processamentoToken).toBeNull();
    expect(antes.processamentoExpiraEm).toBeNull();
    expect(antes.processamentoDisponivelEm).toBeInstanceOf(Date);

    /**
     * A função real de reserva pesquisa a fila global.
     *
     * Para esta homologação, restringimos as operações
     * exclusivamente ao documento recém-criado.
     *
     * As consultas e atualizações continuam utilizando
     * o Prisma real e o PostgreSQL gestao_test.
     */
    const prismaRestrito = {
      arquivoNotaCompra: {
        findFirst: (
          args: Prisma.ArquivoNotaCompraFindFirstArgs,
        ) => prisma!.arquivoNotaCompra.findFirst({
          ...args,
          where: {
            AND: [
              args.where ?? {},
              {
                id: enviado.id,
                empresaId: empresaA,
              },
            ],
          },
        }),

        updateMany: (
          args: Prisma.ArquivoNotaCompraUpdateManyArgs,
        ) => prisma!.arquivoNotaCompra.updateMany({
          ...args,
          where: {
            AND: [
              args.where ?? {},
              {
                id: enviado.id,
                empresaId: empresaA,
              },
            ],
          },
        }),
      },
    } as unknown as PrismaService;

    /**
     * Simula dois processadores disputando a mesma nota.
     * Somente um poderá obter o token de reserva.
     */
    const [primeira, segunda] = await Promise.all([
      reservarProximoUploadNotaCompra(prismaRestrito),
      reservarProximoUploadNotaCompra(prismaRestrito),
    ]);

    const reservas = [primeira, segunda].filter(
      (reserva) => reserva !== null,
    );

    expect(reservas).toHaveLength(1);

    const reserva = reservas[0]!;

    expect(reserva.arquivoId).toBe(enviado.id);
    expect(reserva.empresaId).toBe(empresaA);
    expect(reserva.token).toEqual(expect.any(String));
    expect(reserva.expiraEm.getTime()).toBeGreaterThan(Date.now());

    /**
     * Confirma no banco que apenas uma tentativa
     * foi contabilizada e que o documento permanece
     * pendente até a publicação do OCR.
     */
    const depois = await prisma!.arquivoNotaCompra.findFirstOrThrow({
      where: {
        id: enviado.id,
        empresaId: empresaA,
      },
    });

    expect(depois.status).toBe('PENDENTE');
    expect(depois.extracao).toBeNull();
    expect(depois.tentativasProcessamento).toBe(1);
    expect(depois.processamentoToken).toBe(reserva.token);
    expect(depois.processamentoExpiraEm).toEqual(
      reserva.expiraEm,
    );

    /**
     * Uma terceira tentativa imediata não pode
     * obter uma nova reserva do mesmo documento.
     */
    const terceira = await reservarProximoUploadNotaCompra(
      prismaRestrito,
    );

    expect(terceira).toBeNull();
  }, 30000);


  it('deve concluir upload ate publicacao da previa OCR', async () => {
    /**
     * O documento é sintético e diferente dos demais.
     * Seu cadastro e auditoria usam PostgreSQL real.
     */
    const documento = gerarPdfSintetico(randomUUID());

    const enviado = await enviar(
      empresaA,
      usuarioA,
      documento,
    );

    const extrairMock = vi.mocked(
      extrairPreviaUploadNotaCompra,
    );

    extrairMock.mockReset();

    /**
     * Simula apenas os campos interpretados pelo
     * extrator Python. A publicação da prévia
     * continua exigindo conferência humana.
     */
    const previa = {
      fornecedorNome: 'Fornecedor ficticio',
      numeroNota: '12345',
      totalItens: 1,
      itens: [{
        codigoFornecedor: '001',
        descricaoNota: 'Produto ficticio',
        quantidadeNota: '2',
        valorUnitarioNota: '10.00',
        valorTotalItemNota: '20.00',
      }],
    };

    extrairMock.mockResolvedValueOnce(previa);

    /**
     * Restringe a fila global ao documento e
     * à empresa pertencentes a esta suíte.
     *
     * O Prisma real continuará executando
     * todas as consultas e atualizações.
     */
    const limitar = (
      where?: Prisma.ArquivoNotaCompraWhereInput,
    ): Prisma.ArquivoNotaCompraWhereInput => ({
      AND: [
        where ?? {},
        {
          id: enviado.id,
          empresaId: empresaA,
        },
      ],
    });

    const prismaRestrito = {
      arquivoNotaCompra: {
        findFirst: (
          args: Prisma.ArquivoNotaCompraFindFirstArgs,
        ) => prisma!.arquivoNotaCompra.findFirst({
          ...args,
          where: limitar(args.where),
        }),

        updateMany: (
          args: Prisma.ArquivoNotaCompraUpdateManyArgs,
        ) => prisma!.arquivoNotaCompra.updateMany({
          ...args,
          where: limitar(args.where),
        }),
      },
    } as unknown as PrismaService;

    try {
      /**
       * Executa um ciclo real e único.
       *
       * Não inicia temporizadores nem altera
       * a configuração do agendador.
       */
      const executor = new ExecutorCicloUploadOcr();

      const resultado = await executor.executar(
        prismaRestrito,
        armazenamento!,
        'python',
        false,
      );

      expect(resultado).toEqual({
        situacao: 'PROCESSADO',
        arquivoId: enviado.id,
        resultado: 'PUBLICADO',
        reservasEsgotadasEncerradas: 0,
      });

      /**
       * Verifica se o extrator recebeu exatamente
       * os bytes recuperados do arquivo privado.
       */
      expect(extrairMock).toHaveBeenCalledOnce();

      const bytesRecebidos = extrairMock.mock.calls[0]?.[0];

      expect(Buffer.isBuffer(bytesRecebidos)).toBe(true);
      expect(bytesRecebidos.equals(documento)).toBe(true);

      /**
       * Confirma a publicação efetiva no PostgreSQL.
       *
       * A nota não pode permanecer reservada nem
       * ser marcada como recebimento finalizado.
       */
      const registro =
        await prisma!.arquivoNotaCompra.findFirstOrThrow({
          where: {
            id: enviado.id,
            empresaId: empresaA,
          },
        });

      expect(registro.status).toBe(
        'AGUARDANDO_CONFERENCIA',
      );

      expect(registro.tentativasProcessamento).toBe(1);
      expect(registro.processamentoToken).toBeNull();
      expect(registro.processamentoExpiraEm).toBeNull();
      expect(registro.processamentoDisponivelEm).toBeNull();

      expect(registro.extracao).toEqual({
        ...previa,
        aptoParaConfirmacaoAutomatica: false,
      });

      /**
       * O documento publicado não pode retornar
       * à fila como uma tarefa pendente.
       */
      const novoCiclo = await executor.executar(
        prismaRestrito,
        armazenamento!,
        'python',
        false,
      );

      expect(novoCiclo).toEqual({
        situacao: 'SEM_PENDENCIAS',
        reservasEsgotadasEncerradas: 0,
      });

      expect(extrairMock).toHaveBeenCalledOnce();
    } finally {
      // Evita que a simulação afete outros testes.
      extrairMock.mockReset();
    }
  }, 30000);

  it('deve bloquear duplicidade sem criar outro arquivo', async () => {
    const quantidadeAntes = (
      await readdir(join(raiz!, empresaA))
    ).length;

    await expect(
      enviar(empresaA, usuarioA, documentoPrincipal),
    ).rejects.toThrow(ConflictException);

    const quantidadeDepois = (
      await readdir(join(raiz!, empresaA))
    ).length;

    expect(quantidadeDepois).toBe(quantidadeAntes);

    const hash = createHash('sha256')
      .update(documentoPrincipal)
      .digest('hex');

    expect(
      await prisma!.arquivoNotaCompra.count({
        where: { empresaId: empresaA, sha256: hash },
      }),
    ).toBe(1);
  }, 30000);

  it('deve executar rollback real se a auditoria falhar', async () => {
    const documento = gerarPdfSintetico(randomUUID());

    const hash = createHash('sha256')
      .update(documento)
      .digest('hex');

    const arquivosAntes = (
      await readdir(join(raiz!, empresaA))
    ).sort();

    /**
     * Falha controlada exclusivamente neste teste.
     * O Prisma permanece real e deve reverter a transação.
     */
    const simularFalha = vi.spyOn(
      auditoria!,
      'registrar',
    ).mockRejectedValueOnce(
      new Error('FALHA_AUDITORIA_E2E'),
    );

    try {
      await expect(
        enviar(empresaA, usuarioA, documento),
      ).rejects.toThrow('FALHA_AUDITORIA_E2E');
    } finally {
      simularFalha.mockRestore();
    }

    const registro = await prisma!.arquivoNotaCompra.findUnique({
      where: {
        empresaId_sha256: {
          empresaId: empresaA,
          sha256: hash,
        },
      },
    });

    expect(registro).toBeNull();

    const arquivosDepois = (
      await readdir(join(raiz!, empresaA))
    ).sort();

    expect(arquivosDepois).toEqual(arquivosAntes);
  }, 30000);

  it('deve isolar documentos de empresas diferentes', async () => {
    /**
     * O mesmo SHA-256 pode existir em empresas diferentes.
     * A restrição única é composta por empresaId e sha256.
     */
    const resultado = await enviar(
      empresaB,
      usuarioB,
      documentoPrincipal,
    );

    expect(resultado.status).toBe('PENDENTE');

    const registro = await prisma!.arquivoNotaCompra.findUnique({
      where: { id: resultado.id },
    });

    expect(registro?.empresaId).toBe(empresaB);

    if (
      !registro?.repositorioArmazenamento ||
      !registro.chaveArmazenamento
    ) {
      throw new Error('Referência empresarial ausente.');
    }

    const referencia = {
      armazenamento: 'LOCAL_PRIVADO' as const,
      repositorioArmazenamento:
        registro.repositorioArmazenamento,
      chaveArmazenamento: registro.chaveArmazenamento,
      tamanhoBytes: registro.tamanhoBytes,
      sha256: registro.sha256,
    };

    await expect(
      armazenamento!.ler(empresaA, referencia),
    ).rejects.toThrow(BadRequestException);

    const recuperado = await armazenamento!.ler(
      empresaB,
      referencia,
    );

    expect(recuperado.equals(documentoPrincipal)).toBe(true);
  }, 30000);
});
