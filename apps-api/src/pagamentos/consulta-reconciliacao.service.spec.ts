import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ConsultaReconciliacaoService,
} from './consulta-reconciliacao.service.js';

import {
  RegistroAdaptadoresConsulta,
} from './registro-adaptadores-consulta.js';

import type {
  DadosCorrespondenciaPagamento,
} from './reconciliacao-pagamento.js';

import type {
  AdaptadorConsultaReconciliacao,
} from './consulta-reconciliacao.js';

const EMPRESA_ID =
  '11111111-1111-4111-8111-111111111111';

const OPERACAO_ID =
  '22222222-2222-4222-8222-222222222222';

/**
 * Operacao financeira local ficticia.
 *
 * Os testes nao acessam PostgreSQL,
 * nao executam cobrancas e nao alteram estados.
 */
function criarOperacao(
  alteracoes: Partial<DadosCorrespondenciaPagamento> = {},
): DadosCorrespondenciaPagamento {
  return {
    empresaId: EMPRESA_ID,
    chaveOperacao: OPERACAO_ID,
    provedor: 'PROVEDOR_TESTE',
    formaPagamento: 'PIX',
    valorCentavos: 15780n,
    estado: 'INCERTO',
    referenciaProvedor: 'TRANSACAO-123',
    ...alteracoes,
  };
}

/**
 * Resposta ficticia utilizada exclusivamente
 * para verificar correspondencia estrutural.
 *
 * Nao representa comprovacao de pagamento real.
 */
function criarEvidencia(
  alteracoes: Record<string, unknown> = {},
) {
  return {
    empresaId: EMPRESA_ID,
    chaveOperacao: OPERACAO_ID,
    provedor: 'PROVEDOR_TESTE',
    formaPagamento: 'PIX',
    valorCentavos: 15780,
    estado: 'CONFIRMADO',
    referenciaProvedor: 'TRANSACAO-123',
    ...alteracoes,
  };
}

function criarAdaptador(
  identificador = 'PROVEDOR_TESTE',
) {
  const consultar = vi.fn(
    async () => criarEvidencia(),
  );

  const adaptador: AdaptadorConsultaReconciliacao = {
    identificador,
    consultar,
  };

  return {
    adaptador,
    consultar,
  };
}

/**
 * Estes testes verificam somente a selecao
 * interna e a consulta estrutural.
 *
 * Nenhum resultado COMPATIVEL autoriza
 * atualizar o banco ou confirmar pagamentos.
 */
describe('ConsultaReconciliacaoService', () => {
  it('deve rejeitar consulta com registro vazio', async () => {
    const registro = new RegistroAdaptadoresConsulta([]);

    const service = new ConsultaReconciliacaoService(
      registro,
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('REJEITAR');
  });

  it('deve bloquear provedor nao cadastrado', async () => {
    const { adaptador, consultar } = criarAdaptador();

    const registro = new RegistroAdaptadoresConsulta([
      adaptador,
    ]);

    const service = new ConsultaReconciliacaoService(
      registro,
    );

    expect(
      await service.consultar(
        criarOperacao({
          provedor: 'OUTRO_PROVEDOR',
        }),
      ),
    ).toBe('REJEITAR');

    expect(consultar).not.toHaveBeenCalled();
  });

  it('deve consultar adaptador cadastrado', async () => {
    const { adaptador, consultar } = criarAdaptador();

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([adaptador]),
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('COMPATIVEL');

    expect(consultar).toHaveBeenCalledTimes(1);

    expect(consultar).toHaveBeenCalledWith({
      empresaId: EMPRESA_ID,
      chaveOperacao: OPERACAO_ID,
      referenciaProvedor: 'TRANSACAO-123',
    });
  });

  it('nao deve consultar outro adaptador cadastrado', async () => {
    const principal = criarAdaptador();

    const secundario = criarAdaptador(
      'OUTRO_PROVEDOR',
    );

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([
        principal.adaptador,
        secundario.adaptador,
      ]),
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('COMPATIVEL');

    expect(
      principal.consultar,
    ).toHaveBeenCalledTimes(1);

    expect(
      secundario.consultar,
    ).not.toHaveBeenCalled();
  });

  it('deve rejeitar divergencia financeira', async () => {
    const consultar = vi.fn(
      async () => criarEvidencia({
        valorCentavos: 99999,
      }),
    );

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([
        {
          identificador: 'PROVEDOR_TESTE',
          consultar,
        },
      ]),
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('REJEITAR');
  });

  it('deve aguardar resposta inconclusiva', async () => {
    const consultar = vi.fn(
      async () => criarEvidencia({
        estado: 'INCERTO',
      }),
    );

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([
        {
          identificador: 'PROVEDOR_TESTE',
          consultar,
        },
      ]),
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('AGUARDAR');
  });

  it('deve preservar incerteza se a consulta falhar', async () => {
    const consultar = vi.fn(
      async (): Promise<unknown> => {
        throw new Error(
          'Falha simulada de comunicacao.',
        );
      },
    );

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([
        {
          identificador: 'PROVEDOR_TESTE',
          consultar,
        },
      ]),
    );

    expect(
      await service.consultar(criarOperacao()),
    ).toBe('AGUARDAR');
  });

  it('nao deve consultar operacao fora de INCERTO', async () => {
    const { adaptador, consultar } = criarAdaptador();

    const service = new ConsultaReconciliacaoService(
      new RegistroAdaptadoresConsulta([adaptador]),
    );

    expect(
      await service.consultar(
        criarOperacao({
          estado: 'CONFIRMADO',
        }),
      ),
    ).toBe('REJEITAR');

    expect(consultar).not.toHaveBeenCalled();
  });
});
