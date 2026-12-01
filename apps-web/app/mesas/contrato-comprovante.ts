import { formaPagamentoValida, monetarioEmCentavos, calcularTrocoCentavos } from './contrato-fechamento-comanda';
import { objeto } from './recebimento-api';

const uuid = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const texto = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const dinheiro = (x: unknown): x is string => monetarioEmCentavos(x) !== null;

/** Adapta exclusivamente dados oficiais da venda encerrada para o cupom comum. */
export function adaptarComprovanteComanda(x: unknown, vendaId: string) {
  if (!objeto(x) || !uuid(vendaId) || x.vendaId !== vendaId || !uuid(x.comandaId) || !objeto(x.empresa) || !texto(x.empresa.nome) || !texto(x.empresa.cnpj) || !texto(x.responsavel) || typeof x.numeroMesa !== 'number' || !Number.isInteger(x.numeroMesa) || x.numeroMesa < 1 || !texto(x.criadoEm) || !Number.isFinite(Date.parse(x.criadoEm)) || !formaPagamentoValida(x.formaPagamento) || !dinheiro(x.total) || Number(x.total) <= 0 || !Array.isArray(x.itens) || x.itens.length === 0) throw new Error('Comprovante inválido.');
  if (x.formaPagamento === 'DINHEIRO') {
    if (!dinheiro(x.valorRecebido) || !dinheiro(x.troco) || calcularTrocoCentavos(x.total, x.valorRecebido) !== monetarioEmCentavos(x.troco)) throw new Error('Dados financeiros inválidos.');
  } else if (x.valorRecebido !== null || x.troco !== null) throw new Error('Dados financeiros inválidos.');
  const ids = new Set<string>();
  const itens = x.itens.map((i: unknown) => {
    if (!objeto(i) || !uuid(i.id) || ids.has(i.id) || !texto(i.nome) || !texto(i.quantidade) || !/^\d{1,11}(?:\.\d{1,3})?$/.test(i.quantidade) || Number(i.quantidade) <= 0 || !dinheiro(i.precoUnitario) || !dinheiro(i.subtotal)) throw new Error('Item de comprovante inválido.');
    ids.add(i.id);
    return { id: i.id, produto: { nome: i.nome }, quantidade: i.quantidade, precoUnitario: i.precoUnitario, subtotal: i.subtotal };
  });
  if (itens.reduce((s, i) => s + Number(monetarioEmCentavos(i.subtotal)), 0) !== monetarioEmCentavos(x.total)) throw new Error('Total de comprovante inválido.');
  return { nomeEmpresa: x.empresa.nome, cnpj: x.empresa.cnpj, numeroMesa: x.numeroMesa, comandaId: x.comandaId,
    detalheVenda: { id: vendaId, criadoEm: x.criadoEm, formaPagamento: x.formaPagamento, total: x.total, totalLiquido: Number(x.total), valorEstornado: 0, estornos: [], usuario: { nome: x.responsavel }, valorRecebido: x.valorRecebido as string | null, troco: x.troco as string | null, itens } };
}
