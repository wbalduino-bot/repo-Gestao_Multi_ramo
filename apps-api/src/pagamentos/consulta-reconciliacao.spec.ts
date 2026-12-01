import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  consultarCorrespondenciaReconciliacao,
} from './consulta-reconciliacao.js';

/**
 * Testes da consulta estrutural de reconciliacao.
 *
 * O adaptador e simulado e representa uma
 * dependencia selecionada pelo backend.
 *
 * Estes testes nao comprovam autenticidade
 * de adquirentes nem realizam cobrancas.
 */
describe('Consulta interna de reconciliacao', () => {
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
      valorCentavos: 15780n,
      estado: 'INCERTO' as const,
      referenciaProvedor: 'TRANSACAO-123',
    };
  }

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

  const adaptador = {
    identificador: 'PROVEDOR_TESTE',
    consultar: vi.fn(),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    adaptador.identificador = 'PROVEDOR_TESTE';
    adaptador.consultar.mockResolvedValue(
      evidencia(),
    );
  });

  it('deve consultar e reconhecer correspondencia', async () => {
    const resultado =
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      );

    expect(resultado).toBe('COMPATIVEL');

    expect(adaptador.consultar).toHaveBeenCalledTimes(1);

    expect(adaptador.consultar).toHaveBeenCalledWith({
      empresaId,
      chaveOperacao,
      referenciaProvedor: 'TRANSACAO-123',
    });
  });

  it('deve bloquear adaptador divergente', async () => {
    adaptador.identificador = 'OUTRO_PROVEDOR';

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('REJEITAR');

    expect(adaptador.consultar).not.toHaveBeenCalled();
  });

  it('deve bloquear referencia local ausente', async () => {
    expect(
      await consultarCorrespondenciaReconciliacao(
        {
          ...operacao(),
          referenciaProvedor: null,
        },
        adaptador,
      ),
    ).toBe('REJEITAR');

    expect(adaptador.consultar).not.toHaveBeenCalled();
  });

  it('deve bloquear operacao fora de INCERTO', async () => {
    expect(
      await consultarCorrespondenciaReconciliacao(
        {
          ...operacao(),
          estado: 'CRIADO',
        },
        adaptador,
      ),
    ).toBe('REJEITAR');

    expect(adaptador.consultar).not.toHaveBeenCalled();
  });

  it('deve rejeitar valor financeiro divergente', async () => {
    adaptador.consultar.mockResolvedValue({
      ...evidencia(),
      valorCentavos: 15781,
    });

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar empresa divergente', async () => {
    adaptador.consultar.mockResolvedValue({
      ...evidencia(),
      empresaId:
        '99999999-9999-4999-8999-999999999999',
    });

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('REJEITAR');
  });

  it('deve rejeitar resposta incompleta', async () => {
    const resposta = { ...evidencia() };

    delete (
      resposta as Partial<typeof resposta>
    ).chaveOperacao;

    adaptador.consultar.mockResolvedValue(resposta);

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('REJEITAR');
  });

  it('deve aguardar resposta inconclusiva', async () => {
    adaptador.consultar.mockResolvedValue({
      ...evidencia(),
      estado: 'INCERTO',
    });

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('AGUARDAR');
  });

  it('deve preservar incerteza em falha de comunicacao', async () => {
    adaptador.consultar.mockRejectedValue(
      new Error('Falha simulada de comunicacao'),
    );

    expect(
      await consultarCorrespondenciaReconciliacao(
        operacao(),
        adaptador,
      ),
    ).toBe('AGUARDAR');
  });
});
