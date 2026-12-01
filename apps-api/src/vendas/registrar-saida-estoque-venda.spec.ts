import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
  registrarSaidaEstoqueVenda,
  type EntradaSaidaEstoqueVenda,
} from './registrar-saida-estoque-venda.js';

/*
 * Simula a movimentacao de lotes para testar
 * exclusivamente a responsabilidade da nova rotina.
 *
 * Nenhum lote ou saldo real sera alterado.
 */
const { movimentarLotesMock } = vi.hoisted(() => ({
  movimentarLotesMock: vi.fn(),
}));

vi.mock('../produtos/movimentar-lotes.js', () => ({
  movimentarLotes: movimentarLotesMock,
}));

describe('registrarSaidaEstoqueVenda', () => {
  const EMPRESA_ID = 'empresa-1';
  const USUARIO_ID = 'usuario-1';
  const VENDA_ID = 'venda-1';
  const PRODUTO_ID = 'produto-1';
  const SALDO_ID = 'saldo-1';

  /*
   * Os metodos simulados representam somente
   * as operacoes utilizadas pela rotina.
   *
   * A transacao real pertence ao servico chamador.
   */
  const atualizarSaldo = vi.fn();
  const consultarSaldo = vi.fn();
  const criarMovimentacao = vi.fn();

  const transacao = {
    saldoEstoque: {
      updateMany: atualizarSaldo,
      findFirst: consultarSaldo,
    },
    movimentacaoEstoque: {
      create: criarMovimentacao,
    },
  } as unknown as Prisma.TransactionClient;

  /*
   * Centraliza os dados de entrada para que cada
   * teste altere somente a condicao investigada.
   */
  function criarEntrada(
    quantidade = '2',
  ): EntradaSaidaEstoqueVenda {
    return {
      empresaId: EMPRESA_ID,
      usuarioId: USUARIO_ID,
      vendaId: VENDA_ID,
      produtoId: PRODUTO_ID,
      saldoId: SALDO_ID,
      quantidade: new Prisma.Decimal(quantidade),
    };
  }

  const movimentacaoPadrao = {
    id: 'movimentacao-1',
    empresaId: EMPRESA_ID,
    produtoId: PRODUTO_ID,
    tipo: 'SAIDA',
    quantidade: new Prisma.Decimal(2),
    saldoApos: new Prisma.Decimal(17),
    motivo: 'Venda venda-1',
    referenciaId: VENDA_ID,
    usuarioId: USUARIO_ID,
  };

  beforeEach(() => {
    /*
     * Reinicializa os mocks para impedir que
     * um teste interfira nos resultados dos demais.
     */
    vi.resetAllMocks();

    atualizarSaldo.mockResolvedValue({
      count: 1,
    });

    consultarSaldo.mockResolvedValue({
      quantidadeDisponivel: new Prisma.Decimal(17),
    });

    criarMovimentacao.mockResolvedValue(
      movimentacaoPadrao,
    );

    movimentarLotesMock.mockResolvedValue(undefined);
  });

  /*
   * Quantidades invalidas devem ser rejeitadas
   * antes de qualquer acesso ao estoque.
   */
  it.each([
    ['zero', '0'],
    ['negativa', '-1'],
    ['NaN', 'NaN'],
    ['infinita positiva', 'Infinity'],
    ['infinita negativa', '-Infinity'],
    ['precisao superior a tres casas', '0.0001'],
    ['superior ao limite do banco', '100000000000'],
  ])(
    'deve rejeitar quantidade %s sem gravar dados',
    async (_descricao, quantidade) => {
      await expect(
        registrarSaidaEstoqueVenda(
          transacao,
          criarEntrada(quantidade),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(atualizarSaldo).not.toHaveBeenCalled();
      expect(consultarSaldo).not.toHaveBeenCalled();
      expect(criarMovimentacao).not.toHaveBeenCalled();
      expect(movimentarLotesMock).not.toHaveBeenCalled();
    },
  );

  it('deve registrar saida valida com isolamento empresarial', async () => {
    const entrada = criarEntrada();

    const resultado = await registrarSaidaEstoqueVenda(
      transacao,
      entrada,
    );

    /*
     * A baixa precisa combinar empresa, produto,
     * identificador do saldo e quantidade disponivel.
     */
    expect(atualizarSaldo).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: SALDO_ID,
        empresaId: EMPRESA_ID,
        produtoId: PRODUTO_ID,
        quantidadeDisponivel: {
          gte: entrada.quantidade,
        },
      },
      data: {
        quantidadeDisponivel: {
          decrement: entrada.quantidade,
        },
      },
    });

    expect(consultarSaldo).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: SALDO_ID,
        empresaId: EMPRESA_ID,
        produtoId: PRODUTO_ID,
      },
      select: {
        quantidadeDisponivel: true,
      },
    });

    expect(criarMovimentacao).toHaveBeenCalledExactlyOnceWith({
      data: {
        empresaId: EMPRESA_ID,
        produtoId: PRODUTO_ID,
        tipo: 'SAIDA',
        quantidade: entrada.quantidade,
        saldoApos: new Prisma.Decimal(17),
        motivo: 'Venda venda-1',
        referenciaId: VENDA_ID,
        usuarioId: USUARIO_ID,
      },
    });

    /*
     * A rotina de lotes recebe a mesma transacao
     * e a quantidade negativa correspondente a saida.
     */
    expect(movimentarLotesMock).toHaveBeenCalledExactlyOnceWith(
      transacao,
      movimentacaoPadrao,
      new Prisma.Decimal(-2),
    );

    expect(resultado).toEqual({
      movimentacaoEstoqueId: 'movimentacao-1',
      saldoApos: new Prisma.Decimal(17),
    });

    // Confere a ordem das operacoes comerciais.
    expect(
      atualizarSaldo.mock.invocationCallOrder[0],
    ).toBeLessThan(
      consultarSaldo.mock.invocationCallOrder[0],
    );

    expect(
      consultarSaldo.mock.invocationCallOrder[0],
    ).toBeLessThan(
      criarMovimentacao.mock.invocationCallOrder[0],
    );

    expect(
      criarMovimentacao.mock.invocationCallOrder[0],
    ).toBeLessThan(
      movimentarLotesMock.mock.invocationCallOrder[0],
    );
  });

  it('deve aceitar a quantidade maxima representavel pelo banco', async () => {
    /*
     * Decimal(14,3) aceita onze digitos inteiros
     * e tres casas decimais.
     */
    const entrada = criarEntrada('99999999999.999');

    const saldoFinal = new Prisma.Decimal(0);

    consultarSaldo.mockResolvedValue({
      quantidadeDisponivel: saldoFinal,
    });

    criarMovimentacao.mockResolvedValue({
      ...movimentacaoPadrao,
      quantidade: entrada.quantidade,
      saldoApos: saldoFinal,
    });

    const resultado = await registrarSaidaEstoqueVenda(
      transacao,
      entrada,
    );

    expect(atualizarSaldo).toHaveBeenCalledTimes(1);

    expect(resultado.saldoApos.eq(0)).toBe(true);

    expect(movimentarLotesMock).toHaveBeenCalledTimes(1);
  });

  it.each([0, 2])(
    'deve rejeitar atualizacao de saldo com count igual a %s',
    async (count) => {
      /*
       * Zero pode indicar estoque insuficiente ou
       * saldo pertencente a outra empresa.
       *
       * Mais de um registro indica inconsistência
       * e tambem deve interromper a operacao.
       */
      atualizarSaldo.mockResolvedValue({ count });

      await expect(
        registrarSaidaEstoqueVenda(
          transacao,
          criarEntrada(),
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(consultarSaldo).not.toHaveBeenCalled();
      expect(criarMovimentacao).not.toHaveBeenCalled();
      expect(movimentarLotesMock).not.toHaveBeenCalled();
    },
  );

  it('deve rejeitar saldo ausente apos a atualizacao', async () => {
    consultarSaldo.mockResolvedValue(null);

    await expect(
      registrarSaidaEstoqueVenda(
        transacao,
        criarEntrada(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(criarMovimentacao).not.toHaveBeenCalled();
    expect(movimentarLotesMock).not.toHaveBeenCalled();
  });

  it('deve propagar falha na atualizacao do estoque', async () => {
    const erro = new Error(
      'Falha simulada na atualizacao do saldo.',
    );

    atualizarSaldo.mockRejectedValue(erro);

    await expect(
      registrarSaidaEstoqueVenda(
        transacao,
        criarEntrada(),
      ),
    ).rejects.toBe(erro);

    expect(consultarSaldo).not.toHaveBeenCalled();
    expect(criarMovimentacao).not.toHaveBeenCalled();
    expect(movimentarLotesMock).not.toHaveBeenCalled();
  });

  it('deve propagar falha no registro da movimentacao', async () => {
    const erro = new Error(
      'Falha simulada no historico de estoque.',
    );

    criarMovimentacao.mockRejectedValue(erro);

    await expect(
      registrarSaidaEstoqueVenda(
        transacao,
        criarEntrada(),
      ),
    ).rejects.toBe(erro);

    expect(atualizarSaldo).toHaveBeenCalledTimes(1);
    expect(movimentarLotesMock).not.toHaveBeenCalled();
  });

  it('deve propagar falha na movimentacao dos lotes', async () => {
    const erro = new ConflictException(
      'Lotes insuficientes para a saida.',
    );

    movimentarLotesMock.mockRejectedValue(erro);

    /*
     * A excecao precisa chegar ao servico chamador
     * para que a transacao comercial seja revertida.
     *
     * O rollback real sera homologado separadamente
     * em um banco PostgreSQL descartavel.
     */
    await expect(
      registrarSaidaEstoqueVenda(
        transacao,
        criarEntrada(),
      ),
    ).rejects.toBe(erro);

    expect(atualizarSaldo).toHaveBeenCalledTimes(1);
    expect(criarMovimentacao).toHaveBeenCalledTimes(1);
    expect(movimentarLotesMock).toHaveBeenCalledTimes(1);
  });

  it('deve preservar o saldo acumulado em duas saidas do mesmo produto', async () => {
    /*
     * Simula duas linhas historicas da mesma comanda.
     *
     * Saldo inicial: 19 unidades.
     * Primeira saida: 2 unidades.
     * Segunda saida: 3 unidades.
     * Saldo final esperado: 14 unidades.
     */
    let saldoSimulado = new Prisma.Decimal(19);

    atualizarSaldo.mockImplementation(
      (argumentos: {
        where: {
          quantidadeDisponivel: {
            gte: Prisma.Decimal;
          };
        };
        data: {
          quantidadeDisponivel: {
            decrement: Prisma.Decimal;
          };
        };
      }) => {
        const quantidade =
          argumentos.data.quantidadeDisponivel.decrement;

        if (
          saldoSimulado.lt(
            argumentos.where.quantidadeDisponivel.gte,
          )
        ) {
          return Promise.resolve({ count: 0 });
        }

        saldoSimulado = saldoSimulado.minus(quantidade);

        return Promise.resolve({ count: 1 });
      },
    );

    consultarSaldo.mockImplementation(() =>
      Promise.resolve({
        quantidadeDisponivel: saldoSimulado,
      }),
    );

    criarMovimentacao
      .mockResolvedValueOnce({
        ...movimentacaoPadrao,
        id: 'movimentacao-1',
        quantidade: new Prisma.Decimal(2),
        saldoApos: new Prisma.Decimal(17),
      })
      .mockResolvedValueOnce({
        ...movimentacaoPadrao,
        id: 'movimentacao-2',
        quantidade: new Prisma.Decimal(3),
        saldoApos: new Prisma.Decimal(14),
      });

    const primeira = await registrarSaidaEstoqueVenda(
      transacao,
      criarEntrada('2'),
    );

    const segunda = await registrarSaidaEstoqueVenda(
      transacao,
      criarEntrada('3'),
    );

    expect(primeira.saldoApos.eq(17)).toBe(true);
    expect(segunda.saldoApos.eq(14)).toBe(true);
    expect(saldoSimulado.eq(14)).toBe(true);

    expect(primeira.movimentacaoEstoqueId).toBe(
      'movimentacao-1',
    );

    expect(segunda.movimentacaoEstoqueId).toBe(
      'movimentacao-2',
    );

    expect(criarMovimentacao).toHaveBeenNthCalledWith(
      1,
      {
        data: expect.objectContaining({
          quantidade: new Prisma.Decimal(2),
          saldoApos: new Prisma.Decimal(17),
        }),
      },
    );

    expect(criarMovimentacao).toHaveBeenNthCalledWith(
      2,
      {
        data: expect.objectContaining({
          quantidade: new Prisma.Decimal(3),
          saldoApos: new Prisma.Decimal(14),
        }),
      },
    );

    expect(movimentarLotesMock).toHaveBeenCalledTimes(2);
  });

  it('deve impedir a segunda saida quando o saldo for insuficiente', async () => {
    /*
     * Simula a primeira baixa aceita e a segunda
     * rejeitada pela condicao de saldo do PostgreSQL.
     */
    atualizarSaldo
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    consultarSaldo.mockResolvedValue({
      quantidadeDisponivel: new Prisma.Decimal(1),
    });

    criarMovimentacao.mockResolvedValue({
      ...movimentacaoPadrao,
      saldoApos: new Prisma.Decimal(1),
    });

    await registrarSaidaEstoqueVenda(
      transacao,
      criarEntrada('2'),
    );

    await expect(
      registrarSaidaEstoqueVenda(
        transacao,
        criarEntrada('3'),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(atualizarSaldo).toHaveBeenCalledTimes(2);

    expect(consultarSaldo).toHaveBeenCalledTimes(1);

    // A segunda tentativa nao pode gerar movimento ou lote.
    expect(criarMovimentacao).toHaveBeenCalledTimes(1);
    expect(movimentarLotesMock).toHaveBeenCalledTimes(1);
  });
});
