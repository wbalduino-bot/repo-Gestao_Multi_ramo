import { describe, expect, it } from 'vitest';

import {
  validarSolicitacaoPagamento,
  type SolicitacaoPagamento,
} from './contrato-pagamento.js';

const idEmpresa = '11111111-1111-4111-8111-111111111111';
const idUsuario = '22222222-2222-4222-8222-222222222222';
const idOperacao = '33333333-3333-4333-8333-333333333333';

function solicitacaoValida(): SolicitacaoPagamento {
  return {
    empresaId: idEmpresa,
    usuarioId: idUsuario,
    chaveOperacao: idOperacao,
    terminalId: 'CAIXA-01',
    formaPagamento: 'CARTAO_DEBITO',
    valorCentavos: 15780,
  };
}

describe('Contrato universal de pagamentos', () => {
  it('aceita uma solicitacao valida', () => {
    expect(() =>
      validarSolicitacaoPagamento(solicitacaoValida()),
    ).not.toThrow();
  });

  it('rejeita valor negativo', () => {
    expect(() =>
      validarSolicitacaoPagamento({
        ...solicitacaoValida(),
        valorCentavos: -100,
      }),
    ).toThrow();
  });

  it('rejeita valores fracionarios em centavos', () => {
    expect(() =>
      validarSolicitacaoPagamento({
        ...solicitacaoValida(),
        valorCentavos: 100.5,
      }),
    ).toThrow();
  });

  it('rejeita identificador invalido', () => {
    expect(() =>
      validarSolicitacaoPagamento({
        ...solicitacaoValida(),
        empresaId: 'invalido',
      }),
    ).toThrow();
  });

  it('rejeita terminal vazio', () => {
    expect(() =>
      validarSolicitacaoPagamento({
        ...solicitacaoValida(),
        terminalId: ' ',
      }),
    ).toThrow();
  });

  it('rejeita forma de pagamento desconhecida', () => {
    expect(() =>
      validarSolicitacaoPagamento({
        ...solicitacaoValida(),
        formaPagamento: 'BOLETO' as never,
      }),
    ).toThrow();
  });
});
