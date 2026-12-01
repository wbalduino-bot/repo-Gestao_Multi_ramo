import {
  intencaoFechamentoValida,
  respostaFechamentoValida,
  type IntencaoFechamentoComanda,
  type RespostaFechamentoComanda,
} from "./contrato-fechamento-comanda";

/**
 * Interface minima de armazenamento.
 *
 * Permite testar a persistencia sem navegador,
 * dependencias adicionais ou chamadas HTTP.
 */
export type ArmazenamentoFechamento = Pick<
  Storage,
  "getItem" | "setItem"
>;

/**
 * Identidade que devera ser recuperada da sessao
 * autenticada e confirmada pelo backend.
 *
 * Nenhum token de acesso participa do registro.
 */
export type ContextoFechamento = {
  empresaId: string;
  usuarioId: string;
  comandaId: string;
};

export type EstadoFechamentoPendente =
  | "PREPARADA"
  | "RECEBIMENTO_CONFIRMADO"
  | "ENCERRAMENTO_CONFIRMADO";

export type FechamentoPendente = {
  versao: 1;
  empresaId: string;
  usuarioId: string;
  intencao: IntencaoFechamentoComanda;
  estado: EstadoFechamentoPendente;
  criadoEm: string;
  atualizadoEm: string;
  resposta: RespostaFechamentoComanda | null;
};

const PREFIXO =
  "gestao.mesas.fechamento.v1";

/**
 * Uma mesma comanda possui apenas um registro
 * pendente neste armazenamento empresarial.
 *
 * O usuario nao participa da chave porque outro
 * operador nao deve substituir silenciosamente
 * uma operacao existente da mesma comanda.
 */
function chaveArmazenamento(
  contexto: ContextoFechamento,
): string {
  if (
    !uuid(contexto.empresaId) ||
    !uuid(contexto.usuarioId) ||
    !uuid(contexto.comandaId)
  ) {
    throw new Error(
      "Identidade empresarial de fechamento inválida.",
    );
  }

  return [
    PREFIXO,
    contexto.empresaId,
    contexto.comandaId,
  ].join(":");
}

/**
 * Utiliza a representacao canonica dos UUIDs
 * devolvidos pelo backend.
 */
function uuid(valor: unknown): valor is string {
  return (
    typeof valor === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
      .test(valor)
  );
}

function objeto(
  valor: unknown,
): valor is Record<string, unknown> {
  return (
    valor !== null &&
    typeof valor === "object" &&
    !Array.isArray(valor)
  );
}

function dataValida(
  valor: unknown,
): valor is string {
  return (
    typeof valor === "string" &&
    Number.isFinite(Date.parse(valor))
  );
}

/**
 * Projeta exclusivamente os campos necessarios.
 *
 * Evita armazenar propriedades adicionais,
 * credenciais ou dados desnecessarios.
 */
function copiarIntencao(
  intencao: IntencaoFechamentoComanda,
): IntencaoFechamentoComanda {
  return {
    comandaId: intencao.comandaId,
    mesaId: intencao.mesaId,
    chaveOperacao: intencao.chaveOperacao,
    versaoConta: intencao.versaoConta,
    formaPagamento: intencao.formaPagamento,
    total: intencao.total,
    valorRecebido: intencao.valorRecebido,
  };
}

function copiarResposta(
  resposta: RespostaFechamentoComanda,
): RespostaFechamentoComanda {
  return {
    comandaId: resposta.comandaId,
    mesaId: resposta.mesaId,
    vendaId: resposta.vendaId,
    status: resposta.status,
    formaPagamento: resposta.formaPagamento,
    total: resposta.total,
    valorRecebido: resposta.valorRecebido,
    troco: resposta.troco,
    encerradaEm: resposta.encerradaEm,
    criadoEm: resposta.criadoEm,
  };
}

/**
 * A mesma chave nao pode ser reutilizada com
 * valor, modalidade ou versao comercial diferente.
 */
function mesmaIntencao(
  primeira: IntencaoFechamentoComanda,
  segunda: IntencaoFechamentoComanda,
): boolean {
  return (
    JSON.stringify(copiarIntencao(primeira)) ===
    JSON.stringify(copiarIntencao(segunda))
  );
}

function registroValido(
  valor: unknown,
): valor is FechamentoPendente {
  if (
    !objeto(valor) ||
    valor.versao !== 1 ||
    !uuid(valor.empresaId) ||
    !uuid(valor.usuarioId) ||
    !intencaoFechamentoValida(valor.intencao) ||
    !dataValida(valor.criadoEm) ||
    !dataValida(valor.atualizadoEm)
  ) {
    return false;
  }

  switch (valor.estado) {
    case "PREPARADA":
    case "RECEBIMENTO_CONFIRMADO":
      return valor.resposta === null;

    case "ENCERRAMENTO_CONFIRMADO":
      return respostaFechamentoValida(
        valor.resposta,
        valor.intencao,
      );

    default:
      return false;
  }
}

/**
 * Recupera uma operacao existente.
 *
 * Um registro corrompido nao equivale a ausencia
 * de operacao. Deve bloquear novas tentativas
 * ate que a situacao comercial seja reconciliada.
 *
 * Nao permite que outro operador reutilize
 * uma operacao vinculada a identidade original.
 */
export function lerFechamentoPendente(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
): FechamentoPendente | null {
  const chave =
    chaveArmazenamento(contexto);

  let bruto: string | null;

  try {
    bruto = armazenamento.getItem(chave);
  } catch {
    throw new Error(
      "Armazenamento de fechamento indisponível. Não inicie outro recebimento.",
    );
  }

  if (bruto === null) {
    return null;
  }

  let dados: unknown;

  try {
    dados = JSON.parse(bruto);
  } catch {
    throw new Error(
      "Registro de fechamento inválido. Confira a operação antes de prosseguir.",
    );
  }

  if (
    !registroValido(dados) ||
    dados.empresaId !== contexto.empresaId ||
    dados.intencao.comandaId !== contexto.comandaId
  ) {
    throw new Error(
      "Registro comercial incompatível. Não inicie outro recebimento.",
    );
  }

  if (dados.usuarioId !== contexto.usuarioId) {
    throw new Error(
      "Existe uma operação vinculada a outro operador. Solicite a conferência do responsável.",
    );
  }

  return {
    versao: 1,
    empresaId: dados.empresaId,
    usuarioId: dados.usuarioId,
    intencao: copiarIntencao(dados.intencao),
    estado: dados.estado,
    criadoEm: dados.criadoEm,
    atualizadoEm: dados.atualizadoEm,
    resposta:
      dados.resposta === null
        ? null
        : copiarResposta(dados.resposta),
  };
}

/**
 * Grava e confere imediatamente o registro.
 *
 * Esta verificacao detecta falhas comuns de
 * persistencia, mas nao representa um bloqueio
 * atomico entre abas, navegadores ou dispositivos.
 */
function gravar(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
  pendencia: FechamentoPendente,
): void {
  const chave =
    chaveArmazenamento(contexto);

  const texto =
    JSON.stringify(pendencia);

  try {
    armazenamento.setItem(chave, texto);

    if (armazenamento.getItem(chave) !== texto) {
      throw new Error(
        "A conferência da gravação falhou.",
      );
    }
  } catch {
    /*
     * Nao apaga nem substitui automaticamente
     * uma operacao cujo estado ficou incerto.
     */
    throw new Error(
      "Não foi possível confirmar a persistência da operação. Confira o recebimento antes de prosseguir.",
    );
  }
}

/**
 * Preserva a intencao antes de receber o pagamento.
 *
 * O retorno nova=false informa que a operacao
 * ja existia e deve ser recuperada, nao reiniciada.
 */
export function prepararFechamentoPendente(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
  intencao: IntencaoFechamentoComanda,
): {
  nova: boolean;
  pendencia: FechamentoPendente;
} {
  if (
    !intencaoFechamentoValida(intencao) ||
    intencao.comandaId !== contexto.comandaId
  ) {
    throw new Error(
      "Intenção comercial incompatível com a comanda.",
    );
  }

  const existente = lerFechamentoPendente(
    armazenamento,
    contexto,
  );

  if (existente) {
    if (
      !mesmaIntencao(
        existente.intencao,
        intencao,
      )
    ) {
      throw new Error(
        "Existe uma operação de fechamento anterior. Recupere a operação original.",
      );
    }

    return {
      nova: false,
      pendencia: existente,
    };
  }

  const agora = new Date().toISOString();

  const pendencia: FechamentoPendente = {
    versao: 1,
    empresaId: contexto.empresaId,
    usuarioId: contexto.usuarioId,
    intencao: copiarIntencao(intencao),
    estado: "PREPARADA",
    criadoEm: agora,
    atualizadoEm: agora,
    resposta: null,
  };

  gravar(
    armazenamento,
    contexto,
    pendencia,
  );

  return {
    nova: true,
    pendencia,
  };
}

/**
 * Impede que uma tela antiga confirme uma chave
 * diferente da operacao efetivamente preservada.
 */
function exigirOperacao(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
  chaveOperacao: string,
): FechamentoPendente {
  const existente = lerFechamentoPendente(
    armazenamento,
    contexto,
  );

  if (
    !existente ||
    existente.intencao.chaveOperacao !== chaveOperacao
  ) {
    throw new Error(
      "Operação original de fechamento não localizada.",
    );
  }

  return existente;
}

/**
 * Registra a confirmacao explicita do operador.
 *
 * Esta transicao deve ocorrer antes da chamada
 * HTTP de fechamento, sem efetuar nova cobranca.
 */
export function confirmarRecebimentoPendente(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
  chaveOperacao: string,
  recebimentoConfirmado: boolean,
): FechamentoPendente {
  if (recebimentoConfirmado !== true) {
    throw new Error(
      "Confirme explicitamente o recebimento.",
    );
  }

  const existente = exigirOperacao(
    armazenamento,
    contexto,
    chaveOperacao,
  );

  // Reenvios nao rebaixam estados confirmados.
  if (existente.estado !== "PREPARADA") {
    return existente;
  }

  const atualizado: FechamentoPendente = {
    ...existente,
    estado: "RECEBIMENTO_CONFIRMADO",
    atualizadoEm: new Date().toISOString(),
  };

  gravar(
    armazenamento,
    contexto,
    atualizado,
  );

  return atualizado;
}

/**
 * Preserva a confirmacao definitiva da API.
 *
 * A resposta deve corresponder exatamente a
 * intencao financeira original.
 *
 * O comprovante permanece recuperavel mesmo
 * depois que o modal de atendimento for fechado.
 */
export function registrarEncerramentoPendente(
  armazenamento: ArmazenamentoFechamento,
  contexto: ContextoFechamento,
  chaveOperacao: string,
  resposta: unknown,
): FechamentoPendente {
  const existente = exigirOperacao(
    armazenamento,
    contexto,
    chaveOperacao,
  );

  if (existente.estado === "PREPARADA") {
    throw new Error(
      "O recebimento ainda não foi confirmado nesta operação.",
    );
  }

  if (
    !respostaFechamentoValida(
      resposta,
      existente.intencao,
    )
  ) {
    throw new Error(
      "Resposta de fechamento divergente. Não receba novamente.",
    );
  }

  const comprovante = copiarResposta(resposta);

  if (existente.estado === "ENCERRAMENTO_CONFIRMADO") {
    if (
      JSON.stringify(existente.resposta) !==
      JSON.stringify(comprovante)
    ) {
      throw new Error(
        "Confirmação comercial divergente do registro original.",
      );
    }

    return existente;
  }

  const atualizado: FechamentoPendente = {
    ...existente,
    estado: "ENCERRAMENTO_CONFIRMADO",
    atualizadoEm: new Date().toISOString(),
    resposta: comprovante,
  };

  gravar(
    armazenamento,
    contexto,
    atualizado,
  );

  return atualizado;
}

/*
 * Nenhuma rotina de exclusao automatica e oferecida.
 *
 * O descarte de uma operacao preparada ou confirmada
 * exige um fluxo especifico de reconciliacao.
 */
