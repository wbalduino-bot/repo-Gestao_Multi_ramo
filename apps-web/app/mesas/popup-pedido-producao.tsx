"use client";

import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";
import { useEffect, useRef, useState } from "react";

import {
  imprimirCupomIsolado,
  type LarguraCupom,
} from "../vendas/impressao-cupom";

import styles from "../vendas/vendas.module.css";

/**
 * Item operacional que sera enviado para producao.
 *
 * Os precos e custos nao fazem parte deste contrato.
 */
type ItemProducao = {
  id: string;
  produtoNome: string;
  quantidade: string;
  observacao: string | null;
  incluidoNoTotal: boolean;
};

/**
 * Representa somente um pedido da comanda.
 */
type PedidoProducao = {
  id: string;
  status: string;
  criadoEm: string;
  itens: ItemProducao[];
};

/**
 * Informacoes recebidas do resumo autenticado da comanda.
 */
type Props = {
  numeroMesa: number;
  numeroPedido: number;
  nomeEmpresa: string;
  operadorAbertura: string;
  pedido: PedidoProducao;
  onFechar: () => void;
};

/**
 * Formata quantidades sem acrescentar casas decimais
 * desnecessarias.
 *
 * Suporta tambem produtos fracionarios.
 */
function quantidadeFormatada(valor: string): string {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) {
    return valor;
  }

  return numero.toLocaleString("pt-BR", {
    maximumFractionDigits: 3,
  });
}

/**
 * Apresenta o pedido no mesmo pop-up de cupom utilizado
 * pelo modulo Vendas.
 *
 * A impressao e manual e utiliza o mesmo mecanismo de
 * impressao isolada do PDV.
 *
 * Nenhum dado e gravado ou atualizado nesta operacao.
 */
export function PopupPedidoProducao({
  numeroMesa,
  numeroPedido,
  nomeEmpresa,
  operadorAbertura,
  pedido,
  onFechar,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [largura, setLargura] =
    useState<LarguraCupom>(80);

  const [erro, setErro] =
    useState<string | null>(null);

  /**
   * Abre a pre-visualizacao como uma janela modal
   * dentro da tela de Mesas e Comandas.
   */
  useEffect(() => {
    const dialog = dialogRef.current;

    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  /**
   * Itens cancelados continuam no historico financeiro,
   * mas nao entram em novas vias de producao.
   */
  const itens = pedido.itens.filter(
    (item) => item.incluidoNoTotal,
  );

  /**
   * Imprime exclusivamente o cupom do pedido selecionado,
   * usando a mesma funcao que o PDV ja utiliza.
   */
  function imprimir() {
    if (
      pedido.status === "CANCELADO" ||
      itens.length === 0
    ) {
      setErro("Este pedido nao possui itens para producao.");
      return;
    }

    const cupom =
      dialogRef.current?.querySelector<HTMLElement>(
        "#cupom-impressao",
      );

    /**
     * Impede imprimir dados de outro pedido caso
     * a selecao tenha mudado.
     */
    if (
      !cupom ||
      cupom.dataset.pedidoId !== pedido.id
    ) {
      setErro(
        "Cupom do pedido selecionado indisponível.",
      );
      return;
    }

    try {
      setErro(null);

      imprimirCupomIsolado(cupom, largura, {
        cabecalho: styles.cupomCabecalho,
        marca: styles.cupomMarca,
        meta: styles.cupomMeta,
        linha: styles.cupomLinha,
        identificador: styles.cupomIdentificador,
        itens: styles.cupomItens,
        item: styles.cupomItem,
        pagamento: styles.cupomPagamento,
        total: styles.cupomTotal,
        rodape: styles.cupomRodape,
      });
    } catch {
      setErro(
        "Não foi possível preparar a impressão do pedido.",
      );
    }
  }

  /**
   * Preserva a data e o horario originais do pedido.
   */
  const data = new Date(pedido.criadoEm);

  const dataFormatada = Number.isNaN(data.getTime())
    ? "Data indisponível"
    : data.toLocaleString("pt-BR", {
        dateStyle: "short",
        timeStyle: "short",
      });

  return (
    <dialog
      ref={dialogRef}
      className={styles.popupCupom}
      aria-labelledby="titulo-popup-producao"
      onClose={onFechar}
    >
      {/* Cabecalho igual ao pop-up de Vendas. */}
      <div className={styles.popupCabecalho}>
        <div>
          <h3 id="titulo-popup-producao">
            Pré-visualização do pedido
          </h3>

          <p>
            Confira o pedido antes de enviar para produção.
          </p>
        </div>

        <button
          type="button"
          className={styles.botaoDetalhes}
          onClick={() => dialogRef.current?.close()}
          aria-label="Fechar pré-visualização do pedido"
        >
          Fechar
        </button>
      </div>

      {/* Mesmas opcoes de papel termico do PDV. */}
      <div className={styles.popupControles}>
        <label htmlFor="papel-popup-producao">
          Papel térmico
        </label>

        <select
          id="papel-popup-producao"
          value={largura}
          onChange={(evento) => {
            setLargura(
              evento.target.value === "58" ? 58 : 80,
            );
          }}
        >
          <option value={80}>80 mm</option>
          <option value={58}>58 mm</option>
        </select>

        <button
          type="button"
          className={styles.botaoDetalhes}
          onClick={imprimir}
          disabled={
            pedido.status === "CANCELADO" ||
            itens.length === 0
          }
        >
          Imprimir pedido
        </button>
      </div>

      {erro && (
        <div className={styles.erro} role="alert">
          {erro}
        </div>
      )}

      {/* Area de visualizacao com a mesma largura do PDV. */}
      <div className={styles.popupVisualizacao}>
        <div
          className={
            largura === 58
              ? styles.previa58mm
              : styles.previa80mm
          }
        >
          {/*
            Apenas este elemento sera enviado para
            o iframe isolado de impressao.

            Todo o restante da pagina fica de fora.
          */}
          <div
            id="cupom-impressao"
            data-pedido-id={pedido.id}
            className={styles.cupomVenda}
          >
            {/* Identidade visual padrao do sistema. */}
            <header className={styles.cupomCabecalho}>
              <span className={styles.cupomMarca}>
                GC
              </span>

              <h4>{nomeEmpresa}</h4>

              <strong>PEDIDO DE PRODUÇÃO</strong>

              <small>DOCUMENTO NÃO FISCAL</small>
            </header>

            {/* Identificacao da mesa e do operador. */}
            <div className={styles.cupomMeta}>
              <div className={styles.cupomLinha}>
                <span>Mesa</span>
                <strong>{numeroMesa}</strong>
              </div>

              <div className={styles.cupomLinha}>
                <span>Pedido</span>
                <strong>#{numeroPedido}</strong>
              </div>

              <div className={styles.cupomLinha}>
                <span>Data e hora</span>
                <strong>{dataFormatada}</strong>
              </div>

              <div className={styles.cupomLinha}>
                <span>Aberta por</span>
                <strong>{operadorAbertura}</strong>
              </div>

              <small className={styles.cupomIdentificador}>
                ID: {pedido.id}
              </small>
            </div>

            {/* Itens exclusivos deste pedido. */}
            <section className={styles.cupomItens}>
              <h5>ITENS PARA PREPARAÇÃO</h5>

              {itens.map((item) => (
                <div
                  key={item.id}
                  className={styles.cupomItem}
                >
                  <strong>{nomeProdutoEmCaixaAlta(item.produtoNome)}</strong>

                  <div className={styles.cupomLinha}>
                    <span>
                      {quantidadeFormatada(
                        item.quantidade,
                      )} ×
                    </span>

                    <strong>PREPARAR</strong>
                  </div>

                  {item.observacao && (
                    <small>
                      OBS.: {item.observacao}
                    </small>
                  )}
                </div>
              ))}
            </section>

            {/* Rodape especifico de producao. */}
            <footer className={styles.cupomRodape}>
              <strong>
                PEDIDO PARA PRODUÇÃO
              </strong>

              <small>
                Documento interno sem valores financeiros.
              </small>

              <small>
                Não substitui documento fiscal.
              </small>
            </footer>
          </div>
        </div>
      </div>

      <p className={styles.popupNota}>
        Para salvar em PDF, selecione essa opção
        na janela de impressão.
      </p>
    </dialog>
  );
}
