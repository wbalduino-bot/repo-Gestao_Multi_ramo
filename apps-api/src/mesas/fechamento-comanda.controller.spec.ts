import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  ParseUUIDPipe,
  RequestMethod,
  ValidationPipe,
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
  FecharComandaDto,
} from './dto/fechar-comanda.dto.js';

import {
  FechamentoComandaController,
} from './fechamento-comanda.controller.js';

import {
  FechamentoComandaService,
} from './fechamento-comanda.service.js';

import {
  prepararOperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

import { MesasModule } from './mesas.module.js';

/**
 * Homologa o contrato HTTP do fechamento comercial
 * sem inicializar a aplicacao ou acessar o PostgreSQL.
 *
 * Os testes de execucao real dos guards e do rollback
 * permanecem reservados para a homologacao E2E.
 */
describe('FechamentoComandaController', () => {
  const EMPRESA = 'empresa-1';
  const USUARIO = 'usuario-1';

  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  const CHAVE =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const resposta = {
    comandaId: COMANDA,
    mesaId: 'mesa-1',
    vendaId: 'venda-1',
    status: 'ENCERRADA',
    formaPagamento: 'DINHEIRO',
    total: '56.00',
    valorRecebido: '100.00',
    troco: '44.00',
    encerradaEm: new Date(
      '2026-11-30T15:00:00Z',
    ),
  };

  function entrada(
    alteracoes: Record<string, unknown> = {},
  ) {
    return {
      chaveOperacao: CHAVE,
      versaoConta: 'a'.repeat(64),
      formaPagamento: 'DINHEIRO',
      recebimentoConfirmado: true,
      valorRecebido: '100.00',
      ...alteracoes,
    };
  }

  function requisicao(
    perfil = 'CAIXA',
    empresaId = EMPRESA,
    usuarioId = USUARIO,
  ): RequisicaoAutenticada {
    return {
      user: {
        sub: usuarioId,
        empresaId,
        perfil,
      },
    } as unknown as RequisicaoAutenticada;
  }

  /*
   * Substitui somente o servico responsavel
   * pela transacao comercial.
   */
  function preparar() {
    const fechar = vi.fn()
      .mockResolvedValue(resposta);

    const service = {
      fechar,
    } as unknown as FechamentoComandaService;

    return {
      controller:
        new FechamentoComandaController(service),
      fechar,
    };
  }

  /*
   * Inspeciona os metadados efetivamente registrados
   * pelo NestJS, sem executar metodos desacoplados.
   */
  function obterMetodo() {
    const metodo = Object.getOwnPropertyDescriptor(
      FechamentoComandaController.prototype,
      'fechar',
    )?.value as unknown;

    if (typeof metodo !== 'function') {
      throw new Error(
        'Metodo de fechamento nao localizado.',
      );
    }

    return metodo;
  }

  function obterParametro(indice: number) {
    const parametros = Reflect.getMetadata(
      '__routeArguments__',
      FechamentoComandaController,
      'fechar',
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
      entrada => entrada.index === indice,
    );

    if (!parametro) {
      throw new Error(
        'Parametro da rota nao localizado.',
      );
    }

    return parametro;
  }

  async function validarCorpo(
    dados: unknown,
  ): Promise<FecharComandaDto> {
    const pipe = obterParametro(2).pipes[0];

    expect(pipe).toBeInstanceOf(ValidationPipe);

    if (!(pipe instanceof ValidationPipe)) {
      throw new Error(
        'ValidationPipe nao localizado.',
      );
    }

    return await pipe.transform(
      dados,
      {
        type: 'body',
        metatype: FecharComandaDto,
      },
    ) as FecharComandaDto;
  }

  it('deve registrar a rota POST de fechamento com HTTP 200 e sem cache', () => {
    const metodo = obterMetodo();

    expect(
      Reflect.getMetadata(
        'path',
        FechamentoComandaController,
      ),
    ).toBe('comandas');

    expect(
      Reflect.getMetadata('path', metodo),
    ).toBe(':comandaId/fechar');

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

  it('deve exigir autenticacao e modulo de mesas na ordem correta', () => {
    expect(
      Reflect.getMetadata(
        '__guards__',
        FechamentoComandaController,
      ),
    ).toEqual([
      JwtAuthGuard,
      ModuloEmpresaGuard,
    ]);

    expect(
      Reflect.getMetadata(
        'gc:modulo-empresa',
        FechamentoComandaController,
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
      FechamentoComandaController,
    );

    expect(providers).toContain(
      FechamentoComandaService,
    );
  });

  it('deve validar o identificador UUID da comanda', async () => {
    const parametro = obterParametro(1);

    expect(parametro.data).toBe('comandaId');

    const pipe = parametro.pipes[0];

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
      pipe.transform(
        'comanda-invalida',
        metadados,
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('deve validar o DTO real de pagamento em dinheiro', async () => {
    const dto = await validarCorpo(entrada());

    expect(dto).toBeInstanceOf(
      FecharComandaDto,
    );

    expect(
      prepararOperacaoFechamentoComanda(
        COMANDA,
        dto,
      ).valorRecebido,
    ).toBe('100.00');
  });

  it('deve validar PIX sem inserir valor recebido artificialmente', async () => {
    const dto = await validarCorpo({
      chaveOperacao: CHAVE,
      versaoConta: 'a'.repeat(64),
      formaPagamento: 'PIX',
      recebimentoConfirmado: true,
    });

    expect(
      prepararOperacaoFechamentoComanda(
        COMANDA,
        dto,
      ).valorRecebido,
    ).toBeNull();
  });

  it.each([
    'empresaId',
    'usuarioId',
    'total',
    'itens',
  ])(
    'deve rejeitar campo comercial desconhecido %s',
    async campo => {
      await expect(
        validarCorpo(
          entrada({
            [campo]: 'valor-indevido',
          }),
        ),
      ).rejects.toBeInstanceOf(
        BadRequestException,
      );
    },
  );

  it('deve rejeitar confirmacao booleana enviada como texto', async () => {
    await expect(
      validarCorpo(
        entrada({
          recebimentoConfirmado: 'true',
        }),
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('deve rejeitar valor recebido enviado como numero', async () => {
    await expect(
      validarCorpo(
        entrada({
          valorRecebido: 100,
        }),
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('deve encaminhar a identidade autenticada e devolver o fechamento', async () => {
    const {
      controller,
      fechar,
    } = preparar();

    const dto = await validarCorpo(entrada());

    const resultado = await controller.fechar(
      requisicao(),
      COMANDA,
      dto,
    );

    expect(
      fechar,
    ).toHaveBeenCalledExactlyOnceWith(
      EMPRESA,
      USUARIO,
      COMANDA,
      dto,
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
    'deve preservar a sessao autenticada do perfil %s',
    async perfil => {
      const {
        controller,
        fechar,
      } = preparar();

      const dto = await validarCorpo(entrada());

      /*
       * Confere o encaminhamento da identidade.
       * A autorizacao HTTP real continua a cargo
       * dos guards e da validacao do usuario.
       */
      await controller.fechar(
        requisicao(perfil),
        COMANDA,
        dto,
      );

      expect(
        fechar,
      ).toHaveBeenCalledExactlyOnceWith(
        EMPRESA,
        USUARIO,
        COMANDA,
        dto,
      );
    },
  );

  it('deve preservar a empresa de outra sessao autenticada', async () => {
    const {
      controller,
      fechar,
    } = preparar();

    const dto = await validarCorpo(entrada());

    await controller.fechar(
      requisicao(
        'CAIXA',
        'empresa-2',
        'usuario-2',
      ),
      COMANDA,
      dto,
    );

    expect(
      fechar,
    ).toHaveBeenCalledExactlyOnceWith(
      'empresa-2',
      'usuario-2',
      COMANDA,
      dto,
    );
  });

  it.each([
    new BadRequestException(
      'Pagamento invalido.',
    ),
    new ConflictException({
      codigo: 'CONTA_ALTERADA',
      message: 'Conta alterada.',
    }),
    new ForbiddenException(
      'Usuario nao autorizado.',
    ),
    new NotFoundException(
      'Comanda nao localizada.',
    ),
  ])(
    'deve preservar as excecoes comerciais',
    async excecao => {
      const {
        controller,
        fechar,
      } = preparar();

      const dto = await validarCorpo(entrada());

      fechar.mockRejectedValueOnce(excecao);

      await expect(
        controller.fechar(
          requisicao(),
          COMANDA,
          dto,
        ),
      ).rejects.toBe(excecao);

      expect(fechar).toHaveBeenCalledTimes(1);
    },
  );

  it('deve recuperar resposta idempotente sem modificar o contrato comercial', async () => {
    const {
      controller,
      fechar,
    } = preparar();

    const dto = await validarCorpo(entrada());

    const primeira = await controller.fechar(
      requisicao(),
      COMANDA,
      dto,
    );

    const segunda = await controller.fechar(
      requisicao(),
      COMANDA,
      dto,
    );

    expect(segunda).toEqual(primeira);

    /*
     * O controller preserva a chave original.
     * A deduplicacao persistida pertence ao servico.
     */
    expect(fechar).toHaveBeenCalledTimes(2);

    expect(fechar).toHaveBeenNthCalledWith(
      2,
      EMPRESA,
      USUARIO,
      COMANDA,
      dto,
    );
  });
});
