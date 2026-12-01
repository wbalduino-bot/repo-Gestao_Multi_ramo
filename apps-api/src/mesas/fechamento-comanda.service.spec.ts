import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  type Venda,
  type Comanda,
} from '@prisma/client';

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

import type {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

import {
  FechamentoComandaService,
} from './fechamento-comanda.service.js';

import {
  calcularConsumoComanda,
  type ItemConsumoComanda,
  type PedidoConsumoComanda,
} from './calcular-consumo-comanda.js';

import {
  gerarVersaoConta,
} from './pre-conta-comanda.service.js';

import {
  prepararOperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

/**
 * Homologa a integracao das rotinas comerciais reais.
 *
 * Somente os modelos do Prisma e a auditoria sao
 * simulados. O calculo historico, o contrato financeiro,
 * a preparacao comercial e a movimentacao de lotes
 * executam suas implementacoes reais.
 *
 * Estes testes nao comprovam rollback ou concorrencia
 * no PostgreSQL. Isso pertence a homologacao E2E.
 */
describe('FechamentoComandaService', () => {
  const EMPRESA =
    '11111111-1111-4111-8111-111111111111';

  const USUARIO =
    '22222222-2222-4222-8222-222222222222';

  const COMANDA =
    '33333333-3333-4333-8333-333333333333';

  const MESA =
    '44444444-4444-4444-8444-444444444444';

  const PRODUTO =
    '55555555-5555-4555-8555-555555555555';

  const CHAVE =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const VENDA = 'venda-1';
  const SALDO = 'saldo-1';
  const LOTE = 'lote-1';

  const DATA = new Date(
    '2026-11-30T12:00:00Z',
  );

  type VendaPersistida = Pick<
    Venda,
    | 'id'
    | 'empresaId'
    | 'usuarioId'
    | 'hashRequisicao'
    | 'formaPagamento'
    | 'total'
    | 'valorRecebido'
    | 'troco'
    | 'criadoEm'
  >;

  type ComandaPersistida = Pick<
    Comanda,
    | 'id'
    | 'empresaId'
    | 'mesaId'
    | 'status'
    | 'vendaId'
    | 'encerradaPorId'
    | 'encerradaEm'
  >;

  let vendaGravada: VendaPersistida | null;
  let comandaGravada: ComandaPersistida | null;

  let saldoDisponivel: Prisma.Decimal;
  let saldoLote: Prisma.Decimal;
  let numeroMovimentacao: number;

  const tx = {
    recebimentoManualComanda: { findFirst: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
    usuario: {
      findFirst: vi.fn(),
    },
    comanda: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    produto: {
      findMany: vi.fn(),
    },
    saldoEstoque: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    loteEstoque: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    movimentacaoEstoque: {
      create: vi.fn(),
    },
    movimentacaoLoteEstoque: {
      create: vi.fn(),
    },
    venda: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    itemVenda: {
      create: vi.fn(),
    },
  };

  /*
   * As consultas fora da transacao sao utilizadas
   * exclusivamente na recuperacao de conflitos.
   */
  const banco = {
    $transaction: vi.fn(),
    usuario: {
      findFirst: vi.fn(),
    },
    venda: {
      findFirst: vi.fn(),
    },
  };

  const auditoria = {
    registrar: vi.fn(),
  };

  const service = new FechamentoComandaService(
    banco as unknown as PrismaService,
    auditoria as unknown as AuditoriaService,
  );

  function decimal(valor: string | number) {
    return new Prisma.Decimal(valor);
  }

  function item(
    alteracoes: Partial<ItemConsumoComanda> = {},
  ): ItemConsumoComanda {
    return {
      id: 'item-1',
      empresaId: EMPRESA,
      pedidoId: 'pedido-1',
      produtoId: PRODUTO,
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
        empresaId: EMPRESA,
        comandaId: COMANDA,
        status: 'CONCLUIDO',
        itens: [
          item(),
        ],
      },
      {
        id: 'pedido-2',
        empresaId: EMPRESA,
        comandaId: COMANDA,
        status: 'CONCLUIDO',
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
      },
    ];
  }

  function comandaAberta(
    pedidos = pedidosPadrao(),
  ) {
    return {
      id: COMANDA,
      empresaId: EMPRESA,
      mesaId: MESA,
      status: 'ABERTA' as const,
      abertaEm: DATA,
      vendaId: null,
      pedidos,
    };
  }

  /*
   * Gera a mesma assinatura comercial da pre-conta.
   *
   * O estoque nao participa desta assinatura.
   * Sua disponibilidade sera revalidada no servico.
   */
  function versaoConta(
    pedidos = pedidosPadrao(),
  ) {
    return gerarVersaoConta(
      EMPRESA,
      {
        comandaId: COMANDA,
        mesaId: MESA,
        abertaEm: DATA,
        status: 'ABERTA',
        consumo: calcularConsumoComanda(
          EMPRESA,
          COMANDA,
          pedidos,
        ),
        estoque: [],
        estoqueSuficiente: true,
        impedimentos: [],
        aptaParaReceber: true,
      },
    );
  }

  function entrada(
    alteracoes: Record<string, unknown> = {},
  ) {
    return {
      chaveOperacao: CHAVE,
      versaoConta: versaoConta(),
      formaPagamento: 'DINHEIRO',
      valorRecebido: '100.00',
      recebimentoConfirmado: true,
      ...alteracoes,
    };
  }

  function fechar(
    dados: unknown = entrada(),
  ) {
    // Os cenários antigos pressupõem reserva compatível, salvo teste explícito.
    try {
      const op = prepararOperacaoFechamentoComanda(COMANDA, dados);
      tx.recebimentoManualComanda.findFirst.mockResolvedValue({ id: 'reserva-1', empresaId: EMPRESA, usuarioId: USUARIO,
        comandaId: COMANDA, chaveOperacao: op.chave, versaoConta: op.versaoConta, formaPagamento: op.formaPagamento,
        valorRecebidoPrevisto: op.valorRecebido === null ? null : decimal(op.valorRecebido), total: decimal(56) });
    } catch { /* A própria chamada testa a rejeição do contrato inválido. */ }
    return service.fechar(
      EMPRESA,
      USUARIO,
      COMANDA,
      dados,
    );
  }

  /*
   * Simula uma venda ja confirmada anteriormente.
   * Permite testar o reenvio sem criar nova venda.
   */
  function vendaAnterior() {
    const operacao =
      prepararOperacaoFechamentoComanda(
        COMANDA,
        entrada(),
      );

    return {
      id: VENDA,
      empresaId: EMPRESA,
      usuarioId: USUARIO,
      hashRequisicao: operacao.hash,
      formaPagamento: 'DINHEIRO' as const,
      total: decimal(56),
      valorRecebido: decimal(100),
      troco: decimal(44),
      criadoEm: DATA,
      comanda: {
        id: COMANDA,
        empresaId: EMPRESA,
        mesaId: MESA,
        status: 'ENCERRADA' as const,
        vendaId: VENDA,
        encerradaPorId: USUARIO,
        encerradaEm: DATA,
      },
    };
  }

  /*
   * Confirma que uma rejeicao comercial anterior
   * as gravacoes nao iniciou nenhuma baixa.
   */
  function esperarSemGravacoes() {
    expect(
      tx.venda.create,
    ).not.toHaveBeenCalled();

    expect(
      tx.itemVenda.create,
    ).not.toHaveBeenCalled();

    expect(
      tx.saldoEstoque.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      tx.loteEstoque.update,
    ).not.toHaveBeenCalled();

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();
  }

  function esperarAuditoriaFalha() {
    /*
     * O evento de falha deve ser registrado
     * fora da transacao comercial.
     */
    expect(
      auditoria.registrar,
    ).toHaveBeenLastCalledWith(
      expect.objectContaining({
        empresaId: EMPRESA,
        atorId: USUARIO,
        modulo: 'COMANDAS',
        acao: 'ENCERRAR',
        entidade: 'COMANDA',
        entidadeId: COMANDA,
        resultado: ResultadoAuditoria.FALHA,
      }),
    );
  }

  function erroPrisma(
    code: string,
    meta?: Record<string, unknown>,
  ) {
    return new Prisma.PrismaClientKnownRequestError(
      'Falha simulada do PostgreSQL.',
      {
        code,
        clientVersion: '6.19.3',
        meta,
      },
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    tx.recebimentoManualComanda.updateMany.mockResolvedValue({ count: 1 });

    vendaGravada = null;
    comandaGravada = null;

    saldoDisponivel = decimal(19);
    saldoLote = decimal(19);
    numeroMovimentacao = 0;

    /*
     * Simula a transacao interativa fornecida
     * pelo Prisma, sem iniciar um banco real.
     */
    banco.$transaction.mockImplementation(
      async (
        executar: (
          cliente: typeof tx,
        ) => Promise<unknown>,
      ) => executar(tx),
    );

    tx.usuario.findFirst.mockResolvedValue({
      id: USUARIO,
    });

    banco.usuario.findFirst.mockResolvedValue({
      id: USUARIO,
    });

    banco.venda.findFirst.mockResolvedValue(
      null,
    );

    /*
     * Identifica os dois tipos de bloqueio SQL.
     *
     * O teste verifica as chamadas parametrizadas,
     * mas nao simula os locks reais do PostgreSQL.
     */
    tx.$queryRaw.mockImplementation(
      async (partes: TemplateStringsArray) => {
        const sql = partes.join('?');

        if (sql.includes('FROM "Comanda"')) {
          return [
            {
              id: COMANDA,
              status:
                comandaGravada?.status ??
                'ABERTA',
            },
          ];
        }

        if (sql.includes('FROM "SaldoEstoque"')) {
          return [{ id: SALDO }];
        }

        throw new Error(
          'Consulta SQL inesperada.',
        );
      },
    );

    tx.comanda.findFirst.mockImplementation(
      async () => comandaAberta(),
    );

    tx.produto.findMany.mockResolvedValue([
      {
        id: PRODUTO,
        empresaId: EMPRESA,
        nome: 'Cerveja',
      },
    ]);

    tx.saldoEstoque.findMany.mockImplementation(
      async () => [
        {
          id: SALDO,
          produtoId: PRODUTO,
          quantidadeDisponivel:
            saldoDisponivel,
        },
      ],
    );

    tx.saldoEstoque.findFirst.mockImplementation(
      async () => ({
        quantidadeDisponivel:
          saldoDisponivel,
      }),
    );

    tx.loteEstoque.groupBy.mockImplementation(
      async () => [
        {
          produtoId: PRODUTO,
          _sum: {
            quantidadeRestante: saldoLote,
          },
        },
      ],
    );

    /*
     * Simula o decremento condicional do saldo,
     * preservando seu valor entre os itens vendidos.
     */
    tx.saldoEstoque.updateMany.mockImplementation(
      async (
        argumentos: {
          data: {
            quantidadeDisponivel: {
              decrement: Prisma.Decimal;
            };
          };
        },
      ) => {
        const quantidade =
          argumentos.data
            .quantidadeDisponivel.decrement;

        if (saldoDisponivel.lt(quantidade)) {
          return { count: 0 };
        }

        saldoDisponivel =
          saldoDisponivel.minus(quantidade);

        return { count: 1 };
      },
    );

    tx.loteEstoque.findMany.mockImplementation(
      async () =>
        saldoLote.gt(0)
          ? [
              {
                id: LOTE,
                quantidadeRestante:
                  saldoLote,
              },
            ]
          : [],
    );

    tx.loteEstoque.update.mockImplementation(
      async (
        argumentos: {
          data: {
            quantidadeRestante: {
              decrement: Prisma.Decimal;
            };
          };
        },
      ) => {
        saldoLote = saldoLote.minus(
          argumentos.data
            .quantidadeRestante.decrement,
        );

        return {
          id: LOTE,
          quantidadeRestante: saldoLote,
        };
      },
    );

    tx.movimentacaoEstoque.create
      .mockImplementation(
        async (
          argumentos: {
            data: Prisma.MovimentacaoEstoqueUncheckedCreateInput;
          },
        ) => ({
          ...argumentos.data,
          id: `movimento-${++numeroMovimentacao}`,
          criadoEm: DATA,
        }),
      );

    tx.movimentacaoLoteEstoque.create
      .mockResolvedValue({});

    /*
     * Mantem o cabecalho da venda simulada
     * para a consulta idempotente ao final.
     */
    tx.venda.create.mockImplementation(
      async (
        argumentos: {
          data: Omit<
            VendaPersistida,
            'id' | 'criadoEm'
          >;
        },
      ) => {
        vendaGravada = {
          ...argumentos.data,
          id: VENDA,
          criadoEm: DATA,
        };

        return { id: VENDA };
      },
    );

    tx.itemVenda.create.mockResolvedValue({
      id: 'item-venda',
    });

    tx.comanda.updateMany.mockImplementation(
      async (
        argumentos: {
          data: Pick<
            ComandaPersistida,
            | 'status'
            | 'vendaId'
            | 'encerradaPorId'
            | 'encerradaEm'
          >;
        },
      ) => {
        comandaGravada = {
          id: COMANDA,
          empresaId: EMPRESA,
          mesaId: MESA,
          ...argumentos.data,
        };

        return { count: 1 };
      },
    );

    tx.venda.findFirst.mockImplementation(
      async () =>
        vendaGravada
          ? {
              ...vendaGravada,
              comanda: comandaGravada,
            }
          : null,
    );

    auditoria.registrar.mockResolvedValue(
      undefined,
    );
  });

  it('bloqueia fechamento sem reserva comercial', async () => {
    tx.recebimentoManualComanda.findFirst.mockResolvedValueOnce(null);
    await expect(fechar()).rejects.toMatchObject({ response: expect.objectContaining({ codigo: 'RESERVA_RECEBIMENTO_INVALIDA' }) });
    expect(tx.venda.create).not.toHaveBeenCalled();
  });

  it('impede fechamento quando o total reservado diverge', async () => {
    const op = prepararOperacaoFechamentoComanda(COMANDA, entrada());
    tx.recebimentoManualComanda.findFirst.mockResolvedValueOnce({ id: 'reserva-1', empresaId: EMPRESA, usuarioId: USUARIO, comandaId: COMANDA, chaveOperacao: op.chave, versaoConta: op.versaoConta, formaPagamento: op.formaPagamento, valorRecebidoPrevisto: decimal(100), total: decimal(55) });
    await expect(fechar()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.venda.create).not.toHaveBeenCalled();
  });

  it('propaga falha ao encerrar a reserva na transação', async () => {
    tx.recebimentoManualComanda.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(fechar()).rejects.toBeInstanceOf(ConflictException);
  });

  it('deve fechar comanda em dinheiro preservando precos e estoque historicos', async () => {
    const resultado = await fechar();

    expect(resultado).toEqual({
      comandaId: COMANDA,
      mesaId: MESA,
      vendaId: VENDA,
      status: 'ENCERRADA',
      formaPagamento: 'DINHEIRO',
      total: '56.00',
      valorRecebido: '100.00',
      troco: '44.00',
      encerradaEm: expect.any(Date),
      criadoEm: DATA,
    });

    expect(
      banco.$transaction,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel
            .ReadCommitted,
        maxWait: 5000,
        timeout: 30000,
      },
    );

    expect(
      tx.venda.create,
    ).toHaveBeenCalledExactlyOnceWith({
      data: {
        empresaId: EMPRESA,
        usuarioId: USUARIO,
        chaveOperacao: CHAVE,
        hashRequisicao: expect.stringMatching(
          /^[a-f0-9]{64}$/,
        ),
        formaPagamento: 'DINHEIRO',
        total: decimal(56),
        subtotalOriginal: decimal(56),
        percentualDesconto: decimal(0),
        valorDesconto: decimal(0),
        autorizadorDescontoId: null,
        valorRecebido: decimal(100),
        troco: decimal(44),
      },
      select: { id: true },
    });

    /*
     * Produtos repetidos devem gerar duas linhas
     * comerciais e duas movimentacoes diferentes.
     */
    expect(
      tx.itemVenda.create,
    ).toHaveBeenCalledTimes(2);

    expect(
      tx.itemVenda.create,
    ).toHaveBeenNthCalledWith(1, {
      data: {
        empresaId: EMPRESA,
        vendaId: VENDA,
        produtoId: PRODUTO,
        itemPedidoId: 'item-1',
        movimentacaoEstoqueId: 'movimento-1',
        quantidade: decimal(2),
        precoUnitario: decimal(10),
        custoUnitario: decimal(5),
        subtotal: decimal(20),
      },
      select: { id: true },
    });

    expect(
      tx.itemVenda.create,
    ).toHaveBeenNthCalledWith(2, {
      data: {
        empresaId: EMPRESA,
        vendaId: VENDA,
        produtoId: PRODUTO,
        itemPedidoId: 'item-2',
        movimentacaoEstoqueId: 'movimento-2',
        quantidade: decimal(3),
        precoUnitario: decimal(12),
        custoUnitario: decimal(6),
        subtotal: decimal(36),
      },
      select: { id: true },
    });

    expect(
      tx.movimentacaoEstoque.create,
    ).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        empresaId: EMPRESA,
        usuarioId: USUARIO,
        produtoId: PRODUTO,
        tipo: 'SAIDA',
        quantidade: decimal(2),
        saldoApos: decimal(17),
        referenciaId: VENDA,
      }),
    });

    expect(
      tx.movimentacaoEstoque.create,
    ).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        empresaId: EMPRESA,
        usuarioId: USUARIO,
        produtoId: PRODUTO,
        tipo: 'SAIDA',
        quantidade: decimal(3),
        saldoApos: decimal(14),
        referenciaId: VENDA,
      }),
    });

    expect(saldoDisponivel.eq(14)).toBe(true);
    expect(saldoLote.eq(14)).toBe(true);

    expect(
      tx.movimentacaoLoteEstoque.create,
    ).toHaveBeenNthCalledWith(1, {
      data: {
        empresaId: EMPRESA,
        produtoId: PRODUTO,
        movimentacaoId: 'movimento-1',
        loteId: LOTE,
        quantidade: decimal(2),
      },
    });

    expect(
      tx.movimentacaoLoteEstoque.create,
    ).toHaveBeenNthCalledWith(2, {
      data: {
        empresaId: EMPRESA,
        produtoId: PRODUTO,
        movimentacaoId: 'movimento-2',
        loteId: LOTE,
        quantidade: decimal(3),
      },
    });

    expect(
      tx.comanda.updateMany,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: COMANDA,
        empresaId: EMPRESA,
        status: 'ABERTA',
        vendaId: null,
        encerradaEm: null,
        encerradaPorId: null,
      },
      data: {
        status: 'ENCERRADA',
        vendaId: VENDA,
        encerradaPorId: USUARIO,
        encerradaEm: expect.any(Date),
      },
    });

    expect(
      auditoria.registrar,
    ).toHaveBeenCalledTimes(2);

    expect(
      auditoria.registrar,
    ).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        modulo: 'VENDAS',
        acao: 'CRIAR',
        entidadeId: VENDA,
        resultado: ResultadoAuditoria.SUCESSO,
      }),
      tx,
    );

    expect(
      auditoria.registrar,
    ).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        modulo: 'COMANDAS',
        acao: 'ENCERRAR',
        entidadeId: COMANDA,
        resultado: ResultadoAuditoria.SUCESSO,
      }),
      tx,
    );
  });

  it('deve respeitar a ordem dos bloqueios e das gravacoes', async () => {
    await fechar();

    expect(
      tx.$queryRaw,
    ).toHaveBeenCalledTimes(2);

    expect(
      tx.$queryRaw,
    ).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      EMPRESA,
      COMANDA,
    );

    expect(
      tx.$queryRaw,
    ).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      SALDO,
      EMPRESA,
      PRODUTO,
    );

    expect(
      tx.comanda.findFirst,
    ).toHaveBeenCalledTimes(2);

    /*
     * Confere a ordem efetiva das chamadas:
     * comanda -> leitura -> saldo -> nova leitura
     * -> venda -> estoque -> encerramento -> auditoria.
     */
    const ordem = [
      tx.$queryRaw.mock.invocationCallOrder[0],
      tx.comanda.findFirst.mock.invocationCallOrder[0],
      tx.$queryRaw.mock.invocationCallOrder[1],
      tx.comanda.findFirst.mock.invocationCallOrder[1],
      tx.recebimentoManualComanda.findFirst.mock.invocationCallOrder[0],
      tx.venda.create.mock.invocationCallOrder[0],
      tx.saldoEstoque.updateMany.mock.invocationCallOrder[0],
      tx.itemVenda.create.mock.invocationCallOrder[0],
      tx.itemVenda.create.mock.invocationCallOrder[1],
      tx.comanda.updateMany.mock.invocationCallOrder[0],
      tx.recebimentoManualComanda.updateMany.mock.invocationCallOrder[0],
      auditoria.registrar.mock.invocationCallOrder[0],
      auditoria.registrar.mock.invocationCallOrder[1],
    ];

    for (
      let indice = 1;
      indice < ordem.length;
      indice += 1
    ) {
      expect(
        ordem[indice],
      ).toBeGreaterThan(ordem[indice - 1]);
    }
  });

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve fechar por %s sem registrar troco',
    async formaPagamento => {
      const resultado = await fechar({
        chaveOperacao: CHAVE,
        versaoConta: versaoConta(),
        formaPagamento,
        recebimentoConfirmado: true,
      });

      expect(resultado).toMatchObject({
        status: 'ENCERRADA',
        formaPagamento,
        total: '56.00',
        valorRecebido: null,
        troco: null,
      });

      expect(
        tx.venda.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          formaPagamento,
          total: decimal(56),
          valorRecebido: null,
          troco: null,
        }),
        select: { id: true },
      });
    },
  );

  it('deve recuperar a mesma venda em reenvio apos fechamento', async () => {
    const primeiro = await fechar();
    const segundo = await fechar();

    expect(segundo).toEqual(primeiro);

    expect(
      tx.venda.create,
    ).toHaveBeenCalledTimes(1);

    expect(
      tx.itemVenda.create,
    ).toHaveBeenCalledTimes(2);

    expect(
      tx.comanda.updateMany,
    ).toHaveBeenCalledTimes(1);

    expect(
      auditoria.registrar,
    ).toHaveBeenCalledTimes(2);

    expect(saldoDisponivel.eq(14)).toBe(true);
    expect(saldoLote.eq(14)).toBe(true);
  });

  it('deve rejeitar reutilizacao da chave com pagamento diferente', async () => {
    await fechar();

    await expect(
      fechar(
        entrada({
          valorRecebido: '90.00',
        }),
      ),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(
      tx.venda.create,
    ).toHaveBeenCalledTimes(1);

    expect(saldoDisponivel.eq(14)).toBe(true);
    expect(saldoLote.eq(14)).toBe(true);
  });

  it('deve rejeitar dados invalidos antes de iniciar a transacao', async () => {
    await expect(
      fechar(
        entrada({
          recebimentoConfirmado: false,
        }),
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(
      banco.$transaction,
    ).not.toHaveBeenCalled();

    esperarSemGravacoes();
  });

  it('deve rejeitar usuario inativo ou de outra empresa', async () => {
    tx.usuario.findFirst.mockResolvedValue(
      null,
    );

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    esperarSemGravacoes();

    expect(
      tx.venda.findFirst,
    ).not.toHaveBeenCalled();
  });

  it('deve rejeitar comanda nao localizada na empresa', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      NotFoundException,
    );

    esperarSemGravacoes();
  });

  it.each([
    'ENCERRADA',
    'CANCELADA',
  ])(
    'deve rejeitar nova operacao para comanda %s',
    async status => {
      tx.$queryRaw.mockResolvedValueOnce([
        { id: COMANDA, status },
      ]);

      await expect(
        fechar(),
      ).rejects.toBeInstanceOf(
        ConflictException,
      );

      esperarSemGravacoes();
    },
  );

  it('deve rejeitar a versao desatualizada da conta', async () => {
    await expect(
      fechar(
        entrada({
          versaoConta: 'b'.repeat(64),
        }),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo: 'CONTA_ALTERADA',
      }),
    });

    esperarSemGravacoes();
    esperarAuditoriaFalha();
  });

  it('deve rejeitar novo pedido encontrado apos o bloqueio', async () => {
    const dados = entrada();
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      ...pedidos[0].itens,
      item({
        id: 'item-adicional',
        quantidade: decimal(1),
        subtotal: decimal(10),
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta(pedidos),
    );

    await expect(
      fechar(dados),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo: 'CONTA_ALTERADA',
      }),
    });

    esperarSemGravacoes();
  });

  it('deve rejeitar alteracao comercial detectada na segunda conferencia', async () => {
    const dados = entrada();
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({
        id: 'item-alterado',
      }),
    ];

    /*
     * Mesmo total, mas outra origem historica.
     * A assinatura deve detectar a divergencia.
     */
    tx.comanda.findFirst
      .mockResolvedValueOnce(comandaAberta())
      .mockResolvedValueOnce(
        comandaAberta(pedidos),
      );

    await expect(
      fechar(dados),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo: 'CONTA_ALTERADA',
      }),
    });

    esperarSemGravacoes();
  });

  it('deve impedir fechamento com itens nao entregues', async () => {
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({
        status: 'PRONTO',
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta(pedidos),
    );

    await expect(
      fechar(
        entrada({
          versaoConta: versaoConta(pedidos),
        }),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo: 'FECHAMENTO_IMPEDIDO',
        impedimentos: [
          'ITENS_NAO_ENTREGUES',
        ],
      }),
    });

    esperarSemGravacoes();
  });

  it('deve impedir fechamento convencional de comanda vazia', async () => {
    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta([]),
    );

    await expect(
      fechar(
        entrada({
          versaoConta: versaoConta([]),
        }),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        impedimentos: ['SEM_CONSUMO'],
      }),
    });

    esperarSemGravacoes();
  });

  it('deve impedir recebimento convencional de consumo gratuito', async () => {
    const pedidos = pedidosPadrao().slice(
      0,
      1,
    );

    pedidos[0].itens = [
      item({
        precoUnitario: decimal(0),
        subtotal: decimal(0),
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta(pedidos),
    );

    await expect(
      fechar(
        entrada({
          versaoConta: versaoConta(pedidos),
        }),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        impedimentos: ['CONSUMO_GRATUITO'],
      }),
    });

    esperarSemGravacoes();
  });

  it('deve excluir itens cancelados da venda e das movimentacoes', async () => {
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      ...pedidos[0].itens,
      item({
        id: 'item-cancelado',
        status: 'CANCELADO',
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta(pedidos),
    );

    const resultado = await fechar(
      entrada({
        versaoConta: versaoConta(pedidos),
      }),
    );

    expect(resultado.total).toBe('56.00');

    expect(
      tx.itemVenda.create,
    ).toHaveBeenCalledTimes(2);

    expect(saldoDisponivel.eq(14)).toBe(true);
    expect(saldoLote.eq(14)).toBe(true);
  });

  it('deve preservar custo historico nulo', async () => {
    const pedidos = pedidosPadrao();

    pedidos[0].itens = [
      item({
        custoUnitario: null,
      }),
    ];

    tx.comanda.findFirst.mockResolvedValue(
      comandaAberta(pedidos),
    );

    await fechar(
      entrada({
        versaoConta: versaoConta(pedidos),
      }),
    );

    expect(
      tx.itemVenda.create,
    ).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        itemPedidoId: 'item-1',
        custoUnitario: null,
      }),
      select: { id: true },
    });
  });

  it('deve impedir fechamento por estoque geral insuficiente', async () => {
    saldoDisponivel = decimal(4);

    await expect(
      fechar(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        impedimentos: [
          'ESTOQUE_INSUFICIENTE',
        ],
      }),
    });

    esperarSemGravacoes();
  });

  it('deve impedir fechamento por estoque de lotes insuficiente', async () => {
    saldoLote = decimal(4);

    await expect(
      fechar(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        impedimentos: [
          'ESTOQUE_INSUFICIENTE',
        ],
      }),
    });

    esperarSemGravacoes();
  });

  it('deve revalidar saldo depois de adquirir o bloqueio', async () => {
    tx.saldoEstoque.findMany
      .mockResolvedValueOnce([
        {
          id: SALDO,
          produtoId: PRODUTO,
          quantidadeDisponivel: decimal(19),
        },
      ])
      .mockResolvedValueOnce([
        {
          id: SALDO,
          produtoId: PRODUTO,
          quantidadeDisponivel: decimal(4),
        },
      ]);

    await expect(
      fechar(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        impedimentos: [
          'ESTOQUE_INSUFICIENTE',
        ],
      }),
    });

    expect(
      tx.$queryRaw,
    ).toHaveBeenCalledTimes(2);

    esperarSemGravacoes();
  });

  it('deve interromper fechamento quando nao conseguir bloquear o saldo', async () => {
    tx.$queryRaw
      .mockResolvedValueOnce([
        {
          id: COMANDA,
          status: 'ABERTA',
        },
      ])
      .mockResolvedValueOnce([]);

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    esperarSemGravacoes();
  });

  it('deve rejeitar dinheiro insuficiente antes de criar a venda', async () => {
    await expect(
      fechar(
        entrada({
          valorRecebido: '55.99',
        }),
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    esperarSemGravacoes();
  });

  it('deve interromper a operacao se a criacao da venda falhar', async () => {
    const erro = new Error(
      'Falha simulada na venda.',
    );

    tx.venda.create.mockRejectedValueOnce(
      erro,
    );

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      tx.saldoEstoque.updateMany,
    ).not.toHaveBeenCalled();

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();

    esperarAuditoriaFalha();
  });

  it('deve interromper a operacao se a baixa condicional falhar', async () => {
    tx.saldoEstoque.updateMany
      .mockResolvedValueOnce({
        count: 0,
      });

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(
      tx.movimentacaoEstoque.create,
    ).not.toHaveBeenCalled();

    expect(
      tx.itemVenda.create,
    ).not.toHaveBeenCalled();

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();

    esperarAuditoriaFalha();
  });

  it('deve propagar falha durante a segunda baixa de estoque', async () => {
    const erro = new Error(
      'Falha simulada na segunda baixa.',
    );

    tx.saldoEstoque.updateMany
      .mockResolvedValueOnce({
        count: 1,
      })
      .mockRejectedValueOnce(erro);

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      tx.itemVenda.create,
    ).toHaveBeenCalledTimes(1);

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();

    /*
     * O teste confirma a propagacao da falha.
     * O rollback das gravacoes anteriores sera
     * comprovado no PostgreSQL descartavel.
     */
    esperarAuditoriaFalha();
  });

  it('deve propagar falha na movimentacao de lotes', async () => {
    const erro = new Error(
      'Falha simulada no lote.',
    );

    tx.loteEstoque.update.mockRejectedValueOnce(
      erro,
    );

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      tx.itemVenda.create,
    ).not.toHaveBeenCalled();

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();

    esperarAuditoriaFalha();
  });

  it('deve propagar falha no registro do item vendido', async () => {
    const erro = new Error(
      'Falha simulada no item vendido.',
    );

    tx.itemVenda.create.mockRejectedValueOnce(
      erro,
    );

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();

    esperarAuditoriaFalha();
  });

  it('deve rejeitar encerramento que nao atualizou exatamente uma comanda', async () => {
    tx.comanda.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(
      auditoria.registrar,
    ).toHaveBeenCalledTimes(1);

    esperarAuditoriaFalha();
  });

  it('deve interromper a transacao quando a auditoria da venda falhar', async () => {
    const erro = new Error(
      'Falha simulada na auditoria da venda.',
    );

    auditoria.registrar.mockRejectedValueOnce(
      erro,
    );

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      auditoria.registrar,
    ).toHaveBeenCalledTimes(2);

    esperarAuditoriaFalha();
  });

  it('deve interromper a transacao quando a auditoria da comanda falhar', async () => {
    const erro = new Error(
      'Falha simulada na auditoria da comanda.',
    );

    auditoria.registrar
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(erro);

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      auditoria.registrar,
    ).toHaveBeenCalledTimes(3);

    esperarAuditoriaFalha();
  });

  it('deve rejeitar fechamento sem registro comercial recuperavel', async () => {
    tx.venda.findFirst.mockResolvedValue(
      null,
    );

    await expect(
      fechar(),
    ).rejects.toThrow(
      'Registro comercial do fechamento não localizado.',
    );

    esperarAuditoriaFalha();
  });

  it.each([
    'P2002',
    'P2034',
    'P2028',
  ])(
    'deve recuperar venda anterior apos conflito %s',
    async codigo => {
      banco.$transaction.mockRejectedValueOnce(
        erroPrisma(codigo),
      );

      banco.venda.findFirst.mockResolvedValue(
        vendaAnterior(),
      );

      const resultado = await fechar();

      expect(resultado).toMatchObject({
        vendaId: VENDA,
        status: 'ENCERRADA',
        total: '56.00',
        troco: '44.00',
      });

      expect(
        banco.$transaction,
      ).toHaveBeenCalledTimes(1);

      expect(
        banco.venda.findFirst,
      ).toHaveBeenCalledTimes(1);

      esperarSemGravacoes();

      expect(
        auditoria.registrar,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([
    '40P01',
    '40001',
  ])(
    'deve recuperar venda apos conflito SQL %s',
    async codigo => {
      banco.$transaction.mockRejectedValueOnce(
        erroPrisma('P2010', {
          code: codigo,
        }),
      );

      banco.venda.findFirst.mockResolvedValue(
        vendaAnterior(),
      );

      const resultado = await fechar();

      expect(resultado.vendaId).toBe(VENDA);

      esperarSemGravacoes();
    },
  );

  it('deve solicitar conferencia do historico quando conflito nao possui venda recuperavel', async () => {
    banco.$transaction.mockRejectedValueOnce(
      erroPrisma('P2034'),
    );

    await expect(
      fechar(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo:
          'FECHAMENTO_NAO_CONFIRMADO',
        message: expect.stringContaining(
          'Não cobre novamente',
        ),
      }),
    });

    expect(
      banco.$transaction,
    ).toHaveBeenCalledTimes(1);

    esperarSemGravacoes();
    esperarAuditoriaFalha();
  });

  it('deve rejeitar recuperacao de chave com hash divergente', async () => {
    banco.$transaction.mockRejectedValueOnce(
      erroPrisma('P2002'),
    );

    banco.venda.findFirst.mockResolvedValue({
      ...vendaAnterior(),
      hashRequisicao: 'b'.repeat(64),
    });

    await expect(
      fechar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    esperarSemGravacoes();
    esperarAuditoriaFalha();
  });

  it('deve preservar erro original quando a auditoria de falha estiver indisponivel', async () => {
    const erro = new Error(
      'Falha comercial original.',
    );

    tx.venda.create.mockRejectedValueOnce(
      erro,
    );

    auditoria.registrar.mockRejectedValueOnce(
      new Error(
        'Auditoria temporariamente indisponivel.',
      ),
    );

    await expect(
      fechar(),
    ).rejects.toBe(erro);

    expect(
      tx.comanda.updateMany,
    ).not.toHaveBeenCalled();
  });
});
