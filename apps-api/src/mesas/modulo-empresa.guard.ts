import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';
import { TipoModuloEmpresa } from '@prisma/client';

import type {
  RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Identifica qual modulo opcional uma rota exige.
 *
 * Este metadado sera aplicado ao controller
 * ou metodo protegido em uma etapa posterior.
 */
const CHAVE_MODULO_EMPRESA = 'gc:modulo-empresa';

/**
 * Declara o modulo exigido por uma rota.
 *
 * Exemplo futuro:
 *
 * @RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
 *
 * O decorator somente identifica a funcionalidade.
 * A autorizacao e executada pelo ModuloEmpresaGuard.
 */
export const RequerModuloEmpresa = (
  modulo: TipoModuloEmpresa,
) => SetMetadata(CHAVE_MODULO_EMPRESA, modulo);

@Injectable()
export class ModuloEmpresaGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  /**
   * Autoriza somente empresas que possuem
   * habilitacao explicita para o modulo.
   *
   * Este guard deve ser executado DEPOIS
   * do JwtAuthGuard, que autentica o usuario
   * e confirma sua empresa no banco.
   *
   * Nao utiliza empresaId informado pelo frontend.
   */
  async canActivate(
    contexto: ExecutionContext,
  ): Promise<boolean> {
    const modulo =
      this.reflector.getAllAndOverride<TipoModuloEmpresa>(
        CHAVE_MODULO_EMPRESA,
        [
          contexto.getHandler(),
          contexto.getClass(),
        ],
      );

    /*
     * Falha fechada:
     *
     * Se o guard for utilizado em uma rota
     * sem modulo declarado ou com um valor
     * desconhecido, o acesso sera negado.
     */
    if (
      !modulo ||
      !Object.values(TipoModuloEmpresa).includes(modulo)
    ) {
      throw new ForbiddenException(
        'Modulo da rota nao configurado.',
      );
    }

    const requisicao = contexto
      .switchToHttp()
      .getRequest<RequisicaoAutenticada>();

    /*
     * A identidade deve ter sido validada
     * previamente pelo JwtAuthGuard.
     */
    const empresaId = requisicao.user?.empresaId;
    const usuarioId = requisicao.user?.sub;

    if (
      typeof empresaId !== 'string' ||
      empresaId.length === 0 ||
      typeof usuarioId !== 'string' ||
      usuarioId.length === 0
    ) {
      throw new UnauthorizedException(
        'Identidade empresarial nao autenticada.',
      );
    }

    /*
     * A consulta usa a chave composta
     * empresaId + modulo.
     *
     * Ausencia de registro equivale a
     * funcionalidade desabilitada.
     *
     * Sem cache nesta primeira versao:
     * cada nova requisicao consulta a
     * configuracao atual do PostgreSQL.
     */
    const configuracao =
      await this.prisma.empresaModulo.findUnique({
        where: {
          empresaId_modulo: {
            empresaId,
            modulo,
          },
        },
        select: {
          habilitado: true,
        },
      });

    if (configuracao?.habilitado !== true) {
      throw new ForbiddenException(
        'Este modulo nao esta habilitado para sua empresa.',
      );
    }

    return true;
  }
}
