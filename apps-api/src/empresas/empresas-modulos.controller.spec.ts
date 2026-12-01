import 'reflect-metadata';

import {
  NotFoundException,
  RequestMethod,
  UnauthorizedException,
} from '@nestjs/common';

import {
  TipoModuloEmpresa,
} from '@prisma/client';

import {
  plainToInstance,
} from 'class-transformer';

import {
  validateSync,
} from 'class-validator';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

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

import {
  EmpresasModulosController,
} from './empresas-modulos.controller.js';

import {
  EmpresasModule,
} from './empresas.module.js';

const administradorId =
  '11111111-1111-4111-8111-111111111111';

const empresaId =
  '22222222-2222-4222-8222-222222222222';

const modulo =
  TipoModuloEmpresa.MESAS_COMANDAS;

/**
 * Representa uma identidade administrativa
 * previamente validada pelo guard SaaS.
 */
function requisicao():
  RequisicaoAdminPlataforma {
  return {
    user: {
      sub: administradorId,
      tipo: 'ADMIN_PLATAFORMA',
    },
  } as RequisicaoAdminPlataforma;
}

/**
 * Os testes diretos de controller simulam
 * somente o servico administrativo.
 *
 * Autenticacao e persistencia HTTP reais
 * serao homologadas separadamente.
 */
function preparar() {
  const servico = {
    listar: vi.fn().mockResolvedValue({
      empresaId,
      modulos: [{
        modulo,
        habilitado: false,
      }],
    }),

    alterarHabilitacao: vi.fn().mockResolvedValue({
      empresaId,
      modulo,
      habilitado: true,
      alterado: true,
    }),
  };

  const controller =
    new EmpresasModulosController(
      servico as unknown as EmpresaModuloService,
    );

  return {
    controller,
    servico,
  };
}

describe('EmpresasModulosController', () => {
  it('exige AdminPlataformaGuard na classe', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      EmpresasModulosController,
    );

    expect(guards).toEqual([
      AdminPlataformaGuard,
    ]);
  });

  it('declara as rotas administrativas corretas', () => {
    expect(
      Reflect.getMetadata(
        'path',
        EmpresasModulosController,
      ),
    ).toBe('empresas/:id/modulos');

    const listar =
      EmpresasModulosController.prototype.listar;

    const alterar =
      EmpresasModulosController.prototype.alterarHabilitacao;

    expect(
      Reflect.getMetadata('method', listar),
    ).toBe(RequestMethod.GET);

    expect(
      Reflect.getMetadata('path', alterar),
    ).toBe(':modulo');

    expect(
      Reflect.getMetadata('method', alterar),
    ).toBe(RequestMethod.PATCH);
  });

  it('registra controller e servico no EmpresasModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      EmpresasModule,
    );

    const providers = Reflect.getMetadata(
      'providers',
      EmpresasModule,
    );

    expect(controllers).toContain(
      EmpresasModulosController,
    );

    expect(providers).toContain(
      EmpresaModuloService,
    );
  });

  it('encaminha consulta com identidade administrativa', async () => {
    const { controller, servico } = preparar();

    const resultado = await controller.listar(
      requisicao(),
      empresaId,
    );

    expect(servico.listar)
      .toHaveBeenCalledWith(
        administradorId,
        empresaId,
      );

    expect(resultado.modulos[0].habilitado)
      .toBe(false);
  });

  it('encaminha habilitacao ao servico', async () => {
    const { controller, servico } = preparar();

    const resultado = await controller.alterarHabilitacao(
      requisicao(),
      empresaId,
      modulo,
      { habilitado: true },
    );

    expect(servico.alterarHabilitacao)
      .toHaveBeenCalledWith(
        administradorId,
        empresaId,
        modulo,
        true,
      );

    expect(resultado.alterado).toBe(true);
  });

  it('bloqueia consulta sem identidade administrativa', () => {
    const { controller, servico } = preparar();

    const semIdentidade = {
      user: undefined,
    } as RequisicaoAdminPlataforma;

    expect(() => controller.listar(
      semIdentidade,
      empresaId,
    )).toThrow(UnauthorizedException);

    expect(servico.listar)
      .not.toHaveBeenCalled();
  });

  it('bloqueia alteracao sem identidade administrativa', () => {
    const { controller, servico } = preparar();

    const semIdentidade = {
      user: undefined,
    } as RequisicaoAdminPlataforma;

    expect(() => controller.alterarHabilitacao(
      semIdentidade,
      empresaId,
      modulo,
      { habilitado: true },
    )).toThrow(UnauthorizedException);

    expect(servico.alterarHabilitacao)
      .not.toHaveBeenCalled();
  });

  it('propaga erro de empresa inexistente', async () => {
    const { controller, servico } = preparar();

    servico.listar.mockRejectedValueOnce(
      new NotFoundException(
        'Empresa nao encontrada.',
      ),
    );

    await expect(
      controller.listar(
        requisicao(),
        empresaId,
      ),
    ).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('valida booleano obrigatorio sem aceitar campos extras', () => {
    const validar = (entrada: object) =>
      validateSync(
        plainToInstance(
          AlterarModuloEmpresaDto,
          entrada,
        ),
        {
          whitelist: true,
          forbidNonWhitelisted: true,
        },
      );

    expect(validar({
      habilitado: true,
    })).toHaveLength(0);

    expect(validar({
      habilitado: false,
    })).toHaveLength(0);

    expect(validar({
      habilitado: 'true',
    })).not.toHaveLength(0);

    expect(validar({}))
      .not.toHaveLength(0);

    expect(validar({
      habilitado: true,
      administradorId,
    })).not.toHaveLength(0);
  });
});
