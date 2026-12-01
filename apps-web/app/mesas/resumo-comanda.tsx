"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";
import { useEffect, useRef, useState } from "react";
import styles from "./resumo-comanda.module.css";
import { PopupPedidoProducao } from "./popup-pedido-producao";
import { requisitarRecebimento, objeto } from "./recebimento-api";
import { PreContaComanda } from "./pre-conta-comanda";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

/**
 * Destinos operacionais registrados no momento do pedido.
 *
 * O frontend utiliza o destino historico retornado pela API,
 * sem inferir o setor pelo nome ou cadastro atual do produto.
 */
type DestinoProducao =
  | "ENTREGA_DIRETA"
  | "CHURRASQUEIRA"
  | "COZINHA";

type Item = {
  id: string;
  produtoNome: string;
  quantidade: string;
  precoUnitario: string;
  subtotal: string;
  observacao: string | null;
  status: string;
  destinoProducao: DestinoProducao;
  incluidoNoTotal: boolean;
};

type Pedido = {
  id: string;
  status: string;
  criadoEm: string;
  total: string;
  itens: Item[];
};

type Resumo = {
  comandaId: string;
  numeroMesa: number;
  nomeEmpresa: string;
  operadorAbertura: string;
  status: string;
  pedidos: Pedido[];
  total: string;
};

type Props = {
  comandaId: string;
  atualizacao: number;
  onFinalizado: (vendaId?: string) => void;
};

/** Identifica a operacao sem modificar o destino historico. */
const ROTULOS_DESTINO: Record<DestinoProducao, string> = {
  ENTREGA_DIRETA: "Entrega direta",
  CHURRASQUEIRA: "Churrasqueira",
  COZINHA: "Cozinha",
};

/** Traduz estados operacionais para o atendimento. */
function rotuloStatusItem(status: string): string {
  switch (status) {
    case "PENDENTE":
      return "Pendente";
    case "EM_PREPARO":
      return "Em preparo";
    case "PRONTO":
      return "Pronto";
    case "ENTREGUE":
      return "Entregue";
    case "CANCELADO":
      return "Cancelado";
    default:
      return "Status indisponível";
  }
}

/**
 * A interface oferece entrega direta somente para
 * itens elegiveis segundo o historico do pedido.
 *
 * O backend continua sendo a autoridade definitiva
 * sobre a permissao e a transicao de estado.
 */
function permiteEntregaDireta(
  resumo: Resumo,
  pedido: Pedido,
  item: Item,
): boolean {
  return (
    resumo.status === "ABERTA" &&
    pedido.status !== "CANCELADO" &&
    item.incluidoNoTotal &&
    item.destinoProducao === "ENTREGA_DIRETA" &&
    item.status === "PENDENTE"
  );
}

/**
 * Confere se a resposta da API corresponde exatamente
 * ao item, pedido e comanda da operacao solicitada.
 *
 * Uma resposta inesperada nao confirma a entrega
 * visualmente e exige nova consulta ao servidor.
 */
function respostaEntregaValida(
  valor: unknown,
  comandaId: string,
  pedidoId: string,
  itemId: string,
): boolean {
  if (
    !valor ||
    typeof valor !== "object" ||
    Array.isArray(valor)
  ) {
    return false;
  }

  const dados = valor as Record<string, unknown>;

  return (
    dados.comandaId === comandaId &&
    dados.pedidoId === pedidoId &&
    dados.itemId === itemId &&
    dados.destinoProducao === "ENTREGA_DIRETA" &&
    dados.statusAnterior === "PENDENTE" &&
    dados.status === "ENTREGUE"
  );
}

/**
 * Impede que destinos ausentes ou desconhecidos sejam
 * interpretados incorretamente como entrega direta.
 */
function destinoProducaoValido(
  valor: unknown,
): valor is DestinoProducao {
  return (
    valor === "ENTREGA_DIRETA" ||
    valor === "CHURRASQUEIRA" ||
    valor === "COZINHA"
  );
}

/**
 * Confere a estrutura essencial do resumo antes de
 * apresentar dados financeiros na interface.
 */
function resumoValido(valor: unknown): valor is Resumo {
  if (!valor || typeof valor !== "object") return false;

  const dados = valor as Record<string, unknown>;

  if (
    typeof dados.comandaId !== "string" ||
    typeof dados.nomeEmpresa !== "string" ||
    typeof dados.operadorAbertura !== "string" ||
    !Number.isInteger(dados.numeroMesa) ||
    typeof dados.status !== "string" ||
    typeof dados.total !== "string" ||
    !Array.isArray(dados.pedidos)
  ) {
    return false;
  }

  return dados.pedidos.every((entrada: unknown) => {
    if (!entrada || typeof entrada !== "object") return false;

    const pedido = entrada as Record<string, unknown>;

    if (
      typeof pedido.id !== "string" ||
      typeof pedido.status !== "string" ||
      typeof pedido.criadoEm !== "string" ||
      typeof pedido.total !== "string" ||
      !Array.isArray(pedido.itens)
    ) {
      return false;
    }

    return pedido.itens.every((registro: unknown) => {
      if (!registro || typeof registro !== "object") return false;

      const item = registro as Record<string, unknown>;

      return (
        typeof item.id === "string" &&
        typeof item.produtoNome === "string" &&
        typeof item.quantidade === "string" &&
        typeof item.precoUnitario === "string" &&
        typeof item.subtotal === "string" &&
        typeof item.status === "string" &&
        destinoProducaoValido(item.destinoProducao) &&
        typeof item.incluidoNoTotal === "boolean" &&
        (item.observacao === null ||
          typeof item.observacao === "string")
      );
    });
  });
}

/** Formata os decimais retornados pela API em reais. */
function moeda(valor: string): string {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) return "Valor indisponível";

  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(numero);
}

/**
 * Consulta todos os pedidos da comanda autenticada.
 *
 * Os subtotais e o total sao recebidos do backend.
 * O navegador nao recalcula a conta.
 * A entrega direta e confirmada exclusivamente pela API.
 */
export function ResumoComanda({
  comandaId,
  atualizacao,
  onFinalizado,
}: Props) {
  const [revisaoManual, setRevisaoManual] = useState(0);

  // Impede dois envios antes mesmo da proxima renderizacao.
  const travaEntrega = useRef(false);

  const [itemEmEntrega, setItemEmEntrega] =
    useState<string | null>(null);

  const [mensagemEntrega, setMensagemEntrega] = useState<{
    tipo: "sucesso" | "erro";
    texto: string;
  } | null>(null);

  /*
   * Identifica a versao da consulta apresentada na tela.
   *
   * Uma resposta anterior nao pode reabilitar a entrega
   * enquanto uma atualizacao mais recente estiver pendente.
   */
  const chaveConsulta =
    `${comandaId}:${atualizacao}:${revisaoManual}`;
  const [pedidoImpressaoId, setPedidoImpressaoId] = useState<string | null>(null);
  const [consulta, setConsulta] = useState<{
    situacao: "carregando" | "pronto" | "erro";
    resumo: Resumo | null;
    chaveConsulta?: string;
  }>({
    situacao: "carregando",
    resumo: null,
  });

  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;

    async function carregar() {
      const token = sessionStorage.getItem("gestao.accessToken");

      if (!token) {
        if (ativo) {
          setConsulta({
            situacao: "erro",
            resumo: null,
            chaveConsulta,
          });
        }
        return;
      }

      try {
        const resposta = await fetchAutenticado(
          `${API_URL}/comandas/${encodeURIComponent(comandaId)}/resumo`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (!resposta.ok) {
          throw new Error("Falha na consulta da comanda.");
        }

        const dados: unknown = await resposta.json();

        if (
          !resumoValido(dados) ||
          dados.comandaId !== comandaId
        ) {
          throw new Error("Resposta de comanda inesperada.");
        }

        if (ativo) {
          setConsulta({
            situacao: "pronto",
            resumo: dados,
            chaveConsulta,
          });
        }
      } catch {
        if (ativo && !controlador.signal.aborted) {
          setConsulta({
            situacao: "erro",
            resumo: null,
            chaveConsulta,
          });
        }
      }
    }

    void carregar();

    return () => {
      ativo = false;
      controlador.abort();
    };
  }, [comandaId, chaveConsulta]);

  // Oculta resultados antigos ate concluir a nova consulta.
  const situacaoConsulta =
    consulta.chaveConsulta === chaveConsulta
      ? consulta.situacao
      : "carregando";

  const resumo =
    situacaoConsulta === "pronto"
      ? consulta.resumo
      : null;

  // Cancelamento simples é restrito a comandas sem histórico de pedidos.
  async function cancelarVazia() {
    if (!resumo || resumo.status !== 'ABERTA' || resumo.pedidos.length || travaEntrega.current || !window.confirm('Cancelar esta comanda sem pedidos?')) return;
    travaEntrega.current = true;
    setItemEmEntrega('cancelamento');
    try {
      const r = await requisitarRecebimento(`/comandas/${comandaId}/cancelar`, {});
      if (!objeto(r) || r.comandaId !== comandaId || r.status !== 'CANCELADA' || r.vendaId !== null) throw new Error('Resposta inválida');
      onFinalizado();
    } catch { setMensagemEntrega({ tipo: 'erro', texto: 'Cancelamento não confirmado. Atualize as mesas e confira o estado.' }); setRevisaoManual(v => v+1); }
    finally { travaEntrega.current = false; setItemEmEntrega(null); }
  }

  /**
   * Solicita a confirmacao da entrega fisica.
   *
   * Nenhum preco, quantidade, destino ou novo estado
   * e enviado pelo navegador.
   *
   * O resumo sera consultado novamente mesmo quando
   * a resposta da operacao estiver indisponivel.
   */
  async function confirmarEntregaDireta(
    pedido: Pedido,
    item: Item,
  ) {
    if (
      travaEntrega.current ||
      !resumo ||
      resumo.comandaId !== comandaId ||
      !permiteEntregaDireta(resumo, pedido, item)
    ) {
      return;
    }

    const token = sessionStorage.getItem(
      "gestao.accessToken",
    );

    if (!token) {
      setMensagemEntrega({
        tipo: "erro",
        texto: "Sessão não encontrada. Entre novamente.",
      });

      return;
    }

    travaEntrega.current = true;

    setItemEmEntrega(item.id);
    setMensagemEntrega(null);
    setPedidoImpressaoId(null);

    try {
      const resposta = await fetchAutenticado(
        `${API_URL}/comandas/${
          encodeURIComponent(comandaId)
        }/itens/${
          encodeURIComponent(item.id)
        }/entrega-direta`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          cache: "no-store",
        },
      );

      if (resposta.status === 401 || resposta.status === 403) {
        setMensagemEntrega({
          tipo: "erro",
          texto:
            "Sessão inválida ou acesso não autorizado. Confira o consumo atualizado.",
        });

        return;
      }

      if (!resposta.ok) {
        setMensagemEntrega({
          tipo: "erro",
          texto:
            "Não foi possível confirmar a entrega nesta tentativa. Confira o estado atualizado do item antes de tentar novamente.",
        });

        return;
      }

      const dados: unknown = await resposta.json();

      if (
        !respostaEntregaValida(
          dados,
          comandaId,
          pedido.id,
          item.id,
        )
      ) {
        throw new Error(
          "Resposta de entrega inesperada.",
        );
      }

      setMensagemEntrega({
        tipo: "sucesso",
        texto: `Entrega de ${nomeProdutoEmCaixaAlta(item.produtoNome)} confirmada.`,
      });
    } catch {
      /*
       * Uma falha de rede nao comprova que a
       * transacao deixou de ser executada.
       *
       * Nao altera o item localmente e nao
       * repete automaticamente a operacao.
       */
      setMensagemEntrega({
        tipo: "erro",
        texto:
          "Resultado da entrega não confirmado. Confira o consumo atualizado antes de repetir a operação.",
      });
    } finally {
      // Obriga uma nova leitura antes de liberar novos envios.
      setConsulta({
        situacao: "carregando",
        resumo: null,
      });

      setRevisaoManual(
        anterior => anterior + 1,
      );

      setItemEmEntrega(null);
      travaEntrega.current = false;
    }
  }

  // Seleciona somente o pedido escolhido para impressao.
  const pedidoParaImprimir = resumo?.pedidos.find(
    (pedido) => pedido.id === pedidoImpressaoId,
  );

  return (
    <section className={styles.painel} aria-label="Consumo da comanda">
      <div className={styles.cabecalho}>
        <div>
          <h2>Consumo da Mesa {resumo?.numeroMesa ?? ""}</h2>
          <p>Histórico completo dos pedidos da comanda.</p>
          {resumo && (
            <p>
              Comanda aberta por:{" "}
              <strong>{resumo.operadorAbertura}</strong>
            </p>
          )}
        </div>

        <button
          type="button"
          className={styles.atualizar}
          disabled={itemEmEntrega !== null}
          onClick={() => {
            setConsulta({
              situacao: "carregando",
              resumo: null,
            });
            setRevisaoManual((atual) => atual + 1);
          }}
        >
          Atualizar consumo
        </button>
      </div>

      {resumo && pedidoParaImprimir && (
        <PopupPedidoProducao
          key={pedidoParaImprimir.id}
          numeroMesa={resumo.numeroMesa}
          numeroPedido={
            resumo.pedidos.findIndex(
              (pedido) => pedido.id === pedidoParaImprimir.id,
            ) + 1
          }
          nomeEmpresa={resumo.nomeEmpresa}
          operadorAbertura={resumo.operadorAbertura}
          pedido={pedidoParaImprimir}
          onFechar={() => setPedidoImpressaoId(null)}
        />
      )}

      {/* O retorno da operacao nao substitui a consulta atualizada. */}
      {mensagemEntrega && (
        <p
          className={
            mensagemEntrega.tipo === "sucesso"
              ? styles.sucessoEntrega
              : styles.erro
          }
          role={
            mensagemEntrega.tipo === "sucesso"
              ? "status"
              : "alert"
          }
        >
          {mensagemEntrega.texto}
        </p>
      )}

      {situacaoConsulta === "carregando" && (
        <p role="status">Carregando consumo da mesa...</p>
      )}

      {situacaoConsulta === "erro" && (
        <p className={styles.erro} role="alert">
          Não foi possível consultar o histórico da comanda.
          Confira se a API atualizada está em execução.
        </p>
      )}

      {situacaoConsulta === "pronto" && resumo && (
        <>
          {resumo.pedidos.length === 0 ? (
            <p>Nenhum pedido registrado nesta comanda.</p>
          ) : (
            <div className={styles.pedidos}>
              {resumo.pedidos.map((pedido, indice) => (
                <article className={styles.pedido} key={pedido.id}>
                  <div className={styles.tituloPedido}>
                    <div>
                      <strong>Pedido {indice + 1}</strong>
                      <span>
                        {new Date(pedido.criadoEm).toLocaleString("pt-BR")}
                      </span>
                    </div>
                    <div className={styles.acoesPedido}>
                      <span>{pedido.status}</span>

                      <button
                        type="button"
                        className={styles.botaoImprimir}
                        disabled={
                          pedido.status === "CANCELADO" ||
                          !pedido.itens.some(
                            (item) => item.incluidoNoTotal,
                          )
                        }
                        onClick={() => setPedidoImpressaoId(pedido.id)}
                      >
                        Imprimir pedido
                      </button>
                    </div>
                  </div>

                  {pedido.itens.map((item) => (
                    <div
                      key={item.id}
                      className={`${styles.item} ${
                        !item.incluidoNoTotal ? styles.cancelado : ""
                      }`}
                    >
                      <div className={styles.descricaoItem}>
                        <strong>{nomeProdutoEmCaixaAlta(item.produtoNome)}</strong>
                        <span>
                          {item.quantidade} × {moeda(item.precoUnitario)}
                        </span>

                        {item.observacao && (
                          <span>Obs.: {item.observacao}</span>
                        )}

                        {/* Mostra destino e estado historicos do item. */}
                        <div className={styles.estadoOperacional}>
                          <span>{ROTULOS_DESTINO[item.destinoProducao]}</span>

                          <span
                            className={`${styles.statusItem} ${
                              item.status === "ENTREGUE"
                                ? styles.statusEntregue
                                : ""
                            }`}
                          >
                            {rotuloStatusItem(item.status)}
                          </span>
                        </div>

                        {permiteEntregaDireta(resumo, pedido, item) && (
                          <button
                            type="button"
                            className={styles.botaoEntregaDireta}
                            disabled={itemEmEntrega !== null}
                            aria-label={`Confirmar entrega de ${nomeProdutoEmCaixaAlta(item.produtoNome)}`}
                            onClick={() => {
                              void confirmarEntregaDireta(pedido, item);
                            }}
                          >
                            {itemEmEntrega === item.id
                              ? "Confirmando entrega..."
                              : "Confirmar entrega"}
                          </button>
                        )}

                        {!item.incluidoNoTotal && (
                          <span>Cancelado — fora do total</span>
                        )}
                      </div>

                      <strong>{moeda(item.subtotal)}</strong>
                    </div>
                  ))}

                  <div className={styles.subtotal}>
                    <span>Subtotal do pedido</span>
                    <strong>{moeda(pedido.total)}</strong>
                  </div>
                </article>
              ))}
            </div>
          )}

          <div className={styles.total}>
            <span>Total acumulado da comanda</span>
            <strong>{moeda(resumo.total)}</strong>
          </div>

          {resumo.status === 'ABERTA' && resumo.pedidos.length === 0 && (
            <button type="button" className={styles.atualizar} disabled={itemEmEntrega !== null} onClick={() => void cancelarVazia()}>Cancelar comanda vazia</button>
          )}

          {/*
           * A pre-conta pertence a versao atual do resumo.
           * Uma nova consulta ou entrega invalida a conferencia
           * anterior, inclusive quando o total permanece igual.
           */}
          {resumo.status === "ABERTA" &&
            itemEmEntrega === null && (
              <PreContaComanda
                key={chaveConsulta}
                comandaId={comandaId}
                onFinalizado={onFinalizado}
              />
            )}

          <p className={styles.aviso}>
            Os valores e os impedimentos comerciais são
            consultados diretamente no servidor.
          </p>
        </>
      )}
    </section>
  );
}
