import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reservaValida } from './recebimento-api';

/** Validação local do contrato público, sem acessar navegador ou API. */
const id = '11111111-1111-4111-8111-111111111111';
const r = { id, usuarioId:id, comandaId:id, mesaId:id, chaveOperacao:id, versaoConta:'a'.repeat(64), formaPagamento:'PIX', total:'12.00', valorRecebido:null, estado:'RESERVADO', vendaId:null };
test('aceita reserva ativa sem venda', () => assert.equal(reservaValida(r),true));
test('rejeita reserva com venda prematura', () => assert.equal(reservaValida({...r,vendaId:id}),false));
test('aceita reserva encerrada vinculada à venda', () => assert.equal(reservaValida({...r,estado:'ENCERRADO',vendaId:id}),true));
test('rejeita encerramento sem venda', () => assert.equal(reservaValida({...r,estado:'ENCERRADO'}),false));
test('rejeita recebimento incoerente', () => assert.equal(reservaValida({...r,valorRecebido:'12.00'}),false));
test('rejeita dados inválidos', () => { for(const x of [null,{},[],{...r,usuarioId:'x'},{...r,estado:'OUTRO'}]) assert.equal(reservaValida(x),false); });
