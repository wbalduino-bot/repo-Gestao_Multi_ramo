/**
 * Contrato publico da pre-conta comercial.
 *
 * Nenhum custo, saldo interno ou identificador de
 * movimentacao de estoque deve ser utilizado pela tela.
 */
export const IMPEDIMENTOS_PRE_CONTA = [
  "SEM_CONSUMO",
  "CONSUMO_GRATUITO",
  "ITENS_NAO_ENTREGUES",
  "ESTOQUE_INSUFICIENTE",
] as const;

export type ImpedimentoPreConta =
  typeof IMPEDIMENTOS_PRE_CONTA[number];

export type ItemPreConta = {
  itemPedidoId: string;
  pedidoId: string;
  produtoId: string;
  produtoNome: string;
  quantidade: string;
  precoUnitario: string;
  subtotal: string;
  status: "PENDENTE" | "EM_PREPARO" | "PRONTO" | "ENTREGUE";
};

export type PendenciaEstoquePreConta = {
  produtoId: string;
  produtoNome: string;
  saldoSuficiente: boolean;
  lotesSuficientes: boolean;
};

export type PreConta = {
  comandaId: string;
  mesaId: string;
  status: "ABERTA";
  abertaEm: string;
  versaoConta: string;
  total: string;
  quantidadeItensCobraveis: number;
  quantidadeItensCancelados: number;
  quantidadeItensNaoEntregues: number;
  temConsumo: boolean;
  todosItensEntregues: boolean;
  estoqueSuficiente: boolean;
  impedimentos: ImpedimentoPreConta[];
  aptaParaReceber: boolean;
  itens: ItemPreConta[];
  produtosComPendenciaEstoque: PendenciaEstoquePreConta[];
};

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

/**
 * Aceita somente valores monetarios serializados
 * com duas casas decimais, conforme a API.
 */
function monetario(valor: unknown): valor is string {
  return (
    typeof valor === "string" &&
    /^\d{1,12}\.\d{2}$/.test(valor)
  );
}

function contagem(valor: unknown): valor is number {
  return (
    typeof valor === "number" &&
    Number.isSafeInteger(valor) &&
    valor >= 0
  );
}

function quantidadeValida(
  valor: unknown,
): valor is string {
  return (
    typeof valor === "string" &&
    /^\d{1,11}(?:\.\d{1,3})?$/.test(valor) &&
    Number(valor) > 0
  );
}

function nomeValido(valor: unknown): valor is string {
  return (
    typeof valor === "string" &&
    valor.trim().length > 0
  );
}

function itemValido(
  valor: unknown,
): valor is ItemPreConta {
  return (
    registro(valor) &&
    uuid(valor.itemPedidoId) &&
    uuid(valor.pedidoId) &&
    uuid(valor.produtoId) &&
    nomeValido(valor.produtoNome) &&
    quantidadeValida(valor.quantidade) &&
    monetario(valor.precoUnitario) &&
    monetario(valor.subtotal) &&
    (
      valor.status === "PENDENTE" ||
      valor.status === "EM_PREPARO" ||
      valor.status === "PRONTO" ||
      valor.status === "ENTREGUE"
    )
  );
}

function pendenciaValida(
  valor: unknown,
): valor is PendenciaEstoquePreConta {
  return (
    registro(valor) &&
    uuid(valor.produtoId) &&
    nomeValido(valor.produtoNome) &&
    typeof valor.saldoSuficiente === "boolean" &&
    typeof valor.lotesSuficientes === "boolean" &&
    (
      !valor.saldoSuficiente ||
      !valor.lotesSuficientes
    )
  );
}

function impedimentoValido(
  valor: unknown,
): valor is ImpedimentoPreConta {
  return IMPEDIMENTOS_PRE_CONTA.some(
    impedimento => impedimento === valor,
  );
}

/**
 * Confere a resposta comercial antes de permitir
 * que ela seja utilizada na interface.
 *
 * A validacao nao substitui a transacao do backend.
 * Uma pre-conta valida tambem nao reserva estoque.
 */
export function preContaValida(
  valor: unknown,
  comandaId: string,
): valor is PreConta {
  if (
    !registro(valor) ||
    !uuid(valor.comandaId) ||
    valor.comandaId !== comandaId ||
    !uuid(valor.mesaId) ||
    valor.status !== "ABERTA" ||
    typeof valor.abertaEm !== "string" ||
    !Number.isFinite(Date.parse(valor.abertaEm)) ||
    typeof valor.versaoConta !== "string" ||
    !/^[a-f0-9]{64}$/.test(valor.versaoConta) ||
    !monetario(valor.total) ||
    !contagem(valor.quantidadeItensCobraveis) ||
    !contagem(valor.quantidadeItensCancelados) ||
    !contagem(valor.quantidadeItensNaoEntregues) ||
    typeof valor.temConsumo !== "boolean" ||
    typeof valor.todosItensEntregues !== "boolean" ||
    typeof valor.estoqueSuficiente !== "boolean" ||
    typeof valor.aptaParaReceber !== "boolean"
  ) {
    return false;
  }

  const itens = valor.itens;
  const impedimentos = valor.impedimentos;
  const pendencias = valor.produtosComPendenciaEstoque;

  if (
    !Array.isArray(itens) ||
    !itens.every(itemValido) ||
    !Array.isArray(impedimentos) ||
    !impedimentos.every(impedimentoValido) ||
    !Array.isArray(pendencias) ||
    !pendencias.every(pendenciaValida)
  ) {
    return false;
  }

  /*
   * A soma em centavos inteiros confere o contrato
   * recebido, sem recalcular precos ou subtotais.
   *
   * O total oficial continua sendo o do backend.
   */
  let totalCentavos = 0;

  for (const item of itens) {
    totalCentavos += Number(
      item.subtotal.replace(".", ""),
    );

    if (!Number.isSafeInteger(totalCentavos)) {
      return false;
    }
  }

  const idsItens = new Set(
    itens.map(item => item.itemPedidoId),
  );

  const idsProdutos = new Set(
    itens.map(item => item.produtoId),
  );

  const idsPendencias = new Set(
    pendencias.map(item => item.produtoId),
  );

  const naoEntregues = itens.filter(
    item => item.status !== "ENTREGUE",
  ).length;

  if (
    idsItens.size !== itens.length ||
    idsPendencias.size !== pendencias.length ||
    !pendencias.every(
      item => idsProdutos.has(item.produtoId),
    ) ||
    totalCentavos !== Number(
      valor.total.replace(".", ""),
    ) ||
    valor.quantidadeItensCobraveis !== itens.length ||
    valor.quantidadeItensNaoEntregues !== naoEntregues ||
    valor.temConsumo !== (itens.length > 0) ||
    (
      itens.length > 0 &&
      valor.todosItensEntregues !== (naoEntregues === 0)
    ) ||
    valor.estoqueSuficiente !== (pendencias.length === 0)
  ) {
    return false;
  }

  /*
   * Um indicador isolado nao pode liberar pagamento.
   *
   * Confere a coerencia entre os impedimentos,
   * o consumo, as entregas e as pendencias de estoque.
   */
  const esperados = new Set<ImpedimentoPreConta>();

  if (itens.length === 0) {
    esperados.add("SEM_CONSUMO");
  } else if (totalCentavos === 0) {
    esperados.add("CONSUMO_GRATUITO");
  }

  if (naoEntregues > 0) {
    esperados.add("ITENS_NAO_ENTREGUES");
  }

  if (pendencias.length > 0) {
    esperados.add("ESTOQUE_INSUFICIENTE");
  }

  const recebidos = new Set(impedimentos);

  return (
    recebidos.size === impedimentos.length &&
    recebidos.size === esperados.size &&
    [...recebidos].every(
      impedimento => esperados.has(impedimento),
    ) &&
    valor.aptaParaReceber === (esperados.size === 0)
  );
}
