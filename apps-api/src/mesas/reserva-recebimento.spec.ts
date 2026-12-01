import { describe, expect, it, vi } from 'vitest';
import { Prisma, type RecebimentoManualComanda } from '@prisma/client';
import { prepararReserva, reservaCorresponde, impedirAlteracaoDuranteRecebimento, exigirReservaFechamento } from './reserva-recebimento.js';

/** Fixtures locais, sem banco de dados ou pagamentos externos. */
const C = '11111111-1111-4111-8111-111111111111';
const E = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';
const K = '44444444-4444-4444-8444-444444444444';
const entrada = { chaveOperacao: K, versaoConta: 'a'.repeat(64), formaPagamento: 'PIX' };
function fixture() {
  const op = prepararReserva(C, entrada);
  const r: RecebimentoManualComanda = { id: K, empresaId:E, comandaId:C, usuarioId:U, chaveOperacao:K, versaoConta:op.versaoConta, formaPagamento:'PIX', total:new Prisma.Decimal(20), valorRecebidoPrevisto:null, estado:'RESERVADO', vendaId:null, finalizadoPorId:null, finalizadoEm:null, motivoLiberacao:null, criadoEm:new Date(), atualizadoEm:new Date() };
  const findFirst = vi.fn().mockResolvedValue(r);
  const tx = { recebimentoManualComanda: { findFirst } } as unknown as Pick<Prisma.TransactionClient,'recebimentoManualComanda'>;
  return { op,r,tx,findFirst };
}
describe('Reserva manual de comanda', () => {
  it('aceita reserva sem alegar pagamento', () => expect(prepararReserva(C, entrada)).toMatchObject({ chave:K, valorRecebido:null }));
  it.each([{ recebimentoConfirmado:true },{ empresaId:E },{ total:'20.00' },{ valorRecebido:'20.00' }])('rejeita campos indevidos %j', campos => expect(() => prepararReserva(C,{...entrada,...campos})).toThrow());
  it('compara empresa, operador, chave, versão, forma e valor', () => {
    const { op,r } = fixture();
    expect(reservaCorresponde(r,E,U,op)).toBe(true);
    expect(reservaCorresponde(r,E,E,op)).toBe(false);
    expect(reservaCorresponde({...r,chaveOperacao:C},E,U,op)).toBe(false);
    expect(reservaCorresponde({...r,versaoConta:'b'.repeat(64)},E,U,op)).toBe(false);
    expect(reservaCorresponde({...r,formaPagamento:'DINHEIRO'},E,U,op)).toBe(false);
  });
  it('bloqueia alterações com reserva ativa', async () => {
    const { tx,findFirst } = fixture();
    await expect(impedirAlteracaoDuranteRecebimento(tx,E,C)).rejects.toThrow();
    expect(findFirst).toHaveBeenCalledWith({where:{empresaId:E,comandaId:C,estado:'RESERVADO'},select:{id:true}});
  });
  it('permite alterações sem reserva', async () => {
    const { tx,findFirst } = fixture(); findFirst.mockResolvedValue(null);
    await expect(impedirAlteracaoDuranteRecebimento(tx,E,C)).resolves.toBeUndefined();
  });
  it('exige reserva e total correspondente', async () => {
    const { tx,op,r,findFirst } = fixture();
    await expect(exigirReservaFechamento(tx,E,U,op,new Prisma.Decimal(20))).resolves.toBe(r);
    await expect(exigirReservaFechamento(tx,E,U,op,new Prisma.Decimal(21))).rejects.toThrow();
    await expect(exigirReservaFechamento(tx,E,E,op,new Prisma.Decimal(20))).rejects.toThrow();
    findFirst.mockResolvedValue(null);
    await expect(exigirReservaFechamento(tx,E,U,op,new Prisma.Decimal(20))).rejects.toThrow();
  });
});
