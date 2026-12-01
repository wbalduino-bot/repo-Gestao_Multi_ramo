import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  calcularPagamentoComanda,
  prepararOperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

/**
 * Homologa o contrato comercial sem acessar
 * banco de dados, gateways ou operadoras.
 */
describe('operacao de fechamento da comanda', () => {
  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  const CHAVE =
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const VERSAO = 'a'.repeat(64);

  function decimal(valor: string | number) {
    return new Prisma.Decimal(valor);
  }

  function entrada(
    alteracoes: Record<string, unknown> = {},
  ) {
    return {
      chaveOperacao: CHAVE,
      versaoConta: VERSAO,
      formaPagamento: 'DINHEIRO',
      valorRecebido: '100.00',
      recebimentoConfirmado: true,
      ...alteracoes,
    };
  }

  function preparar(
    alteracoes: Record<string, unknown> = {},
  ) {
    return prepararOperacaoFechamentoComanda(
      COMANDA,
      entrada(alteracoes),
    );
  }

  function prepararSemDinheiro(
    formaPagamento: string,
  ) {
    return prepararOperacaoFechamentoComanda(
      COMANDA,
      {
        chaveOperacao: CHAVE,
        versaoConta: VERSAO,
        formaPagamento,
        recebimentoConfirmado: true,
      },
    );
  }

  it('deve preparar pagamento em dinheiro com troco correto', () => {
    const operacao = preparar();

    expect(operacao).toEqual({
      chave: CHAVE,
      hash: expect.stringMatching(
        /^[a-f0-9]{64}$/,
      ),
      comandaId: COMANDA,
      versaoConta: VERSAO,
      formaPagamento: 'DINHEIRO',
      valorRecebido: '100.00',
    });

    const pagamento =
      calcularPagamentoComanda(
        decimal(56),
        operacao,
      );

    expect(pagamento).toEqual({
      formaPagamento: 'DINHEIRO',
      total: decimal(56),
      valorRecebido: decimal(100),
      troco: decimal(44),
    });
  });

  it('deve aceitar pagamento em dinheiro sem troco', () => {
    const pagamento =
      calcularPagamentoComanda(
        decimal(56),
        preparar({
          valorRecebido: '56',
        }),
      );

    expect(pagamento.troco?.eq(0)).toBe(true);
  });

  it('deve calcular troco decimal sem erros de ponto flutuante', () => {
    const pagamento =
      calcularPagamentoComanda(
        decimal('19.93'),
        preparar({
          valorRecebido: '20.00',
        }),
      );

    expect(
      pagamento.troco?.eq('0.07'),
    ).toBe(true);
  });

  it('deve rejeitar valor inferior ao total da comanda', () => {
    expect(() =>
      calcularPagamentoComanda(
        decimal(56),
        preparar({
          valorRecebido: '55.99',
        }),
      ),
    ).toThrow(BadRequestException);
  });

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve aceitar recebimento manual por %s sem troco',
    forma => {
      const operacao =
        prepararSemDinheiro(forma);

      expect(
        calcularPagamentoComanda(
          decimal(56),
          operacao,
        ),
      ).toEqual({
        formaPagamento: forma,
        total: decimal(56),
        valorRecebido: null,
        troco: null,
      });
    },
  );

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve rejeitar valor recebido informado para %s',
    formaPagamento => {
      expect(() =>
        preparar({ formaPagamento }),
      ).toThrow(BadRequestException);
    },
  );

  it('deve rejeitar forma de pagamento nao suportada', () => {
    expect(() =>
      preparar({
        formaPagamento: 'OUTRO',
      }),
    ).toThrow(BadRequestException);
  });

  it('deve rejeitar comanda com identificador invalido', () => {
    expect(() =>
      prepararOperacaoFechamentoComanda(
        'comanda-invalida',
        entrada(),
      ),
    ).toThrow(BadRequestException);
  });

  it.each([
    undefined,
    null,
    '',
    'chave-invalida',
  ])(
    'deve rejeitar chave de operacao invalida: %s',
    chaveOperacao => {
      expect(() =>
        preparar({ chaveOperacao }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([
    undefined,
    'a'.repeat(63),
    'z'.repeat(64),
    'a'.repeat(64) + '\n',
  ])(
    'deve rejeitar versao da conta invalida: %s',
    versaoConta => {
      expect(() =>
        preparar({ versaoConta }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([
    undefined,
    false,
    'true',
    1,
  ])(
    'deve exigir confirmacao explicita do operador: %s',
    recebimentoConfirmado => {
      expect(() =>
        preparar({ recebimentoConfirmado }),
      ).toThrow(BadRequestException);
    },
  );

  /*
   * O formato monetario da API e decimal,
   * independente da formatacao exibida ao usuario.
   */
  it.each([
    undefined,
    null,
    100,
    '',
    '0',
    '-10',
    '10.001',
    '10,00',
    '1e2',
    ' 100',
    '100\n',
    '1000000000000.00',
  ])(
    'deve rejeitar valor recebido invalido: %s',
    valorRecebido => {
      expect(() =>
        preparar({ valorRecebido }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([
    'empresaId',
    'usuarioId',
    'total',
    'itens',
    'percentualDesconto',
  ])(
    'deve rejeitar campo comercial nao autorizado: %s',
    campo => {
      expect(() =>
        preparar({
          [campo]: 'valor-nao-autorizado',
        }),
      ).toThrow(BadRequestException);
    },
  );

  it.each([
    '0',
    '-1',
    '10.001',
    'NaN',
    'Infinity',
    '1000000000000',
  ])(
    'deve rejeitar total historico invalido: %s',
    total => {
      expect(() =>
        calcularPagamentoComanda(
          decimal(total),
          preparar(),
        ),
      ).toThrow(ConflictException);
    },
  );

  it('deve aceitar o limite monetario suportado pela venda', () => {
    const limite = '999999999999.99';

    const pagamento =
      calcularPagamentoComanda(
        decimal(limite),
        preparar({
          valorRecebido: limite,
        }),
      );

    expect(
      pagamento.valorRecebido?.eq(limite),
    ).toBe(true);

    expect(pagamento.troco?.eq(0)).toBe(true);
  });

  it('deve manter hash em reenvios monetariamente equivalentes', () => {
    const primeira = preparar({
      valorRecebido: '100',
    });

    const segunda = preparar({
      valorRecebido: '100.00',
      chaveOperacao: CHAVE.toUpperCase(),
    });

    expect(segunda.chave).toBe(primeira.chave);
    expect(segunda.hash).toBe(primeira.hash);
  });

  it('deve alterar hash quando o valor recebido mudar', () => {
    const primeira = preparar();

    const segunda = preparar({
      valorRecebido: '90.00',
    });

    expect(segunda.chave).toBe(primeira.chave);
    expect(segunda.hash).not.toBe(primeira.hash);
  });

  it('deve alterar hash quando a versao da conta mudar', () => {
    const primeira = preparar();

    const segunda = preparar({
      versaoConta: 'b'.repeat(64),
    });

    expect(segunda.hash).not.toBe(primeira.hash);
  });

  it('deve alterar hash quando a forma de pagamento mudar', () => {
    const primeira = prepararSemDinheiro('PIX');

    const segunda =
      prepararSemDinheiro('CARTAO_DEBITO');

    expect(segunda.hash).not.toBe(primeira.hash);
  });

  it('deve alterar hash quando a comanda mudar', () => {
    const primeira = preparar();

    const segunda =
      prepararOperacaoFechamentoComanda(
        '22222222-2222-4222-8222-222222222222',
        entrada(),
      );

    expect(segunda.hash).not.toBe(primeira.hash);
  });
});
