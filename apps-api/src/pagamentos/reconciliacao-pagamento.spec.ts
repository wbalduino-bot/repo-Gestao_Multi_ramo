import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  avaliarCorrespondenciaReconciliacao,
} from './reconciliacao-pagamento.js';

/**
 * Testes da correspondência financeira.
 *
 * Nenhuma resposta de provedor será considerada
 * autêntica apenas por passar nesta validação.
 *
 * A autorização da origem e a persistência
 * transacional serão implementadas separadamente.
 */
describe('Correspondência da reconciliação financeira', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  function operacao() {
    return {
      empresaId,
      chaveOperacao,
      provedor: 'PROVEDOR_TESTE',
      formaPagamento: 'PIX' as const,
      valorCentavos: 15780,
      estado: 'INCERTO' as const,
      referenciaProvedor: 'TRANSACAO-123',
    };
  }

  function evidencia() {
    return {
      empresaId,
      chaveOperacao,
      provedor: 'PROVEDOR_TESTE',
      formaPagamento: 'PIX' as const,
      valorCentavos: 15780,
      estado: 'CONFIRMADO' as const,
      referenciaProvedor: 'TRANSACAO-123',
    };
  }

  /**
   * Reconhece apenas correspondência estrutural.
   * COMPATIVEL não autoriza gravação no banco.
   */
  it.each([
    'AUTORIZADO',
    'CONFIRMADO',
    'RECUSADO',
    'CANCELADO',
  ] as const)(
    'deve reconhecer correspondência para %s',
    (estado) => {
      expect(
        avaliarCorrespondenciaReconciliacao(
          operacao(),
          { ...evidencia(), estado },
        ),
      ).toBe('COMPATIVEL');
    },
  );

  /**
   * Resultados intermediários ou incertos
   * não encerram a reconciliação financeira.
   */
  it.each([
    'CRIADO',
    'PROCESSANDO',
    'INCERTO',
  ] as const)(
    'deve aguardar resultado não conclusivo %s',
    (estado) => {
      expect(
        avaliarCorrespondenciaReconciliacao(
          operacao(),
          { ...evidencia(), estado },
        ),
      ).toBe('AGUARDAR');
    },
  );

  it('deve rejeitar empresa divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          empresaId:
            '99999999-9999-4999-8999-999999999999',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar chave divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          chaveOperacao:
            '88888888-8888-4888-8888-888888888888',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar provedor divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          provedor: 'OUTRO_PROVEDOR',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar valor divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          valorCentavos: 15781,
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar forma de pagamento divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          formaPagamento: 'CARTAO_CREDITO',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar referência divergente', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          referenciaProvedor: 'OUTRA-TRANSACAO',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar operação sem referência conhecida', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        {
          ...operacao(),
          referenciaProvedor: null,
        },
        evidencia(),
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar referência vazia', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        operacao(),
        {
          ...evidencia(),
          referenciaProvedor: '',
        },
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar reconciliação fora de INCERTO', () => {
    expect(
      avaliarCorrespondenciaReconciliacao(
        {
          ...operacao(),
          estado: 'CRIADO',
        },
        evidencia(),
      ),
    ).toBe('REJEITAR');
  });
});
