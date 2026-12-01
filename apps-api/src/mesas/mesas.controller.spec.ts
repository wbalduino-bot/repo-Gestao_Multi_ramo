import 'reflect-metadata';

import { Reflector } from '@nestjs/core';
import { TipoModuloEmpresa } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import {
  GerenciaGuard,
} from '../auth/guards/gerencia.guard.js';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import {
  MesasController,
} from './mesas.controller.js';

import type {
  MesasService,
} from './mesas.service.js';

import {
  ModuloEmpresaGuard,
} from './modulo-empresa.guard.js';

const empresaId =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const usuarioId =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const mesaId =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/**
 * Simula exclusivamente uma requisicao que ja
 * passou pela autenticacao empresarial.
 *
 * A execucao real dos guards pertence ao NestJS.
 * Estes testes verificam seus metadados e o
 * encaminhamento da identidade ao servico.
 */
function requisicao(): RequisicaoAutenticada {
  return {
    user: {
      empresaId,
      sub: usuarioId,
      perfil: 'GARCOM',
    },
  } as unknown as RequisicaoAutenticada;
}

/**
 * O servico e simulado para que os testes
 * nao acessem o PostgreSQL.
 */
function prepararController() {
  const mesas = {
    listar: vi.fn().mockResolvedValue([]),
    criar: vi.fn().mockResolvedValue({
      id: mesaId,
      numero: 5,
    }),
    abrirComanda: vi.fn().mockResolvedValue({
      id: 'comanda-ficticia',
      mesaId,
      status: 'ABERTA',
    }),
  };

  return {
    mesas,
    controller: new MesasController(
      mesas as unknown as MesasService,
    ),
  };
}

describe('MesasController - protecao por modulo', () => {
  it('declara MESAS_COMANDAS para todas as rotas', () => {
    const reflector = new Reflector();

    for (const metodo of [
      MesasController.prototype.listar,
      MesasController.prototype.criar,
      MesasController.prototype.abrirComanda,
    ]) {
      const modulo = reflector.getAllAndOverride(
        'gc:modulo-empresa',
        [metodo, MesasController],
      );

      expect(modulo).toBe(
        TipoModuloEmpresa.MESAS_COMANDAS,
      );
    }
  });

  it('aplica JWT antes do guard de modulo', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      MesasController,
    );

    expect(guards).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);
  });

  it('mantem GerenciaGuard no cadastro de mesas', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      MesasController.prototype.criar,
    );

    expect(guards).toEqual([GerenciaGuard]);
  });

  it('encaminha empresa autenticada na listagem', async () => {
    const { controller, mesas } = prepararController();

    await controller.listar(requisicao());

    expect(mesas.listar)
      .toHaveBeenCalledWith(empresaId);
  });

  it('encaminha empresa, ator e dados no cadastro', async () => {
    const { controller, mesas } = prepararController();

    const dto = {
      numero: 5,
      nome: 'Area externa',
    };

    await controller.criar(requisicao(), dto);

    expect(mesas.criar).toHaveBeenCalledWith(
      empresaId,
      usuarioId,
      dto,
    );
  });

  it('encaminha identidade e mesa na abertura da comanda', async () => {
    const { controller, mesas } = prepararController();

    await controller.abrirComanda(
      requisicao(),
      mesaId,
    );

    expect(mesas.abrirComanda)
      .toHaveBeenCalledWith(
        empresaId,
        usuarioId,
        mesaId,
      );
  });
});
