import assert from "node:assert/strict";
import { test } from "node:test";

import type { PreConta } from "./contrato-pre-conta";

import {
  monetarioEmCentavos,
  normalizarValorRecebido,
  calcularTrocoCentavos,
  intencaoFechamentoValida,
  prepararIntencaoFechamento,
  montarRequisicaoFechamento,
  respostaFechamentoValida,
  type IntencaoFechamentoComanda,
} from "./contrato-fechamento-comanda";

const COMANDA = "11111111-1111-4111-8111-111111111111";
const MESA = "22222222-2222-4222-8222-222222222222";
const PRODUTO = "33333333-3333-4333-8333-333333333333";
const PEDIDO = "44444444-4444-4444-8444-444444444444";
const ITEM = "55555555-5555-4555-8555-555555555555";
const CHAVE = "66666666-6666-4666-8666-666666666666";
const VENDA = "77777777-7777-4777-8777-777777777777";
const DATA = "2026-11-30T15:00:00.000Z";

/**
 * Fixture comercial exclusivamente local.
 * Nenhum teste realiza pagamento ou chamada HTTP.
 */
function conta(): PreConta {
  return {
    comandaId: COMANDA,
    mesaId: MESA,
    status: "ABERTA",
    abertaEm: DATA,
    versaoConta: "a".repeat(64),
    total: "56.00",
    quantidadeItensCobraveis: 1,
    quantidadeItensCancelados: 0,
    quantidadeItensNaoEntregues: 0,
    temConsumo: true,
    todosItensEntregues: true,
    estoqueSuficiente: true,
    impedimentos: [],
    aptaParaReceber: true,
    itens: [{
      itemPedidoId: ITEM,
      pedidoId: PEDIDO,
      produtoId: PRODUTO,
      produtoNome: "Produto de teste",
      quantidade: "2",
      precoUnitario: "28.00",
      subtotal: "56.00",
      status: "ENTREGUE",
    }],
    produtosComPendenciaEstoque: [],
  };
}

function intencaoDinheiro() {
  return prepararIntencaoFechamento(
    conta(),
    CHAVE,
    "DINHEIRO",
    "100,00",
  );
}

function resposta(
  intencao: IntencaoFechamentoComanda,
) {
  return {
    comandaId: intencao.comandaId,
    mesaId: intencao.mesaId,
    vendaId: VENDA,
    status: "ENCERRADA",
    formaPagamento: intencao.formaPagamento,
    total: intencao.total,
    valorRecebido: intencao.valorRecebido,
    troco:
      intencao.formaPagamento === "DINHEIRO"
        ? "44.00"
        : null,
    encerradaEm: DATA,
    criadoEm: DATA,
  };
}

test("converte valores monetarios em centavos inteiros", () => {
  assert.equal(monetarioEmCentavos("56.00"), 5600);
  assert.equal(monetarioEmCentavos("0.01"), 1);
  assert.equal(monetarioEmCentavos("0.00"), 0);

  assert.equal(
    monetarioEmCentavos("999999999999.99"),
    99999999999999,
  );
});

test("rejeita valores oficiais fora do contrato", () => {
  for (const valor of [
    null, 56, "", "-1.00", "1,00",
    "1.234", "1e3", "1000000000000.00",
  ]) {
    assert.equal(monetarioEmCentavos(valor), null);
  }
});

test("normaliza valores digitados com ponto ou virgula", () => {
  assert.equal(normalizarValorRecebido("100"), "100.00");
  assert.equal(normalizarValorRecebido("100,5"), "100.50");
  assert.equal(normalizarValorRecebido("100.50"), "100.50");
  assert.equal(normalizarValorRecebido("0001,01"), "1.01");
});

test("rejeita entradas ambiguas ou valores invalidos", () => {
  for (const valor of [
    null, 100, "", "0", "0,00", "-1",
    "1.000,00", "1.000", "1e3", " 100 ",
    "100,001", "1000000000000",
  ]) {
    assert.equal(normalizarValorRecebido(valor), null);
  }
});

test("calcula troco com precisao de centavos", () => {
  assert.equal(calcularTrocoCentavos("56.00", "100"), 4400);
  assert.equal(calcularTrocoCentavos("56.00", "56"), 0);
  assert.equal(calcularTrocoCentavos("0.29", "0.30"), 1);

  assert.equal(
    calcularTrocoCentavos(
      "999999999999.98",
      "999999999999.99",
    ),
    1,
  );
});

test("rejeita troco quando o valor recebido for insuficiente", () => {
  assert.equal(calcularTrocoCentavos("56.00", "55,99"), null);
  assert.equal(calcularTrocoCentavos("0.00", "100"), null);
  assert.equal(calcularTrocoCentavos("56.00", "invalido"), null);
});

test("prepara intencao com valores e versao historicos", () => {
  assert.deepEqual(intencaoDinheiro(), {
    comandaId: COMANDA,
    mesaId: MESA,
    chaveOperacao: CHAVE,
    versaoConta: "a".repeat(64),
    formaPagamento: "DINHEIRO",
    total: "56.00",
    valorRecebido: "100.00",
  });
});

test("rejeita pre-conta bloqueada", () => {
  const dados = conta();

  dados.itens[0].status = "PENDENTE";
  dados.quantidadeItensNaoEntregues = 1;
  dados.todosItensEntregues = false;
  dados.impedimentos = ["ITENS_NAO_ENTREGUES"];
  dados.aptaParaReceber = false;

  assert.throws(() =>
    prepararIntencaoFechamento(
      dados, CHAVE, "PIX",
    ),
  );
});

test("rejeita pre-conta comercialmente incoerente", () => {
  assert.throws(() =>
    prepararIntencaoFechamento(
      { ...conta(), total: "1.00" },
      CHAVE,
      "PIX",
    ),
  );
});

test("rejeita chave de operacao invalida", () => {
  assert.throws(() =>
    prepararIntencaoFechamento(
      conta(), "invalida", "PIX",
    ),
  );
});

test("rejeita dinheiro sem valor recebido suficiente", () => {
  assert.throws(() =>
    prepararIntencaoFechamento(
      conta(), CHAVE, "DINHEIRO", "55,99",
    ),
  );

  assert.throws(() =>
    prepararIntencaoFechamento(
      conta(), CHAVE, "DINHEIRO",
    ),
  );
});

test("prepara PIX e cartoes sem dinheiro ou troco", () => {
  for (const forma of [
    "PIX", "CARTAO_DEBITO", "CARTAO_CREDITO",
  ] as const) {
    const intencao = prepararIntencaoFechamento(
      conta(), CHAVE, forma,
    );

    assert.equal(intencao.valorRecebido, null);
    assert.equal(intencao.formaPagamento, forma);
    assert.equal(intencaoFechamentoValida(intencao), true);
  }
});

test("rejeita valor recebido em pagamento sem dinheiro", () => {
  assert.throws(() =>
    prepararIntencaoFechamento(
      conta(), CHAVE, "PIX", "56.00",
    ),
  );
});

test("rejeita intencao recuperada com dados invalidos", () => {
  const original = intencaoDinheiro();

  for (const alteracao of [
    { comandaId: "invalida" },
    { mesaId: null },
    { chaveOperacao: null },
    { versaoConta: "invalida" },
    { total: "0.00" },
    { formaPagamento: "OUTRO" },
    { valorRecebido: "55.99" },
    { valorRecebido: null },
  ]) {
    assert.equal(
      intencaoFechamentoValida({
        ...original, ...alteracao,
      }),
      false,
    );
  }
});

test("exige confirmacao explicita do recebimento", () => {
  assert.throws(() =>
    montarRequisicaoFechamento(
      intencaoDinheiro(),
      false,
    ),
  );
});

test("envia somente os campos autorizados pelo DTO", () => {
  assert.deepEqual(
    montarRequisicaoFechamento(
      intencaoDinheiro(),
      true,
    ),
    {
      chaveOperacao: CHAVE,
      versaoConta: "a".repeat(64),
      formaPagamento: "DINHEIRO",
      recebimentoConfirmado: true,
      valorRecebido: "100.00",
    },
  );
});

test("omite valor recebido em PIX e cartoes", () => {
  for (const forma of [
    "PIX", "CARTAO_DEBITO", "CARTAO_CREDITO",
  ] as const) {
    const intencao = prepararIntencaoFechamento(
      conta(), CHAVE, forma,
    );

    const corpo =
      montarRequisicaoFechamento(intencao, true);

    assert.equal(
      Object.prototype.hasOwnProperty.call(
        corpo, "valorRecebido",
      ),
      false,
    );

    assert.equal(corpo.formaPagamento, forma);
  }
});

test("preserva chave e conteudo em reenvio identico", () => {
  const original = intencaoDinheiro();

  const recuperada: unknown = JSON.parse(
    JSON.stringify(original),
  );

  if (!intencaoFechamentoValida(recuperada)) {
    throw new Error("Intencao recuperada invalida.");
  }

  assert.deepEqual(
    montarRequisicaoFechamento(recuperada, true),
    montarRequisicaoFechamento(original, true),
  );
});

test("aceita resposta de fechamento em dinheiro", () => {
  const intencao = intencaoDinheiro();

  assert.equal(
    respostaFechamentoValida(
      resposta(intencao), intencao,
    ),
    true,
  );
});

test("aceita respostas de PIX e cartoes", () => {
  for (const forma of [
    "PIX", "CARTAO_DEBITO", "CARTAO_CREDITO",
  ] as const) {
    const intencao = prepararIntencaoFechamento(
      conta(), CHAVE, forma,
    );

    assert.equal(
      respostaFechamentoValida(
        resposta(intencao), intencao,
      ),
      true,
    );
  }
});

test("rejeita resposta comercial de outra operacao", () => {
  const intencao = intencaoDinheiro();

  for (const alteracao of [
    { comandaId: VENDA },
    { mesaId: COMANDA },
    { vendaId: null },
    { status: "ABERTA" },
    { formaPagamento: "PIX" },
    { total: "55.99" },
    { encerradaEm: "invalida" },
    { criadoEm: null },
  ]) {
    assert.equal(
      respostaFechamentoValida({
        ...resposta(intencao), ...alteracao,
      }, intencao),
      false,
    );
  }
});

test("rejeita resposta com valor recebido ou troco divergente", () => {
  const intencao = intencaoDinheiro();

  for (const alteracao of [
    { valorRecebido: "99.00" },
    { valorRecebido: null },
    { troco: "43.99" },
    { troco: null },
  ]) {
    assert.equal(
      respostaFechamentoValida({
        ...resposta(intencao), ...alteracao,
      }, intencao),
      false,
    );
  }
});

test("rejeita troco indevido em pagamento PIX", () => {
  const intencao = prepararIntencaoFechamento(
    conta(), CHAVE, "PIX",
  );

  assert.equal(
    respostaFechamentoValida({
      ...resposta(intencao),
      troco: "0.00",
    }, intencao),
    false,
  );
});
