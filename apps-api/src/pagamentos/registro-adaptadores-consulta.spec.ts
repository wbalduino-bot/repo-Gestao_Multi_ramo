import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  RegistroAdaptadoresConsulta,
} from './registro-adaptadores-consulta.js';

import type {
  AdaptadorConsultaReconciliacao,
} from './consulta-reconciliacao.js';

/**
 * Testes do registro interno de adaptadores.
 *
 * O registro seleciona apenas dependencias
 * previamente configuradas pelo backend.
 *
 * Esta selecao nao comprova a autenticidade
 * de uma resposta financeira externa.
 */
describe('Registro de adaptadores financeiros', () => {
  function criarAdaptador(
    identificador = 'PROVEDOR_TESTE',
  ): AdaptadorConsultaReconciliacao {
    return {
      identificador,
      consultar: vi.fn(),
    };
  }

  it('deve iniciar sem provedores autorizados', () => {
    const registro = new RegistroAdaptadoresConsulta([]);

    expect(
      registro.selecionar('PROVEDOR_TESTE'),
    ).toBeNull();
  });

  it('deve selecionar somente o adaptador cadastrado', () => {
    const adaptador = criarAdaptador();

    const registro = new RegistroAdaptadoresConsulta([
      adaptador,
    ]);

    expect(
      registro.selecionar('PROVEDOR_TESTE'),
    ).toBe(adaptador);

    expect(adaptador.consultar).not.toHaveBeenCalled();
  });

  it('deve rejeitar provedor desconhecido', () => {
    const registro = new RegistroAdaptadoresConsulta([
      criarAdaptador(),
    ]);

    expect(
      registro.selecionar('OUTRO_PROVEDOR'),
    ).toBeNull();
  });

  it('nao deve selecionar adaptador por aproximacao', () => {
    const registro = new RegistroAdaptadoresConsulta([
      criarAdaptador(),
    ]);

    expect(
      registro.selecionar('provedor_teste'),
    ).toBeNull();

    expect(
      registro.selecionar(' PROVEDOR_TESTE '),
    ).toBeNull();
  });

  it('deve rejeitar identificadores duplicados', () => {
    expect(
      () => new RegistroAdaptadoresConsulta([
        criarAdaptador(),
        criarAdaptador(),
      ]),
    ).toThrow();
  });

  it('deve rejeitar identificador vazio', () => {
    expect(
      () => new RegistroAdaptadoresConsulta([
        criarAdaptador(''),
      ]),
    ).toThrow();
  });

  it('deve rejeitar adaptador sem consultar', () => {
    const invalido = {
      identificador: 'PROVEDOR_TESTE',
    } as AdaptadorConsultaReconciliacao;

    expect(
      () => new RegistroAdaptadoresConsulta([
        invalido,
      ]),
    ).toThrow();
  });

  it('nao deve aceitar registros adicionados depois', () => {
    const adaptadores = [criarAdaptador()];

    const registro = new RegistroAdaptadoresConsulta(
      adaptadores,
    );

    adaptadores.push(
      criarAdaptador('OUTRO_PROVEDOR'),
    );

    expect(
      registro.selecionar('OUTRO_PROVEDOR'),
    ).toBeNull();
  });
});
