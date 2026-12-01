import {
  FORMAS_INTEGRADAS,
  type EstadoPagamento,
  type FormaIntegrada,
} from './contrato-pagamento.js';

/**
 * Evidencia financeira estruturalmente validada.
 *
 * IMPORTANTE:
 * Este tipo nao comprova autenticidade ou origem.
 * Somente um adaptador confiavel podera fornecer
 * dados para uma futura reconciliacao operacional.
 */
export interface EvidenciaProvedorNormalizada {
  empresaId: string;
  chaveOperacao: string;
  provedor: string;
  formaPagamento: FormaIntegrada;
  valorCentavos: number;
  estado: EstadoPagamento;
  referenciaProvedor: string;
}

/**
 * Estados conhecidos pelo contrato financeiro.
 *
 * O reconhecimento do estado nao significa
 * que a transicao esteja autorizada.
 */
const ESTADOS_CONHECIDOS =
  new Set<string>([
    'CRIADO',
    'PROCESSANDO',
    'AUTORIZADO',
    'CONFIRMADO',
    'RECUSADO',
    'CANCELADO',
    'INCERTO',
  ]);

const LIMITE_CENTAVOS = 99999999999999;

/**
 * Valida um UUID sem alterar sua identidade.
 *
 * Maiusculas sao normalizadas para minusculas.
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
 * Rejeita campos textuais vazios, acima
 * do limite ou com caracteres de controle.
 *
 * Nao modifica silenciosamente valores
 * recebidos do provedor.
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
 * Confere a forma de pagamento reconhecida.
 */
function formaValida(
  valor: unknown,
): valor is FormaIntegrada {
  return (
    typeof valor === 'string' &&
    (FORMAS_INTEGRADAS as readonly string[])
      .includes(valor)
  );
}

/**
 * Confere o estado financeiro reconhecido.
 */
function estadoValido(
  valor: unknown,
): valor is EstadoPagamento {
  return (
    typeof valor === 'string' &&
    ESTADOS_CONHECIDOS.has(valor)
  );
}

/**
 * Normaliza dados de uma futura consulta
 * financeira realizada por um adaptador.
 *
 * A entrada e tratada como nao confiavel.
 *
 * Esta funcao:
 * - exige todos os campos obrigatorios;
 * - verifica identificadores UUID;
 * - valida provedor e referencia;
 * - confere forma e estado financeiros;
 * - preserva valores em centavos;
 * - descarta propriedades adicionais.
 *
 * Esta funcao NAO:
 * - comprova autenticidade;
 * - consulta provedores;
 * - realiza cobrancas;
 * - confirma pagamentos;
 * - acessa ou modifica o PostgreSQL.
 */
export function normalizarEvidenciaProvedor(
  entrada: unknown,
): EvidenciaProvedorNormalizada | null {
  /*
   * Rejeita entradas sem estrutura
   * de objeto financeiro.
   */
  if (
    entrada === null ||
    typeof entrada !== 'object' ||
    Array.isArray(entrada)
  ) {
    return null;
  }

  const dados = entrada as Record<
    string,
    unknown
  >;

  /*
   * Confere os identificadores sem preencher
   * informacoes ausentes com dados locais.
   */
  const empresaId = normalizarUuid(
    dados.empresaId,
  );

  const chaveOperacao = normalizarUuid(
    dados.chaveOperacao,
  );

  if (!empresaId || !chaveOperacao) {
    return null;
  }

  /*
   * Exige a identificacao do provedor
   * e a referencia da transacao.
   */
  if (
    !textoValido(dados.provedor, 40) ||
    !textoValido(dados.referenciaProvedor, 200)
  ) {
    return null;
  }

  /*
   * Rejeita modalidades e estados
   * desconhecidos pelo sistema.
   */
  if (
    !formaValida(dados.formaPagamento) ||
    !estadoValido(dados.estado)
  ) {
    return null;
  }

  /*
   * O valor deve ser inteiro, positivo
   * e representavel com seguranca.
   *
   * Strings numericas, valores fracionarios
   * e numeros sem precisao sao rejeitados.
   */
  if (
    typeof dados.valorCentavos !== 'number' ||
    !Number.isSafeInteger(dados.valorCentavos) ||
    dados.valorCentavos <= 0 ||
    dados.valorCentavos > LIMITE_CENTAVOS
  ) {
    return null;
  }

  /*
   * Constroi explicitamente o retorno.
   *
   * Nenhuma propriedade adicional recebida
   * e propagada para outras camadas.
   */
  return {
    empresaId,
    chaveOperacao,
    provedor: dados.provedor,
    formaPagamento: dados.formaPagamento,
    valorCentavos: dados.valorCentavos,
    estado: dados.estado,
    referenciaProvedor: dados.referenciaProvedor,
  };
}
