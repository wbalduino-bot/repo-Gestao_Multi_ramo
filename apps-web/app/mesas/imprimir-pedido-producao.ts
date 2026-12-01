"use client";

import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";

/**
 * Dados operacionais necessarios para a impressao.
 *
 * O pedido vem do GET /comandas/:id/resumo e
 * permanece vinculado a empresa autenticada.
 */
type ItemProducao = {
  id: string;
  produtoNome: string;
  quantidade: string;
  observacao: string | null;
  incluidoNoTotal: boolean;
};

type PedidoProducao = {
  id: string;
  status: string;
  criadoEm: string;
  itens: ItemProducao[];
};

type DadosImpressao = {
  numeroMesa: number;
  numeroPedido: number;
  pedido: PedidoProducao;
};

/**
 * Adiciona texto com seguranca ao documento de impressao.
 *
 * textContent impede que nomes e observacoes sejam
 * interpretados como codigo HTML.
 */
function adicionarTexto(
  pai: HTMLElement,
  tag: "div" | "p" | "h1" | "span" | "strong",
  texto: string,
  classe?: string,
): HTMLElement {
  const elemento = pai.ownerDocument.createElement(tag);
  elemento.textContent = texto;

  if (classe) elemento.className = classe;

  pai.appendChild(elemento);
  return elemento;
}

/** Formata a quantidade sem casas decimais desnecessarias. */
function formatarQuantidade(valor: string): string {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) return valor;

  return numero.toLocaleString("pt-BR", {
    maximumFractionDigits: 3,
  });
}

/**
 * Abre uma via individual do pedido para producao.
 *
 * Nao envia POST, nao altera o banco e nao registra
 * automaticamente que o papel foi impresso.
 *
 * Retorna false caso o navegador bloqueie a janela
 * ou ocorra uma falha ao preparar o documento.
 */
export function imprimirPedidoProducao({
  numeroMesa,
  numeroPedido,
  pedido,
}: DadosImpressao): boolean {
  if (pedido.status === "CANCELADO") return false;

  // Itens cancelados nao integram uma nova via de preparo.
  const itens = pedido.itens.filter(
    (item) => item.incluidoNoTotal,
  );

  if (itens.length === 0) return false;

  const janela = window.open(
    "about:blank",
    "_blank",
    "width=420,height=720",
  );

  if (!janela) return false;

  try {
    const documento = janela.document;

    documento.title =
      `Producao - Mesa ${numeroMesa} - Pedido ${numeroPedido}`;
    documento.documentElement.lang = "pt-BR";

    // A janela utiliza estilos proprios e nao imprime
    // o menu, a conta ou os dados financeiros da pagina.
    const estilos = documento.createElement("style");

    estilos.textContent = `
      @page {
        margin: 3mm;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        color: #000;
        background: #fff;
        font-family: Arial, sans-serif;
        font-size: 13px;
      }

      .acoes {
        display: flex;
        gap: 8px;
        padding: 14px;
        justify-content: center;
      }

      .acoes button {
        padding: 10px 15px;
        border: 1px solid #555;
        background: #fff;
        border-radius: 5px;
        cursor: pointer;
      }

      .ticket {
        width: 72mm;
        max-width: 100%;
        margin: 0 auto;
        padding: 5mm 2mm;
      }

      .centralizado {
        text-align: center;
      }

      .titulo {
        margin: 0;
        font-size: 18px;
        font-weight: bold;
      }

      .subtitulo {
        margin: 6px 0;
        font-size: 11px;
      }

      .mesa {
        margin: 10px 0;
        font-size: 23px;
        font-weight: bold;
        text-align: center;
      }

      .identificacao {
        font-size: 12px;
        overflow-wrap: anywhere;
      }

      .separador {
        border-top: 1px dashed #000;
        margin: 12px 0;
      }

      .item {
        margin: 12px 0;
        page-break-inside: avoid;
      }

      .produto {
        font-size: 15px;
        font-weight: bold;
        overflow-wrap: anywhere;
      }

      .observacao {
        margin: 5px 0 0;
        padding-left: 8px;
        border-left: 3px solid #000;
        font-size: 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }

      .rodape {
        margin-top: 15px;
        text-align: center;
        font-size: 10px;
      }

      @media print {
        .acoes {
          display: none !important;
        }

        .ticket {
          width: 100%;
          margin: 0;
          padding: 0;
        }
      }
    `;

    documento.head.appendChild(estilos);

    // Controles ficam visiveis na janela,
    // mas nao aparecem no papel.
    const acoes = documento.createElement("div");
    acoes.className = "acoes";

    const botaoImprimir = documento.createElement("button");
    botaoImprimir.type = "button";
    botaoImprimir.textContent = "Imprimir";
    botaoImprimir.addEventListener("click", () => {
      janela.focus();
      janela.print();
    });

    const botaoFechar = documento.createElement("button");
    botaoFechar.type = "button";
    botaoFechar.textContent = "Fechar";
    botaoFechar.addEventListener("click", () => janela.close());

    acoes.append(botaoImprimir, botaoFechar);
    documento.body.appendChild(acoes);

    const ticket = documento.createElement("main");
    ticket.className = "ticket";

    adicionarTexto(
      ticket,
      "h1",
      "PEDIDO DE PRODUÇÃO",
      "titulo centralizado",
    );

    adicionarTexto(
      ticket,
      "p",
      "DOCUMENTO INTERNO - NÃO FISCAL",
      "subtitulo centralizado",
    );

    adicionarTexto(
      ticket,
      "div",
      `MESA ${String(numeroMesa).padStart(2, "0")}`,
      "mesa",
    );

    adicionarTexto(
      ticket,
      "p",
      `Pedido ${numeroPedido}`,
      "identificacao",
    );

    // O UUID permite identificar o pedido mesmo
    // quando existem diferentes comandas da mesma mesa.
    adicionarTexto(
      ticket,
      "p",
      `Referência: ${pedido.id}`,
      "identificacao",
    );

    const data = new Date(pedido.criadoEm);

    adicionarTexto(
      ticket,
      "p",
      `Lançado em: ${
        Number.isNaN(data.getTime())
          ? "Data indisponível"
          : data.toLocaleString("pt-BR")
      }`,
      "identificacao",
    );

    adicionarTexto(ticket, "div", "", "separador");

    for (const item of itens) {
      const linha = documento.createElement("section");
      linha.className = "item";

      adicionarTexto(
        linha,
        "div",
        `${formatarQuantidade(item.quantidade)} x ${nomeProdutoEmCaixaAlta(item.produtoNome)}`,
        "produto",
      );

      if (item.observacao) {
        adicionarTexto(
          linha,
          "p",
          `OBS.: ${item.observacao}`,
          "observacao",
        );
      }

      ticket.appendChild(linha);
    }

    adicionarTexto(ticket, "div", "", "separador");

    adicionarTexto(
      ticket,
      "p",
      `Total de linhas: ${itens.length}`,
      "identificacao",
    );

    adicionarTexto(
      ticket,
      "p",
      "Preparar conforme as observações do pedido.",
      "rodape",
    );

    adicionarTexto(
      ticket,
      "p",
      "Uso interno - sem valores e sem efeito fiscal.",
      "rodape",
    );

    documento.body.appendChild(ticket);

    // Abre a caixa de impressao depois que o documento
    // foi montado. O botao manual continua disponivel.
    janela.setTimeout(() => {
      if (!janela.closed) {
        janela.focus();
        janela.print();
      }
    }, 250);

    return true;
  } catch {
    janela.close();
    return false;
  }
}
