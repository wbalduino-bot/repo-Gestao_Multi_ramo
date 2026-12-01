"use client";

import { fetchAutenticado, mesmaSessao } from "../../componentes/sessao-api";

import { nomeProdutoEmCaixaAlta } from "../../componentes/nome-produto";
import { useEffect, useState } from "react";
import Link from "next/link";

import { ProtecaoSessao } from "../../componentes/protecao-sessao";
import { MenuLateral } from "../../componentes/menu-lateral";

import layout from "../mesas.module.css";
import styles from "./fila-producao.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

/**
 * A fila ativa utiliza apenas os estados operacionais.
 *
 * ENTREGUE e CANCELADO nao aparecem nesta consulta.
 */
type StatusItem = "PENDENTE" | "EM_PREPARO" | "PRONTO";

type ProximoStatus = "EM_PREPARO" | "PRONTO" | "ENTREGUE";

/** Dados retornados pelo backend, sem informacoes financeiras. */
type ItemFila = {
  itemId: string;
  pedidoId: string;
  comandaId: string;
  mesaNumero: number;
  mesaNome: string | null;
  produtoNome: string;
  quantidade: string;
  observacao: string | null;
  status: StatusItem;
  criadoEm: string;
  pedidoCriadoEm: string;
  operadorAbertura: string;
  operadorLancamento: string;
};

type RespostaFila = {
  pagina: number;
  limite: number;
  temProximaPagina: boolean;
  itens: ItemFila[];
};

type Situacao = "carregando" | "pronto" | "erro" | "sem-acesso";

type Consulta = {
  situacao: Situacao;
  dados: RespostaFila | null;
};

type Mensagem = {
  tipo: "erro" | "sucesso";
  texto: string;
};

/**
 * Cada acao representa exatamente uma transicao permitida.
 *
 * A validacao definitiva continua sendo responsabilidade
 * do backend; este mapeamento apenas orienta a interface.
 */
const TRANSICOES: Record<
  StatusItem,
  { proximo: ProximoStatus; rotulo: string }
> = {
  PENDENTE: {
    proximo: "EM_PREPARO",
    rotulo: "Iniciar preparo",
  },
  EM_PREPARO: {
    proximo: "PRONTO",
    rotulo: "Marcar pronto",
  },
  PRONTO: {
    proximo: "ENTREGUE",
    rotulo: "Confirmar entrega",
  },
};

const COLUNAS: {
  status: StatusItem;
  titulo: string;
}[] = [
  { status: "PENDENTE", titulo: "Pendentes" },
  { status: "EM_PREPARO", titulo: "Em preparo" },
  { status: "PRONTO", titulo: "Prontos" },
];

/** Nao aceita estados desconhecidos vindos da API. */
function statusValido(valor: unknown): valor is StatusItem {
  return (
    valor === "PENDENTE" ||
    valor === "EM_PREPARO" ||
    valor === "PRONTO"
  );
}

/**
 * Confere a resposta antes de apresentar dados
 * operacionais e habilitar acoes de producao.
 */
function respostaValida(valor: unknown): valor is RespostaFila {
  if (!valor || typeof valor !== "object") {
    return false;
  }

  const dados = valor as Record<string, unknown>;

  if (
    !Number.isInteger(dados.pagina) ||
    !Number.isInteger(dados.limite) ||
    typeof dados.temProximaPagina !== "boolean" ||
    !Array.isArray(dados.itens)
  ) {
    return false;
  }

  return dados.itens.every((entrada: unknown) => {
    if (!entrada || typeof entrada !== "object") {
      return false;
    }

    const item = entrada as Record<string, unknown>;

    return (
      typeof item.itemId === "string" &&
      typeof item.pedidoId === "string" &&
      typeof item.comandaId === "string" &&
      Number.isInteger(item.mesaNumero) &&
      (item.mesaNome === null ||
        typeof item.mesaNome === "string") &&
      typeof item.produtoNome === "string" &&
      typeof item.quantidade === "string" &&
      (item.observacao === null ||
        typeof item.observacao === "string") &&
      statusValido(item.status) &&
      typeof item.criadoEm === "string" &&
      typeof item.pedidoCriadoEm === "string" &&
      typeof item.operadorAbertura === "string" &&
      typeof item.operadorLancamento === "string"
    );
  });
}

/** Exibe quantidades inteiras sem casas decimais. */
function formatarQuantidade(valor: string): string {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) return valor;

  return numero.toLocaleString("pt-BR", {
    maximumFractionDigits: 3,
  });
}

/** Apresenta o horario original registrado no banco. */
function formatarHorario(valor: string): string {
  const data = new Date(valor);

  if (Number.isNaN(data.getTime())) {
    return "Horário indisponível";
  }

  return data.toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

/**
 * A tela utiliza apenas a empresa da sessao autenticada.
 *
 * Nao envia empresaId por URL, query string ou corpo.
 * O backend consulta e valida os vinculos empresariais.
 */
function ConteudoProducao() {
  const [pagina, setPagina] = useState(1);
  const [revisao, setRevisao] = useState(0);

  const [consulta, setConsulta] = useState<Consulta>({
    situacao: "carregando",
    dados: null,
  });

  const [itemEmAtualizacao, setItemEmAtualizacao] =
    useState<string | null>(null);

  const [mensagem, setMensagem] =
    useState<Mensagem | null>(null);

  /**
   * Consulta os itens da pagina atual.
   *
   * O AbortController impede que uma resposta antiga
   * substitua dados de uma consulta mais recente.
   */
  useEffect(() => {
    // Pausa a leitura enquanto um item muda de estado para evitar respostas antigas.
    if (itemEmAtualizacao !== null) return;
    const controlador = new AbortController();
    let ativo = true;
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    let semAcesso = false;

    // O estado inicial ja e "carregando".
    // Novas consultas sao sinalizadas pelos eventos da tela.
    async function carregar() {
      const token = sessionStorage.getItem(
        "gestao.accessToken",
      );

      if (!token) {
        semAcesso = true;
        if (ativo) {
          setConsulta({
            situacao: "sem-acesso",
            dados: null,
          });
        }
        return;
      }

      try {
        const resposta = await fetchAutenticado(
          `${API_URL}/producao/fila?pagina=${pagina}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (resposta.status === 401 ||
            resposta.status === 403 ||
            !mesmaSessao(sessionStorage.getItem("gestao.accessToken"), token)) {
          semAcesso = true;
          if (ativo) {
            setConsulta({
              situacao: "sem-acesso",
              dados: null,
            });
          }
          return;
        }

        if (!resposta.ok) {
          throw new Error(
            "Falha ao consultar a fila de produção.",
          );
        }

        const dados: unknown = await resposta.json();

        if (
          !respostaValida(dados) ||
          dados.pagina !== pagina
        ) {
          throw new Error(
            "Resposta inesperada da fila de produção.",
          );
        }

        if (!mesmaSessao(sessionStorage.getItem("gestao.accessToken"), token)) {
          semAcesso = true;
          if (ativo) setConsulta({ situacao: "sem-acesso", dados: null });
          return;
        }
        if (ativo) {
          setConsulta({
            situacao: "pronto",
            dados,
          });
        }
      } catch {
        if (ativo && !controlador.signal.aborted) {
          setConsulta({
            situacao: "erro",
            dados: null,
          });
        }
      }
    }

    // Cada consulta agenda a próxima somente depois de terminar. Assim não
    // há requisições sobrepostas e pedidos novos aparecem sem ação do operador.
    async function consultarAutomaticamente() {
      await carregar();
      if (ativo && !semAcesso) {
        temporizador = setTimeout(() => void consultarAutomaticamente(), 5000);
      }
    }
    void consultarAutomaticamente();

    return () => {
      ativo = false;
      clearTimeout(temporizador);
      controlador.abort();
    };
  }, [pagina, revisao, itemEmAtualizacao]);

  /** Recarrega a fila sem modificar registros. */
  function atualizarFila() {
    setMensagem(null);
    setConsulta({
      situacao: "carregando",
      dados: null,
    });
    setRevisao((atual) => atual + 1);
  }

  /**
   * Atualiza um unico item no backend.
   *
   * Nao faz alteracoes otimistas: somente apos o PATCH
   * ser confirmado a fila e consultada novamente.
   */
  async function avancarItem(item: ItemFila) {
    if (itemEmAtualizacao !== null) return;

    const transicao = TRANSICOES[item.status];

    const token = sessionStorage.getItem(
      "gestao.accessToken",
    );

    if (!token) {
      setMensagem({
        tipo: "erro",
        texto: "Sessão indisponível. Faça login novamente.",
      });
      return;
    }

    setItemEmAtualizacao(item.itemId);
    setMensagem(null);

    try {
      const resposta = await fetchAutenticado(
        `${API_URL}/producao/itens/${
          encodeURIComponent(item.itemId)
        }/status`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            statusEsperado: item.status,
            novoStatus: transicao.proximo,
          }),
        },
      );

      // O backend detectou uma alteracao concorrente.
      // A consulta e atualizada antes de tentar novamente.
      if (resposta.status === 409) {
        setMensagem({
          tipo: "erro",
          texto:
            "O estado deste item mudou ou a comanda " +
            "não permite esta operação. A fila será atualizada.",
        });

        setConsulta({
          situacao: "carregando",
          dados: null,
        });
        setRevisao((atual) => atual + 1);
        return;
      }

      if (resposta.status === 401 ||
          resposta.status === 403) {
        throw new Error(
          "Sua sessão não permite atualizar este item.",
        );
      }

      if (!resposta.ok) {
        throw new Error(
          "O backend recusou a atualização do item.",
        );
      }

      const resultado: unknown = await resposta.json();

      // Confere a confirmacao antes de informar sucesso.
      if (
        !resultado ||
        typeof resultado !== "object" ||
        (resultado as Record<string, unknown>).itemId !==
          item.itemId ||
        (resultado as Record<string, unknown>).status !==
          transicao.proximo
      ) {
        throw new Error(
          "A resposta da atualização foi inesperada. " +
          "Atualize a fila para conferir o estado real.",
        );
      }

      setMensagem({
        tipo: "sucesso",
        texto:
          `Mesa ${item.mesaNumero}: ` +
          `${nomeProdutoEmCaixaAlta(item.produtoNome)} — ${transicao.proximo.replace(
            "_",
            " ",
          )}.`,
      });

      setConsulta({
        situacao: "carregando",
        dados: null,
      });
      setRevisao((atual) => atual + 1);
    } catch (erro) {
      setMensagem({
        tipo: "erro",
        texto:
          erro instanceof Error
            ? erro.message
            : "Não foi possível atualizar o item.",
      });
    } finally {
      setItemEmAtualizacao(null);
    }
  }

  const itens = consulta.dados?.itens ?? [];

  return (
    <div className={layout.layout}>
      <MenuLateral />

      <main className={layout.principal}>
        <header className={styles.cabecalho}>
          <div>
            <p className={styles.sobretitulo}>
              MESAS E COMANDAS
            </p>

            <h1>Fila de Produção</h1>

            <p className={styles.descricao}>
              Acompanhe os pedidos de todas as mesas abertas. Atualização automática a cada 5 segundos após a consulta.
            </p>
          </div>

          <div className={styles.acoesCabecalho}>
            <Link
              href="/mesas"
              className={styles.voltar}
            >
              Voltar às mesas
            </Link>

            <button
              type="button"
              className={styles.atualizar}
              disabled={
                consulta.situacao === "carregando" ||
                itemEmAtualizacao !== null
              }
              onClick={atualizarFila}
            >
              Atualizar fila
            </button>
          </div>
        </header>

        {mensagem && (
          <p
            role={
              mensagem.tipo === "erro" ? "alert" : "status"
            }
            className={
              mensagem.tipo === "erro"
                ? styles.mensagemErro
                : styles.mensagemSucesso
            }
          >
            {mensagem.texto}
          </p>
        )}

        {consulta.situacao === "carregando" && (
          <p role="status" className={styles.aviso}>
            Carregando os pedidos de produção...
          </p>
        )}

        {consulta.situacao === "sem-acesso" && (
          <section className={styles.aviso} role="alert">
            <h2>Acesso indisponível</h2>
            <p>
              Confira sua sessão e se o módulo Mesas e
              Comandas está habilitado para esta empresa.
            </p>
          </section>
        )}

        {consulta.situacao === "erro" && (
          <section className={styles.aviso} role="alert">
            <h2>Não foi possível carregar a fila</h2>
            <p>
              Verifique a API local e utilize Atualizar fila.
            </p>
          </section>
        )}

        {consulta.situacao === "pronto" && (
          <>
            <div className={styles.resumo}>
              <strong>
                {itens.length} item(ns) nesta página
              </strong>
              <span>
                Página {pagina} · Até 50 itens por página
              </span>
            </div>

            <div className={styles.colunas}>
              {COLUNAS.map((coluna) => {
                const itensColuna = itens.filter(
                  (item) => item.status === coluna.status,
                );

                return (
                  <section
                    key={coluna.status}
                    className={styles.coluna}
                    aria-label={coluna.titulo}
                  >
                    <header className={styles.tituloColuna}>
                      <h2>{coluna.titulo}</h2>
                      <strong>{itensColuna.length}</strong>
                    </header>

                    {itensColuna.length === 0 && (
                      <p className={styles.vazio}>
                        Nenhum item nesta situação.
                      </p>
                    )}

                    {itensColuna.map((item) => (
                      <article
                        key={item.itemId}
                        className={styles.cartao}
                      >
                        <div className={styles.cabecalhoItem}>
                          <strong>
                            Mesa {item.mesaNumero}
                          </strong>

                          <span className={styles.estado}>
                            {coluna.titulo}
                          </span>
                        </div>

                        {item.mesaNome && (
                          <p className={styles.mesaNome}>
                            {item.mesaNome}
                          </p>
                        )}

                        <h3>
                          {formatarQuantidade(
                            item.quantidade,
                          )}{" "}
                          × {nomeProdutoEmCaixaAlta(item.produtoNome)}
                        </h3>

                        {item.observacao && (
                          <p className={styles.observacao}>
                            <strong>Observação:</strong>{" "}
                            {item.observacao}
                          </p>
                        )}

                        <div className={styles.metadados}>
                          <span>
                            Pedido: {item.pedidoId.slice(0, 8)}
                          </span>

                          <span>
                            Lançado:{" "}
                            {formatarHorario(
                              item.pedidoCriadoEm,
                            )}
                          </span>

                          <span>
                            Atendente:{" "}
                            {item.operadorLancamento}
                          </span>

                          <span>
                            Mesa aberta por:{" "}
                            {item.operadorAbertura}
                          </span>
                        </div>

                        <button
                          type="button"
                          className={styles.avancar}
                          disabled={
                            itemEmAtualizacao !== null
                          }
                          onClick={() => {
                            void avancarItem(item);
                          }}
                        >
                          {itemEmAtualizacao === item.itemId
                            ? "Atualizando..."
                            : TRANSICOES[item.status].rotulo}
                        </button>
                      </article>
                    ))}
                  </section>
                );
              })}
            </div>

            <div className={styles.paginacao}>
              <button
                type="button"
                disabled={
                  pagina === 1 ||
                  itemEmAtualizacao !== null
                }
                onClick={() => {
                  setMensagem(null);
                  setConsulta({
                    situacao: "carregando",
                    dados: null,
                  });
                  setPagina((atual) => atual - 1);
                }}
              >
                Página anterior
              </button>

              <span>Página {pagina}</span>

              <button
                type="button"
                disabled={
                  !consulta.dados?.temProximaPagina ||
                  itemEmAtualizacao !== null
                }
                onClick={() => {
                  setMensagem(null);
                  setConsulta({
                    situacao: "carregando",
                    dados: null,
                  });
                  setPagina((atual) => atual + 1);
                }}
              >
                Próxima página
              </button>
            </div>

            <p className={styles.nota}>
              A fila é atualizada após cada ação confirmada.
              Para visualizar pedidos lançados em outros
              terminais, utilize Atualizar fila.
              Cancelamentos e pagamentos não são realizados
              nesta tela.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

/** Protege a página com o mecanismo de sessão existente. */
export default function ProducaoPage() {
  return (
    <ProtecaoSessao>
      <ConteudoProducao />
    </ProtecaoSessao>
  );
}
