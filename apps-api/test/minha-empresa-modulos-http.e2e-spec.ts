import { SessaoService } from '../src/auth/sessao.service.js';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PerfilAcesso, TipoModuloEmpresa } from '@prisma/client';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';

/**
 * Homologacao HTTP da consulta de modulos empresariais.
 *
 * Utiliza a aplicacao NestJS real, JWT assinado e
 * PostgreSQL temporario.
 *
 * Nao utiliza o banco E2E compartilhado, o banco
 * permanente ou qualquer empresa real.
 */
describe('Minha empresa - modulos (HTTP E2E)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;
  let jwt: JwtService;

  let empresaAId = '';
  let empresaBId = '';
  let usuarioAId = '';
  let usuarioBId = '';
  let tokenA = '';
  let tokenB = '';

  const sufixo = randomUUID().replaceAll('-', '');
  const modulo = TipoModuloEmpresa.MESAS_COMANDAS;

  /**
   * Interrompe a execucao antes da inicializacao
   * do NestJS se o destino nao for explicitamente
   * um banco descartavel desta homologacao.
   */
  function exigirBancoDescartavel(): void {
    const conexao = process.env.DATABASE_URL;

    if (
      process.env.GC_TESTE_DESCARTAVEL !== '1' ||
      !conexao ||
      !process.env.JWT_SECRET
    ) {
      throw new Error(
        'Homologacao bloqueada: ambiente descartavel nao confirmado.',
      );
    }

    const url = new URL(conexao);
    const banco = decodeURIComponent(url.pathname.slice(1));
    const porta = Number(url.port);

    if (
      url.hostname !== '127.0.0.1' ||
      !/^gc_modulos_http_[a-z0-9_]+$/.test(banco) ||
      !Number.isInteger(porta) ||
      porta < 1024 ||
      porta > 65535 ||
      [5432, 5433, 5434, 5435].includes(porta)
    ) {
      throw new Error(
        'Homologacao bloqueada: destino nao e um banco descartavel permitido.',
      );
    }
  }

  /** Emite um JWT empresarial real, assinado para o teste. */
  async function emitirToken(
    usuarioId: string,
    empresaId: string,
    perfil: PerfilAcesso,
    audiencia?: string,
  ): Promise<string> {
    const conta = await prisma!.usuario.findUniqueOrThrow({ where: { id: usuarioId }, include: { empresa: true } });
    const credencial = await app!.get(SessaoService).criar({ tipo: 'EMPRESA', sub: usuarioId, empresaId, perfil, versao: conta.versaoSessao, versaoEmpresa: conta.empresa.versaoSessao });
    return jwt.sign(
      {
        sub: usuarioId,
        sid: credencial.sid, sessaoExp: credencial.sessaoExp,
        empresaId,
        perfil,
        ...(audiencia ? { aud: audiencia } : {}),
      },
      { expiresIn: '10m' },
    );
  }

  /** Requisicao autenticada ao servidor NestJS real. */
  function consultar(token: string, rota = '/minha-empresa/modulos') {
    return request(app!.getHttpServer())
      .get(rota)
      .set('Authorization', `Bearer ${token}`);
  }

  /** Confere o estado informado para Mesas e Comandas. */
  function estadoModulo(corpo: {
    modulos: Array<{ modulo: string; habilitado: boolean }>;
  }): boolean | undefined {
    return corpo.modulos.find(
      (item) => item.modulo === modulo,
    )?.habilitado;
  }

  beforeAll(async () => {
    exigirBancoDescartavel();

    const fixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = fixture.createNestApplication();
    configurarAplicacao(app);
    await app.init();

    prisma = app.get(PrismaService);
    jwt = new JwtService({
      secret: process.env.JWT_SECRET,
    });

    /*
     * Cadastra exclusivamente duas empresas
     * ficticias no banco descartavel.
     */
    const empresaA = await prisma.empresa.create({
      data: {
        nome: 'TESTE DESCARTAVEL - Restaurante A',
        cnpj: `GC-MOD-${sufixo}-A`,
      },
    });
    empresaAId = empresaA.id;

    const empresaB = await prisma.empresa.create({
      data: {
        nome: 'TESTE DESCARTAVEL - Espetaria B',
        cnpj: `GC-MOD-${sufixo}-B`,
      },
    });
    empresaBId = empresaB.id;

    const usuarioA = await prisma.usuario.create({
      data: {
        empresaId: empresaAId,
        nome: 'Administrador ficticio A',
        email: `admin-a-${sufixo}@example.invalid`,
        hashSenha: 'TESTE_SEM_LOGIN',
        perfil: PerfilAcesso.ADMINISTRADOR,
      },
    });
    usuarioAId = usuarioA.id;

    const usuarioB = await prisma.usuario.create({
      data: {
        empresaId: empresaBId,
        nome: 'Garcom ficticio B',
        email: `garcom-b-${sufixo}@example.invalid`,
        hashSenha: 'TESTE_SEM_LOGIN',
        perfil: PerfilAcesso.GARCOM,
      },
    });
    usuarioBId = usuarioB.id;

    tokenA = await emitirToken(
      usuarioAId,
      empresaAId,
      PerfilAcesso.ADMINISTRADOR,
    );

    tokenB = await emitirToken(
      usuarioBId,
      empresaBId,
      PerfilAcesso.GARCOM,
    );
  });

  beforeEach(async () => {
    if (!prisma) {
      throw new Error('Prisma nao inicializado.');
    }

    /*
     * Restaura as condicoes iniciais para
     * impedir dependencia entre os testes.
     */
    await prisma.empresa.updateMany({
      where: { id: { in: [empresaAId, empresaBId] } },
      data: { ativo: true },
    });

    await prisma.usuario.updateMany({
      where: { id: { in: [usuarioAId, usuarioBId] } },
      data: { ativo: true },
    });
    // Cada caso parte de uma sessão válida para a versão atual da conta.
    tokenA = await emitirToken(usuarioAId, empresaAId, PerfilAcesso.ADMINISTRADOR);
    tokenB = await emitirToken(usuarioBId, empresaBId, PerfilAcesso.GARCOM);

    await prisma.empresaModulo.upsert({
      where: {
        empresaId_modulo: { empresaId: empresaAId, modulo },
      },
      update: { habilitado: true },
      create: {
        empresaId: empresaAId,
        modulo,
        habilitado: true,
      },
    });

    await prisma.empresaModulo.deleteMany({
      where: { empresaId: empresaBId },
    });
  });

  afterAll(async () => {
    try {
      if (prisma) {
        /*
         * Remove apenas os registros criados
         * neste arquivo, identificados por UUID.
         */
        const ids = [empresaAId, empresaBId].filter(Boolean);

        if (ids.length > 0) {
          await prisma.empresaModulo.deleteMany({
            where: { empresaId: { in: ids } },
          });

          await prisma.usuario.deleteMany({
            where: { empresaId: { in: ids } },
          });

          await prisma.empresa.deleteMany({
            where: { id: { in: ids } },
          });
        }
      }
    } finally {
      await app?.close();
    }
  });

  it('rejeita consulta sem token', async () => {
    await request(app!.getHttpServer())
      .get('/minha-empresa/modulos')
      .expect(401);
  });

  it('rejeita token invalido', async () => {
    await consultar('token-invalido').expect(401);
  });

  it('rejeita JWT com audiencia administrativa', async () => {
    const token = await emitirToken(
      usuarioAId,
      empresaAId,
      PerfilAcesso.ADMINISTRADOR,
      'admin-plataforma',
    );

    await consultar(token).expect(401);
  });

  it('retorna modulo habilitado para empresa A', async () => {
    const resposta = await consultar(tokenA).expect(200);

    expect(resposta.body.empresaId).toBe(empresaAId);
    expect(estadoModulo(resposta.body)).toBe(true);
  });

  it('retorna modulo ausente como desabilitado na empresa B', async () => {
    const resposta = await consultar(tokenB).expect(200);

    expect(resposta.body.empresaId).toBe(empresaBId);
    expect(estadoModulo(resposta.body)).toBe(false);
  });

  it('ignora tentativa de escolher outra empresa pela URL', async () => {
    const resposta = await consultar(
      tokenA,
      `/minha-empresa/modulos?empresaId=${empresaBId}`,
    ).expect(200);

    expect(resposta.body.empresaId).toBe(empresaAId);
    expect(estadoModulo(resposta.body)).toBe(true);
  });

  it('mantem configuracoes independentes entre empresas', async () => {
    await prisma!.empresaModulo.create({
      data: {
        empresaId: empresaBId,
        modulo,
        habilitado: true,
      },
    });

    await prisma!.empresaModulo.update({
      where: {
        empresaId_modulo: { empresaId: empresaAId, modulo },
      },
      data: { habilitado: false },
    });

    const respostaA = await consultar(tokenA).expect(200);
    const respostaB = await consultar(tokenB).expect(200);

    expect(estadoModulo(respostaA.body)).toBe(false);
    expect(estadoModulo(respostaB.body)).toBe(true);
  });

  it('nao disponibiliza alteracao na rota empresarial', async () => {
    await request(app!.getHttpServer())
      .patch('/minha-empresa/modulos')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ modulo, habilitado: false })
      .expect(404);

    const resposta = await consultar(tokenA).expect(200);
    expect(estadoModulo(resposta.body)).toBe(true);
  });

  it('bloqueia mesas para empresa sem habilitacao', async () => {
    await consultar(tokenB, '/mesas').expect(403);
  });

  it('permite consultar mesas para empresa habilitada', async () => {
    await consultar(tokenA, '/mesas').expect(200);
  });

  it('bloqueia mesas apos desativacao do modulo', async () => {
    await prisma!.empresaModulo.update({
      where: {
        empresaId_modulo: { empresaId: empresaAId, modulo },
      },
      data: { habilitado: false },
    });

    await consultar(tokenA, '/mesas').expect(403);
  });

  it('rejeita usuario empresarial inativo', async () => {
    await prisma!.usuario.update({
      where: { id: usuarioAId },
      data: { ativo: false },
    });

    await consultar(tokenA).expect(401);
  });

  it('rejeita empresa empresarial inativa', async () => {
    await prisma!.empresa.update({
      where: { id: empresaAId },
      data: { ativo: false },
    });

    await consultar(tokenA).expect(401);
  });
});
