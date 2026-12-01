import {
  preContaValida,
  type PreConta,
} from "./contrato-pre-conta";

/**
 * Modalidades comerciais autorizadas pelo backend.
 *
 * O registro e manual e nao representa uma
 * cobranca automatica por banco ou adquirente.
 */
export const FORMAS_PAGAMENTO_COMANDA = [
  "DINHEIRO",
  "PIX",
  "CARTAO_DEBITO",
  "CARTAO_CREDITO",
] as const;

export type FormaPagamentoComanda =
  typeof FORMAS_PAGAMENTO_COMANDA[number];

/**
 * Intencao comercial preservada antes do envio.
 *
 * Total e mesa sao utilizados localmente para
 * conferencia e validacao da resposta.
 *
 * Estes campos nao devem ser enviados ao backend
 * como valores determinados pelo navegador.
 */
export type IntencaoFechamentoComanda = {
  comandaId: string;
  mesaId: string;
  chaveOperacao: string;
  versaoConta: string;
  formaPagamento: FormaPagamentoComanda;
  total: string;
  valorRecebido: string | null;
};

/**
 * Representa exclusivamente os campos autorizados
 * pelo DTO de fechamento do backend.
 */
export type RequisicaoFechamentoComanda = {
  chaveOperacao: string;
  versaoConta: string;
  formaPagamento: FormaPagamentoComanda;
  recebimentoConfirmado: true;
  valorRecebido?: string;
};

export type RespostaFechamentoComanda = {
  comandaId: string;
  mesaId: string;
  vendaId: string;
  status: "ENCERRADA";
  formaPagamento: FormaPagamentoComanda;
  total: string;
  valorRecebido: string | null;
  troco: string | null;
  encerradaEm: string;
  criadoEm: string;
};

// Decimal(14,2): limite monetario utilizado pelo backend.
const LIMITE_CENTAVOS = 99999999999999;

function registro(
  valor: unknown,
): valor is Record<string, unknown> {
  return (
    valor !== null &&
    typeof valor === "object" &&
    !Array.isArray(valor)
  );
}

function uuid(valor: unknown): valor is string {
  return (
    typeof valor === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
      .test(valor)
  );
}

export function formaPagamentoValida(
  valor: unknown,
): valor is FormaPagamentoComanda {
  return FORMAS_PAGAMENTO_COMANDA.some(
    forma => forma === valor,
  );
}

/**
 * Converte texto decimal oficial em centavos.
 *
 * O limite do banco permanece abaixo do limite
 * de inteiros seguros do JavaScript.
 */
export function monetarioEmCentavos(
  valor: unknown,
): number | null {
  if (
    typeof valor !== "string" ||
    !/^\d{1,12}\.\d{2}$/.test(valor)
  ) {
    return null;
  }

  const centavos = Number(
    valor.replace(".", ""),
  );

  if (
    !Number.isSafeInteger(centavos) ||
    centavos < 0 ||
    centavos > LIMITE_CENTAVOS
  ) {
    return null;
  }

  return centavos;
}

/**
 * Normaliza o valor digitado pelo operador.
 *
 * Aceita virgula ou ponto decimal, mas nao
 * permite separadores de milhar, sinais,
 * notacao cientifica ou arredondamento.
 */
export function normalizarValorRecebido(
  valor: unknown,
): string | null {
  if (
    typeof valor !== "string" ||
    !/^\d{1,12}(?:[,.]\d{1,2})?$/.test(valor)
  ) {
    return null;
  }

  const [inteiro, fracao = ""] =
    valor.replace(",", ".").split(".");

  const normalizado =
    `${Number(inteiro)}.${fracao.padEnd(2, "0")}`;

  const centavos =
    monetarioEmCentavos(normalizado);

  return centavos !== null && centavos > 0
    ? normalizado
    : null;
}

/**
 * Calcula o troco apenas para conferencia visual.
 *
 * O valor definitivo sera retornado pelo backend.
 * Nenhuma divisao monetaria imprecisa e utilizada.
 */
export function calcularTrocoCentavos(
  total: string,
  recebido: string,
): number | null {
  const valorTotal = monetarioEmCentavos(total);

  const normalizado =
    normalizarValorRecebido(recebido);

  const valorRecebido =
    monetarioEmCentavos(normalizado);

  if (
    valorTotal === null ||
    valorTotal <= 0 ||
    valorRecebido === null ||
    valorRecebido < valorTotal
  ) {
    return null;
  }

  return valorRecebido - valorTotal;
}

/**
 * Valida uma intencao comercial, inclusive quando
 * recuperada posteriormente de armazenamento local.
 */
export function intencaoFechamentoValida(
  valor: unknown,
): valor is IntencaoFechamentoComanda {
  if (
    !registro(valor) ||
    !uuid(valor.comandaId) ||
    !uuid(valor.mesaId) ||
    !uuid(valor.chaveOperacao) ||
    typeof valor.versaoConta !== "string" ||
    !/^[a-f0-9]{64}$/.test(valor.versaoConta) ||
    !formaPagamentoValida(valor.formaPagamento) ||
    typeof valor.total !== "string"
  ) {
    return false;
  }

  const total = monetarioEmCentavos(valor.total);

  if (total === null || total <= 0) {
    return false;
  }

  if (valor.formaPagamento === "DINHEIRO") {
    const recebido =
      monetarioEmCentavos(valor.valorRecebido);

    return recebido !== null && recebido >= total;
  }

  return valor.valorRecebido === null;
}

/**
 * Prepara uma intencao vinculada a pre-conta vigente.
 *
 * Nao gera chave automaticamente, nao confirma
 * recebimento e nao executa requisicao HTTP.
 */
export function prepararIntencaoFechamento(
  conta: PreConta,
  chaveOperacao: string,
  formaPagamento: FormaPagamentoComanda,
  valorDigitado?: string,
): IntencaoFechamentoComanda {
  if (
    !preContaValida(conta, conta.comandaId) ||
    !conta.aptaParaReceber
  ) {
    throw new Error(
      "A pré-conta não está apta para recebimento.",
    );
  }

  if (
    !uuid(chaveOperacao) ||
    !formaPagamentoValida(formaPagamento)
  ) {
    throw new Error(
      "Dados da operação de fechamento inválidos.",
    );
  }

  let valorRecebido: string | null = null;

  if (formaPagamento === "DINHEIRO") {
    valorRecebido =
      normalizarValorRecebido(valorDigitado);

    if (
      valorRecebido === null ||
      calcularTrocoCentavos(
        conta.total,
        valorRecebido,
      ) === null
    ) {
      throw new Error(
        "Informe um valor recebido suficiente.",
      );
    }
  } else if (valorDigitado !== undefined) {
    throw new Error(
      "Valor recebido é exclusivo de dinheiro.",
    );
  }

  const intencao: IntencaoFechamentoComanda = {
    comandaId: conta.comandaId,
    mesaId: conta.mesaId,
    chaveOperacao: chaveOperacao.toLowerCase(),
    versaoConta: conta.versaoConta,
    formaPagamento,
    total: conta.total,
    valorRecebido,
  };

  if (!intencaoFechamentoValida(intencao)) {
    throw new Error(
      "Intenção de fechamento inválida.",
    );
  }

  return intencao;
}

/**
 * Monta o corpo exato da requisicao.
 *
 * A confirmacao precisa ser explicita.
 * Uma intencao preparada nao equivale a
 * um pagamento efetivamente recebido.
 */
export function montarRequisicaoFechamento(
  intencao: IntencaoFechamentoComanda,
  recebimentoConfirmado: boolean,
): RequisicaoFechamentoComanda {
  if (
    !intencaoFechamentoValida(intencao) ||
    recebimentoConfirmado !== true
  ) {
    throw new Error(
      "Confirme o recebimento antes de encerrar a comanda.",
    );
  }

  return {
    chaveOperacao: intencao.chaveOperacao,
    versaoConta: intencao.versaoConta,
    formaPagamento: intencao.formaPagamento,
    recebimentoConfirmado: true,

    /*
     * O backend rejeita valorRecebido em
     * pagamentos realizados sem dinheiro.
     */
    ...(intencao.formaPagamento === "DINHEIRO" &&
      intencao.valorRecebido !== null
      ? { valorRecebido: intencao.valorRecebido }
      : {}),
  };
}

/**
 * Confere o retorno comercial antes de apresentar
 * uma venda como confirmada ou liberar a mesa.
 *
 * Uma resposta invalida exige reconciliacao.
 * Nunca significa que o cliente deva pagar novamente.
 */
export function respostaFechamentoValida(
  valor: unknown,
  intencao: IntencaoFechamentoComanda,
): valor is RespostaFechamentoComanda {
  if (
    !intencaoFechamentoValida(intencao) ||
    !registro(valor) ||
    valor.comandaId !== intencao.comandaId ||
    valor.mesaId !== intencao.mesaId ||
    !uuid(valor.vendaId) ||
    valor.status !== "ENCERRADA" ||
    valor.formaPagamento !== intencao.formaPagamento ||
    valor.total !== intencao.total ||
    typeof valor.encerradaEm !== "string" ||
    !Number.isFinite(Date.parse(valor.encerradaEm)) ||
    typeof valor.criadoEm !== "string" ||
    !Number.isFinite(Date.parse(valor.criadoEm))
  ) {
    return false;
  }

  if (intencao.formaPagamento !== "DINHEIRO") {
    return (
      valor.valorRecebido === null &&
      valor.troco === null
    );
  }

  if (
    intencao.valorRecebido === null ||
    valor.valorRecebido !== intencao.valorRecebido
  ) {
    return false;
  }

  const esperado = calcularTrocoCentavos(
    intencao.total,
    intencao.valorRecebido,
  );

  return (
    esperado !== null &&
    monetarioEmCentavos(valor.troco) === esperado
  );
}
