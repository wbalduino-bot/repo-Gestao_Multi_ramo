import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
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
  ModuloEmpresaGuard,
  RequerModuloEmpresa,
} from './modulo-empresa.guard.js';

import {
  CancelamentoComandaService,
} from './cancelamento-comanda.service.js';

/**
 * Disponibiliza o cancelamento de comandas vazias.
 *
 * A empresa e o operador sao obtidos exclusivamente
 * da sessao autenticada.
 *
 * O cancelamento nao cria vendas, recebimentos
 * financeiros ou movimentacoes de estoque.
 */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class CancelamentoComandaController {
  constructor(
    private readonly cancelamento:
      CancelamentoComandaService,
  ) {}

  /**
   * Cancela uma comanda que nao possui pedidos.
   *
   * HTTP 200 representa o cancelamento confirmado
   * ou a recuperacao do cancelamento anterior.
   *
   * O servico revalida a identidade, o estado da
   * comanda e a ausencia de pedidos sob bloqueio.
   */
  @Post(':comandaId/cancelar')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  cancelar(
    @Req() req: RequisicaoAutenticada,

    @Param('comandaId', new ParseUUIDPipe())
    comandaId: string,

    @Body() corpo?: unknown,
  ) {
    /*
     * O cancelamento nao possui campos editaveis.
     *
     * Aceita requisicao sem corpo ou objeto vazio,
     * mas rejeita dados comerciais, identificadores
     * de terceiros e outros campos indevidos.
     */
    if (
      corpo !== undefined &&
      (
        corpo === null ||
        typeof corpo !== 'object' ||
        Array.isArray(corpo) ||
        Object.keys(corpo).length !== 0
      )
    ) {
      throw new BadRequestException(
        'O cancelamento não aceita dados no corpo da requisição.',
      );
    }

    return this.cancelamento.cancelar(
      req.user.empresaId,
      req.user.sub,
      comandaId,
    );
  }
}
