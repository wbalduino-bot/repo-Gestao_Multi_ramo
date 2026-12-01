"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";
import { useEffect, useState } from "react";

import {
  preContaValida,
  type PreConta,
  type ImpedimentoPreConta,
} from "./contrato-pre-conta";

import { PrepararRecebimento } from "./recebimento-comanda";
import styles from "./resumo-comanda.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

const ROTULOS_IMPEDIMENTOS:
  Record<ImpedimentoPreConta, string> = {
    SEM_CONSUMO:
      "Nenhum consumo disponível para recebimento.",
    CONSUMO_GRATUITO:
      "Consumo gratuito exige tratamento comercial específico.",
    ITENS_NAO_ENTREGUES:
      "Existem itens que ainda precisam ser entregues.",
    ESTOQUE_INSUFICIENTE:
      "Existem produtos com disponibilidade de estoque insuficiente.",
  };

type ResultadoConsulta =
  | {
      situacao: "pronto";
      chave: string;
      dados: PreConta;
    }
  | {
      situacao: "erro";
      chave: string;
      mensagem: string;
    };

/**
 * Formata o valor oficial retornado pela API.
 * Nao utiliza o resultado para recalcular a conta.
 */
function moeda(valor: string): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(Number(valor));
}

/**
 * Consulta a conferencia comercial da comanda.
 *
 * Nenhum pagamento, reserva de estoque ou
 * encerramento e executado por este componente.
 */
export function PreContaComanda({
  comandaId,
  onFinalizado,
}: {
  comandaId: string;
  onFinalizado: (vendaId?: string) => void;
}) {
  const [revisao, setRevisao] = useState(0);

  const [consulta, setConsulta] =
    useState<ResultadoConsulta | null>(null);

  const chave = `${comandaId}:${revisao}`;

  /*
   * Impede que uma resposta antiga permaneça
   * disponivel durante uma nova conferencia.
   */
  const atual =
    consulta?.chave === chave
      ? consulta
      : null;

  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;

    async function carregar() {
      try {
        const token = sessionStorage.getItem(
          "gestao.accessToken",
        );

        if (!token) {
          throw new Error(
            "Sessão não encontrada. Entre novamente.",
          );
        }

        /*
         * A empresa e o operador sao identificados
         * exclusivamente pela sessao autenticada.
         */
        const resposta = await fetchAutenticado(
          `${API_URL}/comandas/${
            encodeURIComponent(comandaId)
          }/pre-conta`,
          {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
            signal: controlador.signal,
          },
        );

        if (resposta.status === 401 || resposta.status === 403) {
          throw new Error(
            "Sessão inválida ou acesso não autorizado.",
          );
        }

        if (resposta.status === 404 || resposta.status === 409) {
          throw new Error(
            "Comanda indisponível para conferência. Atualize as mesas e o consumo.",
          );
        }

        if (!resposta.ok) {
          throw new Error(
            "Não foi possível consultar a pré-conta.",
          );
        }

        const dados: unknown = await resposta.json();

        if (!preContaValida(dados, comandaId)) {
          throw new Error(
            "Resposta comercial inesperada. Recebimento bloqueado.",
          );
        }

        if (ativo) {
          setConsulta({
            situacao: "pronto",
            chave,
            dados,
          });
        }
      } catch (erro) {
        if (ativo && !controlador.signal.aborted) {
          setConsulta({
            situacao: "erro",
            chave,
            mensagem:
              erro instanceof Error
                ? erro.message
                : "Não foi possível consultar a pré-conta.",
          });
        }
      }
    }

    void carregar();

    /*
     * Uma mudanca de comanda ou revisao invalida
     * a leitura anterior e cancela sua requisicao.
     */
    return () => {
      ativo = false;
      controlador.abort();
    };
  }, [comandaId, chave]);

  const dados =
    atual?.situacao === "pronto"
      ? atual.dados
      : null;

  return (
    <section
      className={styles.preConta}
      aria-label="Conferência da pré-conta"
      aria-busy={atual === null}
    >
      <div className={styles.cabecalhoPreConta}>
        <div>
          <h3>Pré-conta comercial</h3>
          <p>Conferência para recebimento da comanda.</p>
        </div>

        <button
          type="button"
          className={styles.atualizar}
          disabled={atual === null}
          onClick={() => {
            setRevisao(anterior => anterior + 1);
          }}
        >
          Conferir novamente
        </button>
      </div>

      {!atual && (
        <p role="status">
          Conferindo consumo, entregas e estoque...
        </p>
      )}

      {atual?.situacao === "erro" && (
        <p className={styles.erro} role="alert">
          {atual.mensagem}
        </p>
      )}

      {dados && (
        <>
          <div className={styles.totalPreConta}>
            <span>Total do consumo</span>
            <strong>{moeda(dados.total)}</strong>
          </div>

          <div className={styles.indicadoresPreConta}>
            <div>
              <span>Itens cobrados</span>
              <strong>{dados.quantidadeItensCobraveis}</strong>
            </div>

            <div>
              <span>Itens não entregues</span>
              <strong>{dados.quantidadeItensNaoEntregues}</strong>
            </div>

            <div>
              <span>Itens cancelados</span>
              <strong>{dados.quantidadeItensCancelados}</strong>
            </div>
          </div>

          <p
            role="status"
            className={
              dados.aptaParaReceber
                ? styles.preContaApta
                : styles.preContaImpedida
            }
          >
            {dados.aptaParaReceber
              ? "Comanda apta para recebimento."
              : "Comanda possui impedimentos para recebimento."}
          </p>

          {dados.impedimentos.length > 0 && (
            <ul className={styles.listaImpedimentos}>
              {dados.impedimentos.map(impedimento => (
                <li key={impedimento}>
                  {ROTULOS_IMPEDIMENTOS[impedimento]}
                </li>
              ))}
            </ul>
          )}

          {dados.produtosComPendenciaEstoque.length > 0 && (
            <div className={styles.pendenciasPreConta}>
              <strong>Produtos com pendência de estoque</strong>

              <ul className={styles.listaImpedimentos}>
                {dados.produtosComPendenciaEstoque.map(produto => (
                  <li key={produto.produtoId}>
                    {nomeProdutoEmCaixaAlta(produto.produtoNome)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <PrepararRecebimento key={dados.versaoConta} conta={dados} onFinalizado={onFinalizado} />

          {/*
           * A versao comercial permanece no estado.
           * Utilizada na reserva comercial antes do recebimento,
           * sem recalculo no navegador.
           */}
          <p className={styles.aviso}>
            Esta conferência não reserva estoque nem
            confirma pagamentos.
          </p>
        </>
      )}
    </section>
  );
}
