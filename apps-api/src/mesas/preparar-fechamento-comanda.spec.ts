import {
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  type StatusComanda,
} from '@prisma/client';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  prepararFechamentoComanda,
} from './preparar-fechamento-comanda.js';

import {
  type ItemConsumoComanda,
  type PedidoConsumoComanda,
} from './calcular-consumo-comanda.js';

/**
 * Homologa exclusivamente a preparacao comercial.
 *
 * Todos os modelos do Prisma sao simulados.
 * Nenhuma venda, reserva ou movimentacao real
 * de estoque sera realizada nestes testes.
 */
describe('prepararFechamentoComanda', () => {
  const empresaId = 'empresa-1';
  const comandaId = 'comanda-1';
  const produtoId = 'produto-1';
  const saldoId = 'saldo-1';

  const consultarComanda = vi.fn();
  const consultarProdutos = vi.fn();
  const consultarSaldos = vi.fn();
  const consultarLotes = vi.fn();

  /*
   * Disponibiliza somente operacoes de leitura.
   *
   * A rotina nao deve depender de metodos
   * de criacao, atualizacao ou exclusao.
   */
  const banco = {
    comanda: {
      findFirst: consultarComanda,
    },
    produto: {
      findMany: consultarProdutos,
    },
    saldoEstoque: {
      findMany: consultarSaldos,
    },
    loteEstoque: {
      groupBy: consultarLotes,
    },
  } as unknown as Parameters<
    typeof prepararFechamentoComanda
  >[0];

  function decimal(valor: string | number) {
    return new Prisma.Decimal(valor);
  }

  /*
   * Centraliza os dados historicos ficticios.
   *
   * O produto pode aparecer em mais de um pedido
   * com precos comerciais diferentes.
   */
  function item(
    alteracoes: Partial<ItemConsumoComanda> = {},
  ): ItemConsumoComanda {
    return {
      id: 'item-1',
      empresaId,
      pedidoId: 'pedido-1',
      produtoId,
      quantidade: decimal(2),
      precoUnitario: decimal(10),
      custoUnitario: decimal(5),
      subtotal: decimal(20),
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

  interface ComandaSimulada {
    id: string;
    empresaId: string;
    mesaId: string;
    status: StatusComanda;
    abertaEm: Date;
    vendaId: string | null;
    pedidos: PedidoConsumoComanda[];
  }

  function comanda(
    alteracoes: Partial<ComandaSimulada> = {},
  ): ComandaSimulada {
    return {
      id: comandaId,
      empresaId,
      mesaId: 'mesa-1',
      status: 'ABERTA',
      abertaEm: new Date(
        '2026-11-30T12:00:00Z',
      ),
      vendaId: null,
      pedidos: [
        pedido(),
        pedido({
          id: 'pedido-2',
          itens: [
            item({
              id: 'item-2',
              pedidoId: 'pedido-2',
              quantidade: decimal(3),
              precoUnitario: decimal(12),
              custoUnitario: decimal(6),
              subtotal: decimal(36),
            }),
          ],
        }),
      ],
      ...alteracoes,
    };
  }

  function configurarSaldo(
    quantidade: string | number,
  ) {
    consultarSaldos.mockResolvedValue([
      {
        id: saldoId,
        produtoId,
        quantidadeDisponivel: decimal(quantidade),
      },
    ]);
  }

  function configurarLotes(
    quantidade: string | number | null,
  ) {
    consultarLotes.mockResolvedValue([
      {
        produtoId,
        _sum: {
          quantidadeRestante:
            quantidade === null
              ? null
              : decimal(quantidade),
        },
      },
    ]);
  }

  function preparar() {
    return prepararFechamentoComanda(
      banco,
      empresaId,
      comandaId,
    );
  }

  /*
   * Confirma que uma rejeicao antecipada
   * nao realizou consultas desnecessarias.
   */
  function esperarSemConsultaDeEstoque() {
    expect(
      consultarProdutos,
    ).not.toHaveBeenCalled();

    expect(
      consultarSaldos,
    ).not.toHaveBeenCalled();

    expect(
      consultarLotes,
    ).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.resetAllMocks();

    consultarComanda.mockResolvedValue(
      comanda(),
    );

    consultarProdutos.mockResolvedValue([
      {
        id: produtoId,
        empresaId,
        nome: 'Cerveja',
      },
    ]);

    configurarSaldo(19);
    configurarLotes(19);
  });

  it('deve preparar consumo historico com estoque suficiente', async () => {
    /*
     * Dois pedidos do mesmo produto:
     * 2 unidades a R$ 10,00.
     * 3 unidades a R$ 12,00.
     *
     * Total comercial: R$ 56,00.
     * Estoque necessario: 5 unidades.
     */
    const resultado = await preparar();

    expect(resultado.comandaId).toBe(comandaId);
    expect(resultado.mesaId).toBe('mesa-1');
    expect(resultado.status).toBe('ABERTA');

    expect(
      resultado.consumo.totalConsumo.eq(56),
    ).toBe(true);

    expect(
      resultado.consumo.quantidadeItensCobraveis,
    ).toBe(2);

    expect(
      resultado.consumo.quantidadeProdutosDistintos,
    ).toBe(1);

    expect(resultado.estoque).toEqual([
      {
        produtoId,
        produtoNome: 'Cerveja',
        saldoId,
        quantidadeNecessaria: decimal(5),
        quantidadeDisponivel: decimal(19),
        quantidadeDisponivelLotes: decimal(19),
        saldoSuficiente: true,
        lotesSuficientes: true,
        suficiente: true,
      },
    ]);

    expect(resultado.impedimentos).toEqual([]);
    expect(resultado.estoqueSuficiente).toBe(true);
    expect(resultado.aptaParaReceber).toBe(true);

    /*
     * Todas as consultas devem preservar
     * o filtro da empresa autenticada.
     */
    expect(
      consultarComanda,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: {
          id: comandaId,
          empresaId,
        },
      }),
    );

    expect(
      consultarProdutos,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        empresaId,
        id: { in: [produtoId] },
      },
      select: {
        id: true,
        empresaId: true,
        nome: true,
      },
    });

    expect(
      consultarSaldos,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        empresaId,
        produtoId: { in: [produtoId] },
      },
      select: {
        id: true,
        produtoId: true,
        quantidadeDisponivel: true,
      },
    });

    expect(
      consultarLotes,
    ).toHaveBeenCalledExactlyOnceWith({
      by: ['produtoId'],
      where: {
        empresaId,
        produtoId: { in: [produtoId] },
        quantidadeRestante: { gt: 0 },
      },
      _sum: {
        quantidadeRestante: true,
      },
    });
  });

  it('deve identificar comanda vazia sem consultar estoque', async () => {
    consultarComanda.mockResolvedValue(
      comanda({ pedidos: [] }),
    );

    const resultado = await preparar();

    expect(resultado.impedimentos).toEqual([
      'SEM_CONSUMO',
    ]);

    expect(resultado.consumo.temConsumo).toBe(false);
    expect(resultado.aptaParaReceber).toBe(false);
    expect(resultado.estoque).toEqual([]);

    esperarSemConsultaDeEstoque();
  });

  it('deve excluir consumo integralmente cancelado', async () => {
    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            status: 'CANCELADO',
            itens: [
              item({ status: 'CANCELADO' }),
            ],
          }),
        ],
      }),
    );

    const resultado = await preparar();

    expect(
      resultado.consumo.quantidadeItensCancelados,
    ).toBe(1);

    expect(
      resultado.consumo.totalConsumo.eq(0),
    ).toBe(true);

    expect(resultado.impedimentos).toEqual([
      'SEM_CONSUMO',
    ]);

    expect(resultado.aptaParaReceber).toBe(false);

    esperarSemConsultaDeEstoque();
  });

  it('deve distinguir consumo gratuito de comanda vazia', async () => {
    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            itens: [
              item({
                precoUnitario: decimal(0),
                subtotal: decimal(0),
              }),
            ],
          }),
        ],
      }),
    );

    const resultado = await preparar();

    expect(resultado.consumo.temConsumo).toBe(true);

    expect(
      resultado.estoque[0].quantidadeNecessaria.eq(2),
    ).toBe(true);

    expect(resultado.impedimentos).toEqual([
      'CONSUMO_GRATUITO',
    ]);

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it.each([
    'PENDENTE',
    'EM_PREPARO',
    'PRONTO',
  ] as const)(
    'deve impedir recebimento com item %s',
    async status => {
      consultarComanda.mockResolvedValue(
        comanda({
          pedidos: [
            pedido({
              itens: [item({ status })],
            }),
          ],
        }),
      );

      const resultado = await preparar();

      // Preserva o consumo sem confirmar a entrega.
      expect(
        resultado.consumo.totalConsumo.eq(20),
      ).toBe(true);

      expect(resultado.impedimentos).toEqual([
        'ITENS_NAO_ENTREGUES',
      ]);

      expect(resultado.aptaParaReceber).toBe(false);
    },
  );

  it.each([
    'ENCERRADA',
    'CANCELADA',
  ] as const)(
    'deve rejeitar comanda %s',
    async status => {
      consultarComanda.mockResolvedValue(
        comanda({ status }),
      );

      await expect(
        preparar(),
      ).rejects.toBeInstanceOf(ConflictException);

      esperarSemConsultaDeEstoque();
    },
  );

  it('deve rejeitar comanda aberta com venda vinculada', async () => {
    consultarComanda.mockResolvedValue(
      comanda({ vendaId: 'venda-anterior' }),
    );

    await expect(
      preparar(),
    ).rejects.toBeInstanceOf(ConflictException);

    esperarSemConsultaDeEstoque();
  });

  it('deve rejeitar comanda inexistente', async () => {
    consultarComanda.mockResolvedValue(null);

    await expect(
      preparar(),
    ).rejects.toBeInstanceOf(NotFoundException);

    esperarSemConsultaDeEstoque();
  });

  it.each([
    { empresaId: 'empresa-2' },
    { id: 'comanda-2' },
  ])(
    'deve rejeitar identidade divergente da comanda %j',
    async alteracoes => {
      consultarComanda.mockResolvedValue(
        comanda(alteracoes),
      );

      await expect(
        preparar(),
      ).rejects.toBeInstanceOf(NotFoundException);

      esperarSemConsultaDeEstoque();
    },
  );

  it('deve rejeitar item historico com subtotal inconsistente', async () => {
    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            itens: [
              item({ subtotal: decimal('19.99') }),
            ],
          }),
        ],
      }),
    );

    await expect(
      preparar(),
    ).rejects.toBeInstanceOf(ConflictException);

    esperarSemConsultaDeEstoque();
  });

  it('deve rejeitar produto historico nao localizado', async () => {
    consultarProdutos.mockResolvedValue([]);

    await expect(
      preparar(),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(
      consultarSaldos,
    ).not.toHaveBeenCalled();

    expect(
      consultarLotes,
    ).not.toHaveBeenCalled();
  });

  it('deve rejeitar produto pertencente a outra empresa', async () => {
    consultarProdutos.mockResolvedValue([
      {
        id: produtoId,
        empresaId: 'empresa-2',
        nome: 'Produto de outra empresa',
      },
    ]);

    await expect(
      preparar(),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(
      consultarSaldos,
    ).not.toHaveBeenCalled();
  });

  it('deve preservar consumo de produto posteriormente desativado', async () => {
    /*
     * A desativacao nao pode apagar o consumo
     * historico nem substituir seus precos.
     */
    consultarProdutos.mockResolvedValue([
      {
        id: produtoId,
        empresaId,
        nome: 'Cerveja',
        ativo: false,
        preco: decimal(99),
        custo: decimal(80),
      },
    ]);

    const resultado = await preparar();

    expect(
      resultado.consumo.totalConsumo.eq(56),
    ).toBe(true);

    expect(
      resultado.consumo.itensCobraveis[0]
        .custoUnitario?.eq(5),
    ).toBe(true);

    expect(resultado.aptaParaReceber).toBe(true);

    // A consulta nao exige produto atualmente ativo.
    expect(
      consultarProdutos,
    ).toHaveBeenCalledWith({
      where: {
        empresaId,
        id: { in: [produtoId] },
      },
      select: {
        id: true,
        empresaId: true,
        nome: true,
      },
    });
  });

  it('deve impedir baixa acumulada superior ao saldo geral', async () => {
    /*
     * Quatro unidades seriam suficientes para
     * cada pedido isoladamente, mas nao para
     * os dois pedidos que totalizam cinco.
     */
    configurarSaldo(4);

    const resultado = await preparar();

    expect(
      resultado.estoque[0].saldoSuficiente,
    ).toBe(false);

    expect(
      resultado.estoque[0].lotesSuficientes,
    ).toBe(true);

    expect(resultado.impedimentos).toEqual([
      'ESTOQUE_INSUFICIENTE',
    ]);

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve impedir fechamento sem saldo cadastrado', async () => {
    consultarSaldos.mockResolvedValue([]);

    const resultado = await preparar();

    expect(resultado.estoque[0].saldoId).toBeNull();

    expect(
      resultado.estoque[0].quantidadeDisponivel.eq(0),
    ).toBe(true);

    expect(resultado.estoqueSuficiente).toBe(false);

    expect(resultado.impedimentos).toContain(
      'ESTOQUE_INSUFICIENTE',
    );

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve impedir fechamento quando os lotes forem insuficientes', async () => {
    configurarLotes(4);

    const resultado = await preparar();

    expect(
      resultado.estoque[0].saldoSuficiente,
    ).toBe(true);

    expect(
      resultado.estoque[0].lotesSuficientes,
    ).toBe(false);

    expect(resultado.estoqueSuficiente).toBe(false);

    expect(resultado.impedimentos).toContain(
      'ESTOQUE_INSUFICIENTE',
    );

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve impedir fechamento quando nao houver lotes disponiveis', async () => {
    consultarLotes.mockResolvedValue([]);

    const resultado = await preparar();

    expect(
      resultado.estoque[0]
        .quantidadeDisponivelLotes.eq(0),
    ).toBe(true);

    expect(
      resultado.estoque[0].lotesSuficientes,
    ).toBe(false);

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve tratar soma nula dos lotes como indisponibilidade', async () => {
    configurarLotes(null);

    const resultado = await preparar();

    expect(
      resultado.estoque[0]
        .quantidadeDisponivelLotes.eq(0),
    ).toBe(true);

    expect(resultado.estoqueSuficiente).toBe(false);
    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve apresentar impedimentos comerciais simultaneos', async () => {
    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            itens: [
              item({ status: 'PENDENTE' }),
            ],
          }),
        ],
      }),
    );

    configurarSaldo(1);
    configurarLotes(1);

    const resultado = await preparar();

    expect(resultado.impedimentos).toEqual([
      'ITENS_NAO_ENTREGUES',
      'ESTOQUE_INSUFICIENTE',
    ]);

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve rejeitar total superior ao limite monetario da venda', async () => {
    /*
     * Cada item possui subtotal representavel
     * individualmente no banco.
     *
     * A soma dos dois ultrapassa Decimal(14,2).
     */
    const primeiro = item({
      quantidade: decimal('60000000000'),
      precoUnitario: decimal(10),
      subtotal: decimal('600000000000'),
    });

    const segundo = item({
      id: 'item-2',
      quantidade: decimal('60000000000'),
      precoUnitario: decimal(10),
      subtotal: decimal('600000000000'),
    });

    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            itens: [primeiro, segundo],
          }),
        ],
      }),
    );

    await expect(
      preparar(),
    ).rejects.toThrow(
      'O total da comanda excede o limite comercial permitido.',
    );

    esperarSemConsultaDeEstoque();
  });

  it('deve impedir quantidade acumulada superior ao limite de estoque', async () => {
    /*
     * As quantidades individuais sao validas,
     * mas o consumo acumulado ultrapassa
     * a capacidade de Decimal(14,3).
     */
    const primeiro = item({
      quantidade: decimal('60000000000'),
      precoUnitario: decimal('0.01'),
      subtotal: decimal('600000000'),
    });

    const segundo = item({
      id: 'item-2',
      quantidade: decimal('60000000000'),
      precoUnitario: decimal('0.01'),
      subtotal: decimal('600000000'),
    });

    consultarComanda.mockResolvedValue(
      comanda({
        pedidos: [
          pedido({
            itens: [primeiro, segundo],
          }),
        ],
      }),
    );

    configurarSaldo('99999999999.999');
    configurarLotes('120000000000');

    const resultado = await preparar();

    expect(
      resultado.estoque[0]
        .quantidadeNecessaria.eq('120000000000'),
    ).toBe(true);

    expect(
      resultado.estoque[0].saldoSuficiente,
    ).toBe(false);

    expect(resultado.impedimentos).toContain(
      'ESTOQUE_INSUFICIENTE',
    );

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve aceitar estoque exatamente igual ao consumo', async () => {
    configurarSaldo(5);
    configurarLotes(5);

    const resultado = await preparar();

    expect(resultado.estoqueSuficiente).toBe(true);
    expect(resultado.aptaParaReceber).toBe(true);
    expect(resultado.impedimentos).toEqual([]);
  });

  it('deve propagar falha de consulta sem autorizar recebimento', async () => {
    const erro = new Error(
      'Falha simulada na consulta dos lotes.',
    );

    consultarLotes.mockRejectedValue(erro);

    await expect(preparar()).rejects.toBe(erro);
  });
});
