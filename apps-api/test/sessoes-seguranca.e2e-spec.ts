import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { createClient } from 'redis';
import * as argon2 from 'argon2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';
import { ServiceUnavailableException } from '@nestjs/common';

/** A suíte cria somente dados fictícios no par PostgreSQL/Redis descartável. */
function exigirDestino() {
  const db = new URL(process.env.DATABASE_URL ?? 'http://invalido');
  const redis = new URL(process.env.REDIS_URL ?? 'http://invalido');
  if (process.env.GC_TESTE_SESSAO !== '1' || process.env.NODE_ENV !== 'test' || db.protocol !== 'postgresql:' || db.hostname !== '127.0.0.1' || !/^gc_mesas_http_final_\d+$/.test(db.pathname.slice(1)) || Number(db.port) < 55000 || Number(db.port) > 55999 || db.search !== '?schema=public' || redis.protocol !== 'redis:' || redis.hostname !== '127.0.0.1' || Number(redis.port) < 56000 || Number(redis.port) > 56999 || redis.pathname !== '' || redis.search !== '') throw new Error('Destino de testes não autorizado.');
}
exigirDestino();
const origem = 'http://localhost:3000';
const senha = 'GcSessao-' + randomUUID() + '!';
const sufixo = randomUUID();
let app: INestApplication;
let prisma: PrismaService;
let redis: ReturnType<typeof createClient>;
let jwt: JwtService;
let empresaId: string, usuarioId: string, adminId: string, email: string, emailAdmin: string;
let hashSenha: string;

type Entrada = { token: string; sid: string; cookie: string; exp: number };
function interpretar(r: { body: { accessToken: string }; headers: Record<string, unknown> }): Entrada {
  const d = jwt.decode<{ sid: string; sessaoExp: number }>(r.body.accessToken);
  const cookies = r.headers['set-cookie'] as string[];
  expect(cookies).toHaveLength(1);
  expect(cookies[0]).toContain('HttpOnly');
  expect(cookies[0]).toContain('SameSite=Strict');
  expect(cookies[0]).toContain('Path=/auth/sessao');
  expect(r.body).not.toHaveProperty('refreshToken');
  expect(r.body).not.toHaveProperty('credencial');
  return { token: r.body.accessToken, sid: d.sid, exp: d.sessaoExp, cookie: cookies[0].split(';')[0] };
}
async function login(admin = false): Promise<Entrada> {
  const r = await request(app.getHttpServer()).post(admin ? '/admin-plataforma/login' : '/auth/login').set('Origin', origem).send(admin ? { email: emailAdmin, senha } : { empresaId, email, senha }).expect(200);
  return interpretar(r);
}
function me(token: string) { return request(app.getHttpServer()).get('/usuarios/me').set('Authorization', `Bearer ${token}`); }
function renovar(s: Entrada, origin = origem) { return request(app.getHttpServer()).post('/auth/sessao/renovar').set('Origin', origin).set('X-GC-Sessao', s.sid).set('Cookie', s.cookie); }
function sair(s: Entrada) { return request(app.getHttpServer()).post('/auth/sessao/sair').set('Origin', origem).set('X-GC-Sessao', s.sid).set('Cookie', s.cookie); }
const chave = (s: Entrada) => `gestao:sessao:v1:${s.sid}`;

describe('Segurança de sessões renováveis (HTTP real)', () => {
  beforeAll(async () => {
    exigirDestino();
    const { AppModule } = await import('../src/app.module.js');
    const modulo = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = modulo.createNestApplication(); configurarAplicacao(app); await app.init();
    prisma = app.get(PrismaService); jwt = new JwtService({ secret: process.env.JWT_SECRET });
    const banco = await prisma.$queryRaw<Array<{ banco: string }>>`SELECT current_database() AS banco`;
    expect(banco[0].banco).toBe(new URL(process.env.DATABASE_URL!).pathname.slice(1));
    redis = createClient({ url: process.env.REDIS_URL }); await redis.connect();
    hashSenha = await argon2.hash(senha);
    empresaId = (await prisma.empresa.create({ data: { nome: 'EMPRESA FICTÍCIA SESSÃO', cnpj: `SESSAO-${sufixo}` } })).id;
    email = `sessao-${sufixo}@example.invalid`;
    usuarioId = (await prisma.usuario.create({ data: { empresaId, nome: 'OPERADOR FICTÍCIO', email, hashSenha, perfil: 'ADMINISTRADOR' } })).id;
    emailAdmin = `saas-${sufixo}@example.invalid`;
    adminId = (await prisma.administradorPlataforma.create({ data: { nome: 'ADMIN FICTÍCIO', email: emailAdmin, hashSenha } })).id;
  }, 120000);
  afterAll(async () => { if (redis?.isOpen) await redis.close(); await app?.close(); });

  it('renova o JWT sem senha, mantém a identidade e não estende o prazo absoluto', async () => {
    const s = await login();
    expect(s.exp - Math.floor(Date.now()/1000)).toBeGreaterThan(43190);
    expect(await redis.hGet(chave(s), 'idle')).toBe('3600000');
    const expirado = jwt.sign({ sub: usuarioId, empresaId, perfil: 'ADMINISTRADOR', sid: s.sid, sessaoExp: s.exp }, { expiresIn: -1 });
    await me(expirado).expect(401);
    const n = interpretar(await renovar(s).expect(200));
    expect(n.sid).toBe(s.sid); expect(n.exp).toBe(s.exp); expect(n.cookie).not.toBe(s.cookie);
    expect((await me(n.token).expect(200)).body.usuarioId).toBe(usuarioId);
  });
  it('revoga a família quando um refresh já utilizado reaparece', async () => {
    const s = await login(); const n = interpretar(await renovar(s).expect(200));
    await renovar(s).expect(401); await me(n.token).expect(401); await renovar(n).expect(401);
    expect(await redis.exists(chave(s))).toBe(0);
  });
  it('duas renovações concorrentes não consomem a mesma credencial duas vezes', async () => {
    const s = await login();
    const respostas = await Promise.all([renovar(s), renovar(s)]);
    expect(respostas.map(r => r.status).sort((a,b)=>a-b)).toEqual([200,401]);
    await me(s.token).expect(401);
  });
  it('segredo aleatório e origem não autorizada não revogam a sessão', async () => {
    const s = await login();
    await renovar(s, 'https://origem-nao-autorizada.example').expect(403);
    await request(app.getHttpServer()).post('/auth/sessao/renovar').set('X-GC-Sessao', s.sid).set('Cookie', s.cookie).expect(403);
    await renovar({ ...s, cookie: `gc_refresh_${s.sid}=${'x'.repeat(43)}` }).expect(401);
    await me(s.token).expect(200);
    await renovar(s).expect(200);
  });
  it('não permite usar o cookie de outra sessão, nem token empresarial como SaaS', async () => {
    const s = await login(); const a = await login(true);
    expect(a.exp - Math.floor(Date.now()/1000)).toBeGreaterThan(14390);
    expect(a.exp - Math.floor(Date.now()/1000)).toBeLessThanOrEqual(14400);
    expect(await redis.hGet(chave(a), 'idle')).toBe('900000');
    await renovar({ ...s, cookie: a.cookie }).expect(401);
    await me(a.token).expect(401);
    await request(app.getHttpServer()).get('/empresas').set('Authorization', `Bearer ${s.token}`).expect(403);
    await request(app.getHttpServer()).get('/empresas').set('Authorization', `Bearer ${a.token}`).expect(200);
    await sair(s).expect(204); await me(s.token).expect(401);
    await request(app.getHttpServer()).get('/empresas').set('Authorization', `Bearer ${a.token}`).expect(200);
    await sair(a).expect(204);
  });
  it('logout revoga o token mesmo antes de sua expiração', async () => {
    const s = await login(); await sair(s).expect(204);
    await me(s.token).expect(401); await renovar(s).expect(401);
  });
  it('senha alterada e restaurada não ressuscita uma sessão', async () => {
    const s = await login();
    await prisma.usuario.update({ where: { id: usuarioId }, data: { hashSenha: await argon2.hash(senha + 'alterada') } });
    await prisma.usuario.update({ where: { id: usuarioId }, data: { hashSenha } });
    await me(s.token).expect(401); await renovar(s).expect(401);
    await me((await login()).token).expect(200);
  });
  it('reativar empresa ou usuário não ressuscita uma sessão anterior', async () => {
    const s = await login();
    await prisma.usuario.update({ where: { id: usuarioId }, data: { ativo: false } });
    await prisma.usuario.update({ where: { id: usuarioId }, data: { ativo: true } });
    await me(s.token).expect(401); await renovar(s).expect(401);
    const nova = await login();
    await prisma.empresa.update({ where: { id: empresaId }, data: { ativo: false } });
    await prisma.empresa.update({ where: { id: empresaId }, data: { ativo: true } });
    await me(nova.token).expect(401); await renovar(nova).expect(401);
  });
  it('mudança de perfil invalida a sessão ainda que seja desfeita', async () => {
    const s = await login();
    await prisma.usuario.update({ where: { id: usuarioId }, data: { perfil: 'CAIXA' } });
    await prisma.usuario.update({ where: { id: usuarioId }, data: { perfil: 'ADMINISTRADOR' } });
    await me(s.token).expect(401); await renovar(s).expect(401);
  });
  it('consulta automática não prolonga inatividade; atividade explícita prolonga até o limite absoluto', async () => {
    const s = await login();
    const antes = String(Date.now() - 60000);
    await redis.hSet(chave(s), 'last', antes);
    await me(s.token).expect(200);
    expect(await redis.hGet(chave(s), 'last')).toBe(antes);
    await me(s.token).set('X-GC-Atividade','1').expect(200);
    expect(Number(await redis.hGet(chave(s), 'last'))).toBeGreaterThan(Number(antes));
    await redis.hSet(chave(s), 'last', String(Date.now()-3600001));
    await renovar(s).expect(401); await me(s.token).expect(401);
  });
  it('prazo absoluto prevalece mesmo com atividade recente', async () => {
    const s = await login();
    await redis.hSet(chave(s), 'exp', String(Date.now()-1));
    await me(s.token).set('X-GC-Atividade','1').expect(401);
  });
  it('JWT legado sem SID não é uma sessão autenticada', async () => {
    const legado = jwt.sign({ sub: usuarioId, empresaId, perfil: 'ADMINISTRADOR' }, { expiresIn: 900 });
    await me(legado).expect(401);
  });
  it('indisponibilidade do Redis fecha o acesso sem fingir que a credencial expirou', async () => {
    const s = await login();
    const spy = vi.spyOn(app.get(RedisService), 'executarScriptSessao').mockRejectedValueOnce(new ServiceUnavailableException('Falha controlada de Redis'));
    try { await me(s.token).expect(503); } finally { spy.mockRestore(); }
    await me(s.token).expect(200);
  });
  it('mudança de senha administrativa invalida a sessão SaaS', async () => {
    const a = await login(true);
    await prisma.administradorPlataforma.update({ where: { id: adminId }, data: { hashSenha: await argon2.hash(senha+'nova') } });
    await prisma.administradorPlataforma.update({ where: { id: adminId }, data: { hashSenha } });
    await renovar(a).expect(401);
    await request(app.getHttpServer()).get('/empresas').set('Authorization', `Bearer ${a.token}`).expect(401);
  });
});
