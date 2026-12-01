import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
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
  PreContaComandaService,
} from './pre-conta-comanda.service.js';

/**
 * Disponibiliza a conferencia comercial de uma
 * comanda antes da confirmacao do pagamento.
 *
 * A autenticacao deve ocorrer antes da verificacao
 * da habilitacao empresarial do modulo de mesas.
 *
 * A empresa e o operador sao recuperados
 * exclusivamente da sessao autenticada.
 */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class PreContaComandaController {
  constructor(
    private readonly preConta: PreContaComandaService,
  ) {}

  /**
   * Consulta o consumo historico e identifica
   * impedimentos para o fechamento comercial.
   *
   * Nao recebe valores, empresa ou operador
   * informados pelo frontend.
   *
   * A resposta nao deve ser armazenada em cache,
   * pois os pedidos e o estoque podem mudar.
   *
   * Esta operacao nao reserva estoque, registra
   * pagamentos ou encerra a comanda.
   */
  @Get(':comandaId/pre-conta')
  @Header('Cache-Control', 'no-store')
  consultar(
    @Req() req: RequisicaoAutenticada,
    @Param('comandaId', new ParseUUIDPipe()) comandaId: string,
  ) {
    return this.preConta.consultar(
      req.user.empresaId,
      req.user.sub,
      comandaId,
    );
  }
}
