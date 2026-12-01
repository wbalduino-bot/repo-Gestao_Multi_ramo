import { DestinoProducao } from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import { ProducaoService } from './producao.service.js';

describe('ProducaoService - fila', () => {
  function preparar() {
    const findMany = vi.fn();

    const prisma = {
      itemPedido: { findMany },
    } as unknown as PrismaService;

    return {
      findMany,
      service: new ProducaoService(prisma),
    };
  }

  function itemExemplo() {
    return {
      id: 'item-1',
      quantidade: {
        toString: () => '2.000',
      },
      observacao: 'Sem cebola',
      status: 'PENDENTE',
      criadoEm: new Date(
        '2026-11-28T20:00:00.000Z',
      ),

      produto: {
        nome: 'Hamburguer artesanal',
      },

      pedido: {
        id: 'pedido-1',
        criadoEm: new Date(
          '2026-11-28T19:59:00.000Z',
        ),
        lancadoPor: {
          nome: 'Atendente',
        },
        comanda: {
          id: 'comanda-1',
          mesa: {
            numero: 1,
            nome: null,
          },
          abertaPor: {
            nome: 'Henrique',
          },
        },
      },
    };
  }

  it('consulta somente a empresa autenticada', async () => {
    const { findMany, service } = preparar();

    findMany.mockResolvedValue([itemExemplo()]);

    const resultado = await service.consultarFila(
      'empresa-a',
      1,
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          empresaId: 'empresa-a',

          // Somente itens que exigem preparo entram na fila.
          destinoProducao: {
            in: [
              DestinoProducao.CHURRASQUEIRA,
              DestinoProducao.COZINHA,
            ],
          },

          status: {
            in: [
              'PENDENTE',
              'EM_PREPARO',
              'PRONTO',
            ],
          },

          pedido: {
            is: expect.objectContaining({
              status: {
                not: 'CANCELADO',
              },
              comanda: {
                is: {
                  status: 'ABERTA',
                },
              },
            }),
          },
        }),
      }),
    );

    expect(resultado.itens).toHaveLength(1);
    expect(resultado.itens[0].mesaNumero).toBe(1);
    expect(resultado.itens[0].operadorAbertura)
      .toBe('Henrique');
    expect(resultado.itens[0].quantidade)
      .toBe('2.000');
  });

  it('nao apresenta precos nem custos', async () => {
    const { findMany, service } = preparar();

    findMany.mockResolvedValue([itemExemplo()]);

    const resultado = await service.consultarFila(
      'empresa-a',
      1,
    );

    const consulta = findMany.mock.calls[0][0];

    expect(consulta.select).not.toHaveProperty(
      'custoUnitario',
    );
    expect(consulta.select).not.toHaveProperty(
      'precoUnitario',
    );

    expect(resultado.itens[0]).not.toHaveProperty(
      'custoUnitario',
    );
    expect(resultado.itens[0]).not.toHaveProperty(
      'precoUnitario',
    );
  });

  it('informa quando existe proxima pagina', async () => {
    const { findMany, service } = preparar();

    findMany.mockResolvedValue(
      Array.from(
        { length: 51 },
        (_, indice) => ({
          ...itemExemplo(),
          id: `item-${indice}`,
        }),
      ),
    );

    const resultado = await service.consultarFila(
      'empresa-a',
      2,
    );

    expect(resultado.itens).toHaveLength(50);
    expect(resultado.temProximaPagina).toBe(true);
    expect(resultado.pagina).toBe(2);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 50,
        take: 51,
      }),
    );
  });

  it('rejeita paginas invalidas', async () => {
    const { findMany, service } = preparar();

    await expect(
      service.consultarFila('empresa-a', 0),
    ).rejects.toThrow();

    await expect(
      service.consultarFila('empresa-a', 10001),
    ).rejects.toThrow();

    expect(findMany).not.toHaveBeenCalled();
  });
});
