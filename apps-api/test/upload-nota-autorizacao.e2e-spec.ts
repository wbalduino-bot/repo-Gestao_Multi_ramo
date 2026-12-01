import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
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
import { UploadNotaCompraService } from '../src/recebimentos-compra/upload-nota-compra.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';

/**
 * Impede a execução fora do PostgreSQL E2E local.
 *
 * Valida o destino antes de importar a aplicação.
 * Rejeita parâmetros que possam redirecionar a conexão.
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
      'E2E bloqueado: exige NODE_ENV=test e ' +
      '127.0.0.1:5435/gestao_test.',
    );
  }
}

validarBancoE2E();

/**
 * Homologa a autorização real do endpoint de upload.
 *
 * Utiliza:
 * - JWT emitido pela rota de login;
 * - JwtAuthGuard real;
 * - GerenciaGuard real;
 * - PostgreSQL E2E para validar identidade e perfil.
 *
 * O serviço de upload é substituído por uma simulação.
 * Nenhuma nota é armazenada ou registrada neste teste.
 */
describe('Autorizacao real do upload de notas (E2E)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let bancoConfirmado = false;

  const empresasCriadas: string[] = [];
  const usuariosCriados: string[] = [];

  const registrarMock = vi.fn();

  const rota = '/recebimentos-compra/notas/upload';

  const documento = Buffer.from(
    '%PDF-1.4\nDocumento sintetico para autorizacao',
  );

  const sufixo = randomUUID().replaceAll('-', '');
  const senha = 'SenhaE2E_' + randomUUID() + '!';

  let empresaA: string;
  let empresaB: string;

  let administradorA: string;
  let gerenteA: string;
  let caixaA: string;
  let administradorB: string;

  let tokenAdministradorA: string;
  let tokenGerenteA: string;
  let tokenCaixaA: string;
  let tokenAdministradorB: string;

  /**
   * Cria somente identidades fictícias vinculadas
   * às empresas desta execução.
   */
  async function criarUsuario(
    empresaId: string,
    perfil: 'ADMINISTRADOR' | 'GERENTE' | 'CAIXA',
    rotulo: string,
    hashSenha: string,
  ) {
    const email =
      `upload-auth-${rotulo}-${sufixo}@exemplo.com`;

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

    return {
      id: usuario.id,
      email,
      empresaId,
    };
  }

  /**
   * Obtém um JWT empresarial real, sem imprimir
   * a senha ou o token no terminal.
   */
  async function obterToken(
    empresaId: string,
    email: string,
  ): Promise<string> {
    const resposta = await request(app!.getHttpServer())
      .post('/auth/login')
      .send({
        empresaId,
        email,
        senha,
      })
      .expect(200);

    expect(resposta.body.accessToken).toEqual(
      expect.any(String),
    );

    return resposta.body.accessToken as string;
  }

  /**
   * Envia bytes fictícios pelo interceptor HTTP real.
   * O serviço de gravação permanece simulado.
   */
  function enviar(token?: string) {
    const requisicao = request(app!.getHttpServer())
      .post(rota);

    if (token) {
      requisicao.set(
        'Authorization',
        `Bearer ${token}`,
      );
    }

    return requisicao.attach(
      'arquivo',
      documento,
      'nota-sintetica.pdf',
    );
  }

  beforeAll(async () => {
    validarBancoE2E();

    const { AppModule } = await import(
      '../src/app.module.js'
    );

    /**
     * Preserva os guards reais e substitui somente
     * o armazenamento/persistência de anexos.
     */
    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(UploadNotaCompraService)
      .useValue({
        registrar: registrarMock,
      })
      .compile();

    app = modulo.createNestApplication();
    configurarAplicacao(app);
    await app.init();

    prisma = app.get(PrismaService);

    // Confirma o banco conectado antes de criar dados.
    const banco = await prisma.$queryRaw<
      Array<{ nome: string }>
    >`SELECT current_database() AS nome`;

    if (banco[0]?.nome !== 'gestao_test') {
      throw new Error(
        'E2E bloqueado: banco conectado incorreto.',
      );
    }

    bancoConfirmado = true;

    const hashSenha = await argon2.hash(senha);

    for (const letra of ['A', 'B']) {
      const empresa = await prisma.empresa.create({
        data: {
          nome: `Empresa E2E Upload Auth ${letra} ${sufixo}`,
          cnpj: `E2E-UPAUTH-${sufixo}-${letra}`,
        },
      });

      empresasCriadas.push(empresa.id);
    }

    [empresaA, empresaB] = empresasCriadas;

    const adminA = await criarUsuario(
      empresaA,
      'ADMINISTRADOR',
      'admin-a',
      hashSenha,
    );

    const gerente = await criarUsuario(
      empresaA,
      'GERENTE',
      'gerente-a',
      hashSenha,
    );

    const caixa = await criarUsuario(
      empresaA,
      'CAIXA',
      'caixa-a',
      hashSenha,
    );

    const adminB = await criarUsuario(
      empresaB,
      'ADMINISTRADOR',
      'admin-b',
      hashSenha,
    );

    administradorA = adminA.id;
    gerenteA = gerente.id;
    caixaA = caixa.id;
    administradorB = adminB.id;

    tokenAdministradorA = await obterToken(
      empresaA,
      adminA.email,
    );

    tokenGerenteA = await obterToken(
      empresaA,
      gerente.email,
    );

    tokenCaixaA = await obterToken(
      empresaA,
      caixa.email,
    );

    tokenAdministradorB = await obterToken(
      empresaB,
      adminB.email,
    );
  }, 120000);

  beforeEach(() => {
    registrarMock.mockReset();

    registrarMock.mockResolvedValue({
      id: randomUUID(),
      status: 'PENDENTE',
    });
  });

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

        /**
         * Exclui somente os dados fictícios pertencentes
         * a esta execução.
         *
         * Nunca executa exclusões sem filtro empresarial.
         */
        await prisma.$transaction(async (tx) => {
          await tx.eventoAuditoria.deleteMany({
            where: {
              OR: [
                {
                  empresaId: {
                    in: empresasCriadas,
                  },
                },
                {
                  atorId: {
                    in: usuariosCriados,
                  },
                },
              ],
            },
          });

          await tx.usuario.deleteMany({
            where: {
              empresaId: {
                in: empresasCriadas,
              },
            },
          });

          await tx.empresa.deleteMany({
            where: {
              id: {
                in: empresasCriadas,
              },
            },
          });
        });
      }
    } finally {
      await app?.close();
    }
  }, 60000);

  it('deve rejeitar upload sem JWT', async () => {
    await enviar().expect(401);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar JWT invalido', async () => {
    await enviar('token-invalido').expect(401);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve bloquear usuario CAIXA', async () => {
    await enviar(tokenCaixaA).expect(403);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve permitir GERENTE com identidade correta', async () => {
    await enviar(tokenGerenteA).expect(201);

    expect(registrarMock).toHaveBeenCalledOnce();

    const chamada = registrarMock.mock.calls[0];

    expect(chamada[0]).toBe(empresaA);
    expect(chamada[1]).toBe(gerenteA);
    expect(chamada[2]).toBe('nota-sintetica.pdf');
    expect(chamada[3]).toEqual(documento);
  });

  it('deve permitir ADMINISTRADOR da empresa A', async () => {
    await enviar(tokenAdministradorA).expect(201);

    expect(registrarMock).toHaveBeenCalledWith(
      empresaA,
      administradorA,
      'nota-sintetica.pdf',
      expect.any(Buffer),
    );
  });

  it('deve preservar a identidade da empresa B', async () => {
    await enviar(tokenAdministradorB).expect(201);

    expect(registrarMock).toHaveBeenCalledWith(
      empresaB,
      administradorB,
      'nota-sintetica.pdf',
      expect.any(Buffer),
    );

    expect(registrarMock.mock.calls[0][0]).not.toBe(
      empresaA,
    );
  });

  it('deve rejeitar empresaId enviado no formulario', async () => {
    /**
     * A rota recebe somente o arquivo.
     * Identificadores empresariais não são aceitos
     * como campos multipart.
     */
    await request(app!.getHttpServer())
      .post(rota)
      .set(
        'Authorization',
        `Bearer ${tokenAdministradorA}`,
      )
      .field('empresaId', empresaB)
      .attach(
        'arquivo',
        documento,
        'nota-sintetica.pdf',
      )
      .expect(400);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve invalidar JWT após alteracao do perfil', async () => {
    /**
     * Um token emitido para GERENTE não poderá continuar
     * acessando a rota após a mudança de perfil no banco.
     */
    await prisma!.usuario.update({
      where: {
        id: gerenteA,
      },
      data: {
        perfil: 'CAIXA',
      },
    });

    await enviar(tokenGerenteA).expect(401);

    expect(registrarMock).not.toHaveBeenCalled();
  });
});
