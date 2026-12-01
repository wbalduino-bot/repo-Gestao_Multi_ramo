import { describe, expect, it } from 'vitest';

import {
  SimuladorPagamento,
  type CenarioSimulado,
} from './simulador-pagamento.js';

import type {
  SolicitacaoPagamento,
} from './contrato-pagamento.js';

const empresaId =
  '11111111-1111-4111-8111-111111111111';

const outraEmpresaId =
  '44444444-4444-4444-8444-444444444444';

const usuarioId =
  '22222222-2222-4222-8222-222222222222';

const chaveOperacao =
  '33333333-3333-4333-8333-333333333333';

function pedido(): SolicitacaoPagamento {
  return {
    empresaId,
    usuarioId,
    chaveOperacao,
    terminalId: 'CAIXA-01',
    formaPagamento: 'CARTAO_DEBITO',
    valorCentavos: 15780,
  };
}

function simulador(
  cenario: CenarioSimulado,
): SimuladorPagamento {
  return new SimuladorPagamento({
    [chaveOperacao]: cenario,
  });
}

describe('Simulador universal de pagamentos', () => {
  it('autoriza pagamento de teste', async () => {
    const provedor = simulador('APROVAR');

    const resultado = await provedor.iniciar(pedido());

    expect(resultado.estado).toBe('AUTORIZADO');
    expect(resultado.mensagem).toContain('TESTE LOCAL');
  });

  it('reutiliza a operacao sem duplicar', async () => {
    const provedor = simulador('APROVAR');

    const primeiro = await provedor.iniciar(pedido());
    const segundo = await provedor.iniciar(pedido());

    expect(segundo).toEqual(primeiro);
  });

  it('rejeita mesma chave com outro valor', async () => {
    const provedor = simulador('APROVAR');

    await provedor.iniciar(pedido());

    await expect(
      provedor.iniciar({
        ...pedido(),
        valorCentavos: 20000,
      }),
    ).rejects.toThrow('Chave reutilizada');
  });

  it('registra recusa', async () => {
    const provedor = simulador('RECUSAR');

    const resultado = await provedor.iniciar(pedido());

    expect(resultado.estado).toBe('RECUSADO');

    await expect(
      provedor.confirmar(pedido()),
    ).rejects.toThrow();
  });

  it('preserva pagamento incerto', async () => {
    const provedor = simulador('INCERTO');

    await provedor.iniciar(pedido());

    const consulta = await provedor.consultar(pedido());

    expect(consulta.estado).toBe('INCERTO');

    await expect(
      provedor.confirmar(pedido()),
    ).rejects.toThrow();

    await expect(
      provedor.cancelar(pedido()),
    ).rejects.toThrow();
  });

  it('confirma pagamento autorizado', async () => {
    const provedor = simulador('APROVAR');

    await provedor.iniciar(pedido());

    const resultado = await provedor.confirmar(pedido());

    expect(resultado.estado).toBe('CONFIRMADO');

    const repeticao = await provedor.confirmar(pedido());

    expect(repeticao.estado).toBe('CONFIRMADO');
  });

  it('cancela pagamento autorizado', async () => {
    const provedor = simulador('APROVAR');

    await provedor.iniciar(pedido());

    const resultado = await provedor.cancelar(pedido());

    expect(resultado.estado).toBe('CANCELADO');

    await expect(
      provedor.confirmar(pedido()),
    ).rejects.toThrow();
  });

  it('mantem isolamento entre empresas', async () => {
    const provedor = simulador('APROVAR');

    await provedor.iniciar(pedido());

    await expect(
      provedor.consultar({
        empresaId: outraEmpresaId,
        chaveOperacao,
      }),
    ).rejects.toThrow('nao encontrada');
  });

  it('permite confirmar e depois cancelar no simulador', async () => {
    const provedor = simulador('APROVAR');

    await provedor.iniciar(pedido());
    await provedor.confirmar(pedido());

    const resultado = await provedor.cancelar(pedido());

    expect(resultado.estado).toBe('CANCELADO');

    const repeticao = await provedor.cancelar(pedido());

    expect(repeticao.estado).toBe('CANCELADO');
  });

  it('nao aprova sem cenario configurado', async () => {
    const provedor = new SimuladorPagamento({});

    await expect(
      provedor.iniciar(pedido()),
    ).rejects.toThrow('Cenario de teste');
  });
});
