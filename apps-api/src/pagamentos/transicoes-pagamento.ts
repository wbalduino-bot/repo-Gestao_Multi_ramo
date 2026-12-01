import type {
  EstadoPagamento,
} from './contrato-pagamento.js';

/**
 * Resultado da avaliação de uma transição financeira.
 *
 * PERMITIDA:
 *   A política reconhece a mudança solicitada.
 *
 * SEM_ALTERACAO:
 *   O pagamento já está no estado solicitado.
 *
 * PROIBIDA:
 *   A mudança viola as regras do ciclo financeiro.
 */
export type AvaliacaoTransicaoPagamento =
  | 'PERMITIDA'
  | 'SEM_ALTERACAO'
  | 'PROIBIDA';

/**
 * Relação explícita das mudanças de estado permitidas.
 *
 * Esta tabela NÃO autoriza operações financeiras.
 *
 * O serviço responsável pela persistência deverá:
 * - validar a origem da informação;
 * - verificar a autorização técnica;
 * - exigir evidência confiável do provedor;
 * - aplicar transições com controle de concorrência;
 * - registrar auditoria na mesma transação.
 *
 * Estados RECUSADO, CANCELADO e CONFIRMADO não
 * permitem novas transições nesta versão.
 *
 * Estornos de pagamentos confirmados terão
 * um fluxo específico, com histórico próprio.
 */
const TRANSICOES_PERMITIDAS: Readonly<
  Record<EstadoPagamento, readonly EstadoPagamento[]>
> = {
  CRIADO: [
    'PROCESSANDO',
  ],

  PROCESSANDO: [
    'AUTORIZADO',
    'CONFIRMADO',
    'RECUSADO',
    'CANCELADO',
    'INCERTO',
  ],

  AUTORIZADO: [
    'CONFIRMADO',
    'CANCELADO',
    'INCERTO',
  ],

  CONFIRMADO: [],

  RECUSADO: [],

  CANCELADO: [],

  /*
   * A resolução de uma operação INCERTA dependerá
   * obrigatoriamente de reconciliação financeira.
   *
   * Esta tabela reconhece os destinos possíveis,
   * mas não comprova que ocorreu uma reconciliação.
   */
  INCERTO: [
    'AUTORIZADO',
    'CONFIRMADO',
    'RECUSADO',
    'CANCELADO',
  ],
};

/**
 * Avalia uma possível mudança de estado.
 *
 * A função é pura:
 * - não acessa PostgreSQL;
 * - não utiliza rede;
 * - não chama provedores;
 * - não modifica operações financeiras.
 *
 * Estados desconhecidos são rejeitados,
 * mesmo quando atual e próximo forem iguais.
 */
export function avaliarTransicaoPagamento(
  atual: EstadoPagamento,
  proximo: EstadoPagamento,
): AvaliacaoTransicaoPagamento {
  /*
   * Verifica a existência dos dois estados.
   * Esta validação defensiva evita aceitar
   * valores inesperados recebidos em runtime.
   */
  const atualValido = Object.prototype.hasOwnProperty.call(
    TRANSICOES_PERMITIDAS,
    atual,
  );

  const proximoValido = Object.prototype.hasOwnProperty.call(
    TRANSICOES_PERMITIDAS,
    proximo,
  );

  if (!atualValido || !proximoValido) {
    return 'PROIBIDA';
  }

  /*
   * Repetir o mesmo estado não representa
   * uma nova transição financeira.
   *
   * A persistência deverá tratar isso de
   * maneira idempotente.
   */
  if (atual === proximo) {
    return 'SEM_ALTERACAO';
  }

  /*
   * Somente os destinos expressamente previstos
   * na política podem ser considerados válidos.
   */
  const destinosPermitidos = TRANSICOES_PERMITIDAS[atual];

  if (destinosPermitidos.includes(proximo)) {
    return 'PERMITIDA';
  }

  // Qualquer outra mudança é bloqueada.
  return 'PROIBIDA';
}
