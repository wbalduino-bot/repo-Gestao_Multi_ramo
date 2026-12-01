import assert from "node:assert/strict";
import { test } from "node:test";

import {
  preContaValida,
  type PreConta,
} from "./contrato-pre-conta";

const COMANDA =
  "11111111-1111-4111-8111-111111111111";

const MESA =
  "22222222-2222-4222-8222-222222222222";

const PRODUTO =
  "33333333-3333-4333-8333-333333333333";

const PEDIDO =
  "44444444-4444-4444-8444-444444444444";

const ITEM =
  "55555555-5555-4555-8555-555555555555";

/**
 * Fixture exclusivamente local, sem chamadas HTTP
 * ou conexoes com bancos de dados.
 */
function conta(): PreConta {
  return {
    comandaId: COMANDA,
    mesaId: MESA,
    status: "ABERTA",
    abertaEm: "2026-11-30T15:00:00.000Z",
    versaoConta: "a".repeat(64),
    total: "20.00",
    quantidadeItensCobraveis: 1,
    quantidadeItensCancelados: 0,
    quantidadeItensNaoEntregues: 0,
    temConsumo: true,
    todosItensEntregues: true,
    estoqueSuficiente: true,
    impedimentos: [],
    aptaParaReceber: true,
    itens: [
      {
        itemPedidoId: ITEM,
        pedidoId: PEDIDO,
        produtoId: PRODUTO,
        produtoNome: "Cerveja",
        quantidade: "2",
        precoUnitario: "10.00",
        subtotal: "20.00",
        status: "ENTREGUE",
      },
    ],
    produtosComPendenciaEstoque: [],
  };
}

test("aceita pre-conta apta e coerente", () => {
  assert.equal(
    preContaValida(conta(), COMANDA),
    true,
  );
});

test("rejeita resposta de outra comanda", () => {
  assert.equal(
    preContaValida(conta(), MESA),
    false,
  );
});

test("rejeita versao comercial invalida", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      versaoConta: "invalida",
    }, COMANDA),
    false,
  );
});

test("rejeita total monetario numerico", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      total: 20,
    }, COMANDA),
    false,
  );
});

test("rejeita total diferente dos subtotais", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      total: "19.99",
    }, COMANDA),
    false,
  );
});

test("rejeita status comercial desconhecido", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      status: "DESCONHECIDO",
    }, COMANDA),
    false,
  );
});

test("rejeita item com status desconhecido", () => {
  const dados = conta();

  assert.equal(
    preContaValida({
      ...dados,
      itens: [{
        ...dados.itens[0],
        status: "DESCONHECIDO",
      }],
    }, COMANDA),
    false,
  );
});

test("aceita conta bloqueada por item nao entregue", () => {
  const dados = conta();

  dados.itens[0].status = "PENDENTE";
  dados.quantidadeItensNaoEntregues = 1;
  dados.todosItensEntregues = false;
  dados.aptaParaReceber = false;
  dados.impedimentos = ["ITENS_NAO_ENTREGUES"];

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("rejeita liberacao incoerente de recebimento", () => {
  const dados = conta();

  dados.itens[0].status = "PENDENTE";
  dados.quantidadeItensNaoEntregues = 1;
  dados.todosItensEntregues = false;
  dados.impedimentos = ["ITENS_NAO_ENTREGUES"];

  assert.equal(
    preContaValida(dados, COMANDA),
    false,
  );
});

test("aceita conta bloqueada por estoque insuficiente", () => {
  const dados = conta();

  dados.estoqueSuficiente = false;
  dados.aptaParaReceber = false;
  dados.impedimentos = ["ESTOQUE_INSUFICIENTE"];
  dados.produtosComPendenciaEstoque = [{
    produtoId: PRODUTO,
    produtoNome: "Cerveja",
    saldoSuficiente: true,
    lotesSuficientes: false,
  }];

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("rejeita pendencia de produto ausente no consumo", () => {
  const dados = conta();

  dados.estoqueSuficiente = false;
  dados.aptaParaReceber = false;
  dados.impedimentos = ["ESTOQUE_INSUFICIENTE"];
  dados.produtosComPendenciaEstoque = [{
    produtoId: MESA,
    produtoNome: "Produto divergente",
    saldoSuficiente: false,
    lotesSuficientes: false,
  }];

  assert.equal(
    preContaValida(dados, COMANDA),
    false,
  );
});

test("aceita comanda sem consumo com impedimento", () => {
  const dados = conta();

  dados.itens = [];
  dados.total = "0.00";
  dados.quantidadeItensCobraveis = 0;
  dados.temConsumo = false;
  dados.aptaParaReceber = false;
  dados.impedimentos = ["SEM_CONSUMO"];

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("aceita consumo gratuito historico sem liberar recebimento", () => {
  const dados = conta();

  dados.total = "0.00";
  dados.itens[0].precoUnitario = "0.00";
  dados.itens[0].subtotal = "0.00";
  dados.aptaParaReceber = false;
  dados.impedimentos = ["CONSUMO_GRATUITO"];

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("rejeita impedimento desconhecido", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      impedimentos: ["IMPEDIMENTO_DESCONHECIDO"],
    }, COMANDA),
    false,
  );
});

test("rejeita duplicidade de item historico", () => {
  const dados = conta();

  dados.itens.push({ ...dados.itens[0] });
  dados.total = "40.00";
  dados.quantidadeItensCobraveis = 2;

  assert.equal(
    preContaValida(dados, COMANDA),
    false,
  );
});

test("aceita duas linhas distintas do mesmo produto", () => {
  const dados = conta();

  dados.itens.push({
    ...dados.itens[0],
    itemPedidoId:
      "66666666-6666-4666-8666-666666666666",
    precoUnitario: "12.00",
    subtotal: "24.00",
  });

  dados.total = "44.00";
  dados.quantidadeItensCobraveis = 2;

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("rejeita impedimento duplicado", () => {
  const dados = conta();

  dados.itens[0].status = "PRONTO";
  dados.quantidadeItensNaoEntregues = 1;
  dados.todosItensEntregues = false;
  dados.aptaParaReceber = false;
  dados.impedimentos = [
    "ITENS_NAO_ENTREGUES",
    "ITENS_NAO_ENTREGUES",
  ];

  assert.equal(
    preContaValida(dados, COMANDA),
    false,
  );
});

test("rejeita quantidade de itens divergente", () => {
  assert.equal(
    preContaValida({
      ...conta(),
      quantidadeItensCobraveis: 3,
    }, COMANDA),
    false,
  );
});

test("preserva precisao monetaria no limite comercial", () => {
  const dados = conta();

  dados.total = "999999999999.99";
  dados.itens[0].quantidade = "1";
  dados.itens[0].precoUnitario = dados.total;
  dados.itens[0].subtotal = dados.total;

  assert.equal(
    preContaValida(dados, COMANDA),
    true,
  );
});

test("rejeita conta sem estrutura valida", () => {
  assert.equal(preContaValida(null, COMANDA), false);
  assert.equal(preContaValida({}, COMANDA), false);
  assert.equal(preContaValida([], COMANDA), false);
});
