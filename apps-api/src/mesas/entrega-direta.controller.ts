import {
  Controller,
  Param,
  ParseUUIDPipe,
  Patch,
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

import {
  EntregaDiretaService,
} from './entrega-direta.service.js';

/**
 * Controlador exclusivo de entrega direta.
 *
 * Bebidas e demais produtos sem preparo nao
 * devem utilizar a fila de cozinha ou churrasqueira.
 *
 * Todas as operacoes exigem:
 * - JWT empresarial valido;
 * - modulo MESAS_COMANDAS habilitado;
 * - validacoes transacionais do servico.
 */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class EntregaDiretaController {
  constructor(
    private readonly entregaDireta: EntregaDiretaService,
  ) {}

  /**
   * Confirma a entrega fisica de um item.
   *
   * A empresa e o operador sao identificados
   * exclusivamente pela sessao autenticada.
   *
   * O cliente nao pode determinar a empresa,
   * alterar o estado inicial nem informar o
   * destino do item na requisicao.
   *
   * Somente a transicao PENDENTE -> ENTREGUE
   * para ENTREGA_DIRETA e permitida.
   */
  @Patch(':comandaId/itens/:itemId/entrega-direta')
  confirmarEntrega(
    @Req() req: RequisicaoAutenticada,
    @Param('comandaId', new ParseUUIDPipe()) comandaId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ) {
    return this.entregaDireta.confirmarEntrega(
      req.user.empresaId,
      req.user.sub,
      comandaId,
      itemId,
    );
  }
}
