import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  validarSnapshotPagamento,
} from './snapshot-pagamento.js';

/**
 * Testes de segurança e normalização do snapshot financeiro.
 *
 * Não acessam PostgreSQL, provedores externos,
 * terminais físicos ou dados financeiros reais.
 */
describe('Snapshot financeiro de pagamentos', () => {
  /**
   * O contrato inicial aceita apenas a versão 1
   * e o total calculado pelo backend.
   */
  it('deve aceitar snapshot válido', () => {
    const resultado = validarSnapshotPagamento(
      {
        versao: 1,
        totalCentavos: 15780,
      },
      15780,
    );

    expect(resultado).toEqual({
      versao: 1,
      totalCentavos: 15780,
    });
  });

  /**
   * A ordem das propriedades não pode alterar
   * a representação normalizada do pedido.
   */
  it('deve normalizar propriedades em ordens diferentes', () => {
    const primeiro = validarSnapshotPagamento(
      {
        versao: 1,
        totalCentavos: 15780,
      },
      15780,
    );

    const segundo = validarSnapshotPagamento(
      {
        totalCentavos: 15780,
        versao: 1,
      },
      15780,
    );

    expect(JSON.stringify(primeiro))
      .toBe(JSON.stringify(segundo));
  });

  /**
   * O valor registrado não pode divergir do
   * valor financeiro validado pelo backend.
   */
  it('deve rejeitar total divergente', () => {
    expect(() =>
      validarSnapshotPagamento(
        {
          versao: 1,
          totalCentavos: 10000,
        },
        15780,
      ),
    ).toThrow();
  });

  /**
   * Dados de cartão não devem ser aceitos,
   * mesmo que outros campos sejam válidos.
   */
  it('deve rejeitar dados sensíveis', () => {
    expect(() =>
      validarSnapshotPagamento(
        {
          versao: 1,
          totalCentavos: 15780,
          numeroCartao: '4111111111111111',
        },
        15780,
      ),
    ).toThrow();
  });

  /**
   * O snapshot não deve aceitar propriedades
   * desconhecidas ou estruturas adicionais.
   */
  it('deve rejeitar campos não permitidos', () => {
    expect(() =>
      validarSnapshotPagamento(
        {
          versao: 1,
          totalCentavos: 15780,
          observacao: 'campo inesperado',
        },
        15780,
      ),
    ).toThrow();
  });

  /**
   * Valores fracionários ou fora dos limites
   * financeiros não podem ser persistidos.
   */
  it('deve rejeitar valor financeiro inválido', () => {
    expect(() =>
      validarSnapshotPagamento(
        {
          versao: 1,
          totalCentavos: 15780.5,
        },
        15780.5,
      ),
    ).toThrow();
  });

  /**
   * Versões diferentes exigirão contratos
   * próprios e não serão aceitas implicitamente.
   */
  it('deve rejeitar versão desconhecida', () => {
    expect(() =>
      validarSnapshotPagamento(
        {
          versao: 2,
          totalCentavos: 15780,
        },
        15780,
      ),
    ).toThrow();
  });
});
