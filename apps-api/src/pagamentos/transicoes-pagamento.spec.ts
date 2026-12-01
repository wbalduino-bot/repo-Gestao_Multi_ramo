import { describe, expect, it } from 'vitest';

import type { EstadoPagamento } from './contrato-pagamento.js';

import {
  avaliarTransicaoPagamento,
} from './transicoes-pagamento.js';

/**
 * Testa a política inicial de transições financeiras.
 *
 * A função avaliada não acessa banco, provedor ou rede.
 * A origem confiável de cada mudança será verificada
 * posteriormente pelo serviço de persistência.
 */
describe('Máquina de estados financeiros', () => {
  const estados: EstadoPagamento[] = [
    'CRIADO',
    'PROCESSANDO',
    'AUTORIZADO',
    'CONFIRMADO',
    'RECUSADO',
    'CANCELADO',
    'INCERTO',
  ];

  const permitidas: Array<
    [EstadoPagamento, EstadoPagamento]
  > = [
    ['CRIADO', 'PROCESSANDO'],

    ['PROCESSANDO', 'AUTORIZADO'],
    ['PROCESSANDO', 'CONFIRMADO'],
    ['PROCESSANDO', 'RECUSADO'],
    ['PROCESSANDO', 'CANCELADO'],
    ['PROCESSANDO', 'INCERTO'],

    ['AUTORIZADO', 'CONFIRMADO'],
    ['AUTORIZADO', 'CANCELADO'],
    ['AUTORIZADO', 'INCERTO'],

    // Só poderão ser aplicadas por reconciliação
    // com evidência confiável do provedor.
    ['INCERTO', 'AUTORIZADO'],
    ['INCERTO', 'CONFIRMADO'],
    ['INCERTO', 'RECUSADO'],
    ['INCERTO', 'CANCELADO'],
  ];

  /**
   * Transições legítimas são reconhecidas pela política.
   * Isso não autoriza o frontend a executá-las.
   */
  it.each(permitidas)(
    'deve permitir %s para %s',
    (atual, proximo) => {
      expect(
        avaliarTransicaoPagamento(atual, proximo),
      ).toBe('PERMITIDA');
    },
  );

  /**
   * A repetição do mesmo estado é identificada
   * separadamente para permitir idempotência,
   * sem criar uma segunda mudança financeira.
   */
  it.each(estados)(
    'deve reconhecer repeticao de %s',
    (estado) => {
      expect(
        avaliarTransicaoPagamento(estado, estado),
      ).toBe('SEM_ALTERACAO');
    },
  );

  const proibidas: Array<
    [EstadoPagamento, EstadoPagamento]
  > = [
    ['CRIADO', 'AUTORIZADO'],
    ['CRIADO', 'CONFIRMADO'],
    ['CRIADO', 'RECUSADO'],
    ['CRIADO', 'INCERTO'],

    ['PROCESSANDO', 'CRIADO'],
    ['AUTORIZADO', 'PROCESSANDO'],

    // Estorno de pagamento confirmado exige fluxo próprio.
    ['CONFIRMADO', 'CANCELADO'],
    ['CONFIRMADO', 'RECUSADO'],
    ['CONFIRMADO', 'PROCESSANDO'],

    ['RECUSADO', 'CONFIRMADO'],
    ['RECUSADO', 'PROCESSANDO'],

    ['CANCELADO', 'AUTORIZADO'],
    ['CANCELADO', 'CONFIRMADO'],

    // Um resultado incerto exige reconciliação,
    // não uma nova tentativa de processamento.
    ['INCERTO', 'PROCESSANDO'],
    ['INCERTO', 'CRIADO'],
  ];

  /**
   * Impede retornos indevidos e alterações
   * incompatíveis com o histórico financeiro.
   */
  it.each(proibidas)(
    'deve proibir %s para %s',
    (atual, proximo) => {
      expect(
        avaliarTransicaoPagamento(atual, proximo),
      ).toBe('PROIBIDA');
    },
  );
});
