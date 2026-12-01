"use client";
import { useEffect, useRef, useState } from 'react';
import type { PreConta } from './contrato-pre-conta';
import { calcularTrocoCentavos, prepararIntencaoFechamento, type FormaPagamentoComanda } from './contrato-fechamento-comanda';
import { fecharRecebimento, listarRecebimentos, reservarRecebimento, requisitarRecebimento, type Reserva, type ListaRecebimentos } from './recebimento-api';
import { PreviaCupom, type PropsCupom } from "../vendas/cupom-venda";
import { adaptarComprovanteComanda } from "./contrato-comprovante";
import styles from './resumo-comanda.module.css';
const moeda = (v: string | number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v));
const FORMAS: Record<FormaPagamentoComanda,string> = { DINHEIRO:'Dinheiro', PIX:'PIX', CARTAO_DEBITO:'Cartão de débito', CARTAO_CREDITO:'Cartão de crédito' };

/** Somente a aquisição nova, confirmada pelo servidor, orienta a receber. */
export function PrepararRecebimento({ conta, onFinalizado }: { conta: PreConta; onFinalizado: (vendaId?: string) => void }) {
  const [forma, setForma] = useState<FormaPagamentoComanda>('PIX');
  const [valor, setValor] = useState('');
  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [nova, setNova] = useState(false);
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [tentado, setTentado] = useState(false);
  const trava = useRef(false);
  const troco = forma === 'DINHEIRO' ? calcularTrocoCentavos(conta.total, valor) : null;
  async function preparar() {
    if (trava.current || tentado || !conta.aptaParaReceber) return;
    trava.current = true; setOcupado(true); setTentado(true); setErro('');
    try {
      const intencao = prepararIntencaoFechamento(conta, crypto.randomUUID(), forma, forma === 'DINHEIRO' ? valor : undefined);
      const resultado = await reservarRecebimento(intencao);
      setReserva(resultado.operacao); setNova(resultado.nova && resultado.operacao.estado === 'RESERVADO');
    } catch { setErro('Reserva não confirmada. Não receba pagamento; feche o atendimento e consulte a lista de recebimentos.'); }
    finally { trava.current = false; setOcupado(false); }
  }
  if (reserva) return <ConfirmarReserva reserva={reserva} nova={nova} onFinalizado={onFinalizado} />;
  if (!conta.aptaParaReceber) return null;
  return <section className={styles.preConta} aria-label="Preparar pagamento">
    <h3>Recebimento manual</h3>
    <p>Reserve a operação antes de receber o pagamento. Não há cobrança automática.</p>
    <label>Forma de pagamento <select disabled={ocupado || tentado} value={forma} onChange={e => setForma(e.target.value as FormaPagamentoComanda)}>{Object.entries(FORMAS).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    {forma === 'DINHEIRO' && <div><label>Valor previsto em dinheiro <input inputMode="decimal" value={valor} disabled={tentado} onChange={e => setValor(e.target.value)} /></label><p>Troco previsto: {troco === null ? 'Informe valor suficiente' : moeda(troco/100)}</p></div>}
    <button type="button" className={styles.atualizar} disabled={ocupado || tentado || (forma === 'DINHEIRO' && troco === null)} onClick={() => void preparar()}>{ocupado ? 'Reservando...' : 'Reservar recebimento'}</button>
    {erro && <p role="alert" className={styles.erro}>{erro}</p>}
  </section>;
}

/** Recuperações jamais orientam a cobrar novamente. O operador deve conferir
 * o pagamento externo; o servidor controla a identidade e a chave original. */
function ConfirmarReserva({ reserva, nova = false, onFinalizado }: { reserva: Reserva; nova?: boolean; onFinalizado: (vendaId?: string) => void }) {
  const [confirmado, setConfirmado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  const [tentativa, setTentativa] = useState(false);
  const trava = useRef(false);
  async function fechar() {
    if (!confirmado || trava.current || reserva.estado !== 'RESERVADO') return;
    trava.current = true; setOcupado(true); setErro(''); setTentativa(true);
    try {
      // Somente a resposta comercial validada libera a mesa e abre o cupom.
      const venda = await fecharRecebimento(reserva);
      onFinalizado(venda.vendaId);
    }
    catch { setErro('Resultado não confirmado. Não cobre novamente. Confira o recebimento e repita somente o registro da operação original.'); }
    finally { trava.current = false; setOcupado(false); setConfirmado(false); }
  }
  if (reserva.estado !== 'RESERVADO') return <p>Operação já finalizada. Consulte os recebimentos.</p>;
  return <section className={styles.preConta}>
    <strong>{FORMAS[reserva.formaPagamento]} — {moeda(reserva.total)}</strong>
    {reserva.valorRecebido !== null && <p>Dinheiro previsto: {moeda(reserva.valorRecebido)} · Troco: {moeda((calcularTrocoCentavos(reserva.total,reserva.valorRecebido) ?? 0)/100)}</p>}
    <p role="status">{nova && !tentativa ? 'Reserva concedida. Receba uma única vez, somente se o cliente ainda não pagou. Não receba se a reserva tiver sido liberada pela gerência.' : 'Operação existente. Confira o pagamento externo e NÃO cobre novamente.'}</p>
    <label><input type="checkbox" checked={confirmado} disabled={ocupado} onChange={e => setConfirmado(e.target.checked)} /> Confirmo que o cliente já pagou o valor integral indicado.</label>
    <p><button type="button" className={styles.atualizar} disabled={!confirmado || ocupado} onClick={() => void fechar()}>{ocupado ? 'Registrando...' : 'Registrar pagamento e encerrar'}</button></p>
    {erro && <p role="alert" className={styles.erro}>{erro}</p>}
  </section>;
}

/** O cupom fica fora do atendimento para sobreviver ao fechamento da mesa.
 * Consulta a venda confirmada, sem repetir pagamento ou alterar estoque. */
export function ComprovanteEncerramento({ vendaId, onFechar }: { vendaId: string; onFechar: () => void }) {
  const [cupom, setCupom] = useState<PropsCupom | null>(null);
  const [largura, setLargura] = useState<58 | 80>(80);
  const [erro, setErro] = useState('');
  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;
    void requisitarRecebimento(`/comandas/recebimentos/comprovante/${encodeURIComponent(vendaId)}`, undefined, controlador.signal)
      .then(dados => { if (ativo) setCupom(adaptarComprovanteComanda(dados, vendaId)); })
      .catch(() => { if (ativo) setErro('Venda encerrada. Não cobre novamente. Consulte o comprovante no Histórico de vendas.'); });
    return () => { ativo = false; controlador.abort(); };
  }, [vendaId]);
  return <PreviaCupom dados={cupom} carregando={!cupom && !erro} erro={erro} largura={largura} onLargura={setLargura} onFechar={onFechar} />;
}

/** Painel independente do modal: recupera somente reservas ainda pendentes.
 * Operações encerradas continuam no histórico, sem ocupar a tela de atendimento. */
export function PainelRecebimentos({ onFinalizado }: { onFinalizado: (vendaId?: string) => void }) {
  const [lista, setLista] = useState<ListaRecebimentos | null>(null);
  const [revisao, setRevisao] = useState(0);
  const [erro, setErro] = useState('');
  const [motivo, setMotivo] = useState('');
  const [liberacao, setLiberacao] = useState<string | null>(null);
  const [semPagamento, setSemPagamento] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const trava = useRef(false);
  useEffect(() => {
    const c = new AbortController(); let ativo = true;
    void listarRecebimentos(c.signal).then(d => { if (ativo) setLista(d); }).catch(() => { if (ativo) setErro('Não foi possível consultar os recebimentos. Atualize antes de cobrar.'); });
    return () => { ativo = false; c.abort(); };
  }, [revisao]);
  function atualizar() { setLista(null); setErro(''); setRevisao(v => v+1); }
  async function liberar(r: Reserva) {
    if (trava.current || !lista?.gerencia || !semPagamento || !motivo.trim()) return;
    trava.current = true; setOcupado(true);
    try { await requisitarRecebimento(`/comandas/${r.comandaId}/liberar-recebimento`, { chaveOperacao:r.chaveOperacao, motivo:motivo.trim(), semRecebimentoConfirmado:true }); setLiberacao(null); setMotivo(''); setSemPagamento(false); onFinalizado(); }
    catch { setErro('Liberação não confirmada. Atualize a lista e reconcilie antes de agir.'); }
    finally { trava.current = false; setOcupado(false); }
  }
  // A resposta inclui históricos para compatibilidade; somente reservas ativas
  // precisam de atenção na tela operacional.
  const pendentes = lista?.operacoes.filter(r => r.estado === 'RESERVADO');
  return <section className={styles.preConta} aria-label="Recebimentos pendentes">
    <h3>Recebimentos pendentes</h3><button type="button" className={styles.atualizar} disabled={ocupado} onClick={atualizar}>Atualizar recebimentos</button>
    {erro && <p role="alert" className={styles.erro}>{erro}</p>}
    {!lista && !erro && <p role="status">Consultando...</p>}
    {pendentes?.length === 0 && <p>Nenhum recebimento pendente. Consulte o Histórico de vendas para reimpressões.</p>}
    {lista && pendentes?.map(r => <div key={r.id} className={styles.preConta}>
      <strong>Mesa {r.numeroMesa} · {moeda(r.total)} · Pendente</strong>
      {r.estado === 'RESERVADO' && r.usuarioId === lista.usuarioId && <ConfirmarReserva reserva={r} onFinalizado={onFinalizado} />}
      {r.estado === 'RESERVADO' && r.usuarioId !== lista.usuarioId && <p>Responsável: {r.operadorNome ?? 'Outro operador'}. Não cobre novamente.</p>}
      {r.estado === 'RESERVADO' && lista.gerencia && <><button type="button" className={styles.atualizar} onClick={() => {setLiberacao(r.id); setMotivo(''); setSemPagamento(false);}}>Liberar sem pagamento</button>
        {liberacao === r.id && <div><p>Confirme com o responsável que nenhum pagamento ocorreu e que ele interrompeu a tentativa. Em caso de dúvida, não libere.</p><label>Justificativa <input maxLength={500} value={motivo} onChange={e=>setMotivo(e.target.value)}/></label><label><input type="checkbox" checked={semPagamento} onChange={e=>setSemPagamento(e.target.checked)}/> Verifiquei que não houve pagamento.</label><button type="button" disabled={ocupado || !semPagamento || !motivo.trim()} onClick={()=>void liberar(r)}>Confirmar liberação</button></div>}</>}
    </div>)}
  </section>;
}
