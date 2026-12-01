import {
  FORMAS_INTEGRADAS,
} from './contrato-pagamento.js';

import {
  avaliarCorrespondenciaReconciliacao,
  type DadosCorrespondenciaPagamento,
  type AvaliacaoCorrespondenciaReconciliacao,
} from './reconciliacao-pagamento.js';

import {
  normalizarEvidenciaProvedor,
} from './evidencia-provedor.js';

/**
 * Identificadores necessários para consultar
 * uma transação já conhecida pelo adaptador.
 *
 * Não representa solicitação de nova cobrança.
 */
export interface ConsultaInternaReconciliacao {
  empresaId: string;
  chaveOperacao: string;
  referenciaProvedor: string;
}

/**
 * Contrato exclusivamente interno de consulta.
 *
 * O adaptador será selecionado futuramente por
 * um serviço confiável do backend.
 *
 * O campo identificador NÃO comprova autenticidade
 * ou autorização por si só.
 */
export interface AdaptadorConsultaReconciliacao {
  identificador: string;

  consultar(
    consulta: ConsultaInternaReconciliacao,
  ): Promise<unknown>;
}

const LIMITE_CENTAVOS = 99999999999999n;

/**
 * Valida UUID e retorna sua forma normalizada.
 */
function normalizarUuid(
  valor: unknown,
): string | null {
  if (
    typeof valor !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(valor)
  ) {
    return null;
  }

  return valor.toLowerCase();
}

/**
 * Verifica textos utilizados como identificadores.
 */
function textoValido(
  valor: unknown,
  limite: number,
): valor is string {
  return (
    typeof valor === 'string' &&
    valor.length > 0 &&
    valor.length <= limite &&
    valor.trim() === valor &&
    !/[\x00-\x1f\x7f]/.test(valor)
  );
}

/**
 * Valida um valor financeiro armazenado localmente.
 *
 * O PostgreSQL utiliza BigInt, enquanto outras
 * camadas podem utilizar inteiros seguros.
 */
function valorValido(
  valor: unknown,
): boolean {
  if (typeof valor === 'bigint') {
    return valor > 0n && valor <= LIMITE_CENTAVOS;
  }

  return (
    typeof valor === 'number' &&
    Number.isSafeInteger(valor) &&
    valor > 0 &&
    valor <= Number(LIMITE_CENTAVOS)
  );
}

/**
 * Consulta uma operação INCERTA por meio de
 * um adaptador fornecido internamente.
 *
 * Esta função NÃO:
 * - seleciona ou autentica o adaptador;
 * - realiza cobrança;
 * - confirma pagamentos;
 * - altera registros no PostgreSQL;
 * - registra vendas ou movimenta estoque.
 *
 * COMPATIVEL indica somente correspondência
 * estrutural, não autorização financeira.
 */
export async function consultarCorrespondenciaReconciliacao(
  operacao: DadosCorrespondenciaPagamento,
  adaptador: AdaptadorConsultaReconciliacao,
): Promise<AvaliacaoCorrespondenciaReconciliacao> {
  /*
   * Impede consulta quando faltam a operação
   * ou as capacidades mínimas do adaptador.
   */
  if (
    !operacao ||
    !adaptador ||
    typeof adaptador.consultar !== 'function'
  ) {
    return 'REJEITAR';
  }

  /*
   * Este fluxo atende exclusivamente operações
   * cujo resultado financeiro permanece INCERTO.
   */
  if (operacao.estado !== 'INCERTO') {
    return 'REJEITAR';
  }

  const empresaId = normalizarUuid(
    operacao.empresaId,
  );

  const chaveOperacao = normalizarUuid(
    operacao.chaveOperacao,
  );

  /*
   * A consulta não pode utilizar identificadores
   * ausentes, inválidos ou incompletos.
   */
  if (!empresaId || !chaveOperacao) {
    return 'REJEITAR';
  }

  /*
   * Verifica a correspondência nominal com o
   * provedor associado à operação.
   *
   * Esta verificação não autentica o adaptador.
   * Sua seleção autorizada será responsabilidade
   * de uma futura camada de orquestração.
   */
  if (
    !textoValido(operacao.provedor, 40) ||
    adaptador.identificador !== operacao.provedor
  ) {
    return 'REJEITAR';
  }

  /*
   * A referência original precisa estar
   * registrada antes da consulta.
   *
   * Nunca inventamos uma referência usando
   * dados do próprio pedido.
   */
  if (
    !textoValido(operacao.referenciaProvedor, 200)
  ) {
    return 'REJEITAR';
  }

  /*
   * Valida a modalidade e o valor original
   * antes de acessar o adaptador.
   */
  if (
    !(FORMAS_INTEGRADAS as readonly string[])
      .includes(operacao.formaPagamento) ||
    !valorValido(operacao.valorCentavos)
  ) {
    return 'REJEITAR';
  }

  /*
   * Consulta exclusivamente a transação conhecida.
   *
   * O método consultar não deve iniciar,
   * confirmar ou cancelar cobranças.
   *
   * Um adaptador real precisará garantir
   * essa propriedade em sua implementação.
   */
  let resposta: unknown;

  try {
    resposta = await adaptador.consultar({
      empresaId,
      chaveOperacao,
      referenciaProvedor:
        operacao.referenciaProvedor,
    });
  } catch {
    /*
     * Falha de comunicação não significa
     * pagamento recusado.
     *
     * Preserva a incerteza financeira.
     */
    return 'AGUARDAR';
  }

  /*
   * A resposta é tratada como dado desconhecido,
   * mesmo quando recebida de um adaptador interno.
   */
  const evidencia =
    normalizarEvidenciaProvedor(resposta);

  if (!evidencia) {
    return 'REJEITAR';
  }

  /*
   * Confere empresa, operação, provedor,
   * forma, valor, referência e estado.
   *
   * Nenhuma confirmação financeira é
   * persistida por esta função.
   */
  return avaliarCorrespondenciaReconciliacao(
    operacao,
    evidencia,
  );
}
