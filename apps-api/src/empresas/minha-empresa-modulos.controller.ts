import {
  Controller,
  Get,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Consulta das funcionalidades opcionais
 * da empresa autenticada.
 *
 * Este controller nao permite habilitar
 * ou desabilitar modulos.
 *
 * O gerenciamento continua exclusivo
 * do administrador da plataforma SaaS.
 */
@Controller('minha-empresa/modulos')
@UseGuards(JwtAuthGuard)
export class MinhaEmpresaModulosController {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Retorna os modulos configurados para
   * a empresa identificada no JWT.
   *
   * Nunca aceita empresaId por parametro,
   * query string ou corpo da requisicao.
   *
   * A ausencia de configuracao equivale
   * a modulo desabilitado.
   */
  @Get()
  async listar(
    @Req() requisicao: RequisicaoAutenticada,
  ) {
    const empresaId = requisicao.user?.empresaId;

    /*
     * A identidade deve ter sido validada
     * pelo JwtAuthGuard antes da consulta.
     *
     * Caso a identidade esteja ausente,
     * a operacao e interrompida.
     */
    if (
      typeof empresaId !== 'string' ||
      empresaId.length === 0
    ) {
      throw new UnauthorizedException(
        'Empresa autenticada nao identificada.',
      );
    }

    /*
     * A consulta fica restrita a empresa
     * autenticada, sem permitir que o
     * frontend escolha outra empresa.
     */
    const configuracoes =
      await this.prisma.empresaModulo.findMany({
        where: {
          empresaId,
        },
        select: {
          modulo: true,
          habilitado: true,
        },
      });

    const estados = new Map(
      configuracoes.map((configuracao) => [
        configuracao.modulo,
        configuracao.habilitado,
      ]),
    );

    /*
     * Somente uma habilitacao explicita
     * torna o modulo disponivel.
     *
     * Este retorno informa o estado
     * ao frontend, mas nao substitui
     * a autorizacao feita pelos guards
     * das rotas operacionais.
     */
    return {
      empresaId,
      modulos: Object.values(TipoModuloEmpresa).map(
        (modulo) => ({
          modulo,
          habilitado: estados.get(modulo) === true,
        }),
      ),
    };
  }
}
