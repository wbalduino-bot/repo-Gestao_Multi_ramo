import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { JwtAuthGuard } from '../auth/strategies/jwt.strategy.js';

import type { RequisicaoAutenticada } from '../auth/strategies/jwt.strategy.js';
import type { PagamentosService } from './pagamentos.service.js';

import { PagamentosController } from './pagamentos.controller.js';

/**
 * Testes do controlador HTTP de pagamentos.
 *
 * Verificam o vínculo entre a sessão autenticada
 * e o serviço financeiro, sem acessar o PostgreSQL.
 *
 * A execução real do guard será homologada
 * posteriormente nos testes HTTP de integração.
 */
describe('PagamentosController', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const usuarioId =
    '22222222-2222-4222-8222-222222222222';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  const service = {
    consultarAutorizado: vi.fn(),
  };

  let controller: PagamentosController;

  beforeEach(() => {
    vi.resetAllMocks();

    controller = new PagamentosController(
      service as unknown as PagamentosService,
    );
  });

  /**
   * A rota deve exigir autenticação empresarial.
   * O guard não pode depender de aplicação manual
   * por cada método do controlador.
   */
  it('deve proteger o controlador com JwtAuthGuard', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      PagamentosController,
    ) as unknown[];

    expect(guards).toContain(JwtAuthGuard);
  });

  /**
   * Confirma o prefixo e o caminho público esperados.
   * A operação será exclusivamente de consulta.
   */
  it('deve utilizar o caminho HTTP previsto', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, PagamentosController),
    ).toBe('pagamentos');

    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        PagamentosController.prototype.consultarPorOperacao,
      ),
    ).toBe('operacoes/:chave');
  });

  /**
   * Empresa e usuário devem ser obtidos da identidade
   * validada, e nunca de parâmetros livres do frontend.
   */
  it('deve consultar usando a identidade da sessao', async () => {
    const requisicao = {
      user: {
        empresaId,
        sub: usuarioId,
        perfil: 'CAIXA',
      },
    } as RequisicaoAutenticada;

    const resposta = {
      situacao: 'NAO_LOCALIZADA' as const,
    };

    service.consultarAutorizado.mockResolvedValue(resposta);

    await expect(
      controller.consultarPorOperacao(requisicao, chaveOperacao),
    ).resolves.toEqual(resposta);

    expect(service.consultarAutorizado).toHaveBeenCalledExactlyOnceWith(
      empresaId,
      usuarioId,
      chaveOperacao,
    );
  });

  /**
   * O controlador não deve transformar falhas de
   * autorização em resultados financeiros positivos.
   */
  it('deve preservar erros de autorizacao do servico', async () => {
    const requisicao = {
      user: {
        empresaId,
        sub: usuarioId,
        perfil: 'CAIXA',
      },
    } as RequisicaoAutenticada;

    const erro = new Error('Acesso negado');

    service.consultarAutorizado.mockRejectedValue(erro);

    await expect(
      controller.consultarPorOperacao(requisicao, chaveOperacao),
    ).rejects.toBe(erro);
  });
});
