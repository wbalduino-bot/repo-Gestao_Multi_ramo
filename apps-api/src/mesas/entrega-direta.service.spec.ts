import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import {
  DestinoProducao,
  ResultadoAuditoria,
  StatusItemPedido,
  TipoAtorAuditoria,
} from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';

import { EntregaDiretaService } from './entrega-direta.service.js';

/**
 * Testes unitarios da entrega direta.
 *
 * O Prisma e a auditoria sao simulados.
 * Nenhuma conexao real com PostgreSQL e utilizada.
 *
 * A ordem das consultas SQL representa os bloqueios:
 * 1. Comanda.
 * 2. ItemPedido.
 */
describe('EntregaDiretaService - confirmarEntrega', () => {
  const EMPRESA = 'empresa-1';
  const OPERADOR = 'operador-1';
  const COMANDA = 'comanda-1';
  const ITEM = 'item-1';
  const PEDIDO = 'pedido-1';

  interface Opcoes {
    usuarioAtivo?: boolean;
    statusComanda?: string | null;
    itemPresente?: boolean;
    destino?: DestinoProducao;
    statusItem?: StatusItemPedido;
    pedidoPresente?: boolean;
    pedidoCancelado?: boolean;
    quantidadeAtualizada?: number;
  }

  /**
   * Monta a transacao simulada e permite modificar
   * somente as condicoes relevantes para cada teste.
   */
  function preparar(opcoes: Opcoes = {}) {
    const comandas =
      opcoes.statusComanda === null
        ? []
        : [{
            id: COMANDA,
            status: opcoes.statusComanda ?? 'ABERTA',
          }];

    const itens =
      opcoes.itemPresente === false
        ? []
        : [{
            id: ITEM,
            pedidoId: PEDIDO,
            status:
              opcoes.statusItem ??
              StatusItemPedido.PENDENTE,
            destinoProducao:
              opcoes.destino ??
              DestinoProducao.ENTREGA_DIRETA,
          }];

    const pedido =
      opcoes.pedidoPresente === false
        ? null
        : {
            id: PEDIDO,
            status:
              opcoes.pedidoCancelado === true
                ? 'CANCELADO'
                : 'REGISTRADO',
          };

    const tx = {
      recebimentoManualComanda: { findFirst: vi.fn().mockResolvedValue(null) },
      usuario: {
        findFirst: vi.fn().mockResolvedValue(
          opcoes.usuarioAtivo === false
            ? null
            : { id: OPERADOR },
        ),
      },

      $queryRaw: vi.fn()
        .mockResolvedValueOnce(comandas)
        .mockResolvedValueOnce(itens),

      pedido: {
        findFirst: vi.fn().mockResolvedValue(pedido),
      },

      itemPedido: {
        updateMany: vi.fn().mockResolvedValue({
          count: opcoes.quantidadeAtualizada ?? 1,
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn(
        async (
          executar: (
            banco: typeof tx,
          ) => Promise<unknown>,
        ) => executar(tx),
      ),
    };

    const auditoria = {
      registrar: vi.fn().mockResolvedValue(undefined),
    };

    const service = new EntregaDiretaService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );

    function confirmar() {
      return service.confirmarEntrega(
        EMPRESA,
        OPERADOR,
        COMANDA,
        ITEM,
      );
    }

    return {
      tx,
      prisma,
      auditoria,
      service,
      confirmar,
    };
  }

  it('confirma entrega direta pendente e audita', async () => {
    const {
      tx,
      prisma,
      auditoria,
      confirmar,
    } = preparar();

    const resultado = await confirmar();

    expect(resultado).toEqual({
      itemId: ITEM,
      pedidoId: PEDIDO,
      comandaId: COMANDA,
      destinoProducao:
        DestinoProducao.ENTREGA_DIRETA,
      statusAnterior: StatusItemPedido.PENDENTE,
      status: StatusItemPedido.ENTREGUE,
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(tx.usuario.findFirst).toHaveBeenCalledWith({
      where: {
        id: OPERADOR,
        empresaId: EMPRESA,
        ativo: true,
      },
      select: {
        id: true,
      },
    });

    expect(tx.pedido.findFirst).toHaveBeenCalledWith({
      where: {
        id: PEDIDO,
        empresaId: EMPRESA,
        comandaId: COMANDA,
      },
      select: {
        id: true,
        status: true,
      },
    });

    expect(tx.itemPedido.updateMany).toHaveBeenCalledWith({
      where: {
        id: ITEM,
        empresaId: EMPRESA,
        pedidoId: PEDIDO,
        destinoProducao:
          DestinoProducao.ENTREGA_DIRETA,
        status: StatusItemPedido.PENDENTE,
      },
      data: {
        status: StatusItemPedido.ENTREGUE,
      },
    });

    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId: EMPRESA,
        atorId: OPERADOR,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'COMANDAS',
        acao: 'CONFIRMAR_ENTREGA_DIRETA',
        entidade: 'ITEM_PEDIDO',
        entidadeId: ITEM,
        resultado: ResultadoAuditoria.SUCESSO,
        dadosAnteriores: {
          status: StatusItemPedido.PENDENTE,
        },
        dadosPosteriores: {
          status: StatusItemPedido.ENTREGUE,
        },
      }),
      tx,
    );
  });

  it('bloqueia operador inativo ou de outra empresa', async () => {
    const { tx, auditoria, confirmar } = preparar({
      usuarioAtivo: false,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('nao encontra comanda de outra empresa', async () => {
    const { tx, auditoria, confirmar } = preparar({
      statusComanda: null,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(NotFoundException);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('bloqueia entrega em comanda fechada', async () => {
    const { tx, confirmar } = preparar({
      statusComanda: 'FECHADA',
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(ConflictException);

    // Nao adquire bloqueio do item apos detectar
    // que a comanda ja esta fechada.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
  });

  it('nao encontra item de outra empresa', async () => {
    const { tx, confirmar } = preparar({
      itemPresente: false,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(NotFoundException);

    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
  });

  it('nao encontra item de outra comanda', async () => {
    const { tx, confirmar } = preparar({
      pedidoPresente: false,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(NotFoundException);

    expect(tx.pedido.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          empresaId: EMPRESA,
          comandaId: COMANDA,
          id: PEDIDO,
        }),
      }),
    );

    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
  });

  it('bloqueia entrega de pedido cancelado', async () => {
    const { tx, confirmar } = preparar({
      pedidoCancelado: true,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(ConflictException);

    expect(tx.itemPedido.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    DestinoProducao.CHURRASQUEIRA,
    DestinoProducao.COZINHA,
  ])(
    'bloqueia entrega direta de item %s',
    async (destino) => {
      const { tx, auditoria, confirmar } = preparar({
        destino,
      });

      await expect(confirmar())
        .rejects.toBeInstanceOf(ConflictException);

      expect(tx.itemPedido.updateMany)
        .not.toHaveBeenCalled();

      expect(auditoria.registrar)
        .not.toHaveBeenCalled();
    },
  );

  it.each([
    StatusItemPedido.EM_PREPARO,
    StatusItemPedido.PRONTO,
    StatusItemPedido.ENTREGUE,
    StatusItemPedido.CANCELADO,
  ])(
    'rejeita item com estado %s',
    async (statusItem) => {
      const { tx, confirmar } = preparar({
        statusItem,
      });

      await expect(confirmar())
        .rejects.toBeInstanceOf(ConflictException);

      expect(tx.itemPedido.updateMany)
        .not.toHaveBeenCalled();
    },
  );

  it('rejeita alteracao quando o estado mudou', async () => {
    const { tx, auditoria, confirmar } = preparar({
      quantidadeAtualizada: 0,
    });

    await expect(confirmar())
      .rejects.toBeInstanceOf(ConflictException);

    expect(tx.itemPedido.updateMany).toHaveBeenCalledTimes(1);

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('rejeita uma segunda confirmacao do mesmo item', async () => {
    const { tx, confirmar } = preparar();

    // Primeira entrega: PENDENTE -> ENTREGUE.
    await expect(confirmar()).resolves.toMatchObject({
      status: StatusItemPedido.ENTREGUE,
    });

    // Simula uma nova leitura do banco apos a entrega.
    // O segundo atendimento encontra o item ENTREGUE.
    tx.$queryRaw
      .mockResolvedValueOnce([{
        id: COMANDA,
        status: 'ABERTA',
      }])
      .mockResolvedValueOnce([{
        id: ITEM,
        pedidoId: PEDIDO,
        status: StatusItemPedido.ENTREGUE,
        destinoProducao:
          DestinoProducao.ENTREGA_DIRETA,
      }]);

    await expect(confirmar())
      .rejects.toBeInstanceOf(ConflictException);

    // Apenas a primeira chamada realizou uma escrita.
    expect(tx.itemPedido.updateMany).toHaveBeenCalledTimes(1);
  });

  it('mantem a ordem dos bloqueios e o filtro empresarial', async () => {
    const { tx, confirmar } = preparar();

    await confirmar();

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);

    /*
     * Cada template SQL recebe primeiro seus textos,
     * seguidos pelos parametros interpolados.
     *
     * Verificamos a ordem de bloqueio sem depender
     * de formatacao ou espacos do codigo SQL.
     */
    const chamadas = tx.$queryRaw.mock.calls;

    expect(chamadas[0].slice(1)).toEqual([
      EMPRESA,
      COMANDA,
    ]);

    expect(chamadas[1].slice(1)).toEqual([
      EMPRESA,
      ITEM,
    ]);

    const sqlComanda = Array.from(
      chamadas[0][0] as readonly string[],
    ).join(' ');

    const sqlItem = Array.from(
      chamadas[1][0] as readonly string[],
    ).join(' ');

    expect(sqlComanda).toContain('FROM "Comanda"');
    expect(sqlItem).toContain('FROM "ItemPedido"');

    expect(sqlComanda).toContain('FOR UPDATE');
    expect(sqlItem).toContain('FOR UPDATE');

    expect(sqlComanda).toContain('"empresaId"');
    expect(sqlItem).toContain('"empresaId"');
  });

  it('propaga falha de auditoria na transacao', async () => {
    const {
      prisma,
      tx,
      auditoria,
      confirmar,
    } = preparar();

    auditoria.registrar.mockRejectedValueOnce(
      new Error('Falha simulada na auditoria'),
    );

    await expect(confirmar())
      .rejects.toThrow('Falha simulada na auditoria');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(tx.itemPedido.updateMany)
      .toHaveBeenCalledTimes(1);

    expect(auditoria.registrar)
      .toHaveBeenCalledTimes(1);

    /*
     * Este teste garante propagacao da falha.
     * O rollback real precisa ser confirmado
     * posteriormente no PostgreSQL descartavel.
     */
  });
});
