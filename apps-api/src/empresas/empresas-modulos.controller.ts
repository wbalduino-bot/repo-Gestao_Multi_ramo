import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Req,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

import {
  AdminPlataformaGuard,
  type RequisicaoAdminPlataforma,
} from '../admin-plataforma/guards/admin-plataforma.guard.js';

import {
  AlterarModuloEmpresaDto,
} from './dto/alterar-modulo-empresa.dto.js';

import {
  EmpresaModuloService,
} from './empresa-modulo.service.js';

/**
 * Gerenciamento das funcionalidades opcionais
 * contratadas por cada empresa da plataforma.
 *
 * Somente administradores globais do SaaS
 * podem acessar estas rotas.
 *
 * Administradores empresariais comuns nao
 * possuem permissao para habilitar modulos.
 */
@Controller('empresas/:id/modulos')
@UseGuards(AdminPlataformaGuard)
export class EmpresasModulosController {
  constructor(
    private readonly modulos: EmpresaModuloService,
  ) {}

  /**
   * Recupera a identidade administrativa
   * validada pelo AdminPlataformaGuard.
   *
   * Nunca aceita administradorId enviado
   * no corpo ou na URL.
   */
  private obterAdministradorId(
    requisicao: RequisicaoAdminPlataforma,
  ): string {
    const administradorId = requisicao.user?.sub;

    if (!administradorId) {
      throw new UnauthorizedException(
        'Identidade administrativa nao encontrada.',
      );
    }

    return administradorId;
  }

  /**
   * Consulta as funcionalidades disponiveis
   * para a empresa informada.
   *
   * Modulos sem registro de configuracao
   * sao apresentados como desabilitados.
   */
  @Get()
  listar(
    @Req() requisicao: RequisicaoAdminPlataforma,
    @Param('id', new ParseUUIDPipe()) empresaId: string,
  ) {
    return this.modulos.listar(
      this.obterAdministradorId(requisicao),
      empresaId,
    );
  }

  /**
   * Habilita ou desabilita um modulo.
   *
   * O parametro modulo deve corresponder
   * a um valor reconhecido pelo enum Prisma.
   *
   * A validacao local do corpo protege esta
   * rota mesmo sem ValidationPipe global.
   *
   * O servico executa a alteracao e a
   * auditoria na mesma transacao.
   */
  @Patch(':modulo')
  alterarHabilitacao(
    @Req() requisicao: RequisicaoAdminPlataforma,

    @Param('id', new ParseUUIDPipe())
    empresaId: string,

    @Param('modulo', new ParseEnumPipe(TipoModuloEmpresa))
    modulo: TipoModuloEmpresa,

    @Body(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }))
    dto: AlterarModuloEmpresaDto,
  ) {
    return this.modulos.alterarHabilitacao(
      this.obterAdministradorId(requisicao),
      empresaId,
      modulo,
      dto.habilitado,
    );
  }
}
