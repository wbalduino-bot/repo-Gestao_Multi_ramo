import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  RequestMethod,
} from '@nestjs/common';

import {
  DestinoProducao,
  StatusItemPedido,
} from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import {
  ModuloEmpresaGuard,
} from './modulo-empresa.guard.js';

import {
  EntregaDiretaController,
} from './entrega-direta.controller.js';

import type {
  EntregaDiretaService,
} from './entrega-direta.service.js';

import { MesasModule } from './mesas.module.js';

/**
 * Testa o contrato do controller sem inicializar NestJS,
 * conectar ao PostgreSQL ou modificar dados.
 *
 * As regras transacionais sao responsabilidade do
 * EntregaDiretaService, ja testado separadamente.
 */
describe('EntregaDiretaController', () => {
  const EMPRESA = 'empresa-1';
  const OPERADOR = 'usuario-1';
  const COMANDA = 'comanda-1';
  const ITEM = 'item-1';

  const resposta = {
    itemId: ITEM,
    pedidoId: 'pedido-1',
    comandaId: COMANDA,
    destinoProducao:
      DestinoProducao.ENTREGA_DIRETA,
    statusAnterior: StatusItemPedido.PENDENTE,
    status: StatusItemPedido.ENTREGUE,
  };

  /**
   * Simula somente a identidade ja autenticada.
   *
   * Este teste nao substitui a validacao HTTP real
   * dos guards, que sera feita no E2E.
   */
  function requisicao(
    perfil = 'GARCOM',
    empresaId = EMPRESA,
    operadorId = OPERADOR,
  ): RequisicaoAutenticada {
    return {
      user: {
        sub: operadorId,
        empresaId,
        perfil,
      },
    } as unknown as RequisicaoAutenticada;
  }

  /**
   * Substitui apenas a chamada ao servico.
   * Nenhum provider real e inicializado.
   */
  function preparar() {
    const confirmarEntrega = vi.fn()
      .mockResolvedValue(resposta);

    const service = {
      confirmarEntrega,
    } as unknown as EntregaDiretaService;

    const controller = new EntregaDiretaController(
      service,
    );

    return {
      controller,
      confirmarEntrega,
    };
  }

  it('registra o caminho PATCH de entrega direta', () => {
    const metodo =
      EntregaDiretaController.prototype
        .confirmarEntrega;

    expect(
      Reflect.getMetadata(
        'path',
        EntregaDiretaController,
      ),
    ).toBe('comandas');

    expect(
      Reflect.getMetadata('path', metodo),
    ).toBe(
      ':comandaId/itens/:itemId/entrega-direta',
    );

    expect(
      Reflect.getMetadata('method', metodo),
    ).toBe(RequestMethod.PATCH);
  });

  it('declara os guards de autenticacao e modulo', () => {
    /*
     * A ordem importa: primeiro valida o JWT,
     * depois verifica a habilitacao empresarial.
     */
    const guards = Reflect.getMetadata(
      '__guards__',
      EntregaDiretaController,
    );

    expect(guards).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);
  });

  it('registra controller e servico no MesasModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      MesasModule,
    ) as unknown[];

    const providers = Reflect.getMetadata(
      'providers',
      MesasModule,
    ) as unknown[];

    expect(controllers).toContain(
      EntregaDiretaController,
    );

    expect(
      providers.some(
        (provider) =>
          typeof provider === 'function' &&
          provider.name === 'EntregaDiretaService',
      ),
    ).toBe(true);
  });

  it('encaminha a empresa e o operador da sessao', async () => {
    const {
      controller,
      confirmarEntrega,
    } = preparar();

    const resultado = await controller.confirmarEntrega(
      requisicao(),
      COMANDA,
      ITEM,
    );

    expect(confirmarEntrega).toHaveBeenCalledTimes(1);

    expect(confirmarEntrega).toHaveBeenCalledWith(
      EMPRESA,
      OPERADOR,
      COMANDA,
      ITEM,
    );

    expect(resultado).toEqual(resposta);
  });

  it.each([
    'GARCOM',
    'ATENDENTE',
    'CAIXA',
    'GERENTE',
    'ADMINISTRADOR',
  ])(
    'encaminha a identidade autenticada do perfil %s',
    async (perfil) => {
      const {
        controller,
        confirmarEntrega,
      } = preparar();

      await controller.confirmarEntrega(
        requisicao(perfil),
        COMANDA,
        ITEM,
      );

      /*
       * O controller nao modifica a identidade.
       * A autorizacao real continua nos guards
       * e nas validacoes do servico.
       */
      expect(confirmarEntrega).toHaveBeenCalledWith(
        EMPRESA,
        OPERADOR,
        COMANDA,
        ITEM,
      );
    },
  );

  it('nao substitui a empresa pela de outra sessao', async () => {
    const {
      controller,
      confirmarEntrega,
    } = preparar();

    await controller.confirmarEntrega(
      requisicao(
        'GARCOM',
        'empresa-2',
        'usuario-2',
      ),
      COMANDA,
      ITEM,
    );

    expect(confirmarEntrega).toHaveBeenCalledWith(
      'empresa-2',
      'usuario-2',
      COMANDA,
      ITEM,
    );

    expect(confirmarEntrega).not.toHaveBeenCalledWith(
      EMPRESA,
      OPERADOR,
      COMANDA,
      ITEM,
    );
  });

  it.each([
    [
      'conflito de entrega',
      new ConflictException('Entrega nao permitida.'),
    ],
    [
      'item nao encontrado',
      new NotFoundException('Item nao encontrado.'),
    ],
    [
      'operador sem acesso',
      new ForbiddenException('Acesso negado.'),
    ],
  ])(
    'propaga %s sem transformar o erro',
    async (_cenario, excecao) => {
      const {
        controller,
        confirmarEntrega,
      } = preparar();

      confirmarEntrega.mockRejectedValueOnce(excecao);

      await expect(
        controller.confirmarEntrega(
          requisicao(),
          COMANDA,
          ITEM,
        ),
      ).rejects.toBe(excecao);

      expect(confirmarEntrega)
        .toHaveBeenCalledTimes(1);
    },
  );
});
