import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  ResultadoAuditoria,
  TipoAtorAuditoria,
} from '@prisma/client';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';

import type {
  EstadoPagamento,
} from './contrato-pagamento.js';

import { PagamentosService } from './pagamentos.service.js';

/**
 * Testes da futura persistência transacional
 * das mudanças de estado financeiro.
 *
 * Não utilizam banco de dados ou provedor.
 *
 * O rollback real e a concorrência real serão
 * posteriormente comprovados em testes E2E.
 */
describe('PagamentosService: transições persistidas', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const usuarioId =
    '22222222-2222-4222-8222-222222222222';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  const operacaoId =
    '55555555-5555-4555-8555-555555555555';

  let service: PagamentosService;

  function criarRegistro(
    estado: EstadoPagamento = 'CRIADO',
  ) {
    return {
      id: operacaoId,
      empresaId,
      usuarioId,
      chaveOperacao,
      estado,
      valorCentavos: 15780n,
    };
  }

  const transacao = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  const auditoria = {
    registrar: vi.fn(),
  };

  /**
   * Simula o caminho transacional normal.
   *
   * A primeira leitura encontra CRIADO.
   * A segunda leitura retorna PROCESSANDO.
   */
  beforeEach(() => {
    vi.resetAllMocks();

    prisma.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    transacao.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    transacao.operacaoPagamento.findUnique
      .mockResolvedValueOnce(criarRegistro())
      .mockResolvedValue(criarRegistro('PROCESSANDO'));

    transacao.operacaoPagamento.updateMany
      .mockResolvedValue({ count: 1 });

    auditoria.registrar.mockResolvedValue({
      id: 'auditoria-1',
    });

    prisma.$transaction.mockImplementation(
      async (
        callback: (
          tx: typeof transacao,
        ) => Promise<unknown>,
      ) => callback(transacao),
    );

    service = new PagamentosService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );
  });

  it('deve atualizar CRIADO para PROCESSANDO condicionalmente', async () => {
    const resultado = await service.iniciarProcessamento(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado.estado).toBe('PROCESSANDO');

    expect(
      transacao.operacaoPagamento.updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: operacaoId,
          empresaId,
          usuarioId,
          estado: 'CRIADO',
        }),
        data: expect.objectContaining({
          estado: 'PROCESSANDO',
        }),
      }),
    );
  });

  it('deve registrar auditoria na mesma transacao', async () => {
    await service.iniciarProcessamento(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId,
        atorId: usuarioId,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'PAGAMENTOS',
        acao: 'INICIAR_PROCESSAMENTO',
        entidade: 'OPERACAO_PAGAMENTO',
        entidadeId: operacaoId,
        resultado: ResultadoAuditoria.SUCESSO,
        dadosAnteriores: expect.objectContaining({
          estado: 'CRIADO',
        }),
        dadosPosteriores: expect.objectContaining({
          estado: 'PROCESSANDO',
        }),
      }),
      transacao,
    );
  });

  it('deve tratar PROCESSANDO como repeticao idempotente', async () => {
    transacao.operacaoPagamento.findUnique
      .mockReset()
      .mockResolvedValue(criarRegistro('PROCESSANDO'));

    const resultado = await service.iniciarProcessamento(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado.estado).toBe('PROCESSANDO');

    expect(
      transacao.operacaoPagamento.updateMany,
    ).not.toHaveBeenCalled();

    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('deve bloquear usuario desativado', async () => {
    prisma.usuario.findFirst.mockResolvedValue(null);

    await expect(
      service.iniciarProcessamento(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deve bloquear operacao de outro usuario', async () => {
    transacao.operacaoPagamento.findUnique
      .mockReset()
      .mockResolvedValue({
        ...criarRegistro(),
        usuarioId:
          '99999999-9999-4999-8999-999999999999',
      });

    await expect(
      service.iniciarProcessamento(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toThrow();

    expect(
      transacao.operacaoPagamento.updateMany,
    ).not.toHaveBeenCalled();

    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('deve impedir reiniciar pagamento CONFIRMADO', async () => {
    transacao.operacaoPagamento.findUnique
      .mockReset()
      .mockResolvedValue(criarRegistro('CONFIRMADO'));

    await expect(
      service.iniciarProcessamento(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(
      transacao.operacaoPagamento.updateMany,
    ).not.toHaveBeenCalled();
  });

  it('deve evitar segunda atualizacao em concorrencia', async () => {
    transacao.operacaoPagamento.updateMany
      .mockResolvedValue({ count: 0 });

    const resultado = await service.iniciarProcessamento(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(resultado.estado).toBe('PROCESSANDO');

    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('deve propagar falha de auditoria na transacao', async () => {
    auditoria.registrar.mockRejectedValue(
      new Error('Falha simulada na auditoria'),
    );

    await expect(
      service.iniciarProcessamento(
        empresaId,
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toThrow('Falha simulada na auditoria');

    expect(
      transacao.operacaoPagamento.updateMany,
    ).toHaveBeenCalled();
  });
});
