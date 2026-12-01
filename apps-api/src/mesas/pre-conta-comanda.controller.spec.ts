import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  PreContaComandaController,
} from './pre-conta-comanda.controller.js';

import {
  PreContaComandaService,
} from './pre-conta-comanda.service.js';

import { MesasModule } from './mesas.module.js';

/**
 * Homologa o contrato do controller sem iniciar
 * a aplicacao HTTP ou conectar ao PostgreSQL.
 *
 * As regras comerciais sao testadas separadamente
 * no servico de pre-conta.
 */
describe('PreContaComandaController', () => {
  const EMPRESA = 'empresa-1';
  const OPERADOR = 'usuario-1';

  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  const resposta = {
    comandaId: COMANDA,
    total: '56.00',
    aptaParaReceber: true,
    versaoConta: 'a'.repeat(64),
    impedimentos: [],
  };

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

  /*
   * Disponibiliza somente o metodo simulado
   * utilizado pelo controller.
   */
  function preparar() {
    const consultar = vi.fn()
      .mockResolvedValue(resposta);

    const service = {
      consultar,
    } as unknown as PreContaComandaService;

    const controller =
      new PreContaComandaController(service);

    return {
      controller,
      consultar,
    };
  }

  /*
   * Recupera o descritor do metodo para inspecionar
   * os metadados NestJS sem executar a funcao
   * desacompanhada da sua instancia.
   *
   * Evita novos avisos de unbound-method.
   */
  function obterMetodo() {
    const metodo = Object.getOwnPropertyDescriptor(
      PreContaComandaController.prototype,
      'consultar',
    )?.value as unknown;

    if (typeof metodo !== 'function') {
      throw new Error(
        'Metodo consultar nao localizado.',
      );
    }

    return metodo;
  }

  it('deve registrar a rota GET de pre-conta', () => {
    const metodo = obterMetodo();

    expect(
      Reflect.getMetadata(
        'path',
        PreContaComandaController,
      ),
    ).toBe('comandas');

    expect(
      Reflect.getMetadata('path', metodo),
    ).toBe(':comandaId/pre-conta');

    expect(
      Reflect.getMetadata('method', metodo),
    ).toBe(RequestMethod.GET);
  });

  it('deve exigir autenticacao e modulo de mesas na ordem correta', () => {
    expect(
      Reflect.getMetadata(
        '__guards__',
        PreContaComandaController,
      ),
    ).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);

    expect(
      Reflect.getMetadata(
        'gc:modulo-empresa',
        PreContaComandaController,
      ),
    ).toBe(
      TipoModuloEmpresa.MESAS_COMANDAS,
    );
  });

  it('deve registrar controller e servico no MesasModule', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      MesasModule,
    ) as unknown[];

    const providers = Reflect.getMetadata(
      'providers',
      MesasModule,
    ) as unknown[];

    expect(controllers).toContain(
      PreContaComandaController,
    );

    expect(providers).toContain(
      PreContaComandaService,
    );
  });

  it('deve validar o parametro da comanda como UUID', async () => {
    /*
     * Confirma que o pipe esta efetivamente
     * associado ao parametro da rota.
     */
    const parametros = Reflect.getMetadata(
      '__routeArguments__',
      PreContaComandaController,
      'consultar',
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
      entrada =>
        entrada.index === 1 &&
        entrada.data === 'comandaId',
    );

    expect(parametro).toBeDefined();

    const pipe = parametro?.pipes[0];

    expect(pipe).toBeInstanceOf(ParseUUIDPipe);

    if (!(pipe instanceof ParseUUIDPipe)) {
      throw new Error(
        'Pipe de validacao UUID ausente.',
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
      pipe.transform(
        'comanda-invalida',
        metadados,
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('deve impedir armazenamento da resposta em cache HTTP', () => {
    const headers = Reflect.getMetadata(
      '__headers__',
      obterMetodo(),
    ) as unknown[];

    expect(headers).toContainEqual({
      name: 'Cache-Control',
      value: 'no-store',
    });
  });

  it('deve encaminhar somente a identidade autenticada e a comanda', async () => {
    const {
      controller,
      consultar,
    } = preparar();

    const resultado = await controller.consultar(
      requisicao(),
      COMANDA,
    );

    expect(
      consultar,
    ).toHaveBeenCalledExactlyOnceWith(
      EMPRESA,
      OPERADOR,
      COMANDA,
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
    'deve encaminhar a sessao do perfil %s',
    async perfil => {
      const {
        controller,
        consultar,
      } = preparar();

      await controller.consultar(
        requisicao(perfil),
        COMANDA,
      );

      /*
       * Os perfis empresariais utilizam o mesmo
       * contrato de consulta.
       *
       * A autorizacao real depende dos guards
       * e da validacao do usuario no servico.
       */
      expect(
        consultar,
      ).toHaveBeenCalledExactlyOnceWith(
        EMPRESA,
        OPERADOR,
        COMANDA,
      );
    },
  );

  it('deve preservar a identidade empresarial de outra sessao', async () => {
    const {
      controller,
      consultar,
    } = preparar();

    await controller.consultar(
      requisicao(
        'CAIXA',
        'empresa-2',
        'usuario-2',
      ),
      COMANDA,
    );

    expect(
      consultar,
    ).toHaveBeenCalledExactlyOnceWith(
      'empresa-2',
      'usuario-2',
      COMANDA,
    );

    expect(
      consultar,
    ).not.toHaveBeenCalledWith(
      EMPRESA,
      OPERADOR,
      COMANDA,
    );
  });

  it.each([
    [
      'comanda nao encontrada',
      new NotFoundException(
        'Comanda nao encontrada.',
      ),
    ],
    [
      'comanda indisponivel',
      new ConflictException(
        'Comanda nao disponivel.',
      ),
    ],
    [
      'operador sem acesso',
      new ForbiddenException(
        'Usuario nao autorizado.',
      ),
    ],
  ])(
    'deve propagar %s sem transformar a excecao',
    async (_cenario, excecao) => {
      const {
        controller,
        consultar,
      } = preparar();

      consultar.mockRejectedValueOnce(excecao);

      await expect(
        controller.consultar(
          requisicao(),
          COMANDA,
        ),
      ).rejects.toBe(excecao);

      expect(
        consultar,
      ).toHaveBeenCalledTimes(1);
    },
  );
});
