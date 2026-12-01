import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  consultarFechamentoDaOperacao,
} from './consultar-fechamento-operacao.js';

import {
  prepararOperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

/**
 * Homologa a recuperacao idempotente usando
 * somente modelos simulados do Prisma.
 */
describe('consultarFechamentoDaOperacao', () => {
  const EMPRESA = 'empresa-1';
  const OPERADOR = 'usuario-1';

  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  const CHAVE =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const DATA = new Date(
    '2026-11-30T15:00:00Z',
  );

  const operacao =
    prepararOperacaoFechamentoComanda(
      COMANDA,
      {
        chaveOperacao: CHAVE,
        versaoConta: 'a'.repeat(64),
        formaPagamento: 'DINHEIRO',
        valorRecebido: '100.00',
        recebimentoConfirmado: true,
      },
    );

  const consultarUsuario = vi.fn();
  const consultarVenda = vi.fn();

  const banco = {
    usuario: {
      findFirst: consultarUsuario,
    },
    venda: {
      findFirst: consultarVenda,
    },
  } as unknown as Parameters<
    typeof consultarFechamentoDaOperacao
  >[0];

  function decimal(valor: string | number) {
    return new Prisma.Decimal(valor);
  }

  function comanda() {
    return {
      id: COMANDA,
      empresaId: EMPRESA,
      mesaId: 'mesa-1',
      status: 'ENCERRADA',
      vendaId: 'venda-1',
      encerradaPorId: OPERADOR,
      encerradaEm: DATA,
    };
  }

  function venda() {
    return {
      id: 'venda-1',
      empresaId: EMPRESA,
      usuarioId: OPERADOR,
      hashRequisicao: operacao.hash,
      formaPagamento: 'DINHEIRO',
      total: decimal(56),
      valorRecebido: decimal(100),
      troco: decimal(44),
      criadoEm: DATA,
      comanda: comanda(),
    };
  }

  function consultar() {
    return consultarFechamentoDaOperacao(
      banco,
      EMPRESA,
      OPERADOR,
      operacao,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();

    consultarUsuario.mockResolvedValue({
      id: OPERADOR,
    });

    consultarVenda.mockResolvedValue(
      venda(),
    );
  });

  it('deve recuperar o fechamento original sem recalcular a venda', async () => {
    const resultado = await consultar();

    expect(resultado).toEqual({
      comandaId: COMANDA,
      mesaId: 'mesa-1',
      vendaId: 'venda-1',
      status: 'ENCERRADA',
      formaPagamento: 'DINHEIRO',
      total: '56.00',
      valorRecebido: '100.00',
      troco: '44.00',
      encerradaEm: DATA,
      criadoEm: DATA,
    });

    expect(
      consultarUsuario,
    ).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: OPERADOR,
        empresaId: EMPRESA,
        ativo: true,
      },
      select: {
        id: true,
      },
    });

    expect(
      consultarVenda,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: {
          empresaId: EMPRESA,
          chaveOperacao: CHAVE,
        },
      }),
    );
  });

  it('deve identificar chave de operacao ainda nao utilizada', async () => {
    consultarVenda.mockResolvedValue(null);

    await expect(
      consultar(),
    ).resolves.toBeNull();
  });

  it.each([
    null,
    { id: 'outro-usuario' },
  ])(
    'deve rejeitar identidade nao autorizada %j',
    async usuario => {
      consultarUsuario.mockResolvedValue(
        usuario,
      );

      await expect(
        consultar(),
      ).rejects.toBeInstanceOf(
        ForbiddenException,
      );

      expect(
        consultarVenda,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['outra empresa', { empresaId: 'empresa-2' }],
    ['outro operador', { usuarioId: 'usuario-2' }],
    ['outro hash', { hashRequisicao: 'b'.repeat(64) }],
    ['outra forma', { formaPagamento: 'PIX' }],
    ['venda convencional', { comanda: null }],
  ] as const)(
    'deve rejeitar chave utilizada por %s',
    async (_cenario, alteracoes) => {
      consultarVenda.mockResolvedValue({
        ...venda(),
        ...alteracoes,
      });

      await expect(
        consultar(),
      ).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );

  it.each([
    ['outra comanda', { id: 'comanda-2' }],
    ['outra empresa', { empresaId: 'empresa-2' }],
    ['outra venda', { vendaId: 'venda-2' }],
    ['comanda aberta', { status: 'ABERTA' }],
    ['comanda cancelada', { status: 'CANCELADA' }],
    ['outro encerrador', { encerradaPorId: 'usuario-2' }],
    ['sem data de encerramento', { encerradaEm: null }],
  ] as const)(
    'deve rejeitar vinculo inconsistente: %s',
    async (_cenario, alteracoes) => {
      consultarVenda.mockResolvedValue({
        ...venda(),
        comanda: {
          ...comanda(),
          ...alteracoes,
        },
      });

      await expect(
        consultar(),
      ).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );

  it.each([
    ['total zero', { total: decimal(0) }],
    ['total invalido', { total: decimal('NaN') }],
    ['valor recebido divergente', { valorRecebido: decimal(90) }],
    ['valor recebido ausente', { valorRecebido: null }],
    ['troco incorreto', { troco: decimal(40) }],
    ['troco ausente', { troco: null }],
    ['total superior ao recebido', { total: decimal(110) }],
  ] as const)(
    'deve rejeitar registro financeiro inconsistente: %s',
    async (_cenario, alteracoes) => {
      consultarVenda.mockResolvedValue({
        ...venda(),
        ...alteracoes,
      });

      await expect(
        consultar(),
      ).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve recuperar fechamento por %s sem troco',
    async formaPagamento => {
      const operacaoSemDinheiro =
        prepararOperacaoFechamentoComanda(
          COMANDA,
          {
            chaveOperacao: CHAVE,
            versaoConta: 'a'.repeat(64),
            formaPagamento,
            recebimentoConfirmado: true,
          },
        );

      consultarVenda.mockResolvedValue({
        ...venda(),
        hashRequisicao:
          operacaoSemDinheiro.hash,
        formaPagamento,
        valorRecebido: null,
        troco: null,
      });

      const resultado =
        await consultarFechamentoDaOperacao(
          banco,
          EMPRESA,
          OPERADOR,
          operacaoSemDinheiro,
        );

      expect(resultado).toMatchObject({
        vendaId: 'venda-1',
        formaPagamento,
        total: '56.00',
        valorRecebido: null,
        troco: null,
      });
    },
  );

  it('deve rejeitar troco indevido em pagamento por PIX', async () => {
    const operacaoPix =
      prepararOperacaoFechamentoComanda(
        COMANDA,
        {
          chaveOperacao: CHAVE,
          versaoConta: 'a'.repeat(64),
          formaPagamento: 'PIX',
          recebimentoConfirmado: true,
        },
      );

    consultarVenda.mockResolvedValue({
      ...venda(),
      hashRequisicao: operacaoPix.hash,
      formaPagamento: 'PIX',
      valorRecebido: null,
      troco: decimal(1),
    });

    await expect(
      consultarFechamentoDaOperacao(
        banco,
        EMPRESA,
        OPERADOR,
        operacaoPix,
      ),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('deve propagar falha de consulta sem autorizar nova venda', async () => {
    const erro = new Error(
      'Falha simulada na consulta da venda.',
    );

    consultarVenda.mockRejectedValue(erro);

    await expect(
      consultar(),
    ).rejects.toBe(erro);
  });
});
