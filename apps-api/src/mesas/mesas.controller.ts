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

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { TipoModuloEmpresa } from '@prisma/client';

import { MesasService } from './mesas.service.js';

import {
  ModuloEmpresaGuard,
  RequerModuloEmpresa,
} from './modulo-empresa.guard.js';
import { CriarMesaDto } from './dto/criar-mesa.dto.js';
import { GerenciaGuard } from '../auth/guards/gerencia.guard.js';

/**
 * Todas as rotas deste controller exigem o modulo
 * MESAS_COMANDAS habilitado para a empresa autenticada.
 *
 * O JWT deve ser validado antes de consultar a
 * configuracao de funcionalidades da empresa.
 */
@Controller('mesas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class MesasController {
  constructor(private readonly mesas: MesasService) {}

  /**
   * Consulta as mesas da empresa identificada no JWT.
   * O cliente nao pode informar outro empresaId.
   */
  @Get()
  listar(@Req() req: RequisicaoAutenticada) {
    return this.mesas.listar(req.user.empresaId);
  }
  /**
   * Somente ADMINISTRADOR e GERENTE
   * podem cadastrar mesas.
   */
  @Post()
  @UseGuards(GerenciaGuard)
  criar(
    @Req() req: RequisicaoAutenticada,
    @Body() dto: CriarMesaDto,
  ) {
    return this.mesas.criar(
      req.user.empresaId,
      req.user.sub,
      dto,
    );
  }

  /**
   * Abre uma comanda na empresa do usuario.
   * O identificador da empresa vem do JWT.
   *
   * A consulta e permitida a usuarios empresariais
   * autenticados, inclusive garcom e atendente.
   */
  @Post(':id/comandas')
  abrirComanda(
    @Req() req: RequisicaoAutenticada,
    @Param('id', new ParseUUIDPipe()) mesaId: string,
  ) {
    return this.mesas.abrirComanda(
      req.user.empresaId,
      req.user.sub,
      mesaId,
    );
  }
}
