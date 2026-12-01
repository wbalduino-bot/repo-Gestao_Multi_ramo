import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import {
  CriarPedidoDto,
} from './dto/criar-pedido.dto.js';

import {
  ModuloEmpresaGuard,
  RequerModuloEmpresa,
} from './modulo-empresa.guard.js';

import { PedidosService } from './pedidos.service.js';

/**
 * Controlador de pedidos vinculados a comandas.
 *
 * A autenticacao empresarial deve acontecer antes
 * da verificacao de habilitacao do modulo.
 *
 * Empresa e atendente sao identificados
 * exclusivamente pela sessao autenticada.
 */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class PedidosController {
  constructor(
    private readonly pedidos: PedidosService,
  ) {}

  /**
   * Lanca um pedido na comanda informada.
   *
   * O acesso inclui os perfis operacionais,
   * como GARCOM e ATENDENTE.
   *
   * A validacao dos itens, dos valores,
   * da comanda e da idempotencia ocorre
   * no PedidosService.
   */
  /**
   * Consulta todos os pedidos e o total da comanda.
   *
   * A empresa vem exclusivamente da sessao autenticada.
   * A consulta nao altera pedidos, estoque ou pagamentos.
   */
  @Get(':id/resumo')
  consultarResumo(
    @Req() req: RequisicaoAutenticada,
    @Param('id', new ParseUUIDPipe()) comandaId: string,
  ) {
    return this.pedidos.consultarResumo(
      req.user.empresaId,
      comandaId,
    );
  }

  @Post(':id/pedidos')
  lancar(
    @Req() req: RequisicaoAutenticada,
    @Param('id', new ParseUUIDPipe()) comandaId: string,
    @Body() dto: CriarPedidoDto,
  ) {
    return this.pedidos.lancar(
      req.user.empresaId,
      req.user.sub,
      comandaId,
      dto,
    );
  }
}
