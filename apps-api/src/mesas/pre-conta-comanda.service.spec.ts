import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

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
  PreContaComandaService,
} from './pre-conta-comanda.service.js';

import type {
  ItemConsumoComanda,
  PedidoConsumoComanda,
} from './calcular-consumo-comanda.js';

/**
 * Utiliza as rotinas comerciais reais com
 * os modelos do Prisma inteiramente simulados.
 *
 * Nenhum banco de dados ou pagamento real
 * participa desta suite.
 */
describe('PreContaComandaService', () => {
  const empresaId = 'empresa-1';
  const usuarioId = 'usuario-1';
  const comandaId = 'comanda-1';
  const produtoId = 'produto-1';

  const abertaEm = new Date(
    '2026-11-30T12:00:00Z',
  );

  const tx = {
    usuario: {
      findFirst: vi.fn(),
    },
    comanda: {
      findFirst: vi.fn(),
    },
    produto: {
      findMany: vi.fn(),
    },
    saldoEstoque: {
      findMany: vi.fn(),
    },
    loteEstoque: {
      groupBy: vi.fn(),
    },
  };

  const banco = {
    $transaction: vi.fn(),
  };

  const service = new PreContaComandaService(
    banco as unknown as PrismaService,
  );

  function decimal(valor: string | number) {
    return new Prisma.Decimal(valor);
  }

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

  function pedidosPadrao(): PedidoConsumoComanda[] {
    return [
      {
        id: 'pedido-1',
        empresaId,
        comandaId,
        status: 'CONCLUIDO',
        itens: [
          item(),
          item({
            id: 'item-2',
            quantidade: decimal(3),
            precoUnitario: decimal(12),
            subtotal: decimal(36),
          }),
        ],
      },
    ];
  }

  function comanda(
    pedidos = pedidosPadrao(),
  ) {
    return {
      id: comandaId,
      empresaId,
      mesaId: 'mesa-1',
      status: 'ABERTA',
      abertaEm,
      vendaId: null,
      pedidos,
    };
  }

  function consultar() {
    return service.consultar(
      empresaId,
      usuarioId,
      comandaId,
    );
  }

  function configurarSaldo(
    quantidade: number,
  ) {
    tx.saldoEstoque.findMany.mockResolvedValue([
      {
        id: 'saldo-interno-1',
        produtoId,
        quantidadeDisponivel: decimal(quantidade),
      },
    ]);
  }

  function configurarLotes(
    quantidade: number,
  ) {
    tx.loteEstoque.groupBy.mockResolvedValue([
      {
        produtoId,
        _sum: {
          quantidadeRestante: decimal(quantidade),
        },
      },
    ]);
  }

  beforeEach(() => {
    vi.resetAllMocks();

    // Simula uma transacao interativa de leitura.
    banco.$transaction.mockImplementation(
      async (
        executar: (
          cliente: typeof tx,
        ) => Promise<unknown>,
      ) => executar(tx),
    );

    tx.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    tx.comanda.findFirst.mockResolvedValue(
      comanda(),
    );

    tx.produto.findMany.mockResolvedValue([
      {
        id: produtoId,
        empresaId,
        nome: 'Cerveja',
      },
    ]);

    configurarSaldo(19);
    configurarLotes(19);
  });

  it('deve retornar somente os dados comerciais autorizados', async () => {
    const resultado = await consultar();

    /*
     * A igualdade integral da resposta protege
     * contra inclusao acidental de custos e saldos.
     */
    expect(resultado).toEqual({
      comandaId,
      mesaId: 'mesa-1',
      status: 'ABERTA',
      abertaEm,
      versaoConta: expect.stringMatching(
        /^[a-f0-9]{64}$/,
      ),
      total: '56.00',
      quantidadeItensCobraveis: 2,
      quantidadeItensCancelados: 0,
      quantidadeItensNaoEntregues: 0,
      temConsumo: true,
      todosItensEntregues: true,
      estoqueSuficiente: true,
      impedimentos: [],
      aptaParaReceber: true,
      itens: [
        {
          itemPedidoId: 'item-1',
          pedidoId: 'pedido-1',
          produtoId,
          produtoNome: 'Cerveja',
          quantidade: '2',
          precoUnitario: '10.00',
          subtotal: '20.00',
          status: 'ENTREGUE',
        },
        {
          itemPedidoId: 'item-2',
          pedidoId: 'pedido-1',
          produtoId,
          produtoNome: 'Cerveja',
          quantidade: '3',
          precoUnitario: '12.00',
          subtotal: '36.00',
          status: 'ENTREGUE',
        },
      ],
      produtosComPendenciaEstoque: [],
    });

    expect(
      banco.$transaction,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.RepeatableRead,
      },
    );

    expect(
      tx.usuario.findFirst,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: usuarioId,
        empresaId,
        ativo: true,
      },
      select: {
        id: true,
      },
    });
  });

  it('deve rejeitar usuario inativo ou de outra empresa', async () => {
    tx.usuario.findFirst.mockResolvedValue(null);

    await expect(
      consultar(),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(
      tx.comanda.findFirst,
    ).not.toHaveBeenCalled();
  });

  it('deve rejeitar comanda nao localizada na empresa', async () => {
    tx.comanda.findFirst.mockResolvedValue(null);

    await expect(
      consultar(),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(
      tx.produto.findMany,
    ).not.toHaveBeenCalled();
  });

  it.each([
    'ENCERRADA',
    'CANCELADA',
  ])(
    'deve rejeitar comanda %s',
    async status => {
      tx.comanda.findFirst.mockResolvedValue({
        ...comanda(),
        status,
      });

      await expect(
        consultar(),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(
        tx.saldoEstoque.findMany,
      ).not.toHaveBeenCalled();
    },
  );

  it('deve apresentar itens pendentes sem confirmar entrega', async () => {
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({ status: 'PRONTO' }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comanda(pedidos),
    );

    const resultado = await consultar();

    expect(resultado.total).toBe('20.00');

    expect(resultado.impedimentos).toEqual([
      'ITENS_NAO_ENTREGUES',
    ]);

    expect(resultado.itens[0].status).toBe(
      'PRONTO',
    );

    expect(resultado.aptaParaReceber).toBe(false);
  });

  it('deve informar saldo insuficiente sem expor estoque interno', async () => {
    configurarSaldo(4);

    const resultado = await consultar();

    expect(resultado.aptaParaReceber).toBe(false);

    expect(resultado.impedimentos).toEqual([
      'ESTOQUE_INSUFICIENTE',
    ]);

    expect(
      resultado.produtosComPendenciaEstoque,
    ).toEqual([
      {
        produtoId,
        produtoNome: 'Cerveja',
        saldoSuficiente: false,
        lotesSuficientes: true,
      },
    ]);

    expect(
      JSON.stringify(resultado),
    ).not.toContain('saldo-interno-1');
  });

  it('deve informar insuficiencia dos lotes', async () => {
    configurarLotes(4);

    const resultado = await consultar();

    expect(resultado.aptaParaReceber).toBe(false);

    expect(
      resultado.produtosComPendenciaEstoque,
    ).toEqual([
      {
        produtoId,
        produtoNome: 'Cerveja',
        saldoSuficiente: true,
        lotesSuficientes: false,
      },
    ]);
  });

  it('deve identificar comanda sem consumo', async () => {
    tx.comanda.findFirst.mockResolvedValue(
      comanda([]),
    );

    const resultado = await consultar();

    expect(resultado.total).toBe('0.00');
    expect(resultado.temConsumo).toBe(false);
    expect(resultado.itens).toEqual([]);
    expect(resultado.aptaParaReceber).toBe(false);

    expect(resultado.impedimentos).toEqual([
      'SEM_CONSUMO',
    ]);
  });

  it('deve distinguir consumo gratuito de comanda vazia', async () => {
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({
        precoUnitario: decimal(0),
        subtotal: decimal(0),
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comanda(pedidos),
    );

    const resultado = await consultar();

    expect(resultado.total).toBe('0.00');
    expect(resultado.temConsumo).toBe(true);
    expect(resultado.aptaParaReceber).toBe(false);

    expect(resultado.impedimentos).toEqual([
      'CONSUMO_GRATUITO',
    ]);
  });

  it('deve preservar versao da conta quando apenas a ordem dos itens mudar', async () => {
    const primeira = await consultar();

    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      ...pedidos[0].itens,
    ].reverse();

    tx.comanda.findFirst.mockResolvedValue(
      comanda(pedidos),
    );

    const segunda = await consultar();

    expect(segunda.versaoConta).toBe(
      primeira.versaoConta,
    );
  });

  it('deve alterar a versao quando os itens mudarem mesmo com total identico', async () => {
    const primeira = await consultar();

    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({
        quantidade: decimal(4),
        precoUnitario: decimal(14),
        subtotal: decimal(56),
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comanda(pedidos),
    );

    const segunda = await consultar();

    expect(segunda.total).toBe(primeira.total);

    expect(segunda.versaoConta).not.toBe(
      primeira.versaoConta,
    );
  });

  it('deve alterar a versao quando a entrega mudar', async () => {
    const primeira = await consultar();

    const pedidos = pedidosPadrao();

    pedidos[0].itens = pedidos[0].itens.map(
      itemAtual => ({
        ...itemAtual,
        status: 'PRONTO',
      }),
    );

    tx.comanda.findFirst.mockResolvedValue(
      comanda(pedidos),
    );

    const segunda = await consultar();

    expect(segunda.total).toBe(primeira.total);

    expect(segunda.versaoConta).not.toBe(
      primeira.versaoConta,
    );

    expect(segunda.aptaParaReceber).toBe(false);
  });

  it('deve propagar falhas de consulta sem autorizar pagamento', async () => {
    const erro = new Error(
      'Falha simulada na consulta de estoque.',
    );

    tx.loteEstoque.groupBy.mockRejectedValue(
      erro,
    );

    await expect(consultar()).rejects.toBe(
      erro,
    );
  });
});
