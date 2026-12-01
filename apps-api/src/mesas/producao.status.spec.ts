import { DestinoProducao } from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ProducaoService } from './producao.service.js';

describe('ProducaoService - atualizarStatusItem', () => {
  function preparar(
    statusAtual = 'PENDENTE',
    statusComanda = 'ABERTA',
    destino: DestinoProducao = DestinoProducao.CHURRASQUEIRA,
  ) {
    const tx = {
      recebimentoManualComanda: { findFirst: vi.fn().mockResolvedValue(null) },
      usuario: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'usuario-1',
        }),
      },
      itemPedido: {
        findFirst: vi.fn().mockResolvedValue({
          pedido: { comandaId: 'comanda-1' },
        }),
        updateMany: vi.fn().mockResolvedValue({
          count: 1,
        }),
        findMany: vi.fn().mockResolvedValue([
          {
            status: 'EM_PREPARO',
            destinoProducao: DestinoProducao.CHURRASQUEIRA,
          },
        ]),
      },
      pedido: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pedido-1',
          status: 'REGISTRADO',
        }),
        updateMany: vi.fn().mockResolvedValue({
          count: 1,
        }),
      },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{
          id: 'comanda-1',
          status: statusComanda,
        }])
        .mockResolvedValueOnce([{
          id: 'item-1',
          pedidoId: 'pedido-1',
          status: statusAtual,
          destinoProducao: destino,
        }]),
    };

    const prisma = {
      $transaction: vi.fn(
        async (
          executar: (banco: typeof tx) => Promise<unknown>,
        ) => executar(tx),
      ),
    };

    const auditoria = {
      registrar: vi.fn().mockResolvedValue(undefined),
    };

    const service = new ProducaoService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );

    return { tx, prisma, auditoria, service };
  }

  it('avanca PENDENTE para EM_PREPARO e audita', async () => {
    const { tx, auditoria, service } = preparar();

    const resultado = await service.atualizarStatusItem(
      'empresa-1',
      'usuario-1',
      'item-1',
      'PENDENTE',
      'EM_PREPARO',
    );

    expect(resultado.status).toBe('EM_PREPARO');
    expect(resultado.statusPedido).toBe('EM_PREPARO');

    expect(tx.itemPedido.updateMany)
      .toHaveBeenCalledWith({
        where: {
          id: 'item-1',
          empresaId: 'empresa-1',
          status: 'PENDENTE',
        },
        data: { status: 'EM_PREPARO' },
      });

    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId: 'empresa-1',
        atorId: 'usuario-1',
        modulo: 'PRODUCAO',
        entidade: 'ITEM_PEDIDO',
        entidadeId: 'item-1',
      }),
      tx,
    );
  });

  it.each([
    ['PENDENTE', 'EM_PREPARO'],
    ['EM_PREPARO', 'PRONTO'],
    ['PRONTO', 'ENTREGUE'],
  ] as const)(
    'permite %s para %s',
    async (anterior, seguinte) => {
      const { tx, service } = preparar(anterior);

      tx.itemPedido.findMany.mockResolvedValue([
        {
          status: seguinte,
          destinoProducao: DestinoProducao.CHURRASQUEIRA,
        },
      ]);

      const resultado = await service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        anterior,
        seguinte,
      );

      expect(resultado.status).toBe(seguinte);

      if (seguinte === 'ENTREGUE') {
        expect(resultado.statusPedido).toBe('CONCLUIDO');
      }
    },
  );


  // ============================================================
  // DESTINO HISTORICO E PROTECAO DA FILA
  // ============================================================

  it('permite iniciar preparo de item da cozinha', async () => {
    const { tx, service } = preparar(
      'PENDENTE',
      'ABERTA',
      DestinoProducao.COZINHA,
    );

    const resultado = await service.atualizarStatusItem(
      'empresa-1',
      'usuario-1',
      'item-1',
      'PENDENTE',
      'EM_PREPARO',
    );

    expect(resultado.status).toBe('EM_PREPARO');

    // Confirma que o item valido foi atualizado.
    expect(tx.itemPedido.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'item-1',
        empresaId: 'empresa-1',
        status: 'PENDENTE',
      },
      data: { status: 'EM_PREPARO' },
    });
  });

  it.each([
    ['PENDENTE', 'EM_PREPARO'],
    ['EM_PREPARO', 'PRONTO'],
    ['PRONTO', 'ENTREGUE'],
  ] as const)(
    'bloqueia entrega direta de %s para %s',
    async (anterior, seguinte) => {
      const { tx, auditoria, service } = preparar(
        anterior,
        'ABERTA',
        DestinoProducao.ENTREGA_DIRETA,
      );

      await expect(
        service.atualizarStatusItem(
          'empresa-1',
          'usuario-1',
          'item-1',
          anterior,
          seguinte,
        ),
      ).rejects.toThrow(
        'Este item nao exige preparo',
      );

      // A API nao pode alterar itens de entrega direta.
      expect(tx.itemPedido.updateMany)
        .not.toHaveBeenCalled();

      expect(tx.pedido.updateMany)
        .not.toHaveBeenCalled();

      expect(auditoria.registrar)
        .not.toHaveBeenCalled();
    },
  );


  // ============================================================
  // ESTADO AGREGADO DOS PEDIDOS MISTOS
  // ============================================================

  it.each([
    ['PRONTO', 'ENTREGUE', 'CONCLUIDO'],
    ['EM_PREPARO', 'PRONTO', 'EM_PREPARO'],
  ] as const)(
    'ignora bebida pendente ao avancar %s para %s',
    async (anterior, seguinte, esperado) => {
      const { tx, service } = preparar(anterior);

      // Simula um pedido com alimento e bebida.
      // A bebida permanece pendente porque nao possui
      // um fluxo de preparo na fila geral.
      tx.itemPedido.findMany.mockResolvedValue([
        {
          status: seguinte,
          destinoProducao: DestinoProducao.CHURRASQUEIRA,
        },
        {
          status: 'PENDENTE',
          destinoProducao: DestinoProducao.ENTREGA_DIRETA,
        },
      ]);

      const resultado = await service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        anterior,
        seguinte,
      );

      // A bebida nao impede o encerramento da producao.
      expect(resultado.statusPedido).toBe(esperado);

      // A consulta deve obter os destinos gravados nos
      // itens, nunca a classificacao atual dos produtos.
      expect(tx.itemPedido.findMany)
        .toHaveBeenCalledWith({
          where: {
            empresaId: 'empresa-1',
            pedidoId: 'pedido-1',
          },
          select: {
            status: true,
            destinoProducao: true,
          },
        });

      // Somente o item preparado sofre a transicao.
      expect(tx.itemPedido.updateMany)
        .toHaveBeenCalledTimes(1);

      expect(tx.itemPedido.updateMany)
        .toHaveBeenCalledWith({
          where: {
            id: 'item-1',
            empresaId: 'empresa-1',
            status: anterior,
          },
          data: {
            status: seguinte,
          },
        });

      // O estado agregado e gravado na mesma transacao.
      expect(tx.pedido.updateMany)
        .toHaveBeenCalledWith(
          expect.objectContaining({
            data: {
              status: esperado,
            },
          }),
        );
    },
  );

  it('impede pular uma etapa', async () => {
    const { prisma, service } = preparar();

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'ENTREGUE',
      ),
    ).rejects.toThrow();

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejeita estado desatualizado', async () => {
    const { tx, auditoria, service } =
      preparar('EM_PREPARO');

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'EM_PREPARO',
      ),
    ).rejects.toThrow();

    expect(tx.itemPedido.updateMany)
      .not.toHaveBeenCalled();

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('impede atualizar comanda encerrada', async () => {
    const { tx, service } =
      preparar('PENDENTE', 'ENCERRADA');

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'EM_PREPARO',
      ),
    ).rejects.toThrow();

    expect(tx.itemPedido.updateMany)
      .not.toHaveBeenCalled();
  });

  it('exige usuario ativo da empresa', async () => {
    const { tx, service } = preparar();

    tx.usuario.findFirst.mockResolvedValue(null);

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'EM_PREPARO',
      ),
    ).rejects.toThrow();

    expect(tx.itemPedido.updateMany)
      .not.toHaveBeenCalled();
  });

  it('nao atualiza pedido cancelado', async () => {
    const { tx, service } = preparar();

    tx.pedido.findFirst.mockResolvedValue({
      id: 'pedido-1',
      status: 'CANCELADO',
    });

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'EM_PREPARO',
      ),
    ).rejects.toThrow();

    expect(tx.itemPedido.updateMany)
      .not.toHaveBeenCalled();
  });

  it('propaga falha da auditoria', async () => {
    const { auditoria, service } = preparar();

    auditoria.registrar.mockRejectedValue(
      new Error('Falha simulada de auditoria'),
    );

    await expect(
      service.atualizarStatusItem(
        'empresa-1',
        'usuario-1',
        'item-1',
        'PENDENTE',
        'EM_PREPARO',
      ),
    ).rejects.toThrow(
      'Falha simulada de auditoria',
    );
  });
});
