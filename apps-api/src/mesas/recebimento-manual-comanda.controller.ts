import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { TipoModuloEmpresa } from '@prisma/client';
import { JwtAuthGuard, type RequisicaoAutenticada } from '../auth/strategies/jwt.strategy.js';
import { ModuloEmpresaGuard, RequerModuloEmpresa } from './modulo-empresa.guard.js';
import { RecebimentoManualComandaService } from './recebimento-manual-comanda.service.js';

/** Entradas unknown são validadas estritamente no serviço, sem conversão de valores. */
@Controller('comandas')
@RequerModuloEmpresa(TipoModuloEmpresa.MESAS_COMANDAS)
@UseGuards(JwtAuthGuard, ModuloEmpresaGuard)
export class RecebimentoManualComandaController {
  constructor(private readonly recebimentos: RecebimentoManualComandaService) {}

  @Get('recebimentos')
  @Header('Cache-Control', 'no-store')
  listar(@Req() req: RequisicaoAutenticada) {
    return this.recebimentos.listar(req.user.empresaId, req.user.sub);
  }

  @Get('recebimentos/comprovante/:vendaId')
  @Header('Cache-Control', 'no-store')
  comprovante(@Req() req: RequisicaoAutenticada, @Param('vendaId', new ParseUUIDPipe()) id: string) {
    return this.recebimentos.comprovante(req.user.empresaId, req.user.sub, id);
  }

  @Post(':comandaId/reservar-recebimento')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reservar(@Req() req: RequisicaoAutenticada, @Param('comandaId', new ParseUUIDPipe()) id: string, @Body() entrada: unknown) {
    return this.recebimentos.reservar(req.user.empresaId, req.user.sub, id.toLowerCase(), entrada);
  }

  @Post(':comandaId/liberar-recebimento')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  liberar(@Req() req: RequisicaoAutenticada, @Param('comandaId', new ParseUUIDPipe()) id: string, @Body() entrada: unknown) {
    return this.recebimentos.liberar(req.user.empresaId, req.user.sub, id.toLowerCase(), entrada);
  }
}
