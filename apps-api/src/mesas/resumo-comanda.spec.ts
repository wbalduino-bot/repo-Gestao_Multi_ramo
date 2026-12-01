import { NotFoundException } from '@nestjs/common';
import { DestinoProducao, Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PedidosService } from './pedidos.service.js';

/**
 * Simula o Prisma para testar o resumo sem alterar
 * comandas ou pedidos de nenhuma empresa.
 */
function prepararServico(comanda: unknown) {
  const findFirst = vi.fn().mockResolvedValue(comanda);

  const prisma = {
    comanda: { findFirst },
  } as unknown as PrismaService;

  const auditoria = {} as AuditoriaService;

  return {
    service: new PedidosService(prisma, auditoria),
    findFirst,
  };
}

function item(
  id: string,
  subtotal: string,
  status: 'PENDENTE' | 'CANCELADO' = 'PENDENTE',
  destinoProducao: DestinoProducao =
    DestinoProducao.ENTREGA_DIRETA,
) {
  return {
    id,
    produtoId: 'produto-teste',
    produto: { nome: 'Produto de teste' },
    quantidade: new Prisma.Decimal('1'),
    precoUnitario: new Prisma.Decimal(subtotal),
    subtotal: new Prisma.Decimal(subtotal),
    observacao: null,
    status,
    destinoProducao,
  };
}

describe('Resumo de consumo da comanda', () => {
  it('soma pedidos e preserva os itens cancelados no historico', async () => {
    const { service, findFirst } = prepararServico({
      id: 'comanda-teste',
      mesaId: 'mesa-teste',
      status: 'ABERTA',
      abertaEm: new Date('2026-11-28T12:00:00Z'),
      encerradaEm: null,
      mesa: { numero: 1, nome: null },
      empresa: { nome: 'Empresa de teste' },
      abertaPor: { nome: 'Operador de teste' },
      pedidos: [
        {
          id: 'pedido-1',
          status: 'REGISTRADO',
          criadoEm: new Date('2026-11-28T12:05:00Z'),
          itens: [
            item('item-1', '17.80'),
            item('item-2', '8.00', 'CANCELADO'),
          ],
        },
        {
          id: 'pedido-2',
          status: 'REGISTRADO',
          criadoEm: new Date('2026-11-28T12:10:00Z'),
          itens: [item('item-3', '12.50')],
        },
        {
          id: 'pedido-3',
          status: 'CANCELADO',
          criadoEm: new Date('2026-11-28T12:15:00Z'),
          itens: [item('item-4', '40.00')],
        },
      ],
    });

    const resumo = await service.consultarResumo(
      'empresa-teste',
      'comanda-teste',
    );

    expect(resumo.total).toBe('30.30');
    expect(resumo.nomeEmpresa).toBe('Empresa de teste');
    expect(resumo.operadorAbertura).toBe('Operador de teste');
    expect(resumo.pedidos).toHaveLength(3);
    expect(resumo.pedidos[0].total).toBe('17.80');
    expect(resumo.pedidos[1].total).toBe('12.50');
    expect(resumo.pedidos[2].total).toBe('0.00');

    expect(
      resumo.pedidos[0].itens[1].incluidoNoTotal,
    ).toBe(false);

    // Custos nao podem aparecer na resposta operacional.
    expect(JSON.stringify(resumo)).not.toContain('custoUnitario');

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'comanda-teste',
          empresaId: 'empresa-teste',
        },
      }),
    );
  });

  it('retorna o destino historico do item sem depender do cadastro atual', async () => {
    const itemChurrasqueira = {
      ...item(
        'item-churrasqueira',
        '30.00',
        'PENDENTE',
        DestinoProducao.CHURRASQUEIRA,
      ),
      // Simula uma alteracao posterior no cadastro do produto.
      produto: {
        nome: 'Espetinho',
        destinoProducao: DestinoProducao.ENTREGA_DIRETA,
      },
      custoUnitario: new Prisma.Decimal('10.00'),
    };

    const itemEntregaDireta = {
      ...item(
        'item-bebida',
        '4.99',
        'PENDENTE',
        DestinoProducao.ENTREGA_DIRETA,
      ),
      produto: {
        nome: 'Bebida',
        destinoProducao: DestinoProducao.COZINHA,
      },
    };

    const itemCozinha = item(
      'item-cozinha',
      '15.00',
      'CANCELADO',
      DestinoProducao.COZINHA,
    );

    const { service, findFirst } = prepararServico({
      id: 'comanda-teste',
      mesaId: 'mesa-teste',
      status: 'ABERTA',
      abertaEm: new Date('2026-11-28T12:00:00Z'),
      encerradaEm: null,
      mesa: { numero: 1, nome: null },
      empresa: { nome: 'Empresa de teste' },
      abertaPor: { nome: 'Operador de teste' },
      pedidos: [
        {
          id: 'pedido-misto',
          status: 'REGISTRADO',
          criadoEm: new Date('2026-11-28T12:05:00Z'),
          itens: [
            itemChurrasqueira,
            itemEntregaDireta,
            itemCozinha,
          ],
        },
      ],
    });

    const resumo = await service.consultarResumo(
      'empresa-teste',
      'comanda-teste',
    );

    const itens = resumo.pedidos[0].itens;

    // O destino deve refletir o historico do pedido,
    // mesmo quando o cadastro atual possui outro destino.
    expect(itens.map((registro) => registro.destinoProducao))
      .toEqual([
        DestinoProducao.CHURRASQUEIRA,
        DestinoProducao.ENTREGA_DIRETA,
        DestinoProducao.COZINHA,
      ]);

    // A exposicao do destino nao altera valores financeiros.
    expect(resumo.total).toBe('34.99');
    expect(resumo.pedidos[0].total).toBe('34.99');
    expect(itens[2].incluidoNoTotal).toBe(false);
    expect(itens[2].status).toBe('CANCELADO');

    // Custos internos continuam protegidos.
    expect(JSON.stringify(resumo)).not.toContain('custoUnitario');

    // Confere que a consulta usa o destino do ItemPedido,
    // mantendo apenas o nome na selecao do Produto.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'comanda-teste',
          empresaId: 'empresa-teste',
        },
        select: expect.objectContaining({
          pedidos: expect.objectContaining({
            select: expect.objectContaining({
              itens: expect.objectContaining({
                select: expect.objectContaining({
                  destinoProducao: true,
                  produto: {
                    select: {
                      nome: true,
                    },
                  },
                }),
              }),
            }),
          }),
        }),
      }),
    );

    const consulta = findFirst.mock.calls[0][0];
    expect(consulta.select.pedidos.select.itens.select)
      .not.toHaveProperty('custoUnitario');
  });

  it('rejeita comanda inexistente ou de outra empresa', async () => {
    const { service } = prepararServico(null);

    await expect(
      service.consultarResumo(
        'empresa-a',
        'comanda-de-outra-empresa',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('retorna total zero quando nao ha pedidos', async () => {
    const { service } = prepararServico({
      id: 'comanda-vazia',
      mesaId: 'mesa-teste',
      status: 'ABERTA',
      abertaEm: new Date('2026-11-28T12:00:00Z'),
      encerradaEm: null,
      mesa: { numero: 1, nome: null },
      empresa: { nome: 'Empresa de teste' },
      abertaPor: { nome: 'Operador de teste' },
      pedidos: [],
    });

    const resumo = await service.consultarResumo(
      'empresa-teste',
      'comanda-vazia',
    );

    expect(resumo.total).toBe('0.00');
    expect(resumo.pedidos).toEqual([]);
  });
});
