"use client";
import { useEffect, useRef, useState } from "react";
import styles from "./vendas.module.css";
import { imprimirCupomIsolado, type LarguraCupom } from "./impressao-cupom";
import { nomeProdutoEmCaixaAlta } from "../componentes/nome-produto";

/** Contrato visual minimo: nenhum custo, credencial ou dado interno e necessario. */
export type DadosCupom = {
  id: string; criadoEm: string; formaPagamento: string;
  total: number | string; totalLiquido: number; valorEstornado: number;
  valorRecebido?: number | string | null; troco?: number | string | null;
  subtotalOriginal?: number | string; percentualDesconto?: number | string;
  valorDesconto?: number | string;
  usuario: { nome: string };
  itens: { id: string; produto: { nome: string }; quantidade: number | string; precoUnitario: number | string; subtotal: number | string }[];
  estornos: { id: string; criadoEm: string; valorEstornado: number }[];
};
export type PropsCupom = { detalheVenda: DadosCupom; nomeEmpresa: string; cnpj?: string; numeroMesa?: number; comandaId?: string };

const formasPagamento: Array<{
  valor: string;
  rotulo: string;
}> = [
  { valor: "DINHEIRO", rotulo: "Dinheiro" },
  { valor: "PIX", rotulo: "PIX" },
  { valor: "CARTAO_DEBITO", rotulo: "Cartão de débito" },
  { valor: "CARTAO_CREDITO", rotulo: "Cartão de crédito" },
  { valor: "OUTRO", rotulo: "Outro" },
];

const formatadorMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

const formatadorQuantidade = new Intl.NumberFormat("pt-BR", {
  maximumFractionDigits: 3,
});

function numeroSeguro(valor: number | string | null | undefined): number {
  if (valor === null || valor === undefined) {
    return 0;
  }

  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : 0;
}

/** Conteúdo único da prévia e da impressão; nunca inclui custos ou controles. */
export function CupomVenda({
  detalheVenda,
  nomeEmpresa,
  cnpj,
  numeroMesa,
  comandaId,
}: {
  detalheVenda: DadosCupom;
  nomeEmpresa: string;
  cnpj?: string;
  numeroMesa?: number;
  comandaId?: string;
}) {
  return (
    <div id="cupom-impressao" data-venda-id={detalheVenda.id} className={styles.cupomVenda}>
      <header className={styles.cupomCabecalho}>
        <span className={styles.cupomMarca}>GC</span>
        <h4>{nomeEmpresa}</h4>
        {cnpj && <small>CNPJ: {cnpj}</small>}
        <strong>COMPROVANTE DE VENDA</strong>
        <small>DOCUMENTO NÃO FISCAL</small>
      </header>

      <div className={styles.cupomMeta}>
        <div className={styles.cupomLinha}>
          <span>Venda</span>
          <strong>#{detalheVenda.id.slice(0, 8)}</strong>
        </div>
        <div className={styles.cupomLinha}>
          <span>Data e hora</span>
          <strong>
            {new Date(detalheVenda.criadoEm).toLocaleString(
              "pt-BR",
              {
                dateStyle: "short",
                timeStyle: "short",
              },
            )}
          </strong>
        </div>
        <div className={styles.cupomLinha}>
          <span>Responsável</span>
          <strong>{detalheVenda.usuario.nome}</strong>
        </div>
        {numeroMesa !== undefined && <div className={styles.cupomLinha}><span>Mesa</span><strong>{numeroMesa}</strong></div>}
        {comandaId && <small className={styles.cupomIdentificador}>Comanda: {comandaId}</small>}
        <small className={styles.cupomIdentificador}>
          ID: {detalheVenda.id}
        </small>
      </div>

      <section className={styles.cupomItens}>
        <h5>ITENS DA VENDA</h5>

        {detalheVenda.itens.map((item) => (
          <div key={item.id} className={styles.cupomItem}>
            <strong>{nomeProdutoEmCaixaAlta(item.produto.nome)}</strong>
            <div className={styles.cupomLinha}>
              <span>
                {formatadorQuantidade.format(
                  numeroSeguro(item.quantidade),
                )}{" "}
                ×{" "}
                {formatadorMoeda.format(
                  numeroSeguro(item.precoUnitario),
                )}
              </span>
              <strong>
                {formatadorMoeda.format(
                  numeroSeguro(item.subtotal),
                )}
              </strong>
            </div>
          </div>
        ))}
      </section>

      <section className={styles.cupomPagamento}>
        <div className={styles.cupomLinha}>
          <span>Forma de pagamento</span>
          <strong>
            {formasPagamento.find(
              (forma) =>
                forma.valor === detalheVenda.formaPagamento,
            )?.rotulo ?? detalheVenda.formaPagamento}
          </strong>
        </div>

        {detalheVenda.valorRecebido != null && (
          <div className={styles.cupomLinha}>
            <span>Valor recebido</span>
            <strong>
              {formatadorMoeda.format(
                numeroSeguro(detalheVenda.valorRecebido),
              )}
            </strong>
          </div>
        )}

        {detalheVenda.troco != null && (
          <div className={styles.cupomLinha}>
            <span>Troco devolvido</span>
            <strong>
              {formatadorMoeda.format(
                numeroSeguro(detalheVenda.troco),
              )}
            </strong>
          </div>
        )}
      </section>

      {numeroSeguro(detalheVenda.percentualDesconto) > 0 && (
        <div className={styles.cupomPagamento}>
          <div className={styles.cupomLinha}>
            <span>Subtotal original</span>
            <strong>{formatadorMoeda.format(numeroSeguro(detalheVenda.subtotalOriginal))}</strong>
          </div>
          <div className={styles.cupomLinha}>
            <span>Desconto ({numeroSeguro(detalheVenda.percentualDesconto)}%)</span>
            <strong>− {formatadorMoeda.format(numeroSeguro(detalheVenda.valorDesconto))}</strong>
          </div>
        </div>
      )}
      <div className={styles.cupomTotal}>
        <span>{detalheVenda.valorEstornado > 0 ? "TOTAL ORIGINAL DA VENDA" : "TOTAL DA VENDA"}</span>
        <strong>{formatadorMoeda.format(numeroSeguro(detalheVenda.total))}</strong>
      </div>
      {detalheVenda.valorEstornado > 0 && (
        <div className={styles.cupomPagamento}>
          {detalheVenda.estornos.map((estorno) => (
            <div key={estorno.id} className={styles.cupomLinha}>
              <span>Estorno {new Date(estorno.criadoEm).toLocaleDateString("pt-BR")}</span>
              <strong>− {formatadorMoeda.format(estorno.valorEstornado)}</strong>
            </div>
          ))}
          <div className={styles.cupomLinha}>
            <strong>TOTAL LÍQUIDO</strong>
            <strong>{formatadorMoeda.format(detalheVenda.totalLiquido)}</strong>
          </div>
          <small>Valor líquido comercial. Reembolso financeiro ainda não registrado.</small>
        </div>
      )}

      <footer className={styles.cupomRodape}>
        <strong>Obrigado pela preferência!</strong>
        <small>Este comprovante não possui valor fiscal.</small>
      </footer>
    </div>
  );
}

/** Reutiliza o CSS termico original, tanto no PDV quanto nas comandas. */
export function imprimirCupomSelecionado(cupom: HTMLElement, largura: LarguraCupom) {
  imprimirCupomIsolado(cupom, largura, {
    cabecalho: styles.cupomCabecalho, marca: styles.cupomMarca,
    meta: styles.cupomMeta, linha: styles.cupomLinha,
    identificador: styles.cupomIdentificador, itens: styles.cupomItens,
    item: styles.cupomItem, pagamento: styles.cupomPagamento,
    total: styles.cupomTotal, rodape: styles.cupomRodape,
  });
}

/** O mesmo dialogo e o mesmo cupom sao usados para ambas as origens de venda. */
export function PreviaCupom({ dados, carregando = false, erro = "", largura, onLargura, onFechar }: {
  dados: PropsCupom | null; carregando?: boolean; erro?: string;
  largura: LarguraCupom; onLargura: (largura: LarguraCupom) => void; onFechar: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [erroImpressao, setErroImpressao] = useState("");
  useEffect(() => {
    const dialogo = ref.current;
    if (dialogo && !dialogo.open) dialogo.showModal();
  }, []);
  function imprimir() {
    const cupom = ref.current?.querySelector<HTMLElement>("#cupom-impressao");
    if (!cupom || !dados || cupom.dataset.vendaId !== dados.detalheVenda.id) {
      setErroImpressao("Comprovante não disponível para esta venda."); return;
    }
    try { setErroImpressao(""); imprimirCupomSelecionado(cupom, largura); }
    catch { setErroImpressao("Falha ao preparar impressão."); }
  }
  return <dialog ref={ref} className={styles.popupCupom} aria-labelledby="titulo-popup-cupom" onClose={onFechar}>
    <div className={styles.popupCabecalho}><div><h3 id="titulo-popup-cupom">Pré-visualização do comprovante</h3><p>Confira a venda antes de imprimir. Documento não fiscal.</p></div>
      <button type="button" className={styles.botaoDetalhes} onClick={() => ref.current?.close()} aria-label="Fechar pré-visualização do comprovante">Fechar</button></div>
    {carregando ? <p role="status">Carregando comprovante...</p> : erro ? <div className={styles.erro} role="alert">{erro}</div> : dados ? <>
      <div className={styles.popupControles}><label htmlFor="papel-popup-cupom">Papel térmico</label>
        <select id="papel-popup-cupom" value={largura} onChange={e => onLargura(e.target.value === "58" ? 58 : 80)}><option value={80}>80 mm</option><option value={58}>58 mm</option></select>
        <button type="button" className={styles.botaoDetalhes} onClick={imprimir}>Imprimir comprovante</button></div>
      {erroImpressao && <p role="alert" className={styles.erro}>{erroImpressao}</p>}
      <div className={styles.popupVisualizacao}><div className={largura === 58 ? styles.previa58mm : styles.previa80mm}><CupomVenda {...dados} /></div></div>
      <p className={styles.popupNota}>Para salvar em PDF, selecione essa opção na janela de impressão. O comprovante não substitui a nota fiscal.</p>
    </> : <div className={styles.erro} role="alert">Não foi possível carregar o comprovante desta venda.</div>}
  </dialog>;
}
