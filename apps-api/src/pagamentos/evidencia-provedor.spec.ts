import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  normalizarEvidenciaProvedor,
} from './evidencia-provedor.js';

/**
 * Testes da fronteira de validacao de dados
 * fornecidos por futuros adaptadores financeiros.
 *
 * A normalizacao NAO comprova autenticidade.
 * A origem da consulta devera ser controlada
 * separadamente pelo backend.
 */
describe('Normalizacao de evidencia do provedor', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  function evidencia() {
    return {
      empresaId,
      chaveOperacao,
      provedor: 'PROVEDOR_TESTE',
      formaPagamento: 'PIX',
      valorCentavos: 15780,
      estado: 'CONFIRMADO',
      referenciaProvedor: 'TRANSACAO-123',
    };
  }

  it('deve aceitar dados financeiros completos', () => {
    expect(
      normalizarEvidenciaProvedor(evidencia()),
    ).toEqual(evidencia());
  });

  it('deve normalizar UUIDs para minusculas', () => {
    expect(
      normalizarEvidenciaProvedor({
        ...evidencia(),
        empresaId: empresaId.toUpperCase(),
        chaveOperacao: chaveOperacao.toUpperCase(),
      }),
    ).toEqual(evidencia());
  });

  /**
   * Nenhum campo financeiro obrigatorio
   * pode ser preenchido artificialmente
   * a partir da operacao local.
   */
  it.each([
    'empresaId',
    'chaveOperacao',
    'provedor',
    'formaPagamento',
    'valorCentavos',
    'estado',
    'referenciaProvedor',
  ] as const)(
    'deve rejeitar ausencia de %s',
    (campo) => {
      const entrada: Record<string, unknown> = {
        ...evidencia(),
      };

      delete entrada[campo];

      expect(
        normalizarEvidenciaProvedor(entrada),
      ).toBeNull();
    },
  );

  it('deve rejeitar UUID invalido', () => {
    expect(
      normalizarEvidenciaProvedor({
        ...evidencia(),
        chaveOperacao: 'CHAVE-INVALIDA',
      }),
    ).toBeNull();
  });

  it('deve rejeitar valor fracionario', () => {
    expect(
      normalizarEvidenciaProvedor({
        ...evidencia(),
        valorCentavos: 15780.5,
      }),
    ).toBeNull();
  });

  it('deve rejeitar valor financeiro em texto', () => {
    expect(
      normalizarEvidenciaProvedor({
        ...evidencia(),
        valorCentavos: '15780',
      }),
    ).toBeNull();
  });

  it('deve rejeitar estado desconhecido', () => {
    expect(
      normalizarEvidenciaProvedor({
        ...evidencia(),
        estado: 'APROVACAO_INDEFINIDA',
      }),
    ).toBeNull();
  });

  it('deve descartar campos adicionais', () => {
    const entrada = {
      ...evidencia(),
      tokenSecreto: 'DADO-NAO-PERMITIDO',
    };

    const resultado =
      normalizarEvidenciaProvedor(entrada);

    expect(resultado).toEqual(evidencia());

    expect(
      JSON.stringify(resultado),
    ).not.toContain('tokenSecreto');
  });
});
