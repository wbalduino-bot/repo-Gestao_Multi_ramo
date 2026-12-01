import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  ParseUUIDPipe,
  RequestMethod,
} from '@nestjs/common';

import { TipoModuloEmpresa } from '@prisma/client';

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
  CancelamentoComandaController,
} from './cancelamento-comanda.controller.js';

import type {
  CancelamentoComandaService,
} from './cancelamento-comanda.service.js';

import { MesasModule } from './mesas.module.js';

/**
 * Homologa o contrato HTTP do cancelamento
 * sem iniciar a API ou acessar o PostgreSQL.
 *
 * Os guards e a concorrencia reais serao
 * homologados posteriormente em E2E.
 */
describe('CancelamentoComandaController', () => {
  const EMPRESA = 'empresa-1';
  const USUARIO = 'usuario-1';

  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  const resposta = {
    comandaId: COMANDA,
    mesaId: 'mesa-1',
    status: 'CANCELADA',
    vendaId: null,
    encerradaEm: new Date(
      '2026-11-30T15:00:00Z',
    ),
  };

  function requisicao(
    perfil = 'CAIXA',
    empresaId = EMPRESA,
    usuarioId = USUARIO,
  ): RequisicaoAutenticada {
    return {
      user: {
        empresaId,
        sub: usuarioId,
        perfil,
      },
    } as unknown as RequisicaoAutenticada;
  }

  /*
   * Simula somente o servico transacional.
   * A regra de cancelamento ja possui testes proprios.
   */
  function preparar() {
    const cancelar = vi.fn()
      .mockResolvedValue(resposta);

    const service = {
      cancelar,
    } as unknown as CancelamentoComandaService;

    return {
      controller:
        new CancelamentoComandaController(service),
      cancelar,
    };
  }

  function obterMetodo() {
    const metodo = Object.getOwnPropertyDescriptor(
      CancelamentoComandaController.prototype,
      'cancelar',
    )?.value as unknown;

    if (typeof metodo !== 'function') {
      throw new Error(
        'Metodo de cancelamento nao localizado.',
      );
    }

    return metodo;
  }

  it('registra rota POST com HTTP 200 e sem cache', () => {
    const metodo = obterMetodo();

    expect(
      Reflect.getMetadata(
        'path',
        CancelamentoComandaController,
      ),
    ).toBe('comandas');

    expect(
      Reflect.getMetadata('path', metodo),
    ).toBe(':comandaId/cancelar');

    expect(
      Reflect.getMetadata('method', metodo),
    ).toBe(RequestMethod.POST);

    expect(
      Reflect.getMetadata('__httpCode__', metodo),
    ).toBe(HttpStatus.OK);

    expect(
      Reflect.getMetadata('__headers__', metodo),
    ).toContainEqual({
      name: 'Cache-Control',
      value: 'no-store',
    });
  });

  it('exige autenticacao e habilitacao do modulo empresarial', () => {
    expect(
      Reflect.getMetadata(
        '__guards__',
        CancelamentoComandaController,
      ),
    ).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);

    expect(
      Reflect.getMetadata(
        'gc:modulo-empresa',
        CancelamentoComandaController,
      ),
    ).toBe(
      TipoModuloEmpresa.MESAS_COMANDAS,
    );
  });

  it('registra controller e servico no MesasModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      MesasModule,
    ) as unknown[];

    const providers = Reflect.getMetadata(
      'providers',
      MesasModule,
    ) as Array<{ name: string }>;

    expect(controllers).toContain(
      CancelamentoComandaController,
    );

    expect(
      providers.some(
        provider =>
          provider.name === 'CancelamentoComandaService',
      ),
    ).toBe(true);
  });

  it('valida o UUID da comanda pela configuracao real da rota', async () => {
    const parametros = Reflect.getMetadata(
      '__routeArguments__',
      CancelamentoComandaController,
      'cancelar',
    ) as Record<
      string,
      {
        index: number;
        data?: string;
        pipes: unknown[];
      }
    >;

    const parametro = Object.values(
      parametros,
    ).find(
      entrada => entrada.index === 1,
    );

    expect(parametro?.data).toBe('comandaId');

    const pipe = parametro?.pipes[0];

    expect(pipe).toBeInstanceOf(ParseUUIDPipe);

    if (!(pipe instanceof ParseUUIDPipe)) {
      throw new Error(
        'ParseUUIDPipe nao localizado.',
      );
    }

    const metadados = {
      type: 'param' as const,
      data: 'comandaId',
    };

    await expect(
      pipe.transform(COMANDA, metadados),
    ).resolves.toBe(COMANDA);

    await expect(
      pipe.transform('invalido', metadados),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    'ADMINISTRADOR',
    'GERENTE',
    'CAIXA',
    'ATENDENTE',
    'GARCOM',
  ])(
    'preserva a identidade autenticada do perfil %s',
    async perfil => {
      const {
        controller,
        cancelar,
      } = preparar();

      const resultado = await controller.cancelar(
        requisicao(perfil),
        COMANDA,
      );

      expect(cancelar)
        .toHaveBeenCalledExactlyOnceWith(
          EMPRESA,
          USUARIO,
          COMANDA,
        );

      expect(resultado).toEqual(resposta);
    },
  );

  it('preserva empresa e operador de outra sessao', async () => {
    const {
      controller,
      cancelar,
    } = preparar();

    await controller.cancelar(
      requisicao(
        'CAIXA',
        'empresa-2',
        'usuario-2',
      ),
      COMANDA,
    );

    expect(cancelar)
      .toHaveBeenCalledExactlyOnceWith(
        'empresa-2',
        'usuario-2',
        COMANDA,
      );
  });

  it.each([
    undefined,
    {},
  ])(
    'aceita requisicao sem campos adicionais: %j',
    async corpo => {
      const {
        controller,
        cancelar,
      } = preparar();

      await expect(
        controller.cancelar(
          requisicao(),
          COMANDA,
          corpo,
        ),
      ).resolves.toEqual(resposta);

      expect(cancelar)
        .toHaveBeenCalledTimes(1);
    },
  );

  /*
   * Nenhum dado fornecido no corpo pode substituir
   * a identidade autenticada ou a regra comercial.
   */
  it.each([
    { empresaId: 'outra-empresa' },
    { usuarioId: 'outro-usuario' },
    { comandaId: 'outra-comanda' },
    { total: 0 },
    { forcar: true },
    [],
    null,
    'cancelar',
    123,
    false,
  ])(
    'rejeita corpo indevido: %j',
    corpo => {
      const {
        controller,
        cancelar,
      } = preparar();

      expect(() =>
        controller.cancelar(
          requisicao(),
          COMANDA,
          corpo,
        ),
      ).toThrow(BadRequestException);

      expect(cancelar)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    new ConflictException({
      codigo: 'COMANDA_POSSUI_PEDIDOS',
      message: 'Comanda possui pedidos.',
    }),
    new ForbiddenException(
      'Usuario nao autorizado.',
    ),
    new NotFoundException(
      'Comanda nao localizada.',
    ),
  ])(
    'preserva as excecoes comerciais',
    async excecao => {
      const {
        controller,
        cancelar,
      } = preparar();

      cancelar.mockRejectedValueOnce(excecao);

      await expect(
        controller.cancelar(
          requisicao(),
          COMANDA,
        ),
      ).rejects.toBe(excecao);
    },
  );

  it('preserva a resposta de um cancelamento recuperado', async () => {
    const {
      controller,
      cancelar,
    } = preparar();

    const primeiro = await controller.cancelar(
      requisicao(),
      COMANDA,
    );

    const segundo = await controller.cancelar(
      requisicao(),
      COMANDA,
    );

    expect(segundo).toEqual(primeiro);

    /*
     * A deduplicacao pertence ao servico.
     * O controller preserva a identidade original.
     */
    expect(cancelar)
      .toHaveBeenCalledTimes(2);

    expect(cancelar)
      .toHaveBeenNthCalledWith(
        2,
        EMPRESA,
        USUARIO,
        COMANDA,
      );
  });
});
