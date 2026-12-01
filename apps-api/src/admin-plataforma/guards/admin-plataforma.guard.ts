import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { SessaoService, sidValido } from '../../auth/sessao.service.js';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Dados esperados no JWT após validação da assinatura e validade.
 */
export interface PayloadAdminPlataforma {
  sub: string;
  tipo: 'ADMIN_PLATAFORMA';
}

/**
 * Requisição HTTP com a identidade administrativa validada pelo guard.
 */
export interface RequisicaoAdminPlataforma extends Request {
  user?: PayloadAdminPlataforma;
}

/**
 * Protege as rotas administrativas exclusivas da plataforma.
 */
@Injectable()
export class AdminPlataformaGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly sessoes: SessaoService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requisicao =
      context.switchToHttp().getRequest<RequisicaoAdminPlataforma>();

    const autorizacao = requisicao.headers.authorization;
    const correspondencia = autorizacao?.match(/^Bearer\s+(.+)$/i);

    if (!correspondencia) {
      throw new UnauthorizedException(
        'Token de acesso não informado.',
      );
    }

    let payload: unknown;

    try {
      payload = await this.jwtService.verifyAsync(
        correspondencia[1],
      );
    } catch {
      throw new UnauthorizedException(
        'Token inválido ou expirado.',
      );
    }

    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('sub' in payload) ||
      typeof payload.sub !== 'string' ||
      !('tipo' in payload) ||
      payload.tipo !== 'ADMIN_PLATAFORMA' || 'aud' in payload
    ) {
      throw new ForbiddenException(
        'Acesso permitido somente ao administrador da plataforma.',
      );
    }

    if (!('sid' in payload) || !sidValido(payload.sid)) throw new UnauthorizedException('Sessão inválida ou expirada.');

    const administrador =
      await this.prisma.administradorPlataforma.findUnique({
        where: {
          id: payload.sub,
        },
        select: {
          id: true,
          ativo: true,
          versaoSessao: true,
        },
      });

    if (!administrador || !administrador.ativo) {
      throw new UnauthorizedException(
        'Administrador inexistente ou inativo.',
      );
    }

    // A revogação administrativa é independente da sessão empresarial.
    await this.sessoes.validar('sid' in payload ? payload.sid : undefined,
      { tipo: 'ADMIN_PLATAFORMA', sub: administrador.id, versao: administrador.versaoSessao },
      requisicao.headers['x-gc-atividade'] === '1');

    // Disponibiliza somente a identidade confirmada no banco.
    requisicao.user = {
      sub: administrador.id,
      tipo: 'ADMIN_PLATAFORMA',
    };

    return true;
  }
}