import {
  UnauthorizedException,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import {
  MinhaEmpresaModulosController,
} from './minha-empresa-modulos.controller.js';

const empresaA =
  '11111111-1111-4111-8111-111111111111';

const empresaB =
  '22222222-2222-4222-8222-222222222222';

/**
 * Simula uma requisicao cuja identidade
 * foi previamente validada pelo JWT.
 *
 * O teste nao cria tokens nem acessa
 * o banco de dados permanente.
 */
function requisicao(
  empresaId?: string,
): RequisicaoAutenticada {
  return {
    user: empresaId === undefined
      ? {}
      : { empresaId },
  } as unknown as RequisicaoAutenticada;
}

describe('MinhaEmpresaModulosController', () => {
  const consultarModulos = vi.fn();

  const prisma = {
    empresaModulo: {
      findMany: consultarModulos,
    },
  } as unknown as PrismaService;

  const controller =
    new MinhaEmpresaModulosController(prisma);

  beforeEach(() => {
    consultarModulos.mockReset();
    consultarModulos.mockResolvedValue([]);
  });

  it('exige o JwtAuthGuard no controller', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      MinhaEmpresaModulosController,
    );

    expect(guards).toContain(JwtAuthGuard);
  });

  it('considera desabilitados os modulos sem configuracao', async () => {
    const resultado = await controller.listar(
      requisicao(empresaA),
    );

    expect(resultado).toEqual({
      empresaId: empresaA,
      modulos: Object.values(
        TipoModuloEmpresa,
      ).map((modulo) => ({
        modulo,
        habilitado: false,
      })),
    });

    expect(consultarModulos).toHaveBeenCalledWith({
      where: {
        empresaId: empresaA,
      },
      select: {
        modulo: true,
        habilitado: true,
      },
    });
  });

  it('retorna habilitacao explicita do modulo', async () => {
    consultarModulos.mockResolvedValue([
      {
        modulo: TipoModuloEmpresa.MESAS_COMANDAS,
        habilitado: true,
      },
    ]);

    const resultado = await controller.listar(
      requisicao(empresaA),
    );

    expect(resultado.modulos).toContainEqual({
      modulo: TipoModuloEmpresa.MESAS_COMANDAS,
      habilitado: true,
    });
  });

  it('respeita a desabilitacao explicita', async () => {
    consultarModulos.mockResolvedValue([
      {
        modulo: TipoModuloEmpresa.MESAS_COMANDAS,
        habilitado: false,
      },
    ]);

    const resultado = await controller.listar(
      requisicao(empresaA),
    );

    expect(resultado.modulos).toContainEqual({
      modulo: TipoModuloEmpresa.MESAS_COMANDAS,
      habilitado: false,
    });
  });

  it('consulta cada empresa usando somente sua identidade', async () => {
    consultarModulos
      .mockResolvedValueOnce([
        {
          modulo: TipoModuloEmpresa.MESAS_COMANDAS,
          habilitado: false,
        },
      ])
      .mockResolvedValueOnce([
        {
          modulo: TipoModuloEmpresa.MESAS_COMANDAS,
          habilitado: true,
        },
      ]);

    const resultadoA = await controller.listar(
      requisicao(empresaA),
    );

    const resultadoB = await controller.listar(
      requisicao(empresaB),
    );

    expect(resultadoA.empresaId).toBe(empresaA);
    expect(resultadoB.empresaId).toBe(empresaB);

    expect(resultadoA.modulos).toContainEqual({
      modulo: TipoModuloEmpresa.MESAS_COMANDAS,
      habilitado: false,
    });

    expect(resultadoB.modulos).toContainEqual({
      modulo: TipoModuloEmpresa.MESAS_COMANDAS,
      habilitado: true,
    });

    expect(consultarModulos).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { empresaId: empresaA },
      }),
    );

    expect(consultarModulos).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { empresaId: empresaB },
      }),
    );
  });

  it('rejeita requisicao sem empresa autenticada', async () => {
    await expect(
      controller.listar(requisicao()),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(consultarModulos).not.toHaveBeenCalled();
  });

  it('rejeita identificador empresarial vazio', async () => {
    await expect(
      controller.listar(requisicao('')),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(consultarModulos).not.toHaveBeenCalled();
  });

  it('nao transforma falha do banco em estado desabilitado', async () => {
    consultarModulos.mockRejectedValue(
      new Error('Falha de consulta simulada'),
    );

    await expect(
      controller.listar(requisicao(empresaA)),
    ).rejects.toThrow(
      'Falha de consulta simulada',
    );
  });
});
