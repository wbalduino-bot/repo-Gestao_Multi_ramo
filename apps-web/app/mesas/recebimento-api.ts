import { fetchAutenticado, mesmaSessao } from "../componentes/sessao-api";

import { intencaoFechamentoValida, montarRequisicaoFechamento, respostaFechamentoValida, type IntencaoFechamentoComanda } from './contrato-fechamento-comanda';

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
export type Reserva = IntencaoFechamentoComanda & { id: string; usuarioId: string; estado: 'RESERVADO' | 'ENCERRADO' | 'LIBERADO_SEM_RECEBIMENTO'; vendaId: string | null; numeroMesa?: number; operadorNome?: string };
export type ListaRecebimentos = { usuarioId: string; gerencia: boolean; operacoes: Reserva[] };
const uuid = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export function objeto(x: unknown): x is Record<string, unknown> { return !!x && typeof x === 'object' && !Array.isArray(x); }
/** Valida a resposta antes de oferecer uma ação financeira. */
export function reservaValida(x: unknown): x is Reserva {
  if (!objeto(x) || !uuid(x.id) || !uuid(x.usuarioId) || !intencaoFechamentoValida(x)) return false;
  const r = x as unknown as Reserva;
  return (r.estado === 'RESERVADO' || r.estado === 'LIBERADO_SEM_RECEBIMENTO') ? r.vendaId === null : r.estado === 'ENCERRADO' && uuid(r.vendaId);
}
/** A sessão deve continuar a mesma até a conclusão da leitura. */
export async function requisitarRecebimento(caminho: string, corpo?: object, signal?: AbortSignal): Promise<unknown> {
  const token = sessionStorage.getItem('gestao.accessToken');
  if (!token) throw new Error('Sessão indisponível. Entre novamente.');
  const resposta = await fetchAutenticado(API_URL + caminho, { method: corpo === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, ...(corpo === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: corpo === undefined ? undefined : JSON.stringify(corpo), cache: 'no-store', signal });
  if (!mesmaSessao(sessionStorage.getItem("gestao.accessToken"), token) || !resposta.ok) throw new Error(`Operação não confirmada (HTTP ${resposta.status}). Consulte os recebimentos. Não cobre novamente.`);
  const dados: unknown = await resposta.json();
  if (!mesmaSessao(sessionStorage.getItem("gestao.accessToken"), token)) throw new Error('Sessão alterada. Consulte novamente.');
  return dados;
}
export async function listarRecebimentos(signal?: AbortSignal): Promise<ListaRecebimentos> {
  const x = await requisitarRecebimento('/comandas/recebimentos', undefined, signal);
  if (!objeto(x) || !uuid(x.usuarioId) || typeof x.gerencia !== 'boolean' || !Array.isArray(x.operacoes) || !x.operacoes.every(r => reservaValida(r) && Number.isInteger(r.numeroMesa) && typeof r.operadorNome === 'string')) throw new Error('Lista comercial inválida.');
  return { usuarioId: x.usuarioId, gerencia: x.gerencia, operacoes: x.operacoes };
}
export async function reservarRecebimento(intencao: IntencaoFechamentoComanda) {
  const { recebimentoConfirmado: confirmacao, ...corpo } = montarRequisicaoFechamento(intencao, true);
  // A reserva não envia confirmação de pagamento.
  if (confirmacao !== true) throw new Error('Contrato inválido.');
  const x = await requisitarRecebimento(`/comandas/${intencao.comandaId}/reservar-recebimento`, corpo);
  if (!objeto(x) || typeof x.nova !== 'boolean' || !reservaValida(x.operacao)) throw new Error('Reserva não confirmada. Consulte os recebimentos.');
  const r = x.operacao;
  if (r.comandaId !== intencao.comandaId || r.mesaId !== intencao.mesaId || r.chaveOperacao !== intencao.chaveOperacao || r.versaoConta !== intencao.versaoConta || r.total !== intencao.total || r.formaPagamento !== intencao.formaPagamento || r.valorRecebido !== intencao.valorRecebido) throw new Error('Reserva divergente. Não cobre novamente.');
  return { nova: x.nova, operacao: r };
}
export async function fecharRecebimento(r: Reserva) {
  if (!reservaValida(r) || r.estado !== 'RESERVADO') throw new Error('Reserva inválida.');
  const resposta = await requisitarRecebimento(`/comandas/${r.comandaId}/fechar`, montarRequisicaoFechamento(r, true));
  if (!respostaFechamentoValida(resposta, r)) throw new Error('Fechamento não confirmado. Não cobre novamente.');
  return resposta;
}
