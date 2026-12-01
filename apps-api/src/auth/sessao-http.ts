import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { erroSessao, sidValido, type CredencialSessao } from './sessao.service.js';

/** A renovação via cookie exige origem exata; login de clientes não navegador não exige Origin. */
export function verificarOrigem(req: Request, obrigatoria: boolean): void {
  const origem = req.headers.origin;
  const permitidas = (process.env.CORS_ORIGINS ?? 'http://localhost:3000').split(',').map(o => o.trim()).filter(Boolean);
  if ((!origem && obrigatoria) || (origem && !permitidas.includes(origem))) throw new ForbiddenException('Origem não autorizada.');
}

function opcoesCookie() {
  const path = process.env.AUTH_COOKIE_PATH ?? '/auth/sessao';
  if (!/^\/[A-Za-z0-9/_-]+$/.test(path) || !path.endsWith('/auth/sessao')) throw new ServiceUnavailableException('Caminho de cookie inválido.');
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path };
}

const nomeCookie = (sid: string) => `gc_refresh_${sid}`;

/** Cada login possui cookie próprio; abas com empresas diferentes não trocam credenciais. */
export function entregarCookie(res: Response, credencial: CredencialSessao): void {
  res.setHeader('Cache-Control', 'no-store');
  res.cookie(nomeCookie(credencial.sid), credencial.refreshToken, { ...opcoesCookie(), expires: new Date(credencial.sessaoExp * 1000) });
}

export function limparCookie(res: Response, sid: string): void {
  res.setHeader('Cache-Control', 'no-store');
  res.clearCookie(nomeCookie(sid), opcoesCookie());
}

/** Não depende de cookie-parser; aceita exatamente um cookie de nome e formato esperados. */
export function lerCredencial(req: Request): { sid: string; segredo: string } {
  verificarOrigem(req, true);
  const sid = req.headers['x-gc-sessao'];
  if (!sidValido(sid)) throw erroSessao();
  const nome = nomeCookie(sid) + '=';
  const valores = (req.headers.cookie ?? '').split(';').map(v => v.trim()).filter(v => v.startsWith(nome));
  if (valores.length !== 1) throw erroSessao();
  return { sid, segredo: valores[0].slice(nome.length) };
}
