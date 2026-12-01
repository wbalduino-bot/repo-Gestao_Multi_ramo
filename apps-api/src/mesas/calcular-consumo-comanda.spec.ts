import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  calcularConsumoComanda,
  type ItemConsumoComanda,
  type PedidoConsumoComanda,
} from './calcular-consumo-comanda.js';

/**
 * Testa exclusivamente a consolidacao historica
 * do consumo, sem utilizar Prisma Client,
 * consultas ou gravacoes no banco de dados.
 */
describe('calcularConsumoComanda', () => {
  const empresaId = 'empresa-1';
  const comandaId = 'comanda-1';

  /*
   * Centraliza os dados ficticios para modificar
   * somente as condicoes especificas de cada teste.
   */
  function item(
    alteracoes: Partial<ItemConsumoComanda> = {},
  ): ItemConsumoComanda {
    return {
      id: 'item-1',
      empresaId,
      pedidoId: 'pedido-1',
      produtoId: 'produto-1',
      quantidade: new Prisma.Decimal(2),
      precoUnitario: new Prisma.Decimal(10),
      custoUnitario: new Prisma.Decimal(5),
      subtotal: new Prisma.Decimal(20),
      status: 'ENTREGUE',
      ...alteracoes,
    };
  }

  function pedido(
    alteracoes: Partial<PedidoConsumoComanda> = {},
  ): PedidoConsumoComanda {
    return {
      id: 'pedido-1',
      empresaId,
      comandaId,
      status: 'CONCLUIDO',
      itens: [item()],
      ...alteracoes,
    };
  }

  function calcular(
    pedidos: readonly PedidoConsumoComanda[],
  ) {
    return calcularConsumoComanda(
      empresaId,
      comandaId,
      pedidos,
    );
  }

  it('deve identificar uma comanda sem pedidos', () => {
    const resultado = calcular([]);

    expect(resultado.totalConsumo.eq(0)).toBe(true);
    expect(resultado.temConsumo).toBe(false);
    expect(resultado.todosItensEntregues).toBe(false);
    expect(resultado.itensCobraveis).toEqual([]);
    expect(resultado.quantidadesPorProduto.size).toBe(0);
  });

  it('deve excluir itens cancelados do consumo e do estoque', () => {
    const resultado = calcular([
      pedido({
        status: 'CANCELADO',
        itens: [
          item({ status: 'CANCELADO' }),
        ],
      }),
    ]);

    expect(resultado.totalConsumo.eq(0)).toBe(true);
    expect(resultado.quantidadeItensCancelados).toBe(1);
    expect(resultado.quantidadeItensCobraveis).toBe(0);
    expect(resultado.temConsumo).toBe(false);
    expect(resultado.quantidadesPorProduto.size).toBe(0);
  });

  it('deve preservar precos distintos do mesmo produto', () => {
    /*
     * O mesmo produto foi vendido por dez reais
     * no primeiro pedido e doze no segundo.
     *
     * Os valores comerciais precisam permanecer
     * separados, enquanto o estoque e acumulado.
     */
    const primeiro = item();

    const segundo = item({
      id: 'item-2',
      pedidoId: 'pedido-2',
      quantidade: new Prisma.Decimal(3),
      precoUnitario: new Prisma.Decimal(12),
      custoUnitario: new Prisma.Decimal(6),
      subtotal: new Prisma.Decimal(36),
    });

    const terceiro = item({
      id: 'item-3',
      pedidoId: 'pedido-2',
      produtoId: 'produto-2',
      quantidade: new Prisma.Decimal(2),
      precoUnitario: new Prisma.Decimal(15),
      subtotal: new Prisma.Decimal(30),
    });

    const cancelado = item({
      id: 'item-4',
      pedidoId: 'pedido-2',
      produtoId: 'produto-3',
      status: 'CANCELADO',
    });

    const resultado = calcular([
      pedido({ itens: [primeiro] }),
      pedido({
        id: 'pedido-2',
        itens: [
          segundo,
          terceiro,
          cancelado,
        ],
      }),
    ]);

    expect(resultado.totalConsumo.eq(86)).toBe(true);
    expect(resultado.quantidadeItensCobraveis).toBe(3);
    expect(resultado.quantidadeItensCancelados).toBe(1);
    expect(resultado.quantidadeProdutosDistintos).toBe(2);

    expect(resultado.itensCobraveis).toEqual([
      primeiro,
      segundo,
      terceiro,
    ]);

    expect(
      resultado.quantidadesPorProduto
        .get('produto-1')?.eq(5),
    ).toBe(true);

    expect(
      resultado.quantidadesPorProduto
        .get('produto-2')?.eq(2),
    ).toBe(true);

    expect(
      resultado.quantidadesPorProduto.has('produto-3'),
    ).toBe(false);

    expect(resultado.todosItensEntregues).toBe(true);
  });

  it('deve preservar quantidade fracionaria e arredondamento monetario', () => {
    /*
     * 0,125 multiplicado por 10,04 resulta em 1,255.
     * O subtotal comercial historico e de 1,26.
     */
    const resultado = calcular([
      pedido({
        itens: [
          item({
            quantidade: new Prisma.Decimal('0.125'),
            precoUnitario: new Prisma.Decimal('10.04'),
            subtotal: new Prisma.Decimal('1.26'),
          }),
        ],
      }),
    ]);

    expect(
      resultado.totalConsumo.eq('1.26'),
    ).toBe(true);

    expect(
      resultado.quantidadesPorProduto
        .get('produto-1')?.eq('0.125'),
    ).toBe(true);
  });

  it('deve preservar custo historico ausente sem inventar custo', () => {
    const resultado = calcular([
      pedido({
        itens: [
          item({ custoUnitario: null }),
        ],
      }),
    ]);

    expect(
      resultado.itensCobraveis[0].custoUnitario,
    ).toBeNull();

    expect(resultado.totalConsumo.eq(20)).toBe(true);
  });

  it.each([
    'PENDENTE',
    'EM_PREPARO',
    'PRONTO',
  ] as const)(
    'deve identificar item %s ainda nao entregue',
    (status) => {
      /*
       * A pre-conta inclui o item nao cancelado.
       * O fechamento deve avaliar a pendencia.
       */
      const resultado = calcular([
        pedido({
          itens: [item({ status })],
        }),
      ]);

      expect(resultado.totalConsumo.eq(20)).toBe(true);
      expect(resultado.temConsumo).toBe(true);
      expect(resultado.todosItensEntregues).toBe(false);
      expect(resultado.quantidadeItensNaoEntregues).toBe(1);
    },
  );

  it('deve rejeitar pedido cancelado com item nao cancelado', () => {
    expect(() =>
      calcular([
        pedido({ status: 'CANCELADO' }),
      ]),
    ).toThrow(ConflictException);
  });

  it('deve rejeitar pedido de outra empresa', () => {
    expect(() =>
      calcular([
        pedido({ empresaId: 'empresa-2' }),
      ]),
    ).toThrow(ConflictException);
  });

  it('deve rejeitar pedido de outra comanda', () => {
    expect(() =>
      calcular([
        pedido({ comandaId: 'comanda-2' }),
      ]),
    ).toThrow(ConflictException);
  });

  it('deve rejeitar item de outra empresa ou pedido', () => {
    expect(() =>
      calcular([
        pedido({
          itens: [
            item({ empresaId: 'empresa-2' }),
          ],
        }),
      ]),
    ).toThrow(ConflictException);

    expect(() =>
      calcular([
        pedido({
          itens: [
            item({ pedidoId: 'pedido-2' }),
          ],
        }),
      ]),
    ).toThrow(ConflictException);
  });

  it('deve rejeitar a duplicacao do mesmo item historico', () => {
    /*
     * Produtos iguais sao permitidos, mas o mesmo
     * identificador historico nao pode ser cobrado
     * duas vezes.
     */
    expect(() =>
      calcular([
        pedido({
          itens: [item(), item()],
        }),
      ]),
    ).toThrow(ConflictException);
  });

  it('deve rejeitar a duplicacao do mesmo pedido', () => {
    expect(() =>
      calcular([pedido(), pedido()]),
    ).toThrow(ConflictException);
  });

  /*
   * Simula inconsistencias nos valores persistidos.
   * A rotina nao deve corrigir ou arredondar
   * silenciosamente um registro historico invalido.
   */
  const valoresInvalidos: Array<
    [string, Partial<ItemConsumoComanda>]
  > = [
    [
      'quantidade zero',
      { quantidade: new Prisma.Decimal(0) },
    ],
    [
      'quantidade negativa',
      { quantidade: new Prisma.Decimal(-1) },
    ],
    [
      'quantidade com precisao excessiva',
      { quantidade: new Prisma.Decimal('0.0001') },
    ],
    [
      'quantidade nao numerica',
      { quantidade: new Prisma.Decimal('NaN') },
    ],
    [
      'preco negativo',
      { precoUnitario: new Prisma.Decimal(-10) },
    ],
    [
      'custo negativo',
      { custoUnitario: new Prisma.Decimal(-5) },
    ],
    [
      'subtotal divergente',
      { subtotal: new Prisma.Decimal('19.99') },
    ],
  ];

  it.each(valoresInvalidos)(
    'deve rejeitar %s',
    (_descricao, alteracoes) => {
      expect(() =>
        calcular([
          pedido({
            itens: [item(alteracoes)],
          }),
        ]),
      ).toThrow(ConflictException);
    },
  );

  it('deve distinguir consumo gratuito de comanda vazia', () => {
    /*
     * Um item gratuito continua representando
     * consumo e necessidade de baixa de estoque.
     */
    const resultado = calcular([
      pedido({
        itens: [
          item({
            precoUnitario: new Prisma.Decimal(0),
            subtotal: new Prisma.Decimal(0),
          }),
        ],
      }),
    ]);

    expect(resultado.totalConsumo.eq(0)).toBe(true);
    expect(resultado.temConsumo).toBe(true);
    expect(resultado.todosItensEntregues).toBe(true);
    expect(resultado.quantidadeItensCobraveis).toBe(1);

    expect(
      resultado.quantidadesPorProduto
        .get('produto-1')?.eq(2),
    ).toBe(true);
  });
});
