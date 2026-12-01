import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  IntencaoFechamentoComanda,
  RespostaFechamentoComanda,
} from "./contrato-fechamento-comanda";

import {
  lerFechamentoPendente,
  prepararFechamentoPendente,
  confirmarRecebimentoPendente,
  registrarEncerramentoPendente,
  type ContextoFechamento,
} from "./persistencia-fechamento-comanda";

const EMPRESA = "11111111-1111-4111-8111-111111111111";
const USUARIO = "22222222-2222-4222-8222-222222222222";
const COMANDA = "33333333-3333-4333-8333-333333333333";
const MESA = "44444444-4444-4444-8444-444444444444";
const CHAVE = "55555555-5555-4555-8555-555555555555";
const VENDA = "66666666-6666-4666-8666-666666666666";
const OUTRO = "77777777-7777-4777-8777-777777777777";

const DATA = "2026-11-30T15:00:00.000Z";

const contexto: ContextoFechamento = {
  empresaId: EMPRESA,
  usuarioId: USUARIO,
  comandaId: COMANDA,
};

function intencao(): IntencaoFechamentoComanda {
  return {
    comandaId: COMANDA,
    mesaId: MESA,
    chaveOperacao: CHAVE,
    versaoConta: "a".repeat(64),
    formaPagamento: "DINHEIRO",
    total: "56.00",
    valorRecebido: "100.00",
  };
}

function resposta(): RespostaFechamentoComanda {
  return {
    comandaId: COMANDA,
    mesaId: MESA,
    vendaId: VENDA,
    status: "ENCERRADA",
    formaPagamento: "DINHEIRO",
    total: "56.00",
    valorRecebido: "100.00",
    troco: "44.00",
    encerradaEm: DATA,
    criadoEm: DATA,
  };
}

/**
 * Armazenamento exclusivamente em memoria.
 *
 * Simula novas instancias de leitura sem acessar
 * localStorage real, API ou bancos de dados.
 */
function ambiente() {
  const dados = new Map<string, string>();

  let gravacoes = 0;

  const armazenamento = {
    getItem(chave: string): string | null {
      return dados.get(chave) ?? null;
    },

    setItem(chave: string, valor: string): void {
      gravacoes += 1;
      dados.set(chave, valor);
    },
  };

  function preparar() {
    return prepararFechamentoPendente(
      armazenamento,
      contexto,
      intencao(),
    );
  }

  function confirmar() {
    return confirmarRecebimentoPendente(
      armazenamento,
      contexto,
      CHAVE,
      true,
    );
  }

  function recuperar() {
    return lerFechamentoPendente(
      armazenamento,
      contexto,
    );
  }

  return {
    dados,
    armazenamento,
    preparar,
    confirmar,
    recuperar,
    gravacoes: () => gravacoes,
  };
}

test("retorna ausencia quando nao existe operacao", () => {
  const a = ambiente();

  assert.equal(a.recuperar(), null);
  assert.equal(a.gravacoes(), 0);
});

test("preserva intencao antes do recebimento", () => {
  const a = ambiente();
  const resultado = a.preparar();

  assert.equal(resultado.nova, true);
  assert.equal(resultado.pendencia.estado, "PREPARADA");
  assert.deepEqual(resultado.pendencia.intencao, intencao());
  assert.equal(resultado.pendencia.resposta, null);
  assert.deepEqual(a.recuperar(), resultado.pendencia);
  assert.equal(a.gravacoes(), 1);
});

test("recupera operacao preparada sem sobrescrever", () => {
  const a = ambiente();

  const primeira = a.preparar();
  const segunda = a.preparar();

  assert.equal(segunda.nova, false);
  assert.deepEqual(segunda.pendencia, primeira.pendencia);
  assert.equal(a.gravacoes(), 1);
});

test("bloqueia nova chave para a mesma comanda", () => {
  const a = ambiente();
  a.preparar();

  assert.throws(() =>
    prepararFechamentoPendente(
      a.armazenamento,
      contexto,
      {
        ...intencao(),
        chaveOperacao: OUTRO,
      },
    ),
  );

  assert.equal(a.gravacoes(), 1);
  assert.equal(
    a.recuperar()?.intencao.chaveOperacao,
    CHAVE,
  );
});

test("bloqueia alteracoes comerciais com a mesma chave", () => {
  const a = ambiente();
  a.preparar();

  for (const alteracao of [
    { total: "57.00" },
    { valorRecebido: "101.00" },
    { versaoConta: "b".repeat(64) },
    { formaPagamento: "PIX", valorRecebido: null },
    { mesaId: OUTRO },
  ]) {
    assert.throws(() =>
      prepararFechamentoPendente(
        a.armazenamento,
        contexto,
        {
          ...intencao(),
          ...alteracao,
        } as IntencaoFechamentoComanda,
      ),
    );
  }

  assert.deepEqual(a.recuperar()?.intencao, intencao());
  assert.equal(a.gravacoes(), 1);
});

test("isola registros entre empresas", () => {
  const a = ambiente();
  a.preparar();

  const outroContexto = {
    ...contexto,
    empresaId: OUTRO,
  };

  assert.equal(
    lerFechamentoPendente(
      a.armazenamento,
      outroContexto,
    ),
    null,
  );

  prepararFechamentoPendente(
    a.armazenamento,
    outroContexto,
    intencao(),
  );

  assert.equal(a.dados.size, 2);
  assert.equal(a.recuperar()?.empresaId, EMPRESA);
});

test("impede outro operador de substituir operacao", () => {
  const a = ambiente();
  a.preparar();

  const outroContexto = {
    ...contexto,
    usuarioId: OUTRO,
  };

  assert.throws(() =>
    lerFechamentoPendente(
      a.armazenamento,
      outroContexto,
    ),
  );

  assert.throws(() =>
    prepararFechamentoPendente(
      a.armazenamento,
      outroContexto,
      intencao(),
    ),
  );

  assert.equal(a.gravacoes(), 1);
});

test("rejeita identidade ou comanda incompatível", () => {
  const a = ambiente();

  assert.throws(() =>
    prepararFechamentoPendente(
      a.armazenamento,
      { ...contexto, comandaId: OUTRO },
      intencao(),
    ),
  );

  assert.throws(() =>
    lerFechamentoPendente(
      a.armazenamento,
      { ...contexto, usuarioId: "invalido" },
    ),
  );

  assert.equal(a.gravacoes(), 0);
});

test("preserva registro corrompido sem iniciar nova operacao", () => {
  const a = ambiente();
  a.preparar();

  const chave = [...a.dados.keys()][0];
  a.dados.set(chave, "{json-invalido");

  assert.throws(() => a.recuperar());
  assert.throws(() => a.preparar());

  assert.equal(
    a.dados.get(chave),
    "{json-invalido",
  );

  assert.equal(a.gravacoes(), 1);
});

test("rejeita registro com estado ou resposta incompatível", () => {
  const a = ambiente();

  const original = a.preparar().pendencia;
  const chave = [...a.dados.keys()][0];

  for (const alteracao of [
    { estado: "DESCONHECIDO" },
    { estado: "ENCERRAMENTO_CONFIRMADO" },
    { resposta: resposta() },
    { versao: 2 },
  ]) {
    a.dados.set(
      chave,
      JSON.stringify({
        ...original,
        ...alteracao,
      }),
    );

    assert.throws(() => a.recuperar());
    assert.throws(() => a.preparar());
  }

  assert.equal(a.gravacoes(), 1);
});

test("bloqueia operacao quando leitura estiver indisponível", () => {
  const armazenamento = {
    getItem(): string | null {
      throw new Error("Leitura indisponivel");
    },
    setItem(): void {
      throw new Error("Nao deveria gravar");
    },
  };

  assert.throws(() =>
    prepararFechamentoPendente(
      armazenamento,
      contexto,
      intencao(),
    ),
  );
});

test("bloqueia operacao quando persistencia falhar", () => {
  const armazenamento = {
    getItem(): string | null {
      return null;
    },
    setItem(): void {
      throw new Error("Armazenamento indisponivel");
    },
  };

  assert.throws(() =>
    prepararFechamentoPendente(
      armazenamento,
      contexto,
      intencao(),
    ),
  );
});

test("detecta gravacao sem confirmacao de leitura", () => {
  const armazenamento = {
    getItem(): string | null {
      return null;
    },
    setItem(): void {
      // Simula gravacao que nao permaneceu disponivel.
    },
  };

  assert.throws(() =>
    prepararFechamentoPendente(
      armazenamento,
      contexto,
      intencao(),
    ),
  );
});

test("exige confirmacao explicita do recebimento", () => {
  const a = ambiente();
  a.preparar();

  assert.throws(() =>
    confirmarRecebimentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      false,
    ),
  );

  assert.equal(a.recuperar()?.estado, "PREPARADA");
  assert.equal(a.gravacoes(), 1);
});

test("preserva recebimento confirmado para recuperacao", () => {
  const a = ambiente();
  a.preparar();

  const confirmado = a.confirmar();

  assert.equal(
    confirmado.estado,
    "RECEBIMENTO_CONFIRMADO",
  );

  assert.deepEqual(
    confirmado.intencao,
    intencao(),
  );

  assert.deepEqual(a.recuperar(), confirmado);
  assert.equal(a.gravacoes(), 2);

  // Reenvios preservam o registro existente.
  assert.deepEqual(a.confirmar(), confirmado);
  assert.equal(a.gravacoes(), 2);
});

test("rejeita confirmacao de chave divergente", () => {
  const a = ambiente();
  a.preparar();

  assert.throws(() =>
    confirmarRecebimentoPendente(
      a.armazenamento,
      contexto,
      OUTRO,
      true,
    ),
  );

  assert.equal(a.recuperar()?.estado, "PREPARADA");
  assert.equal(a.gravacoes(), 1);
});

test("rejeita encerramento sem recebimento confirmado", () => {
  const a = ambiente();
  a.preparar();

  assert.throws(() =>
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      resposta(),
    ),
  );

  assert.equal(a.recuperar()?.estado, "PREPARADA");
});

test("preserva operacao quando resposta comercial diverge", () => {
  const a = ambiente();
  a.preparar();

  const confirmado = a.confirmar();

  assert.throws(() =>
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      {
        ...resposta(),
        total: "55.99",
      },
    ),
  );

  assert.deepEqual(a.recuperar(), confirmado);
  assert.equal(a.gravacoes(), 2);
});

test("preserva encerramento e comprovante comercial", () => {
  const a = ambiente();
  a.preparar();
  a.confirmar();

  const encerrado =
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      resposta(),
    );

  assert.equal(
    encerrado.estado,
    "ENCERRAMENTO_CONFIRMADO",
  );

  assert.deepEqual(
    encerrado.resposta,
    resposta(),
  );

  assert.deepEqual(a.recuperar(), encerrado);
  assert.equal(a.gravacoes(), 3);
});

test("recupera encerramento sem rebaixar estado ou repetir gravacao", () => {
  const a = ambiente();
  a.preparar();
  a.confirmar();

  const encerrado =
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      resposta(),
    );

  assert.deepEqual(a.confirmar(), encerrado);

  assert.deepEqual(
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      resposta(),
    ),
    encerrado,
  );

  assert.equal(a.preparar().nova, false);
  assert.equal(a.gravacoes(), 3);
});

test("rejeita troca do comprovante ja confirmado", () => {
  const a = ambiente();
  a.preparar();
  a.confirmar();

  const encerrado =
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      resposta(),
    );

  assert.throws(() =>
    registrarEncerramentoPendente(
      a.armazenamento,
      contexto,
      CHAVE,
      {
        ...resposta(),
        vendaId: OUTRO,
      },
    ),
  );

  assert.deepEqual(a.recuperar(), encerrado);
  assert.equal(a.gravacoes(), 3);
});

test("nao persiste credenciais ou campos adicionais", () => {
  const a = ambiente();

  const entrada = {
    ...intencao(),
    token: "TOKEN-FICTICIO",
    senha: "SENHA-FICTICIA",
  };

  prepararFechamentoPendente(
    a.armazenamento,
    contexto,
    entrada,
  );

  const bruto = [...a.dados.values()][0];

  assert.equal(
    bruto.includes("TOKEN-FICTICIO"),
    false,
  );

  assert.equal(
    bruto.includes("SENHA-FICTICIA"),
    false,
  );

  assert.deepEqual(
    a.recuperar()?.intencao,
    intencao(),
  );
});
