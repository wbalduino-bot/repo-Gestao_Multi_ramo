import 'reflect-metadata';

import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TipoModuloEmpresa } from '@prisma/client';

import { describe, expect, it, vi } from 'vitest';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { MesasModule } from './mesas.module.js';

import {
  ModuloEmpresaGuard,
} from './modulo-empresa.guard.js';

import {
  PedidosController,
} from './pedidos.controller.js';

/*
 * Importacao normal, nao "import type".
 *
 * O teste verifica a referencia da classe
 * registrada no container de injecao do NestJS.
 * Por isso, PedidosService precisa existir
 * durante a execucao do JavaScript.
 */
import { PedidosService } from './pedidos.service.js';

const empresaId =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const usuarioId =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const comandaId =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const produtoId =
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const chaveOperacao =
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

/**
 * Simula a identidade ja confirmada pelo JWT.
 * Os testes de autenticacao real serao feitos
 * posteriormente na homologacao HTTP.
 */
function requisicao(
  perfil = 'GARCOM',
): RequisicaoAutenticada {
  return {
    user: {
      empresaId,
      sub: usuarioId,
      perfil,
    },
  } as unknown as RequisicaoAutenticada;
}

function pedido() {
  return {
    chaveOperacao,
    itens: [
      {
        produtoId,
        quantidade: 2,
        observacao: 'Sem cebola',
      },
    ],
  };
}

/**
 * O servico e simulado para nao acessar
 * PostgreSQL, vendas ou estoque.
 */
function prepararController() {
  const pedidos = {
    lancar: vi.fn().mockResolvedValue({
      id: 'pedido-ficticio',
      comandaId,
      total: '25.00',
    }),
  };

  const controller = new PedidosController(
    pedidos as unknown as PedidosService,
  );

  return {
    controller,
    pedidos,
  };
}

describe('PedidosController', () => {
  it('declara MESAS_COMANDAS', () => {
    const reflector = new Reflector();

    const modulo = reflector.getAllAndOverride(
      'gc:modulo-empresa',
      [
        PedidosController.prototype.lancar,
        PedidosController,
      ],
    );

    expect(modulo).toBe(
      TipoModuloEmpresa.MESAS_COMANDAS,
    );
  });

  it('aplica JWT antes do guard de modulo', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      PedidosController,
    );

    expect(guards).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);
  });

  it('declara POST /comandas/:id/pedidos', () => {
    expect(
      Reflect.getMetadata('path', PedidosController),
    ).toBe('comandas');

    const metodo =
      PedidosController.prototype.lancar;

    expect(
      Reflect.getMetadata('path', metodo),
    ).toBe(':id/pedidos');

    expect(
      Reflect.getMetadata('method', metodo),
    ).toBe(RequestMethod.POST);
  });

  it('registra controller e service no MesasModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      MesasModule,
    );

    const providers = Reflect.getMetadata(
      'providers',
      MesasModule,
    );

    expect(controllers).toContain(
      PedidosController,
    );

    // PedidosService e uma classe real neste teste.
    expect(providers).toContain(
      PedidosService,
    );
  });

  it('nao exige GerenciaGuard no lancamento', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      PedidosController.prototype.lancar,
    );

    // Os guards de JWT e modulo sao herdados
    // da declaracao da classe.
    expect(guards).toBeUndefined();
  });

  it('encaminha identidade e pedido ao servico', async () => {
    const { controller, pedidos } =
      prepararController();

    const dados = pedido();

    const resultado = await controller.lancar(
      requisicao('GARCOM'),
      comandaId,
      dados,
    );

    expect(pedidos.lancar).toHaveBeenCalledWith(
      empresaId,
      usuarioId,
      comandaId,
      dados,
    );

    expect(resultado.id).toBe('pedido-ficticio');
  });

  it('usa empresaId do JWT, nao do corpo', async () => {
    const { controller, pedidos } =
      prepararController();

    const dados = {
      ...pedido(),
      empresaId:
        'ffffffff-ffff-4fff-8fff-ffffffffffff',
    };

    await controller.lancar(
      requisicao('ATENDENTE'),
      comandaId,
      dados,
    );

    // O parametro de empresa do servico
    // deve vir sempre da identidade JWT.
    // O DTO rejeitara o campo extra no servico.
    expect(pedidos.lancar).toHaveBeenCalledWith(
      empresaId,
      usuarioId,
      comandaId,
      dados,
    );
  });

  it('propaga erros retornados pelo servico', async () => {
    const { controller, pedidos } =
      prepararController();

    pedidos.lancar.mockRejectedValueOnce(
      new Error('Comanda indisponivel'),
    );

    await expect(
      controller.lancar(
        requisicao(),
        comandaId,
        pedido(),
      ),
    ).rejects.toThrow('Comanda indisponivel');
  });
});
