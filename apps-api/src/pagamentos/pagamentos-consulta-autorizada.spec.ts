import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';

import { PagamentosService } from './pagamentos.service.js';

/**
 * Testes do contrato de consulta autorizada de pagamentos.
 *
 * As dependências são simuladas para verificar as regras
 * de autorização e o formato público das respostas.
 *
 * Nenhuma conexão ao PostgreSQL é realizada.
 */
describe('Consulta autorizada de pagamentos', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const usuarioId =
    '22222222-2222-4222-8222-222222222222';

  const outroUsuarioId =
    '44444444-4444-4444-8444-444444444444';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  let service: PagamentosService;

  /*
   * A consulta deverá filtrar a operação
   * pela empresa e pelo usuário responsável.
   */
  const prisma = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      findFirst: vi.fn(),
    },
  };

  // A consulta não deve escrever eventos de auditoria.
  const auditoria = {
    registrar: vi.fn(),
  };

  /**
   * Representa uma operação financeira persistida.
   *
   * O registro inclui campos internos que nunca
   * deverão aparecer na resposta pública.
   */
  function criarRegistro() {
    return {
      id: '55555555-5555-4555-8555-555555555555',
      empresaId,
      usuarioId,
      chaveOperacao,
      formaPagamento: 'PIX',
      estado: 'CRIADO',
      valorCentavos: 15780n,
      hashRequisicao: 'a'.repeat(64),
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
      provedor: 'PROVEDOR_TESTE',
      terminalId: 'CAIXA-01',
      referenciaProvedor: null,
      codigoAutorizacao: null,
    };
  }

  beforeEach(() => {
    // Reinicia os mocks para isolar cada cenário.
    vi.resetAllMocks();

    // O usuário começa ativo e vinculado à empresa.
    prisma.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    // Por padrão, a consulta localiza a operação própria.
    prisma.operacaoPagamento.findFirst
      .mockResolvedValue(criarRegistro());

    service = new PagamentosService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );
  });

  /**
   * Um usuário ativo pode consultar o andamento
   * de uma operação financeira criada por ele.
   *
   * A consulta deve utilizar os três identificadores.
   */
  it('deve permitir consulta do proprio pagamento', async () => {
    const resultado = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado.situacao).toBe('LOCALIZADA');

    expect(prisma.operacaoPagamento.findFirst)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            usuarioId,
            chaveOperacao,
          },
        }),
      );
  });

  /**
   * Uma conta desativada não pode consultar
   * o histórico financeiro pelo fluxo interativo.
   */
  it('deve bloquear usuario desativado', async () => {
    prisma.usuario.findFirst.mockResolvedValue(null);

    await expect(
      service.consultarAutorizado(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(
      prisma.operacaoPagamento.findFirst,
    ).not.toHaveBeenCalled();
  });

  /**
   * Pagamentos de outro usuário não devem ser
   * revelados, mesmo dentro da mesma empresa.
   */
  it('nao deve revelar pagamento de outro usuario', async () => {
    // O segundo usuário está ativo na mesma empresa,
    // mas não é proprietário da operação consultada.
    prisma.usuario.findFirst.mockResolvedValue({
      id: outroUsuarioId,
    });

    prisma.operacaoPagamento.findFirst
      .mockResolvedValue(null);

    const resultado = await service.consultarAutorizado(
      empresaId,
      outroUsuarioId,
      chaveOperacao,
    );

    expect(resultado).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });

    expect(prisma.operacaoPagamento.findFirst)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            usuarioId: outroUsuarioId,
            chaveOperacao,
          },
        }),
      );
  });

  /**
   * A consulta não pode retornar operações
   * de outra empresa com a mesma chave.
   */
  it('deve manter isolamento empresarial', async () => {
    const outraEmpresaId =
      '66666666-6666-4666-8666-666666666666';

    /*
     * Simula uma identidade ativa na outra empresa.
     *
     * Mesmo que a chave exista na empresa original,
     * a consulta autorizada não pode retornar aquele
     * pagamento para o contexto da segunda empresa.
     */
    prisma.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    prisma.operacaoPagamento.findFirst
      .mockResolvedValue(null);

    const resultado = await service.consultarAutorizado(
      outraEmpresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });

    expect(prisma.operacaoPagamento.findFirst)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId: outraEmpresaId,
            usuarioId,
            chaveOperacao,
          },
        }),
      );
  });

  /**
   * A chave de pagamento deve possuir formato UUID.
   * Identificadores inválidos são rejeitados antes
   * de consultar operações financeiras.
   */
  it('deve rejeitar chave de operacao invalida', async () => {
    await expect(
      service.consultarAutorizado(
        empresaId,
        usuarioId,
        'chave-invalida',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(
      prisma.operacaoPagamento.findFirst,
    ).not.toHaveBeenCalled();
  });

  /**
   * A resposta pública possui uma lista explícita
   * de campos para não expor dados internos.
   *
   * O valor BigInt deve ser convertido em número
   * seguro para serialização JSON.
   */
  it('deve retornar somente dados financeiros publicos', async () => {
    const resultado = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado).toEqual({
      situacao: 'LOCALIZADA',
      pagamento: {
        id: '55555555-5555-4555-8555-555555555555',
        chaveOperacao,
        formaPagamento: 'PIX',
        estado: 'CRIADO',
        valorCentavos: 15780,
      },
    });

    const resposta = JSON.stringify(resultado);

    expect(resposta).not.toContain('hashRequisicao');
    expect(resposta).not.toContain('pedidoSnapshot');
    expect(resposta).not.toContain('PROVEDOR_TESTE');
    expect(resposta).not.toContain('terminalId');
    expect(resposta).not.toContain('codigoAutorizacao');
  });

  /**
   * Uma resposta inesperada da dependência não pode
   * provocar vazamento de dados entre empresas.
   */
  it('deve rejeitar registro retornado de outra empresa', async () => {
    prisma.operacaoPagamento.findFirst.mockResolvedValue({
      ...criarRegistro(),
      empresaId: '66666666-6666-4666-8666-666666666666',
    });

    const resultado = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });
  });

  /**
   * Mesmo que uma dependência devolva dados incompatíveis,
   * a operação de outro usuário não deve ser revelada.
   */
  it('deve rejeitar registro retornado de outro usuario', async () => {
    prisma.operacaoPagamento.findFirst.mockResolvedValue({
      ...criarRegistro(),
      usuarioId: outroUsuarioId,
    });

    const resultado = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado).toEqual({
      situacao: 'NAO_LOCALIZADA',
    });
  });

  /**
   * Valores financeiros fora do contrato não podem
   * ser enviados ao PDV nem convertidos silenciosamente.
   */
  it('deve rejeitar valor financeiro armazenado fora do limite', async () => {
    prisma.operacaoPagamento.findFirst.mockResolvedValue({
      ...criarRegistro(),
      valorCentavos: 100000000000000n,
    });

    await expect(
      service.consultarAutorizado(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toThrow(InternalServerErrorException);
  });

  /**
   * UUIDs são identificadores sem distinção entre
   * letras maiúsculas e minúsculas.
   *
   * A consulta deve utilizar a chave normalizada.
   */
  it('deve normalizar UUID com letras maiusculas', async () => {
    const chaveNormalizada =
      'abcdef12-abcd-4abc-8abc-abcdef123456';

    const chaveMaiuscula = chaveNormalizada.toUpperCase();

    prisma.operacaoPagamento.findFirst.mockResolvedValue({
      ...criarRegistro(),
      chaveOperacao: chaveNormalizada,
    });

    const resultado = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveMaiuscula,
    );

    expect(resultado.situacao).toBe('LOCALIZADA');

    expect(prisma.operacaoPagamento.findFirst)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            usuarioId,
            chaveOperacao: chaveNormalizada,
          },
        }),
      );
  });
});
