import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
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

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import type {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

import {
  CancelamentoComandaService,
} from './cancelamento-comanda.service.js';

/**
 * Homologa o cancelamento sem iniciar
 * PostgreSQL ou criar vendas ficticias.
 *
 * Os locks e o rollback reais serao
 * verificados posteriormente em E2E.
 */
describe('CancelamentoComandaService', () => {
  const EMPRESA =
    '11111111-1111-4111-8111-111111111111';

  const USUARIO =
    '22222222-2222-4222-8222-222222222222';

  const COMANDA =
    '33333333-3333-4333-8333-333333333333';

  const MESA =
    '44444444-4444-4444-8444-444444444444';

  const DATA = new Date(
    '2026-11-30T15:00:00Z',
  );

  const tx = {
      recebimentoManualComanda: { findFirst: vi.fn().mockResolvedValue(null) },
    usuario: {
      findFirst: vi.fn(),
    },
    $queryRaw: vi.fn(),
    pedido: {
      count: vi.fn(),
    },
    comanda: {
      updateMany: vi.fn(),
    },

    /*
     * Estes modelos nao devem participar
     * de um cancelamento sem pedidos.
     */
    venda: {
      create: vi.fn(),
    },
    itemVenda: {
      create: vi.fn(),
    },
    saldoEstoque: {
      updateMany: vi.fn(),
    },
    loteEstoque: {
      update: vi.fn(),
    },
    movimentacaoEstoque: {
      create: vi.fn(),
    },
    mesa: {
      updateMany: vi.fn(),
    },
  };

  const banco = {
    $transaction: vi.fn(),
  };

  const auditoria = {
    registrar: vi.fn(),
  };

  const service =
    new CancelamentoComandaService(
      banco as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );

  function comanda(
    alteracoes: Record<string, unknown> = {},
  ) {
    return {
      id: COMANDA,
      mesaId: MESA,
      status: 'ABERTA',
      vendaId: null,
      encerradaPorId: null,
      encerradaEm: null,
      ...alteracoes,
    };
  }

  function cancelar(id = COMANDA) {
    return service.cancelar(
      EMPRESA,
      USUARIO,
      id,
    );
  }

  /*
   * Nenhum cancelamento pode produzir
   * efeitos financeiros ou de estoque.
   */
  function esperarSemEfeitosComerciais() {
    expect(tx.venda.create)
      .not.toHaveBeenCalled();

    expect(tx.itemVenda.create)
      .not.toHaveBeenCalled();

    expect(tx.saldoEstoque.updateMany)
      .not.toHaveBeenCalled();

    expect(tx.loteEstoque.update)
      .not.toHaveBeenCalled();

    expect(tx.movimentacaoEstoque.create)
      .not.toHaveBeenCalled();

    expect(tx.mesa.updateMany)
      .not.toHaveBeenCalled();
  }

  function esperarFalhaAuditada() {
    expect(auditoria.registrar)
      .toHaveBeenLastCalledWith(
        expect.objectContaining({
          empresaId: EMPRESA,
          atorId: USUARIO,
          modulo: 'COMANDAS',
          acao: 'CANCELAR',
          entidadeId: COMANDA,
          resultado:
            ResultadoAuditoria.FALHA,
        }),
      );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    tx.recebimentoManualComanda.findFirst.mockResolvedValue(null);

    banco.$transaction.mockImplementation(
      async (
        callback: (
          cliente: typeof tx,
        ) => Promise<unknown>,
      ) => callback(tx),
    );

    tx.usuario.findFirst.mockResolvedValue({
      id: USUARIO,
    });

    tx.$queryRaw.mockResolvedValue([
      comanda(),
    ]);

    tx.pedido.count.mockResolvedValue(0);

    tx.comanda.updateMany.mockResolvedValue({
      count: 1,
    });

    auditoria.registrar.mockResolvedValue(
      undefined,
    );
  });

  it('cancela comanda vazia sem gerar venda ou movimentar estoque', async () => {
    const resultado = await cancelar();

    expect(resultado).toEqual({
      comandaId: COMANDA,
      mesaId: MESA,
      status: 'CANCELADA',
      vendaId: null,
      encerradaEm: expect.any(Date),
    });

    expect(banco.$transaction)
      .toHaveBeenCalledExactlyOnceWith(
        expect.any(Function),
        {
          isolationLevel:
            Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5000,
          timeout: 30000,
        },
      );

    expect(tx.usuario.findFirst)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: USUARIO,
          empresaId: EMPRESA,
          ativo: true,
        },
        select: {
          id: true,
        },
      });

    expect(tx.comanda.updateMany)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          id: COMANDA,
          empresaId: EMPRESA,
          status: 'ABERTA',
          vendaId: null,
          encerradaPorId: null,
          encerradaEm: null,
          pedidos: {
            none: {},
          },
        },
        data: {
          status: 'CANCELADA',
          encerradaPorId: USUARIO,
          encerradaEm: resultado.encerradaEm,
        },
      });

    expect(auditoria.registrar)
      .toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          empresaId: EMPRESA,
          atorId: USUARIO,
          tipoAtor:
            TipoAtorAuditoria.USUARIO_EMPRESA,
          modulo: 'COMANDAS',
          acao: 'CANCELAR',
          entidade: 'COMANDA',
          entidadeId: COMANDA,
          resultado:
            ResultadoAuditoria.SUCESSO,
          metadados: {
            motivo: 'SEM_PEDIDOS',
            quantidadePedidos: 0,
            vendaGerada: false,
            estoqueMovimentado: false,
          },
        }),
        tx,
      );

    esperarSemEfeitosComerciais();
  });

  it('bloqueia a comanda antes de consultar pedidos e atualizar o estado', async () => {
    await cancelar();

    expect(tx.$queryRaw)
      .toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        EMPRESA,
        COMANDA,
      );

    // Recupera os fragmentos da consulta SQL parametrizada.
    const partes =
      tx.$queryRaw.mock.calls[0][0] as TemplateStringsArray;

    const sql = partes.join('?');

    expect(sql).toContain('FROM "Comanda"');
    expect(sql).toContain('FOR UPDATE');

    expect(tx.pedido.count)
      .toHaveBeenCalledExactlyOnceWith({
        where: {
          empresaId: EMPRESA,
          comandaId: COMANDA,
        },
      });

    expect(
      tx.$queryRaw.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.pedido.count.mock.invocationCallOrder[0],
    );

    expect(
      tx.pedido.count.mock.invocationCallOrder[0],
    ).toBeLessThan(
      tx.comanda.updateMany.mock.invocationCallOrder[0],
    );

    expect(
      tx.comanda.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      auditoria.registrar.mock.invocationCallOrder[0],
    );
  });

  it('rejeita UUID invalido antes de iniciar transacao', async () => {
    await expect(
      cancelar('comanda-invalida'),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(banco.$transaction)
      .not.toHaveBeenCalled();
  });

  it('normaliza UUID antes de consultar a comanda', async () => {
    const id =
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    tx.$queryRaw.mockResolvedValue([
      comanda({ id }),
    ]);

    await cancelar(id.toUpperCase());

    expect(tx.$queryRaw)
      .toHaveBeenCalledWith(
        expect.anything(),
        EMPRESA,
        id,
      );
  });

  it.each([
    null,
    { id: 'outro-usuario' },
  ])(
    'rejeita usuario nao autorizado: %j',
    async usuario => {
      tx.usuario.findFirst
        .mockResolvedValue(usuario);

      await expect(
        cancelar(),
      ).rejects.toBeInstanceOf(
        ForbiddenException,
      );

      expect(tx.$queryRaw)
        .not.toHaveBeenCalled();

      expect(tx.comanda.updateMany)
        .not.toHaveBeenCalled();

      expect(auditoria.registrar)
        .not.toHaveBeenCalled();
    },
  );

  it('rejeita comanda inexistente ou de outra empresa', async () => {
    tx.$queryRaw.mockResolvedValue([]);

    await expect(
      cancelar(),
    ).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('rejeita identificador divergente retornado pelo banco', async () => {
    tx.$queryRaw.mockResolvedValue([
      comanda({ id: 'outra-comanda' }),
    ]);

    await expect(
      cancelar(),
    ).rejects.toBeInstanceOf(
      NotFoundException,
    );

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();
  });

  it.each([1, 3])(
    'bloqueia comanda com %s pedidos historicos',
    async quantidade => {
      tx.pedido.count
        .mockResolvedValue(quantidade);

      await expect(
        cancelar(),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          codigo: 'COMANDA_POSSUI_PEDIDOS',
        }),
      });

      expect(tx.comanda.updateMany)
        .not.toHaveBeenCalled();

      esperarFalhaAuditada();
      esperarSemEfeitosComerciais();
    },
  );

  it('bloqueia comanda comercialmente encerrada', async () => {
    tx.$queryRaw.mockResolvedValue([
      comanda({
        status: 'ENCERRADA',
      }),
    ]);

    await expect(
      cancelar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();
  });

  it('bloqueia comanda vinculada a venda', async () => {
    tx.$queryRaw.mockResolvedValue([
      comanda({
        vendaId: 'venda-1',
      }),
    ]);

    await expect(
      cancelar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();
  });

  it('recupera cancelamento anterior do mesmo operador', async () => {
    tx.$queryRaw.mockResolvedValue([
      comanda({
        status: 'CANCELADA',
        encerradaPorId: USUARIO,
        encerradaEm: DATA,
      }),
    ]);

    const resultado = await cancelar();

    expect(resultado).toEqual({
      comandaId: COMANDA,
      mesaId: MESA,
      status: 'CANCELADA',
      vendaId: null,
      encerradaEm: DATA,
    });

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();

    esperarSemEfeitosComerciais();
  });

  it.each([
    {
      status: 'CANCELADA',
      encerradaPorId: 'outro-usuario',
      encerradaEm: DATA,
    },
    {
      status: 'CANCELADA',
      encerradaPorId: USUARIO,
      encerradaEm: null,
    },
    {
      status: 'ABERTA',
      encerradaPorId: USUARIO,
    },
    {
      status: 'ABERTA',
      encerradaEm: DATA,
    },
  ])(
    'rejeita cancelamento com estado inconsistente: %j',
    async alteracoes => {
      tx.$queryRaw.mockResolvedValue([
        comanda(alteracoes),
      ]);

      await expect(
        cancelar(),
      ).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(tx.comanda.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejeita cancelamento anterior com historico de pedidos', async () => {
    tx.$queryRaw.mockResolvedValue([
      comanda({
        status: 'CANCELADA',
        encerradaPorId: USUARIO,
        encerradaEm: DATA,
      }),
    ]);

    tx.pedido.count.mockResolvedValue(1);

    await expect(
      cancelar(),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        codigo: 'COMANDA_POSSUI_PEDIDOS',
      }),
    });

    expect(tx.comanda.updateMany)
      .not.toHaveBeenCalled();
  });

  it('rejeita atualizacao que nao afetou uma comanda', async () => {
    tx.comanda.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      cancelar(),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );

    esperarFalhaAuditada();
    esperarSemEfeitosComerciais();
  });

  it('propaga falha de gravacao sem confirmar cancelamento', async () => {
    const erro = new Error(
      'Falha simulada na atualizacao.',
    );

    tx.comanda.updateMany
      .mockRejectedValue(erro);

    await expect(
      cancelar(),
    ).rejects.toBe(erro);

    esperarFalhaAuditada();
  });

  it('propaga falha da auditoria transacional', async () => {
    const erro = new Error(
      'Falha simulada na auditoria.',
    );

    auditoria.registrar
      .mockRejectedValueOnce(erro);

    await expect(
      cancelar(),
    ).rejects.toBe(erro);

    expect(auditoria.registrar)
      .toHaveBeenCalledTimes(2);

    esperarFalhaAuditada();
  });

  it('preserva erro original quando auditoria de falha estiver indisponivel', async () => {
    const erro = new Error(
      'Falha comercial original.',
    );

    tx.comanda.updateMany
      .mockRejectedValue(erro);

    auditoria.registrar
      .mockRejectedValue(
        new Error('Auditoria indisponivel.'),
      );

    await expect(
      cancelar(),
    ).rejects.toBe(erro);
  });

  it.each([
    'P2034',
    'P2028',
  ])(
    'trata conflito Prisma %s sem repetir a transacao',
    async code => {
      banco.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Conflito simulado.',
          {
            code,
            clientVersion: '6.19.3',
          },
        ),
      );

      await expect(
        cancelar(),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          codigo:
            'CANCELAMENTO_NAO_CONFIRMADO',
        }),
      });

      expect(banco.$transaction)
        .toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    '40P01',
    '40001',
  ])(
    'trata conflito SQL %s sem repetir o cancelamento',
    async code => {
      banco.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Conflito SQL simulado.',
          {
            code: 'P2010',
            clientVersion: '6.19.3',
            meta: { code },
          },
        ),
      );

      await expect(
        cancelar(),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          codigo:
            'CANCELAMENTO_NAO_CONFIRMADO',
        }),
      });

      expect(banco.$transaction)
        .toHaveBeenCalledTimes(1);
    },
  );
});
