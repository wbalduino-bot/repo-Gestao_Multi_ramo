import {
  FORMAS_INTEGRADAS,
} from './contrato-pagamento.js';

/**
 * Dados normalizados utilizados exclusivamente
 * para conferir a correspondencia financeira.
 *
 * A evidencia nao deve ser recebida diretamente
 * do frontend nem de uma origem nao autenticada.
 *
 * O servico de reconciliacao devera obter os dados
 * de um adaptador de provedor confiavel.
 */
export interface DadosCorrespondenciaPagamento {
  empresaId: string;
  chaveOperacao: string;
  provedor: string;
  formaPagamento: string;
  valorCentavos: number | bigint;
  estado: string;
  referenciaProvedor: string | null;
}

/**
 * Resultado da verificacao de correspondencia.
 *
 * COMPATIVEL:
 *   Identidade correspondente e estado conclusivo.
 *   Nao representa autorizacao para persistencia.
 *
 * AGUARDAR:
 *   Identidade correspondente, mas sem resultado
 *   financeiro conclusivo.
 *
 * REJEITAR:
 *   Identidade divergente, incompleta ou invalida.
 */
export type AvaliacaoCorrespondenciaReconciliacao =
  | 'COMPATIVEL'
  | 'AGUARDAR'
  | 'REJEITAR';

const LIMITE_CENTAVOS = 99999999999999n;

const ESTADOS_CONCLUSIVOS = new Set<string>([
  'AUTORIZADO',
  'CONFIRMADO',
  'RECUSADO',
  'CANCELADO',
]);

const ESTADOS_NAO_CONCLUSIVOS = new Set<string>([
  'CRIADO',
  'PROCESSANDO',
  'INCERTO',
]);

/**
 * Valida a estrutura de um UUID.
 *
 * A normalizacao de maiusculas e minusculas
 * preserva a identidade dos identificadores.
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
 * Converte valores validos para BigInt.
 *
 * Impede comparacoes financeiras com numeros
 * fracionarios, negativos ou sem precisao segura.
 */
function normalizarCentavos(
  valor: unknown,
): bigint | null {
  if (typeof valor === 'number') {
    if (
      !Number.isSafeInteger(valor) ||
      valor <= 0 ||
      valor > Number(LIMITE_CENTAVOS)
    ) {
      return null;
    }

    return BigInt(valor);
  }

  if (typeof valor === 'bigint') {
    if (
      valor <= 0n ||
      valor > LIMITE_CENTAVOS
    ) {
      return null;
    }

    return valor;
  }

  return null;
}

/**
 * Verifica identificadores textuais sem aceitar
 * valores vazios, espacos externos ou caracteres
 * de controle.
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
 * Confere a correspondencia de uma evidencia
 * com uma operacao financeira existente.
 *
 * Esta funcao e pura:
 * - nao consulta provedores;
 * - nao acessa o PostgreSQL;
 * - nao altera estados;
 * - nao confirma pagamentos;
 * - nao realiza cobrancas.
 *
 * IMPORTANTE:
 * A igualdade entre os dados nao comprova
 * autenticidade da resposta.
 *
 * A futura rotina de reconciliacao devera
 * validar a origem confiavel, a integridade
 * da resposta e a politica de transicoes
 * antes de persistir qualquer alteracao.
 */
export function avaliarCorrespondenciaReconciliacao(
  operacao: DadosCorrespondenciaPagamento,
  evidencia: DadosCorrespondenciaPagamento,
): AvaliacaoCorrespondenciaReconciliacao {
  /*
   * Somente operacoes INCERTO podem utilizar
   * este fluxo de correspondencia.
   */
  if (
    !operacao ||
    !evidencia ||
    operacao.estado !== 'INCERTO'
  ) {
    return 'REJEITAR';
  }

  const empresaOperacao =
    normalizarUuid(operacao.empresaId);

  const empresaEvidencia =
    normalizarUuid(evidencia.empresaId);

  const chaveOperacao =
    normalizarUuid(operacao.chaveOperacao);

  const chaveEvidencia =
    normalizarUuid(evidencia.chaveOperacao);

  /*
   * Rejeita identificadores invalidos,
   * ausentes ou pertencentes a outra operacao.
   */
  if (
    !empresaOperacao ||
    !empresaEvidencia ||
    !chaveOperacao ||
    !chaveEvidencia ||
    empresaOperacao !== empresaEvidencia ||
    chaveOperacao !== chaveEvidencia
  ) {
    return 'REJEITAR';
  }

  /*
   * Confere a identificacao exata do provedor.
   * Provedores diferentes nunca podem
   * compartilhar uma reconciliacao.
   */
  if (
    !textoValido(operacao.provedor, 40) ||
    !textoValido(evidencia.provedor, 40) ||
    operacao.provedor !== evidencia.provedor
  ) {
    return 'REJEITAR';
  }

  /*
   * A forma de pagamento precisa ser valida
   * e corresponder a operacao original.
   */
  if (
    !(FORMAS_INTEGRADAS as readonly string[])
      .includes(operacao.formaPagamento) ||
    operacao.formaPagamento !==
      evidencia.formaPagamento
  ) {
    return 'REJEITAR';
  }

  /*
   * Compara os valores em centavos sem
   * arredondamento ou perda de precisao.
   */
  const valorOperacao =
    normalizarCentavos(operacao.valorCentavos);

  const valorEvidencia =
    normalizarCentavos(evidencia.valorCentavos);

  if (
    valorOperacao === null ||
    valorEvidencia === null ||
    valorOperacao !== valorEvidencia
  ) {
    return 'REJEITAR';
  }

  /*
   * Nesta versao, a referencia do provedor
   * precisa existir previamente na operacao.
   *
   * Respostas com referencia diferente,
   * ausente ou vazia sao rejeitadas.
   */
  if (
    !textoValido(operacao.referenciaProvedor, 200) ||
    !textoValido(evidencia.referenciaProvedor, 200) ||
    operacao.referenciaProvedor !==
      evidencia.referenciaProvedor
  ) {
    return 'REJEITAR';
  }

  /*
   * Um resultado conclusivo e estruturalmente
   * compativel, mas ainda nao esta autenticado.
   */
  if (ESTADOS_CONCLUSIVOS.has(evidencia.estado)) {
    return 'COMPATIVEL';
  }

  /*
   * Respostas intermediarias nao resolvem
   * uma operacao financeira incerta.
   */
  if (
    ESTADOS_NAO_CONCLUSIVOS.has(evidencia.estado)
  ) {
    return 'AGUARDAR';
  }

  // Estados desconhecidos sao rejeitados.
  return 'REJEITAR';
}
