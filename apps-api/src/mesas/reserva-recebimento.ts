import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma, RecebimentoManualComanda } from '@prisma/client';
import { prepararOperacaoFechamentoComanda, type OperacaoFechamentoComanda } from './operacao-fechamento-comanda.js';

/** Normaliza a intenção sem aceitar confirmação de pagamento na etapa de reserva.
 * O contrato de fechamento é reutilizado somente para normalização e hash;
 * nenhuma confirmação financeira é persistida por esta função. */
export function prepararReserva(comandaId: string, entrada: unknown) {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada) ||
      Object.keys(entrada).some(c => !['chaveOperacao','versaoConta','formaPagamento','valorRecebido'].includes(c))) {
    throw new BadRequestException('Dados de reserva inválidos.');
  }
  return prepararOperacaoFechamentoComanda(comandaId, { ...entrada, recebimentoConfirmado: true });
}

/** Compara os dados financeiros imutáveis com a reserva original. */
export function reservaCorresponde(reserva: RecebimentoManualComanda, empresaId: string, usuarioId: string, op: OperacaoFechamentoComanda) {
  return reserva.empresaId === empresaId && reserva.usuarioId === usuarioId &&
    reserva.comandaId === op.comandaId && reserva.chaveOperacao === op.chave &&
    reserva.versaoConta === op.versaoConta && reserva.formaPagamento === op.formaPagamento &&
    (reserva.valorRecebidoPrevisto?.toFixed(2) ?? null) === op.valorRecebido;
}

/** Deve ser chamada DEPOIS do lock da comanda, em ReadCommitted. */
export async function impedirAlteracaoDuranteRecebimento(tx: Pick<Prisma.TransactionClient,'recebimentoManualComanda'>, empresaId: string, comandaId: string) {
  const reserva = await tx.recebimentoManualComanda.findFirst({ where: { empresaId, comandaId, estado: 'RESERVADO' }, select: { id: true } });
  if (reserva) throw new ConflictException({ codigo: 'RECEBIMENTO_RESERVADO', message: 'Comanda em recebimento. Confira a operação antes de alterar o consumo.' });
}

/** Exige a reserva original antes de registrar uma nova venda. Reenvios de
 * vendas já confirmadas são recuperados antes desta verificação. */
export async function exigirReservaFechamento(tx: Pick<Prisma.TransactionClient,'recebimentoManualComanda'>, empresaId: string, usuarioId: string, op: OperacaoFechamentoComanda, total: Prisma.Decimal) {
  const reserva = await tx.recebimentoManualComanda.findFirst({ where: { empresaId, comandaId: op.comandaId, estado: 'RESERVADO' } });
  if (!reserva || !reservaCorresponde(reserva, empresaId, usuarioId, op) || !reserva.total.eq(total)) {
    throw new ConflictException({ codigo: 'RESERVA_RECEBIMENTO_INVALIDA', message: 'Reserva original não confirmada. Não cobre novamente; reconcilie o recebimento.' });
  }
  return reserva;
}
