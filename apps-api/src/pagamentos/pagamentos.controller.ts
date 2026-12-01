import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  JwtAuthGuard,
} from '../auth/strategies/jwt.strategy.js';

import type {
  RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { PagamentosService } from './pagamentos.service.js';

/**
 * Controlador HTTP de consultas financeiras.
 *
 * Nesta etapa, disponibiliza somente a consulta
 * de operações de pagamento já registradas.
 *
 * Não inicia cobranças, confirma pagamentos,
 * registra vendas ou movimenta estoque.
 */
@Controller('pagamentos')
@UseGuards(JwtAuthGuard)
export class PagamentosController {
  constructor(
    private readonly pagamentosService: PagamentosService,
  ) {}

  /**
   * Consulta uma operação financeira vinculada
   * à empresa e ao usuário autenticados.
   *
   * A identidade é obtida do JWT validado pelo guard.
   * Nunca aceita empresaId ou usuarioId fornecidos
   * livremente pelo frontend.
   *
   * O serviço é responsável pelo isolamento
   * empresarial e pela resposta pública segura.
   */
  @Get('operacoes/:chave')
  async consultarPorOperacao(
    @Req() requisicao: RequisicaoAutenticada,
    @Param('chave', new ParseUUIDPipe()) chave: string,
  ) {
    return this.pagamentosService.consultarAutorizado(
      requisicao.user.empresaId,
      requisicao.user.sub,
      chave,
    );
  }
}
