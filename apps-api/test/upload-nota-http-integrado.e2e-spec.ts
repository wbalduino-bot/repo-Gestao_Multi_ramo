import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ResultadoAuditoria } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as argon2 from 'argon2';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';
import { ArmazenamentoLocalNotasCompra } from '../src/recebimentos-compra/armazenamento-notas-compra.service.js';

/**
 * Bloqueia gravações fora do PostgreSQL E2E local.
 *
 * A validação é feita antes de importar AppModule.
 * Parâmetros capazes de redirecionar a conexão
 * também são rejeitados.
 */
function validarBancoE2E(): void {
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

validarBancoE2E();

/**
 * Gera um PDF válido, sem informações fiscais reais.
 * O identificador diferencia os documentos de teste.
 */
function gerarPdf(identificador: string): Buffer {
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
 * Homologa o caminho completo:
 * HTTP -> JWT -> permissões -> Python -> armazenamento
 * -> Prisma -> auditoria.
 *
 * Não executa OCR nem confirma entrada em estoque.
 */
describe('Upload de notas - HTTP integrado E2E', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let armazenamento: ArmazenamentoLocalNotasCompra;
  let raiz: string | undefined;
  let bancoConfirmado = false;

  const empresasCriadas: string[] = [];
  const usuariosCriados: string[] = [];

  let empresaA: string;
  let empresaB: string;
  let usuarioAdminA: string;
  let usuarioAdminB: string;

  let tokenAdminA: string;
  let tokenAdminB: string;
  let tokenCaixaA: string;

  const senha = 'E2E-' + randomUUID() + '!';
  const sufixo = randomUUID().replaceAll('-', '');
  const documento = gerarPdf(randomUUID());

  const rota = '/recebimentos-compra/notas/upload';

  /**
   * Envia o documento pelo HTTP real.
   * Não aceita empresaId no corpo da requisição.
   */
  function enviar(
    token: string | undefined,
    bytes: Buffer = documento,
  ) {
    const requisicao = request(app!.getHttpServer())
      .post(rota);

    if (token) {
      requisicao.set(
        'Authorization',
        `Bearer ${token}`,
      );
    }

    return requisicao.attach('arquivo', bytes, {
      filename: 'nota-e2e.pdf',
      contentType: 'application/pdf',
    });
  }

  beforeAll(async () => {
    validarBancoE2E();

    const { AppModule } = await import(
      '../src/app.module.js'
    );

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();
    configurarAplicacao(app);
    await app.init();

    prisma = app.get(PrismaService);

    /**
     * Confirma o banco real antes de qualquer criação.
     */
    const banco = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (banco[0]?.nome !== 'gestao_test') {
      throw new Error(
        'E2E bloqueado: banco conectado incorreto.',
      );
    }

    bancoConfirmado = true;

    /**
     * O armazenamento é exclusivo desta suíte.
     * O interpretador Python já foi homologado
     * nas etapas anteriores.
     */
    raiz = await mkdtemp(
      join(tmpdir(), 'agc-http-upload-e2e-'),
    );

    vi.stubEnv('NOTAS_COMPRA_UPLOAD_RAIZ', raiz);
    vi.stubEnv(
      'NOTAS_COMPRA_UPLOAD_REPOSITORIO',
      'repositorio_e2e',
    );
    vi.stubEnv('NOTAS_COMPRA_PYTHON', 'python');

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    const hashSenha = await argon2.hash(senha);

    /**
     * Cria somente empresas fictícias.
     * Os IDs são preservados para limpeza restrita.
     */
    for (const letra of ['A', 'B']) {
      const empresa = await prisma.empresa.create({
        data: {
          nome: `Empresa E2E HTTP Upload ${letra} ${sufixo}`,
          cnpj: `E2E-HTTP-UP-${sufixo}-${letra}`,
        },
      });

      empresasCriadas.push(empresa.id);
    }

    [empresaA, empresaB] = empresasCriadas;

    /**
     * Cria administradores e um caixa fictícios.
     * O CAIXA será usado para validar o GerenciaGuard.
     */
    async function criarUsuario(
      empresaId: string,
      perfil: 'ADMINISTRADOR' | 'CAIXA',
      rotulo: string,
    ) {
      const email =
        `e2e-http-upload-${rotulo}-${sufixo}@exemplo.com`;

      const usuario = await prisma!.usuario.create({
        data: {
          empresaId,
          nome: `Usuario E2E ${rotulo}`,
          email,
          hashSenha,
          perfil,
          ativo: true,
          deveTrocarSenha: false,
        },
      });

      usuariosCriados.push(usuario.id);

      const resposta = await request(app!.getHttpServer())
        .post('/auth/login')
        .send({ empresaId, email, senha })
        .expect(200);

      return {
        id: usuario.id,
        token: resposta.body.accessToken as string,
      };
    }

    const adminA = await criarUsuario(
      empresaA,
      'ADMINISTRADOR',
      'admin-a',
    );

    const caixaA = await criarUsuario(
      empresaA,
      'CAIXA',
      'caixa-a',
    );

    const adminB = await criarUsuario(
      empresaB,
      'ADMINISTRADOR',
      'admin-b',
    );

    usuarioAdminA = adminA.id;
    usuarioAdminB = adminB.id;
    tokenAdminA = adminA.token;
    tokenAdminB = adminB.token;
    tokenCaixaA = caixaA.token;
  }, 120000);

  afterAll(async () => {
    try {
      if (
        prisma &&
        bancoConfirmado &&
        empresasCriadas.length > 0
      ) {
        validarBancoE2E();

        const banco = await prisma.$queryRaw<
          Array<{ nome: string }>
        >`SELECT current_database() AS nome`;

        if (banco[0]?.nome !== 'gestao_test') {
          throw new Error(
            'Limpeza bloqueada: banco incorreto.',
          );
        }

        const filtroEmpresa = {
          empresaId: { in: empresasCriadas },
        };

        /**
         * Exclui somente registros desta execução,
         * respeitando a ordem das dependências.
         */
        await prisma.$transaction(async (tx) => {
          await tx.eventoAuditoria.deleteMany({
            where: {
              OR: [
                filtroEmpresa,
                { atorId: { in: usuariosCriados } },
              ],
            },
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
        vi.unstubAllEnvs();

        if (raiz) {
          await rm(raiz, {
            recursive: true,
            force: true,
          });
        }
      }
    }
  }, 60000);

  it('deve armazenar nota e auditoria via HTTP real', async () => {
    const resposta = await enviar(tokenAdminA).expect(201);

    expect(resposta.body.status).toBe('PENDENTE');

    const registro = await prisma!.arquivoNotaCompra.findFirst({
      where: {
        id: resposta.body.id,
        empresaId: empresaA,
      },
    });

    expect(registro).not.toBeNull();
    expect(registro?.enviadoPorId).toBe(usuarioAdminA);
    expect(registro?.origemArquivo).toBe('UPLOAD_WEB');
    expect(registro?.armazenamento).toBe('LOCAL_PRIVADO');
    expect(registro?.status).toBe('PENDENTE');
    expect(registro?.extracao).toBeNull();

    const quantidadeAuditorias =
      await prisma!.eventoAuditoria.count({
        where: {
          empresaId: empresaA,
          entidade: 'ARQUIVO_NOTA_COMPRA',
          entidadeId: resposta.body.id,
          acao: 'ENVIAR_NOTA_COMPRA',
          resultado: ResultadoAuditoria.SUCESSO,
        },
      });

    expect(quantidadeAuditorias).toBe(1);

    expect(registro?.repositorioArmazenamento).toBeTruthy();
    expect(registro?.chaveArmazenamento).toBeTruthy();

    if (
      !registro?.repositorioArmazenamento ||
      !registro.chaveArmazenamento
    ) {
      throw new Error('Referência privada ausente.');
    }

    const recuperado = await armazenamento.ler(empresaA, {
      armazenamento: 'LOCAL_PRIVADO',
      repositorioArmazenamento:
        registro.repositorioArmazenamento,
      chaveArmazenamento: registro.chaveArmazenamento,
      sha256: registro.sha256,
      tamanhoBytes: registro.tamanhoBytes,
    });

    expect(recuperado.equals(documento)).toBe(true);
  }, 30000);

  it('deve rejeitar duplicidade sem criar arquivo', async () => {
    const antes = (
      await readdir(join(raiz!, empresaA))
    ).length;

    await enviar(tokenAdminA).expect(409);

    const depois = (
      await readdir(join(raiz!, empresaA))
    ).length;

    expect(depois).toBe(antes);

    const hash = createHash('sha256')
      .update(documento)
      .digest('hex');

    expect(
      await prisma!.arquivoNotaCompra.count({
        where: { empresaId: empresaA, sha256: hash },
      }),
    ).toBe(1);
  }, 30000);

  it('deve rejeitar PDF corrompido sem persistir', async () => {
    const corrompido = Buffer.from(
      '%PDF-conteudo-corrompido-e2e',
    );

    const hash = createHash('sha256')
      .update(corrompido)
      .digest('hex');

    const antes = (
      await readdir(join(raiz!, empresaA))
    ).length;

    await enviar(tokenAdminA, corrompido)
      .expect(400);

    expect(
      await prisma!.arquivoNotaCompra.count({
        where: { empresaId: empresaA, sha256: hash },
      }),
    ).toBe(0);

    expect(
      (await readdir(join(raiz!, empresaA))).length,
    ).toBe(antes);
  }, 30000);

  it('deve bloquear upload sem JWT e de CAIXA', async () => {
    await enviar(undefined).expect(401);
    await enviar(tokenCaixaA).expect(403);

    expect(
      await prisma!.arquivoNotaCompra.count({
        where: { empresaId: empresaA },
      }),
    ).toBe(1);
  }, 30000);

  it('deve isolar documentos de empresas diferentes', async () => {
    const resposta = await enviar(tokenAdminB).expect(201);

    const registro = await prisma!.arquivoNotaCompra.findFirst({
      where: {
        id: resposta.body.id,
        empresaId: empresaB,
      },
    });

    expect(registro?.enviadoPorId).toBe(usuarioAdminB);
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
      sha256: registro.sha256,
      tamanhoBytes: registro.tamanhoBytes,
    };

    // O armazenamento bloqueia leitura com outra empresa.
    await expect(
      armazenamento.ler(empresaA, referencia),
    ).rejects.toThrow();

    const recuperado = await armazenamento.ler(
      empresaB,
      referencia,
    );

    expect(recuperado.equals(documento)).toBe(true);
  }, 30000);
});
