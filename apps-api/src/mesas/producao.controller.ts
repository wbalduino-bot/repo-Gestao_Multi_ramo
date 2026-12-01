import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import {
  ModuloEmpresaGuard,
  RequerModuloEmpresa,
} from './modulo-empresa.guard.js';

import { ProducaoService } from './producao.service.js';
import {
  AtualizarStatusProducaoDto,
} from './dto/atualizar-status-producao.dto.js';

/**
 * Centraliza os pedidos destinados a producao.
 *
 * Apenas usuarios autenticados de empresas com o
 * modulo MESAS_COMANDAS habilitado podem acessar.
 */
@Controller('producao')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class ProducaoController {
  constructor(
    private readonly producao: ProducaoService,
  ) {}

  /**
   * GET /producao/fila?pagina=1
   *
   * A empresa nunca e recebida por parametro:
   * utiliza-se a identidade validada no token.
   */
  @Get('fila')
  consultarFila(
    @Req() req: RequisicaoAutenticada,
    @Query(
      'pagina',
      new DefaultValuePipe(1),
      ParseIntPipe,
    )
    pagina: number,
  ) {
    return this.producao.consultarFila(
      req.user.empresaId,
      pagina,
    );
  }

  /**
   * Atualiza uma etapa individual da producao.
   *
   * Somente a sessao autenticada define empresa e
   * operador. O service confere usuario, comanda,
   * pedido e item antes de qualquer escrita.
   */
  @Patch('itens/:id/status')
  atualizarStatusItem(
    @Req() req: RequisicaoAutenticada,
    @Param('id', new ParseUUIDPipe()) itemId: string,
    @Body() dto: AtualizarStatusProducaoDto,
  ) {
    return this.producao.atualizarStatusItem(
      req.user.empresaId,
      req.user.sub,
      itemId,
      dto?.statusEsperado,
      dto?.novoStatus,
    );
  }

}
