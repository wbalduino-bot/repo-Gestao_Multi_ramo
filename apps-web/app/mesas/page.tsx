"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { ProtecaoSessao } from "../componentes/protecao-sessao";
import { MenuLateral } from "../componentes/menu-lateral";
import { CadastroMesa } from "./cadastro-mesa";
import { AbrirComanda } from "./abrir-comanda";
import { IncluirProdutos } from "./incluir-produtos";
import { ComprovanteEncerramento, PainelRecebimentos } from "./recebimento-comanda";
import { ResumoComanda } from "./resumo-comanda";
import styles from "./mesas.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

/** Campos efetivamente retornados pelo GET /mesas. */
type Mesa = {
  id: string;
  numero: number;
  nome: string | null;
  ativa: boolean;
  ocupada: boolean;
  comandaAbertaId: string | null;
};

type Situacao = "verificando" | "pronto" | "sem-modulo" | "indisponivel";

type EstadoPagina = {
  situacao: Situacao;
  mesas: Mesa[];
};

/**
 * Valida a estrutura recebida da API antes de mostrar
 * informações operacionais na interface.
 */
function mesaValida(valor: unknown): valor is Mesa {
  if (typeof valor !== "object" || valor === null) {
    return false;
  }

  const mesa = valor as Record<string, unknown>;

  return (
    typeof mesa.id === "string" &&
    mesa.id.length > 0 &&
    Number.isInteger(mesa.numero) &&
    typeof mesa.ativa === "boolean" &&
    typeof mesa.ocupada === "boolean" &&
    (mesa.nome === null || typeof mesa.nome === "string") &&
    (mesa.comandaAbertaId === null ||
      typeof mesa.comandaAbertaId === "string")
  );
}

/**
 * Retorna null quando o contrato da consulta de
 * habilitação não corresponde ao esperado.
 *
 * Uma resposta inválida nunca libera a funcionalidade.
 */
function consultarHabilitacao(valor: unknown): boolean | null {
  if (typeof valor !== "object" || valor === null) {
    return null;
  }

  const dados = valor as Record<string, unknown>;

  if (
    typeof dados.empresaId !== "string" ||
    !Array.isArray(dados.modulos)
  ) {
    return null;
  }

  const modulosValidos = dados.modulos.every((item) => (
    item !== null &&
    typeof item === "object" &&
    typeof item.modulo === "string" &&
    typeof item.habilitado === "boolean"
  ));

  if (!modulosValidos) {
    return null;
  }

  return dados.modulos.some(
    (item) =>
      item.modulo === "MESAS_COMANDAS" &&
      item.habilitado === true,
  );
}

/**
 * A proteção de sessão já confirmou o JWT antes
 * de montar o conteúdo operacional desta página.
 *
 * A habilitação do módulo é consultada separadamente.
 */
function ConteudoMesas() {
  const [estado, setEstado] = useState<EstadoPagina>({
    situacao: "verificando",
    mesas: [],
  });

  const [tentativa, setTentativa] = useState(0);
  const [comandaSelecionadaId, setComandaSelecionadaId] = useState<string | null>(null);
  const [versaoResumo, setVersaoResumo] = useState(0);
  // O comprovante pertence à página, não à comanda desmontada após o fechamento.
  const [vendaComprovanteId, setVendaComprovanteId] = useState<string | null>(null);
  const [sucessoCadastro, setSucessoCadastro] = useState(false);

  // Filtro apenas visual; o backend continua retornando
  // as mesas da empresa identificada pelo JWT.
  const [filtroMesas, setFiltroMesas] = useState<
    "TODAS" | "LIVRES" | "OCUPADAS"
  >("TODAS");

  // O dialog nativo concentra o atendimento da mesa.
  const dialogoAtendimentoRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;

    async function carregar() {
      const token = sessionStorage.getItem("gestao.accessToken");

      if (!token) {
        if (ativo) {
          setEstado({
            situacao: "indisponivel",
            mesas: [],
          });
        }
        return;
      }

      try {
        /*
         * Primeiro confirma a habilitação para a
         * empresa do JWT. Nunca informa empresaId.
         */
        const respostaModulos = await fetchAutenticado(
          `${API_URL}/minha-empresa/modulos`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (!respostaModulos.ok) {
          throw new Error("Falha na consulta dos módulos.");
        }

        const dadosModulos: unknown = await respostaModulos.json();
        if (!ativo) return;

        const habilitado = consultarHabilitacao(dadosModulos);

        if (habilitado === null) {
          throw new Error("Resposta de módulos inválida.");
        }

        if (!habilitado) {
          setEstado({
            situacao: "sem-modulo",
            mesas: [],
          });
          return;
        }

        /*
         * O backend verifica novamente a habilitação
         * pelo ModuloEmpresaGuard em GET /mesas.
         */
        const respostaMesas = await fetchAutenticado(
          `${API_URL}/mesas`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (!ativo) return;

        if (respostaMesas.status === 403) {
          setEstado({
            situacao: "sem-modulo",
            mesas: [],
          });
          return;
        }

        if (!respostaMesas.ok) {
          throw new Error("Falha na consulta das mesas.");
        }

        const dadosMesas: unknown = await respostaMesas.json();

        if (!ativo) return;

        if (
          !Array.isArray(dadosMesas) ||
          !dadosMesas.every(mesaValida)
        ) {
          throw new Error("Resposta de mesas inválida.");
        }

        setEstado({
          situacao: "pronto",
          mesas: dadosMesas,
        });
      } catch {
        /*
         * Falhas de rede, autenticação ou contratos
         * inválidos nunca apresentam dados antigos.
         */
        if (ativo && !controlador.signal.aborted) {
          setEstado({
            situacao: "indisponivel",
            mesas: [],
          });
        }
      }
    }

    void carregar();

    return () => {
      ativo = false;
      controlador.abort();
    };
  }, [tentativa]);

  /** Repete as consultas sem reaproveitar dados antigos. */
  function atualizar() {
    setEstado({
      situacao: "verificando",
      mesas: [],
    });
    setTentativa((valor) => valor + 1);
  }

  /** Cancelamento/liberação não geram cupom; apenas uma venda confirmada gera. */
  function concluirAtendimento(vendaId?: string) {
    const dialogo = dialogoAtendimentoRef.current;
    if (dialogo?.open) dialogo.close();
    setComandaSelecionadaId(null);
    if (vendaId) setVendaComprovanteId(vendaId);
    atualizar();
  }

  const mesasLivres = estado.mesas.filter(
    (mesa) => mesa.ativa && !mesa.ocupada,
  ).length;

  const mesasOcupadas = estado.mesas.filter(
    (mesa) => mesa.ativa && mesa.ocupada,
  ).length;

  const mesaSelecionada = estado.mesas.find(
    (mesa) =>
      mesa.ativa &&
      mesa.ocupada &&
      mesa.comandaAbertaId === comandaSelecionadaId,
  );

  const mesasVisiveis = estado.mesas.filter((mesa) => {
    if (filtroMesas === "LIVRES") {
      return mesa.ativa && !mesa.ocupada;
    }

    if (filtroMesas === "OCUPADAS") {
      return mesa.ativa && mesa.ocupada;
    }

    return true;
  });

  // O modal abre somente para a comanda efetivamente
  // selecionada dentro da lista da empresa autenticada.
  useEffect(() => {
    const dialogo = dialogoAtendimentoRef.current;
    if (!dialogo) return;

    if (mesaSelecionada?.comandaAbertaId) {
      if (!dialogo.open) dialogo.showModal();
    } else if (dialogo.open) {
      dialogo.close();
    }
  }, [mesaSelecionada]);

  return (
    <div className={styles.layout}>
      <MenuLateral />

      <main className={styles.principal}>
        <header className={styles.cabecalho}>
          <div>
            <p className={styles.sobretitulo}>ATENDIMENTO</p>
            <h1>Mesas e Comandas</h1>
            <p className={styles.descricao}>
              Selecione uma mesa para abrir seu atendimento.
            </p>
          </div>

          <button
            type="button"
            className={styles.botaoAtualizar}
            disabled={estado.situacao === "verificando"}
            onClick={atualizar}
          >
            Atualizar mesas
          </button>
        </header>

        {estado.situacao === "verificando" && (
          <section className={styles.aviso} role="status">
            Verificando o acesso e carregando as mesas...
          </section>
        )}

        {estado.situacao === "indisponivel" && (
          <section className={styles.aviso} role="alert">
            <h2>Não foi possível consultar as mesas</h2>
            <p>
              Verifique a conexão com a API e tente novamente.
              Nenhuma operação foi realizada.
            </p>
          </section>
        )}

        {estado.situacao === "sem-modulo" && (
          <section className={styles.aviso} role="status">
            <h2>Módulo não habilitado</h2>
            <p>
              Mesas e Comandas não está disponível para
              esta empresa. Consulte o administrador da plataforma.
            </p>
            <Link href="/dashboard">Voltar ao Dashboard</Link>
          </section>
        )}

        {estado.situacao === "pronto" && (
          <>
            <PainelRecebimentos key={`${tentativa}:${comandaSelecionadaId ?? "sem-atendimento"}`} onFinalizado={concluirAtendimento} />
            <CadastroMesa
              onCadastrada={() => {
                setSucessoCadastro(true);
                atualizar();
              }}
            />

            {sucessoCadastro && (
              <p role="status" className={styles.aviso}>
                Mesa cadastrada com sucesso.
              </p>
            )}

            <div className={styles.indicadores}>
              <div className={styles.indicador}>
                <span>Mesas cadastradas</span>
                <strong>{estado.mesas.length}</strong>
              </div>
              <div className={styles.indicador}>
                <span>Livres</span>
                <strong>{mesasLivres}</strong>
              </div>
              <div className={styles.indicador}>
                <span>Ocupadas</span>
                <strong>{mesasOcupadas}</strong>
              </div>
            </div>

            {/* A fila geral continua como visao complementar. */}
            <section
              className={styles.barraOperacional}
              aria-label="Filtros e ferramentas das mesas"
            >
              <div
                className={styles.filtrosMesas}
                role="group"
                aria-label="Filtrar mesas"
              >
                {(["TODAS", "LIVRES", "OCUPADAS"] as const).map(
                  (filtro) => (
                    <button
                      key={filtro}
                      type="button"
                      className={`${styles.botaoFiltro} ${
                        filtroMesas === filtro ? styles.filtroAtivo : ""
                      }`}
                      aria-pressed={filtroMesas === filtro}
                      onClick={() => setFiltroMesas(filtro)}
                    >
                      {filtro === "TODAS"
                        ? "Todas"
                        : filtro === "LIVRES"
                          ? "Livres"
                          : "Ocupadas"}
                    </button>
                  ),
                )}
              </div>

              <Link
                href="/mesas/producao"
                className={styles.linkFila}
                aria-label="Abrir fila geral de produção"
              >
                <span className={styles.linkFilaIcone} aria-hidden="true">
                  <svg
                    width="21"
                    height="21"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="5" y="4" width="14" height="17" rx="2" />
                    <path d="M9 9h6M9 13h6M9 17h4" />
                  </svg>
                </span>

                <span className={styles.linkFilaTexto}>
                  <strong>Fila geral de produção</strong>
                  <small>Acompanhar todos os pedidos</small>
                </span>

                <span className={styles.linkFilaSeta} aria-hidden="true">
                  →
                </span>
              </Link>
            </section>

            <section aria-label="Relação de mesas">
              <h2 className={styles.tituloSecao}>Mesas do estabelecimento</h2>

              {estado.mesas.length === 0 ? (
                <div className={styles.aviso}>
                  Nenhuma mesa cadastrada nesta empresa.
                </div>
              ) : mesasVisiveis.length === 0 ? (
                <div className={styles.aviso}>
                  Nenhuma mesa corresponde ao filtro selecionado.
                </div>
              ) : (
                <div className={styles.grade}>
                  {mesasVisiveis.map((mesa) => {
                    const situacao = !mesa.ativa
                      ? "Inativa"
                      : mesa.ocupada
                        ? "Ocupada"
                        : "Livre";

                    const classe = !mesa.ativa
                      ? styles.inativa
                      : mesa.ocupada
                        ? styles.ocupada
                        : styles.livre;

                    return (
                      <article className={styles.mesa} key={mesa.id}>
                        {mesa.ativa && mesa.ocupada &&
                        mesa.comandaAbertaId ? (
                          <button
                            type="button"
                            className={styles.cartaoInterativo}
                            aria-label={`Abrir atendimento da Mesa ${mesa.numero}`}
                            onClick={() =>
                              setComandaSelecionadaId(
                                mesa.comandaAbertaId,
                              )
                            }
                          >
                            <span className={styles.linhaMesa}>
                              <strong className={styles.numeroMesa}>
                                Mesa {mesa.numero}
                              </strong>
                              <span
                                className={`${styles.situacao} ${classe}`}
                              >
                                {situacao}
                              </span>
                            </span>

                            <span className={styles.nomeMesa}>
                              {mesa.nome || "Comanda aberta"}
                            </span>

                            <span className={styles.acaoMesa}>
                              Abrir atendimento
                            </span>
                          </button>
                        ) : (
                          <div className={styles.cartaoNaoInterativo}>
                            <div className={styles.linhaMesa}>
                              <strong className={styles.numeroMesa}>
                                Mesa {mesa.numero}
                              </strong>
                              <span
                                className={`${styles.situacao} ${classe}`}
                              >
                                {situacao}
                              </span>
                            </div>

                            <p className={styles.nomeMesa}>
                              {mesa.nome || "Sem identificação adicional"}
                            </p>

                            <AbrirComanda
                              mesaId={mesa.id}
                              numero={mesa.numero}
                              ativa={mesa.ativa}
                              ocupada={mesa.ocupada}
                              onComandaAberta={atualizar}
                            />
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <dialog
              ref={dialogoAtendimentoRef}
              className={styles.modalAtendimento}
              aria-labelledby="titulo-atendimento-mesa"
              onCancel={(evento) => {
                // Escape nao contorna o bloqueio de fechamento
                // enquanto houver lancamento pendente.
                evento.preventDefault();
              }}
              onClose={() => setComandaSelecionadaId(null)}
            >
              {mesaSelecionada?.comandaAbertaId && (
                <>
                  <header className={styles.cabecalhoAtendimento}>
                    <div>
                      <span className={styles.etiquetaAtendimento}>
                        COMANDA ABERTA
                      </span>
                      <h2 id="titulo-atendimento-mesa">
                        Mesa {mesaSelecionada.numero}
                      </h2>
                      <p>
                        Registre pedidos e acompanhe o consumo
                        desta mesa.
                      </p>
                    </div>
                  </header>

                  <div className={styles.colunasAtendimento}>
                    <div className={styles.colunaPedido}>
                      <IncluirProdutos
                        key={`incluir-${mesaSelecionada.comandaAbertaId}`}
                        comandaId={mesaSelecionada.comandaAbertaId}
                        numeroMesa={mesaSelecionada.numero}
                        onFechar={() =>
                          setComandaSelecionadaId(null)
                        }
                        onPedidoLancado={() =>
                          setVersaoResumo((atual) => atual + 1)
                        }
                      />
                    </div>

                    <div className={styles.colunaConsumo}>
                      <ResumoComanda
                        key={mesaSelecionada.comandaAbertaId}
                        comandaId={mesaSelecionada.comandaAbertaId}
                        atualizacao={versaoResumo}
                        onFinalizado={concluirAtendimento}
                      />
                    </div>
                  </div>
                </>
              )}
            </dialog>
          </>
        )}
        {/* Permanece montado mesmo enquanto a lista de mesas é recarregada. */}
        {vendaComprovanteId && (
          <ComprovanteEncerramento
            key={vendaComprovanteId}
            vendaId={vendaComprovanteId}
            onFechar={() => setVendaComprovanteId(null)}
          />
        )}
      </main>
    </div>
  );
}

/** A consulta operacional só é montada após a validação da sessão. */
export default function MesasPage() {
  return (
    <ProtecaoSessao>
      <ConteudoMesas />
    </ProtecaoSessao>
  );
}
