import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { PagamentosService } from '../src/pagamentos/pagamentos.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';

/**
 * Impede a execução dos testes fora do PostgreSQL E2E local.
 *
 * Valida também parâmetros de conexão capazes de
 * redirecionar o destino informado na DATABASE_URL.
 */
function validarAmbienteE2E(): void {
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

    const redirecionamento = [
      ...url.searchParams.keys(),
    ].some((chave) =>
      parametrosProibidos.has(chave.toLowerCase()),
    );

    if (
      process.env.NODE_ENV !== 'test' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5435' ||
      decodeURIComponent(url.pathname.slice(1)) !== 'gestao_test' ||
      redirecionamento
    ) {
      throw new Error('Ambiente não autorizado.');
    }
  } catch {
    throw new Error(
      'E2E bloqueado: exige NODE_ENV=test e banco local gestao_test na porta 5435.',
    );
  }
}

// Bloqueia o teste antes de importar o AppModule.
validarAmbienteE2E();

describe('Pagamentos HTTP: autenticação e isolamento', () => {
  let app: INestApplication<App> | undefined;
  let prisma: PrismaService | undefined;
  let pagamentos: PagamentosService;

  let bancoConfirmado = false;

  // Somente empresas criadas nesta execução.
  const empresasCriadas: string[] = [];

  let empresaAId: string;
  let empresaBId: string;

  let usuarioAId: string;
  let usuarioDesativadoId: string;

  let tokenA: string;
  let tokenOutroUsuario: string;
  let tokenB: string;
  let tokenDesativado: string;

  const chaveCompartilhada = randomUUID();
  const chaveExclusivaA = randomUUID();

  const senha = `E2E-${randomUUID()}!`;
  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Confirma também o nome do banco na conexão ativa.
   * A verificação precede qualquer criação de dados.
   */
  async function confirmarBanco(): Promise<void> {
    validarAmbienteE2E();

    if (!prisma) {
      throw new Error('Prisma não inicializado.');
    }

    const resultado = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (resultado[0]?.banco !== 'gestao_test') {
      throw new Error('Banco conectado não autorizado.');
    }
  }

  /**
   * Realiza autenticação pela API real.
   * Não cria tokens artificialmente nem ignora o guard.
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

    expect(resposta.body.accessToken)
      .toEqual(expect.any(String));

    return resposta.body.accessToken as string;
  }

  /**
   * Cria um usuário fictício ativo.
   * A senha é utilizada somente neste ambiente E2E.
   */
  async function criarUsuario(
    empresaId: string,
    rotulo: string,
    hashSenha: string,
  ) {
    return prisma!.usuario.create({
      data: {
        empresaId,
        nome: `Caixa E2E HTTP ${rotulo}`,
        email: `pag-http-${rotulo.toLowerCase()}-${sufixo}@exemplo.com`,
        hashSenha,
        perfil: 'CAIXA',
        ativo: true,
      },
    });
  }

  /**
   * Prepara empresas, usuários e operações fictícias.
   *
   * Utiliza o AppModule real para verificar também
   * a injeção das dependências do PagamentosModule.
   */
  beforeAll(async () => {
    validarAmbienteE2E();

    // Importação posterior à validação do ambiente.
    const { AppModule } = await import(
      '../src/app.module.js'
    );

    const modulo = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = modulo.createNestApplication();

    // Mesmas validações globais da aplicação real.
    configurarAplicacao(app);

    await app.init();

    prisma = app.get(PrismaService);
    pagamentos = app.get(PagamentosService);

    await confirmarBanco();
    bancoConfirmado = true;

    // Empresas exclusivas da execução atual.
    const empresaA = await prisma.empresa.create({
      data: {
        nome: `E2E HTTP Pagamentos A ${sufixo}`,
        cnpj: `E2E-PAG-HTTP-A-${sufixo}`,
      },
    });

    empresasCriadas.push(empresaA.id);
    empresaAId = empresaA.id;

    const empresaB = await prisma.empresa.create({
      data: {
        nome: `E2E HTTP Pagamentos B ${sufixo}`,
        cnpj: `E2E-PAG-HTTP-B-${sufixo}`,
      },
    });

    empresasCriadas.push(empresaB.id);
    empresaBId = empresaB.id;

    const hashSenha = await argon2.hash(senha);

    const usuarioA = await criarUsuario(
      empresaAId,
      'A',
      hashSenha,
    );

    const outroUsuario = await criarUsuario(
      empresaAId,
      'OUTRO',
      hashSenha,
    );

    const usuarioB = await criarUsuario(
      empresaBId,
      'B',
      hashSenha,
    );

    const usuarioDesativado = await criarUsuario(
      empresaAId,
      'DESATIVADO',
      hashSenha,
    );

    usuarioAId = usuarioA.id;
    usuarioDesativadoId = usuarioDesativado.id;

    // Login real antes de iniciar os cenários.
    tokenA = await obterToken(
      empresaAId,
      usuarioA.email,
    );

    tokenOutroUsuario = await obterToken(
      empresaAId,
      outroUsuario.email,
    );

    tokenB = await obterToken(
      empresaBId,
      usuarioB.email,
    );

    tokenDesativado = await obterToken(
      empresaAId,
      usuarioDesativado.email,
    );

    /*
     * Registra operações fictícias sem cobranças reais.
     *
     * A mesma chave é utilizada nas empresas A e B,
     * com valores distintos, para comprovar isolamento.
     */
    await pagamentos.criar({
      empresaId: empresaAId,
      usuarioId: usuarioAId,
      chaveOperacao: chaveCompartilhada,
      terminalId: 'E2E-HTTP-A',
      formaPagamento: 'PIX',
      valorCentavos: 15780,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
    });

    await pagamentos.criar({
      empresaId: empresaBId,
      usuarioId: usuarioB.id,
      chaveOperacao: chaveCompartilhada,
      terminalId: 'E2E-HTTP-B',
      formaPagamento: 'PIX',
      valorCentavos: 20000,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 20000,
      },
    });

    // Operação existente somente na empresa A.
    await pagamentos.criar({
      empresaId: empresaAId,
      usuarioId: usuarioAId,
      chaveOperacao: chaveExclusivaA,
      terminalId: 'E2E-HTTP-A',
      formaPagamento: 'PIX',
      valorCentavos: 12500,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 12500,
      },
    });
  }, 120000);

  /**
   * Remove somente registros das empresas criadas
   * por esta execução, respeitando os relacionamentos.
   */
  afterAll(async () => {
    try {
      if (
        !prisma ||
        !bancoConfirmado ||
        empresasCriadas.length === 0
      ) {
        return;
      }

      await confirmarBanco();

      const filtro = {
        empresaId: {
          in: empresasCriadas,
        },
      };

      await prisma.$transaction(async (tx) => {
        // Remove primeiro os registros dependentes.
        await tx.operacaoPagamento.deleteMany({
          where: filtro,
        });

        await tx.eventoAuditoria.deleteMany({
          where: filtro,
        });

        await tx.usuario.deleteMany({
          where: filtro,
        });

        await tx.empresa.deleteMany({
          where: {
            id: {
              in: empresasCriadas,
            },
          },
        });
      });
    } finally {
      // Finaliza a aplicação mesmo quando houver falha.
      await app?.close();
    }
  }, 60000);

  /**
   * O JWT é obrigatório para qualquer consulta financeira.
   */
  it('deve rejeitar consulta sem token', async () => {
    await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .expect(401);
  });

  /**
   * Tokens inválidos não podem acessar informações
   * financeiras, independentemente da chave solicitada.
   */
  it('deve rejeitar token invalido', async () => {
    await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .set('Authorization', 'Bearer token-invalido')
      .expect(401);
  });

  /**
   * A rota valida o UUID somente após a autenticação.
   */
  it('deve rejeitar chave invalida com JWT valido', async () => {
    await request(app!.getHttpServer())
      .get('/pagamentos/operacoes/chave-invalida')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(400);
  });

  /**
   * A resposta de uma consulta legítima deve conter
   * apenas os campos públicos definidos pelo serviço.
   */
  it('deve consultar o proprio pagamento', async () => {
    const resposta = await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(resposta.body).toEqual({
      situacao: 'LOCALIZADA',
      pagamento: {
        id: expect.any(String),
        chaveOperacao: chaveCompartilhada,
        formaPagamento: 'PIX',
        estado: 'CRIADO',
        valorCentavos: 15780,
      },
    });

    // Não permite exposição de dados internos.
    for (const campo of [
      'hashRequisicao',
      'pedidoSnapshot',
      'terminalId',
      'provedor',
      'referenciaProvedor',
      'codigoAutorizacao',
    ]) {
      expect(
        JSON.stringify(resposta.body),
      ).not.toContain(campo);
    }
  });

  /**
   * Um usuário ativo não pode consultar uma operação
   * pertencente a outro usuário da mesma empresa.
   */
  it('deve isolar usuarios da mesma empresa', async () => {
    const resposta = await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .set(
        'Authorization',
        `Bearer ${tokenOutroUsuario}`,
      )
      .expect(200);

    expect(resposta.body).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });
  });

  /**
   * A mesma chave pode existir em empresas diferentes,
   * mas cada sessão deve visualizar somente seu registro.
   */
  it('deve manter isolamento entre empresas', async () => {
    const respostaB = await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    expect(respostaB.body).toEqual({
      situacao: 'LOCALIZADA',
      pagamento: {
        id: expect.any(String),
        chaveOperacao: chaveCompartilhada,
        formaPagamento: 'PIX',
        estado: 'CRIADO',
        valorCentavos: 20000,
      },
    });

    // A empresa B não pode consultar a chave exclusiva de A.
    const exclusivaA = await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveExclusivaA}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    expect(exclusivaA.body).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });
  });

  /**
   * Um token emitido antes da desativação não concede
   * acesso financeiro depois que a conta fica inativa.
   */
  it('deve bloquear usuario desativado apos login', async () => {
    await prisma!.usuario.update({
      where: {
        id: usuarioDesativadoId,
      },
      data: {
        ativo: false,
      },
    });

    await request(app!.getHttpServer())
      .get(`/pagamentos/operacoes/${chaveCompartilhada}`)
      .set(
        'Authorization',
        `Bearer ${tokenDesativado}`,
      )
      .expect(401);
  });
});
