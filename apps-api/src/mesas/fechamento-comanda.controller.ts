import {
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
  ValidationPipe,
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
  FecharComandaDto,
} from './dto/fechar-comanda.dto.js';

import {
  FechamentoComandaService,
} from './fechamento-comanda.service.js';

/**
 * Disponibiliza o fechamento comercial de comandas.
 *
 * Exige autenticacao empresarial antes de verificar
 * a habilitacao do modulo de mesas.
 *
 * Empresa e operador sao identificados exclusivamente
 * pela sessao autenticada, nunca pelo corpo da requisicao.
 */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class FechamentoComandaController {
  constructor(
    private readonly fechamento: FechamentoComandaService,
  ) {}

  /**
   * Confirma um recebimento informado pelo operador.
   *
   * O backend revalida a conta e executa a transacao
   * de venda, estoque, lotes, auditoria e encerramento.
   *
   * A chave da operacao deve ser preservada pelo
   * frontend durante reenvios da mesma tentativa.
   *
   * HTTP 200 representa tanto um novo fechamento
   * quanto a recuperacao de um fechamento existente.
   *
   * Nenhuma cobranca bancaria externa e executada.
   */
  @Post(':comandaId/fechar')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  fechar(
    @Req() req: RequisicaoAutenticada,

    @Param('comandaId', new ParseUUIDPipe())
    comandaId: string,

    /*
     * Reforca a validacao local do contrato comercial.
     *
     * Campos desconhecidos devem ser rejeitados.
     * Valores monetarios textuais e confirmacoes
     * booleanas nao devem sofrer conversao implicita.
     */
    @Body(new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      transformOptions: {
        enableImplicitConversion: false,
      },
      validationError: {
        target: false,
        value: false,
      },
    }))
    dto: FecharComandaDto,
  ) {
    return this.fechamento.fechar(
      req.user.empresaId,
      req.user.sub,
      comandaId,
      dto,
    );
  }
}
