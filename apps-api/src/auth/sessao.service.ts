import { Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { RedisService } from '../redis/redis.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { consultarTrialEmpresa } from '../empresas/trial-empresa.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ResultadoAuditoria, TipoAtorAuditoria } from '@prisma/client';
import { SCRIPT_SESSAO } from './sessao-redis.js';

export type IdentidadeSessao =
  | { tipo: 'EMPRESA'; sub: string; empresaId: string; perfil: string; versao: number; versaoEmpresa: number }
  | { tipo: 'ADMIN_PLATAFORMA'; sub: string; versao: number };

export type CredencialSessao = { sid: string; refreshToken: string; sessaoExp: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEGREDO = /^[A-Za-z0-9_-]{43}$/;
export const sidValido = (sid: unknown): sid is string => typeof sid === 'string' && UUID.test(sid);
const resumo = (segredo: string) => createHash('sha256').update(segredo).digest('hex');
const novoSegredo = () => randomBytes(32).toString('base64url');

/** Canonicaliza os campos para comparar a identidade sem depender da ordem das propriedades. */
function serializar(i: IdentidadeSessao): string {
  return JSON.stringify(i.tipo === 'EMPRESA'
    ? { tipo: i.tipo, sub: i.sub, empresaId: i.empresaId, perfil: i.perfil, versao: i.versao, versaoEmpresa: i.versaoEmpresa }
    : { tipo: i.tipo, sub: i.sub, versao: i.versao });
}

export function erroSessao(): UnauthorizedException {
  return new UnauthorizedException({ codigo: 'SESSAO_ENCERRADA', message: 'Sessão encerrada. Entre novamente.' });
}

@Injectable()
export class SessaoService {
  private readonly logger = new Logger(SessaoService.name);
  constructor(private readonly redis: RedisService, private readonly jwt: JwtService, private readonly prisma: PrismaService, private readonly auditoria: AuditoriaService) {}

  private async executar(sid: string, argumentos: string[]): Promise<string> {
    if (!sidValido(sid)) throw erroSessao();
    const resultado = await this.redis.executarScriptSessao(SCRIPT_SESSAO, `gestao:sessao:v1:${sid}`, argumentos);
    if (typeof resultado !== 'string') throw new ServiceUnavailableException('Serviço de sessão indisponível.');
    if (resultado.startsWith('REUSO:')) {
      // Nenhum identificador, cookie ou token é registrado no log de segurança.
      this.logger.warn('Reutilização de credencial de sessão detectada; sessão revogada.');
      await this.auditarEncerramento(resultado.slice(6), 'REUSO_CREDENCIAL_SESSAO', ResultadoAuditoria.FALHA);
      throw erroSessao();
    }
    return resultado;
  }

  /** O encerramento já ocorreu no Redis; falha de auditoria não reabre a sessão. */
  private async auditarEncerramento(meta: string, acao: string, resultado: ResultadoAuditoria): Promise<void> {
    try {
      const i = JSON.parse(meta) as IdentidadeSessao;
      await this.auditoria.registrar({
        ...(i.tipo === 'EMPRESA' ? { empresaId: i.empresaId } : {}),
        atorId: i.sub,
        tipoAtor: i.tipo === 'EMPRESA' ? TipoAtorAuditoria.USUARIO_EMPRESA : TipoAtorAuditoria.ADMIN_PLATAFORMA,
        modulo: 'AUTH', acao, resultado,
      });
    } catch { this.logger.warn('Não foi possível auditar o encerramento da sessão.'); }
  }

  /** Cria sessão somente após validação da senha pelo serviço de autenticação. */
  async criar(identidade: IdentidadeSessao): Promise<CredencialSessao> {
    if (!Number.isSafeInteger(identidade.versao) || identidade.versao < 0 || !identidade.sub ||
        (identidade.tipo === 'EMPRESA' && (!Number.isSafeInteger(identidade.versaoEmpresa) || identidade.versaoEmpresa < 0 || !identidade.empresaId || !identidade.perfil))) {
      throw new ServiceUnavailableException('Não foi possível confirmar a versão da sessão.');
    }
    const sid = randomUUID();
    const refreshToken = novoSegredo();
    const admin = identidade.tipo === 'ADMIN_PLATAFORMA';
    const exp = await this.executar(sid, ['CRIAR', serializar(identidade), resumo(refreshToken), String((admin ? 4 : 12) * 3600000), String((admin ? 15 : 60) * 60000)]);
    const sessaoExp = Math.floor(Number(exp) / 1000);
    if (!Number.isSafeInteger(sessaoExp) || sessaoExp <= Math.floor(Date.now() / 1000)) throw new ServiceUnavailableException('Não foi possível criar a sessão.');
    return { sid, refreshToken, sessaoExp };
  }

  /** Cada acesso protegido exige sessão existente e a versão atual da conta no banco. */
  async validar(sid: unknown, identidade: IdentidadeSessao, atividade: boolean): Promise<void> {
    if (!sidValido(sid)) throw erroSessao();
    if (await this.executar(sid, ['VALIDAR', serializar(identidade), atividade ? '1' : '0']) !== 'OK') throw erroSessao();
  }

  private async identidadeAtual(i: IdentidadeSessao): Promise<IdentidadeSessao> {
    if (i.tipo === 'ADMIN_PLATAFORMA') {
      const a = await this.prisma.administradorPlataforma.findUnique({ where: { id: i.sub }, select: { ativo: true, versaoSessao: true } });
      if (!a?.ativo) throw erroSessao();
      return { tipo: i.tipo, sub: i.sub, versao: a.versaoSessao };
    }
    const u = await this.prisma.usuario.findFirst({ where: { id: i.sub, empresaId: i.empresaId, ativo: true, deveTrocarSenha: false, empresa: { is: { ativo: true } } }, select: { perfil: true, versaoSessao: true, empresa: { select: { versaoSessao: true, modalidadeAcesso: true, trialIniciadoEm: true, trialTerminaEm: true } } } });
    if (!u || consultarTrialEmpresa(u.empresa).bloqueado) throw erroSessao();
    return { tipo: i.tipo, sub: i.sub, empresaId: i.empresaId, perfil: u.perfil, versao: u.versaoSessao, versaoEmpresa: u.empresa.versaoSessao };
  }

  /** Rotação atômica; não aceita a reutilização de um segredo já consumido. */
  async renovar(sid: string, segredo: string, atividade: boolean) {
    if (!SEGREDO.test(segredo)) throw erroSessao();
    const hash = resumo(segredo);
    const meta = await this.executar(sid, ['LER', hash]);
    if (!meta.startsWith('{')) throw erroSessao();
    const identidade = JSON.parse(meta) as IdentidadeSessao;
    const atual = await this.identidadeAtual(identidade);
    if (serializar(atual) !== meta) {
      await this.sair(sid, segredo);
      throw erroSessao();
    }
    const refreshToken = novoSegredo();
    const exp = await this.executar(sid, ['ROTACIONAR', hash, meta, resumo(refreshToken), atividade ? '1' : '0']);
    const sessaoExp = Math.floor(Number(exp) / 1000);
    const expiresIn = Math.min(900, sessaoExp - Math.floor(Date.now() / 1000) - 1);
    if (!Number.isSafeInteger(expiresIn) || expiresIn <= 0) throw erroSessao();
    const payload = atual.tipo === 'EMPRESA'
      ? { sub: atual.sub, empresaId: atual.empresaId, perfil: atual.perfil }
      : { sub: atual.sub, tipo: atual.tipo };
    const accessToken = await this.jwt.signAsync({ ...payload, sid, sessaoExp }, { expiresIn });
    return { accessToken, tokenType: 'Bearer', expiresIn, sid, refreshToken, sessaoExp };
  }

  /** Logout pode ser repetido; um segredo inválido não revoga outra sessão. */
  async sair(sid: string, segredo: string): Promise<void> {
    if (!SEGREDO.test(segredo)) throw erroSessao();
    const resultado = await this.executar(sid, ['SAIR', resumo(segredo)]);
    if (resultado === 'AUSENTE') return;
    if (!resultado.startsWith('{')) throw erroSessao();
    await this.auditarEncerramento(resultado, 'ENCERRAR_SESSAO', ResultadoAuditoria.SUCESSO);
  }
}
