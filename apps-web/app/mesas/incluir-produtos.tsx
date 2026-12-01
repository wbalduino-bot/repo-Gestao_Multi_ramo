"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";
import { useEffect, useRef, useState } from "react";
import styles from "./incluir-produtos.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

type Produto = {
  id: string;
  nome: string;
  sku: string;
};

type ItemSelecionado = {
  produtoId: string;
  nome: string;
  quantidade: number;
  observacao?: string;
};

type ItemEnvio = {
  produtoId: string;
  quantidade: number;
  observacao?: string;
};

type OperacaoPendente = {
  chaveOperacao: string;
  itens: ItemEnvio[];
};

type Catalogo = {
  situacao: "carregando" | "pronto" | "erro";
  produtos: Produto[];
  totalPaginas: number;
};

type Props = {
  comandaId: string;
  numeroMesa: number;
  onFechar: () => void;
  onPedidoLancado: () => void;
};

/**
 * Seleciona produtos da empresa autenticada e registra
 * um pedido na comanda aberta.
 *
 * Precos e custos nunca sao enviados pelo navegador.
 * O backend valida os produtos e calcula os valores.
 */
export function IncluirProdutos({
  comandaId,
  numeroMesa,
  onFechar,
  onPedidoLancado,
}: Props) {
  const [catalogo, setCatalogo] = useState<Catalogo>({
    situacao: "carregando",
    produtos: [],
    totalPaginas: 1,
  });

  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState("");
  const [pagina, setPagina] = useState(1);
  const [produtoId, setProdutoId] = useState("");
  const [quantidade, setQuantidade] = useState("1");
  const [observacao, setObservacao] = useState("");
  const [itens, setItens] = useState<ItemSelecionado[]>([]);
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [pendente, setPendente] = useState<OperacaoPendente | null>(null);
  const [ultimoPedido, setUltimoPedido] = useState<{
    id: string;
    total: string | null;
  } | null>(null);

  const travaEnvio = useRef(false);

  /**
   * Busca somente produtos ativos da empresa do JWT.
   * A pesquisa e a paginacao sao feitas pela API.
   */
  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;

    async function carregarCatalogo() {
      // A pesquisa começa após dois caracteres.
      if (filtro.length < 2) {
        if (ativo) {
          setCatalogo({
            situacao: "pronto",
            produtos: [],
            totalPaginas: 1,
          });
        }
        return;
      }

      const token = sessionStorage.getItem("gestao.accessToken");

      if (!token) {
        if (ativo) {
          setCatalogo({
            situacao: "erro",
            produtos: [],
            totalPaginas: 1,
          });
        }
        return;
      }

      const parametros = new URLSearchParams({
        ativo: "true",
        pagina: String(pagina),
        limite: "50",
      });

      if (filtro) parametros.set("busca", filtro);

      try {
        const resposta = await fetchAutenticado(
          `${API_URL}/produtos?${parametros.toString()}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (!resposta.ok) {
          throw new Error("Falha na consulta de produtos.");
        }

        const dados: unknown = await resposta.json();

        if (
          !dados ||
          typeof dados !== "object" ||
          !("dados" in dados) ||
          !Array.isArray(dados.dados)
        ) {
          throw new Error("Formato inesperado do catalogo.");
        }

        const produtos: Produto[] = dados.dados.map((valor: unknown) => {
          if (
            !valor ||
            typeof valor !== "object" ||
            !("id" in valor) ||
            typeof valor.id !== "string" ||
            !valor.id ||
            !("nome" in valor) ||
            typeof valor.nome !== "string"
          ) {
            throw new Error("Produto com formato inesperado.");
          }

          return {
            id: valor.id,
            nome: valor.nome,
            sku:
              "sku" in valor && typeof valor.sku === "string"
                ? valor.sku
                : "",
          };
        });

        const totalPaginas =
          "totalPaginas" in dados &&
          typeof dados.totalPaginas === "number" &&
          Number.isInteger(dados.totalPaginas)
            ? Math.max(1, dados.totalPaginas)
            : 1;

        if (ativo) {
          setCatalogo({
            situacao: "pronto",
            produtos,
            totalPaginas,
          });
        }
      } catch {
        if (ativo && !controlador.signal.aborted) {
          setCatalogo({
            situacao: "erro",
            produtos: [],
            totalPaginas: 1,
          });
        }
      }
    }

    void carregarCatalogo();

    return () => {
      ativo = false;
      controlador.abort();
    };
  }, [filtro, pagina]);

  /**
   * Pesquisa automaticamente apos uma pausa na digitacao.
   *
   * O servidor consulta somente os produtos da empresa
   * autenticada. Nao existe acesso direto ao banco pelo navegador.
   */
  useEffect(() => {
    const termo = busca.trim();

    if (termo === filtro) return;

    const temporizador = window.setTimeout(() => {
      setPagina(1);
      setCatalogo({
        situacao: termo.length >= 2 ? "carregando" : "pronto",
        produtos: [],
        totalPaginas: 1,
      });
      setFiltro(termo);
    }, 350);

    return () => window.clearTimeout(temporizador);
  }, [busca, filtro]);

  /**
   * Adiciona um item ao pedido antes da gravacao.
   * Quantidades aceitam virgula ou ponto decimal.
   */
  function adicionarItem() {
    setErro("");

    if (pendente) return;

    const produto = catalogo.produtos.find(
      (item) => item.id === produtoId,
    );

    if (!produto) {
      setErro("Selecione um produto valido.");
      return;
    }

    const textoQuantidade = quantidade.trim();

    if (!/^\d+(?:[.,]\d{1,3})?$/.test(textoQuantidade)) {
      setErro("Informe uma quantidade com ate tres casas decimais.");
      return;
    }

    const valorQuantidade = Number(
      textoQuantidade.replace(",", "."),
    );

    if (
      !Number.isFinite(valorQuantidade) ||
      valorQuantidade < 0.001
    ) {
      setErro("A quantidade deve ser maior que zero.");
      return;
    }

    const textoObservacao = observacao.trim();

    if (textoObservacao.length > 500) {
      setErro("A observacao permite ate 500 caracteres.");
      return;
    }

    if (itens.length >= 100) {
      setErro("Cada pedido pode conter no maximo 100 itens.");
      return;
    }

    setItens((anteriores) => [
      ...anteriores,
      {
        produtoId: produto.id,
        nome: produto.nome,
        quantidade: valorQuantidade,
        ...(textoObservacao
          ? { observacao: textoObservacao }
          : {}),
      },
    ]);

    setProdutoId("");
    setBusca("");
    setQuantidade("1");
    setObservacao("");
  }

  /**
   * A mesma chave e os mesmos itens sao utilizados
   * caso a comunicacao falhe e seja necessario reenviar.
   */
  async function enviarOperacao(operacao: OperacaoPendente) {
    if (travaEnvio.current) return;

    const token = sessionStorage.getItem("gestao.accessToken");

    if (!token) {
      setErro("Sessao nao encontrada. Entre novamente.");
      return;
    }

    travaEnvio.current = true;
    setEnviando(true);
    setErro("");

    try {
      const resposta = await fetchAutenticado(
        `${API_URL}/comandas/${encodeURIComponent(comandaId)}/pedidos`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(operacao),
        },
      );

      const dados: unknown = await resposta.json().catch(() => null);

      if (!resposta.ok) {
        if (resposta.status === 400) {
          // Requisicao rejeitada: permite corrigir os itens.
          setPendente(null);
          setErro("Pedido rejeitado. Confira produtos e quantidades.");
        } else if (resposta.status === 401) {
          setErro("Sessao expirada. Entre novamente.");
        } else if (resposta.status === 403) {
          setErro("Sem permissao para lancar pedidos nesta comanda.");
        } else if (resposta.status === 404) {
          setErro("Comanda ou produto nao encontrado nesta empresa.");
        } else if (resposta.status === 409) {
          setErro(
            "Conflito no lancamento. Verifique a comanda antes de continuar.",
          );
        } else {
          setErro(
            "Resultado nao confirmado. Reenvie somente a mesma operacao.",
          );
        }
        return;
      }

      if (
        !dados ||
        typeof dados !== "object" ||
        !("id" in dados) ||
        typeof dados.id !== "string" ||
        !dados.id ||
        !("comandaId" in dados) ||
        dados.comandaId !== comandaId
      ) {
        setErro(
          "Resposta inesperada. Reenvie somente a mesma operacao.",
        );
        return;
      }

      const total =
        "total" in dados &&
        (typeof dados.total === "string" ||
          typeof dados.total === "number")
          ? String(dados.total)
          : null;

      setUltimoPedido({ id: dados.id, total });
      onPedidoLancado();
      setItens([]);
      setPendente(null);
    } catch {
      setErro(
        "Falha de comunicacao. Nao crie outro pedido; reenvie esta mesma operacao.",
      );
    } finally {
      travaEnvio.current = false;
      setEnviando(false);
    }
  }

  /** Gera uma chave nova apenas para um novo pedido. */
  function lancarPedido() {
    if (pendente || enviando || itens.length === 0) return;

    const operacao: OperacaoPendente = {
      chaveOperacao: crypto.randomUUID(),
      itens: itens.map((item) => ({
        produtoId: item.produtoId,
        quantidade: item.quantidade,
        ...(item.observacao
          ? { observacao: item.observacao }
          : {}),
      })),
    };

    setPendente(operacao);
    void enviarOperacao(operacao);
  }

  const total = ultimoPedido?.total
    ? Number(ultimoPedido.total)
    : null;

  return (
    <section className={styles.painel} aria-label="Incluir produtos na comanda">
      <div className={styles.cabecalho}>
        <div>
          <h2>Mesa {numeroMesa} — Incluir produtos</h2>
          <p>Selecione os itens para a comanda aberta.</p>
        </div>

        <button
          type="button"
          className={styles.botaoSecundario}
          disabled={enviando || pendente !== null}
          onClick={onFechar}
        >
          Fechar painel
        </button>
      </div>

      <div className={styles.pesquisa}>
        <input
          type="search"
          value={busca}
          maxLength={100}
          onChange={(evento) => {
            setBusca(evento.target.value);
            setProdutoId("");
          }}
          placeholder="Digite o nome, SKU ou codigo do produto..."
          disabled={enviando || pendente !== null}
          aria-label="Pesquisar produtos"
          autoComplete="off"
        />
      </div>

      {busca.trim().length < 2 && (
        <p className={styles.instrucao}>
          Digite pelo menos dois caracteres para pesquisar.
        </p>
      )}

      {busca.trim().length >= 2 && busca.trim() !== filtro && (
        <p role="status">Pesquisando produtos...</p>
      )}

      {catalogo.situacao === "carregando" && (
        <p role="status">Carregando produtos...</p>
      )}

      {catalogo.situacao === "erro" && (
        <p role="alert">
          Não foi possível carregar o catálogo. Confira a API.
        </p>
      )}

      {busca.trim() === filtro && catalogo.situacao === "pronto" && (
        <>
          {filtro.length >= 2 && (
            <div className={styles.resultados}>
              <p className={styles.instrucao}>
                Produtos encontrados — clique para selecionar:
              </p>

              {catalogo.produtos.length === 0 ? (
                <p>Nenhum produto ativo encontrado para essa pesquisa.</p>
              ) : (
                <div className={styles.listaResultados}>
                  {catalogo.produtos.map((produto) => (
                    <button
                      key={produto.id}
                      type="button"
                      className={styles.opcaoProduto}
                      aria-pressed={produtoId === produto.id}
                      disabled={enviando || pendente !== null}
                      onClick={() => setProdutoId(produto.id)}
                    >
                      <strong>{nomeProdutoEmCaixaAlta(produto.nome)}</strong>
                      {produto.sku && <span>SKU: {produto.sku}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className={styles.formulario}>
            <label>
              Produto selecionado
              <div className={styles.produtoEscolhido}>
                {catalogo.produtos.find(
                  (produto) => produto.id === produtoId,
                )?.nome.toLocaleUpperCase("pt-BR") ?? "Nenhum produto selecionado"}
              </div>
            </label>

            <label>
              Quantidade
              <input
                type="text"
                inputMode="decimal"
                value={quantidade}
                onChange={(evento) => setQuantidade(evento.target.value)}
                disabled={enviando || pendente !== null}
                placeholder="Ex.: 1 ou 0,5"
              />
            </label>

            <label className={styles.observacao}>
              Observação opcional
              <input
                type="text"
                maxLength={500}
                value={observacao}
                onChange={(evento) => setObservacao(evento.target.value)}
                disabled={enviando || pendente !== null}
                placeholder="Ex.: sem cebola"
              />
            </label>
          </div>

          <div className={styles.acoes}>
            <button
              type="button"
              className={styles.botaoSecundario}
              disabled={enviando || pendente !== null}
              onClick={adicionarItem}
            >
              Adicionar à lista
            </button>
          </div>

          <div className={styles.paginacao}>
            <button
              type="button"
              disabled={pagina <= 1 || enviando || pendente !== null}
              onClick={() => {
                setProdutoId("");
                setCatalogo({
                  situacao: "carregando",
                  produtos: [],
                  totalPaginas: 1,
                });
                setPagina((atual) => atual - 1);
              }}
            >
              Anterior
            </button>
            <span>
              Página {pagina} de {catalogo.totalPaginas}
            </span>
            <button
              type="button"
              disabled={
                pagina >= catalogo.totalPaginas ||
                enviando ||
                pendente !== null
              }
              onClick={() => {
                setProdutoId("");
                setCatalogo({
                  situacao: "carregando",
                  produtos: [],
                  totalPaginas: 1,
                });
                setPagina((atual) => atual + 1);
              }}
            >
              Próxima
            </button>
          </div>
        </>
      )}

      <div className={styles.lista}>
        <h3>Itens do pedido ({itens.length})</h3>

        {itens.length === 0 ? (
          <p>Nenhum produto selecionado.</p>
        ) : (
          <ul>
            {itens.map((item, indice) => (
              <li key={`${item.produtoId}-${indice}`}>
                <div>
                  <strong>{nomeProdutoEmCaixaAlta(item.nome)}</strong>
                  <span>Quantidade: {item.quantidade}</span>
                  {item.observacao && (
                    <span>Observação: {item.observacao}</span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={enviando || pendente !== null}
                  onClick={() => {
                    setItens((anteriores) =>
                      anteriores.filter((_, posicao) => posicao !== indice),
                    );
                  }}
                >
                  Remover
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {erro && (
        <p className={styles.erro} role="alert">
          {erro}
        </p>
      )}

      {ultimoPedido && (
        <p className={styles.sucesso} role="status">
          Pedido lançado com sucesso.
          {total !== null && Number.isFinite(total)
            ? ` Total calculado pela API: ${new Intl.NumberFormat(
                "pt-BR",
                { style: "currency", currency: "BRL" },
              ).format(total)}.`
            : ""}
        </p>
      )}

      <div className={styles.rodape}>
        {pendente ? (
          <button
            type="button"
            className={styles.botaoPrincipal}
            disabled={enviando}
            onClick={() => void enviarOperacao(pendente)}
          >
            {enviando
              ? "Consultando operação..."
              : "Reenviar a mesma operação"}
          </button>
        ) : (
          <button
            type="button"
            className={styles.botaoPrincipal}
            disabled={enviando || itens.length === 0}
            onClick={lancarPedido}
          >
            {enviando ? "Lançando..." : "Lançar pedido na comanda"}
          </button>
        )}
      </div>

      <p className={styles.nota}>
        Os preços são calculados pelo servidor. O lançamento do pedido
        não realiza pagamento nem baixa de estoque. Os itens configurados para
        cozinha ou churrasqueira entram automaticamente na fila de produção
        assim que o servidor confirma o pedido.
      </p>
    </section>
  );
}
