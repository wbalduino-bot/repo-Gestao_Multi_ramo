import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { EstornosVendaService, identificarEstorno } from './estornos-venda.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';

const empresaId = '00000000-0000-4000-8000-000000000001';
const usuarioId = '00000000-0000-4000-8000-000000000002';
const vendaId = '00000000-0000-4000-8000-000000000003';
const itemId = '00000000-0000-4000-8000-000000000004';
const produtoId = '00000000-0000-4000-8000-000000000005';
const chaveOperacao = '00000000-0000-4000-8000-000000000006';
const D = (n: string) => new Prisma.Decimal(n);

// Identificadores ficticios utilizados exclusivamente
// nos testes unitarios de rastreabilidade.
const itemPedidoId = '00000000-0000-4000-8000-000000000008';
const movimentacaoId = '00000000-0000-4000-8000-000000000009';
const outraEmpresaId = '00000000-0000-4000-8000-000000000010';
const pedido = (quantidade = 1) => ({
  chaveOperacao,
  justificativa: 'Cliente devolveu produto em boas condicoes.',
  itens: [{ itemVendaId: itemId, quantidade }],
});

function contexto(perfil = 'GERENTE', quantidadeVendida = '2') {
  const tx = {
    usuario: { findFirst: vi.fn().mockResolvedValue({ id: usuarioId, perfil }) },
    estornoVenda: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(({ data }) => ({
        ...data, id: 'estorno-1', criadoEm: new Date('2026-11-16T12:00:00Z'),
      })),
    },
    venda: { findFirst: vi.fn().mockResolvedValue({
      id: vendaId, empresaId,
      comanda: null,
      subtotalOriginal: D('11.98'), total: D('11.38'),
      itens: [{ id: itemId, produtoId, quantidade: D(quantidadeVendida), subtotal: D('11.98') }],
    }) },
    itemEstornoVenda: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'item-estorno-1' }),
    },
    movimentacaoEstoque: {
      findMany: vi.fn().mockResolvedValue([{
        id: 'saida-1', lotes: [{ loteId: 'lote-original-1', quantidade: D(quantidadeVendida) }],
      }]),
      create: vi.fn().mockResolvedValue({ id: 'entrada-1' }),
    },
    saldoEstoque: {
      findFirst: vi.fn().mockResolvedValue({ id: 'saldo-1' }),
      update: vi.fn().mockResolvedValue({ quantidadeDisponivel: D('9.000') }),
    },
    loteEstoque: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    movimentacaoLoteEstoque: { create: vi.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: vi.fn().mockImplementation((callback) => callback(tx)),
    ...tx,
  };
  const auditoria = { registrar: vi.fn().mockResolvedValue({ id: 'auditoria-1' }) };
  const service = new EstornosVendaService(prisma as unknown as PrismaService,
    auditoria as unknown as AuditoriaService);
  return { service, prisma, tx, auditoria };
}

/**
 * Configura uma venda com rastreabilidade completa.
 *
 * Os mocks representam apenas dados ficticios e nao
 * realizam consultas ou gravacoes no PostgreSQL.
 */
function contextoRastreavel() {
  const c = contexto();

  const item = {
    id: itemId,
    empresaId,
    produtoId,
    // Venda convencional com saida diretamente vinculada.
    // A origem em pedido caracteriza venda de comanda.
    itemPedidoId: null,
    movimentacaoEstoqueId: movimentacaoId,
    quantidade: D('2'),
    subtotal: D('11.98'),
  };

  const saida = {
    id: movimentacaoId,
    empresaId,
    produtoId,
    referenciaId: vendaId,
    tipo: 'SAIDA',
    quantidade: D('2'),
    lotes: [
      {
        loteId: 'lote-original-1',
        quantidade: D('2'),
      },
    ],
  };

  c.tx.venda.findFirst.mockResolvedValue({
    id: vendaId,
    empresaId,
    subtotalOriginal: D('11.98'),
    total: D('11.38'),
    itens: [item],
  });

  c.tx.movimentacaoEstoque.findMany.mockResolvedValue([
    saida,
  ]);

  return { ...c, item, saida };
}

describe('estorno de vendas', () => {
  it('gera a mesma identidade independentemente da ordem dos itens', () => {
    const item2 = '00000000-0000-4000-8000-000000000007';
    const a = { ...pedido(), itens: [{ itemVendaId: itemId, quantidade: 1 }, { itemVendaId: item2, quantidade: 2 }] };
    const b = { ...pedido(), itens: [...a.itens].reverse() };
    expect(identificarEstorno(vendaId, a).hashRequisicao)
      .toBe(identificarEstorno(vendaId, b).hashRequisicao);
  });

  it('exige justificativa suficiente e bloqueia item duplicado', () => {
    expect(() => identificarEstorno(vendaId, { ...pedido(), justificativa: 'nao' }))
      .toThrow(BadRequestException);
    expect(() => identificarEstorno(vendaId, { ...pedido(), itens: [pedido().itens[0], pedido().itens[0]] }))
      .toThrow(BadRequestException);
  });

  it('permite gerente, restaura o lote original e registra auditoria transacional', async () => {
    const { service, tx, auditoria } = contexto('GERENTE');
    const resposta = await service.criar(empresaId, usuarioId, vendaId, pedido());
    expect(resposta.valorEstornado).toBe(5.69);
    expect(resposta.reembolsoFinanceiro).toBe('NAO_REGISTRADO');
    expect(tx.saldoEstoque.update).toHaveBeenCalledWith({
      where: { id: 'saldo-1' }, data: { quantidadeDisponivel: { increment: D('1') } },
    });
    expect(tx.loteEstoque.updateMany).toHaveBeenCalledWith({
      where: { empresaId, produtoId, id: 'lote-original-1' },
      data: { quantidadeRestante: { increment: D('1') } },
    });
    expect(tx.movimentacaoLoteEstoque.create).toHaveBeenCalledOnce();
    expect(auditoria.registrar).toHaveBeenCalledOnce();
    expect(auditoria.registrar.mock.calls[0][1]).toBe(tx);
  });

  it('permite administrador e rejeita perfil operacional', async () => {
    const admin = contexto('ADMINISTRADOR');
    await expect(admin.service.criar(empresaId, usuarioId, vendaId, pedido())).resolves.toBeDefined();
    const caixa = contexto('CAIXA');
    await expect(caixa.service.criar(empresaId, usuarioId, vendaId, pedido()))
      .rejects.toThrow(ForbiddenException);
    expect(caixa.tx.estornoVenda.create).not.toHaveBeenCalled();
  });

  it('bloqueia estorno superior ao vendido sem movimentar estoque', async () => {
    const c = contexto();
    await expect(c.service.criar(empresaId, usuarioId, vendaId, pedido(3)))
      .rejects.toThrow(ConflictException);
    expect(c.tx.saldoEstoque.update).not.toHaveBeenCalled();
  });

  it('reenvio identico consulta operacao anterior e nao altera o saldo', async () => {
    const c = contexto();
    const op = identificarEstorno(vendaId, pedido());
    c.tx.estornoVenda.findUnique.mockResolvedValue({
      id: 'estorno-antigo', vendaId, empresaId, usuarioId,
      chaveOperacao: op.chaveOperacao, hashRequisicao: op.hashRequisicao,
      justificativa: op.justificativa, totalEstornado: D('5.69'),
      criadoEm: new Date(),
      itens: [{ itemVendaId: itemId, quantidade: D('1'), valorEstornado: D('5.69') }],
    });
    const result = await c.service.criar(empresaId, usuarioId, vendaId, pedido());
    expect(result.id).toBe('estorno-antigo');
    expect(c.tx.estornoVenda.create).not.toHaveBeenCalled();
    expect(c.tx.saldoEstoque.update).not.toHaveBeenCalled();
  });

  it('rejeita mesma chave com justificativa diferente', async () => {
    const c = contexto();
    const op = identificarEstorno(vendaId, pedido());
    c.tx.estornoVenda.findUnique.mockResolvedValue({
      id: 'estorno-antigo', vendaId, empresaId, usuarioId,
      chaveOperacao: op.chaveOperacao, hashRequisicao: op.hashRequisicao,
      justificativa: op.justificativa, totalEstornado: D('5.69'),
      criadoEm: new Date(), itens: [],
    });
    await expect(c.service.criar(empresaId, usuarioId, vendaId,
      { ...pedido(), justificativa: 'Outra justificativa de devolucao agora.' }))
      .rejects.toThrow(ConflictException);
  });

  it('impede estornar novamente unidades ja devolvidas', async () => {
    const c = contexto();
    c.tx.itemEstornoVenda.findMany.mockResolvedValue([{
      quantidade: D('1'), valorEstornado: D('5.69'),
      movimentacaoEstoque: { lotes: [{ loteId: 'lote-original-1', quantidade: D('1') }] },
    }]);
    await expect(c.service.criar(empresaId, usuarioId, vendaId, pedido(2)))
      .rejects.toThrow(ConflictException);
    expect(c.tx.estornoVenda.create).not.toHaveBeenCalled();
  });

  /**
   * Protege vendas de comandas contra a reposicao
   * indevida de alimentos e bebidas consumidos.
   */
  describe('protecao de estornos de comandas', () => {
    const comandaId =
      '00000000-0000-4000-8000-000000000011';

    const outroItemId =
      '00000000-0000-4000-8000-000000000012';

    /*
     * Confirma que a rejeicao ocorre antes do
     * planejamento ou de qualquer gravacao de estoque.
     */
    function esperarSemRestituicao(
      c: ReturnType<typeof contexto>,
    ) {
      expect(c.tx.estornoVenda.create)
        .not.toHaveBeenCalled();

      expect(c.tx.itemEstornoVenda.findMany)
        .not.toHaveBeenCalled();

      expect(c.tx.itemEstornoVenda.create)
        .not.toHaveBeenCalled();

      expect(c.tx.movimentacaoEstoque.findMany)
        .not.toHaveBeenCalled();

      expect(c.tx.movimentacaoEstoque.create)
        .not.toHaveBeenCalled();

      expect(c.tx.saldoEstoque.findFirst)
        .not.toHaveBeenCalled();

      expect(c.tx.saldoEstoque.update)
        .not.toHaveBeenCalled();

      expect(c.tx.loteEstoque.updateMany)
        .not.toHaveBeenCalled();

      expect(c.tx.movimentacaoLoteEstoque.create)
        .not.toHaveBeenCalled();

      expect(c.auditoria.registrar)
        .not.toHaveBeenCalled();
    }

    it.each([
      'GERENTE',
      'ADMINISTRADOR',
    ])(
      'bloqueia venda vinculada a comanda para %s',
      async perfil => {
        const c = contexto(perfil);

        c.tx.venda.findFirst.mockResolvedValue({
          id: vendaId,
          empresaId,
          comanda: { id: comandaId },
          subtotalOriginal: D('11.98'),
          total: D('11.38'),
          itens: [{
            id: itemId,
            produtoId,
            itemPedidoId: null,
            quantidade: D('2'),
            subtotal: D('11.98'),
          }],
        });

        await expect(
          c.service.criar(
            empresaId,
            usuarioId,
            vendaId,
            pedido(),
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            codigo: 'ESTORNO_COMANDA_NAO_PERMITIDO',
          }),
        });

        expect(c.tx.venda.findFirst)
          .toHaveBeenCalledWith({
            where: {
              empresaId,
              id: vendaId,
            },
            include: {
              itens: true,
              comanda: {
                select: { id: true },
              },
            },
          });

        esperarSemRestituicao(c);
      },
    );

    it('bloqueia item com origem historica em pedido mesmo sem comanda vinculada', async () => {
      const c = contextoRastreavel();

      c.tx.venda.findFirst.mockResolvedValue({
        id: vendaId,
        empresaId,
        comanda: null,
        subtotalOriginal: D('11.98'),
        total: D('11.38'),
        itens: [{
          ...c.item,
          itemPedidoId,
        }],
      });

      /*
       * Mesmo uma movimentacao original valida
       * nao autoriza devolver consumo ao estoque.
       */
      await expect(
        c.service.criar(
          empresaId,
          usuarioId,
          vendaId,
          pedido(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          codigo: 'ESTORNO_COMANDA_NAO_PERMITIDO',
        }),
      });

      esperarSemRestituicao(c);
    });

    it('bloqueia toda a venda quando outro item possui origem em pedido', async () => {
      const c = contextoRastreavel();

      c.tx.venda.findFirst.mockResolvedValue({
        id: vendaId,
        empresaId,
        comanda: null,
        subtotalOriginal: D('23.96'),
        total: D('22.76'),
        itens: [
          c.item,
          {
            ...c.item,
            id: outroItemId,
            itemPedidoId,
          },
        ],
      });

      /*
       * A requisicao seleciona somente o primeiro
       * item, que isoladamente pareceria convencional.
       *
       * O segundo item identifica origem de comanda
       * e impede o estorno de toda a operacao.
       */
      await expect(
        c.service.criar(
          empresaId,
          usuarioId,
          vendaId,
          pedido(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          codigo: 'ESTORNO_COMANDA_NAO_PERMITIDO',
        }),
      });

      esperarSemRestituicao(c);
    });

    it('preserva a consulta do historico de estornos de uma comanda', async () => {
      const c = contexto();

      c.tx.venda.findFirst.mockResolvedValue({
        id: vendaId,
        comanda: { id: comandaId },
      });

      const resultado = await c.service.listar(
        empresaId,
        usuarioId,
        vendaId,
      );

      expect(resultado).toEqual([]);

      expect(c.tx.estornoVenda.findMany)
        .toHaveBeenCalledExactlyOnceWith({
          where: {
            empresaId,
            vendaId,
          },
          include: { itens: true },
          orderBy: { criadoEm: 'asc' },
        });

      esperarSemRestituicao(c);
    });
  });

  describe('rastreabilidade da movimentacao original', () => {
    it('preserva a consulta original nas vendas antigas', async () => {
      const c = contexto();

      await c.service.criar(
        empresaId, usuarioId, vendaId, pedido(),
      );

      expect(c.tx.movimentacaoEstoque.findMany)
        .toHaveBeenCalledWith({
          where: {
            empresaId,
            produtoId,
            referenciaId: vendaId,
            tipo: 'SAIDA',
          },
          include: { lotes: true },
        });
    });

    it('consulta diretamente a saida vinculada ao item', async () => {
      const c = contextoRastreavel();

      const resposta = await c.service.criar(
        empresaId, usuarioId, vendaId, pedido(),
      );

      expect(resposta.valorEstornado).toBe(5.69);

      expect(c.tx.movimentacaoEstoque.findMany)
        .toHaveBeenCalledWith({
          where: {
            empresaId,
            produtoId,
            referenciaId: vendaId,
            tipo: 'SAIDA',
            id: movimentacaoId,
          },
          include: { lotes: true },
        });

      expect(c.tx.loteEstoque.updateMany)
        .toHaveBeenCalledWith({
          where: {
            empresaId,
            produtoId,
            id: 'lote-original-1',
          },
          data: {
            quantidadeRestante: {
              increment: D('1'),
            },
          },
        });

      expect(c.auditoria.registrar)
        .toHaveBeenCalledOnce();
    });

    it('bloqueia item de comanda sem saida vinculada', async () => {
      const c = contextoRastreavel();

      c.tx.venda.findFirst.mockResolvedValue({
        id: vendaId,
        empresaId,
        subtotalOriginal: D('11.98'),
        total: D('11.38'),
        itens: [{
          ...c.item,
          itemPedidoId,
          movimentacaoEstoqueId: null,
        }],
      });

      await expect(
        c.service.criar(
          empresaId, usuarioId, vendaId, pedido(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(c.tx.movimentacaoEstoque.findMany)
        .not.toHaveBeenCalled();

      expect(c.tx.estornoVenda.create)
        .not.toHaveBeenCalled();
    });

    it.each([null, outraEmpresaId])(
      'bloqueia vinculo com empresa invalida: %s',
      async (empresaInvalida) => {
        const c = contextoRastreavel();

        c.tx.venda.findFirst.mockResolvedValue({
          id: vendaId,
          empresaId,
          subtotalOriginal: D('11.98'),
          total: D('11.38'),
          itens: [{
            ...c.item,
            empresaId: empresaInvalida,
          }],
        });

        await expect(
          c.service.criar(
            empresaId, usuarioId, vendaId, pedido(),
          ),
        ).rejects.toThrow(ConflictException);

        expect(c.tx.estornoVenda.create)
          .not.toHaveBeenCalled();

        expect(c.tx.saldoEstoque.update)
          .not.toHaveBeenCalled();
      },
    );

    it('nao utiliza busca antiga quando o vinculo nao existe', async () => {
      const c = contextoRastreavel();

      c.tx.movimentacaoEstoque.findMany
        .mockResolvedValue([]);

      await expect(
        c.service.criar(
          empresaId, usuarioId, vendaId, pedido(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(c.tx.movimentacaoEstoque.findMany)
        .toHaveBeenCalledOnce();

      expect(c.tx.estornoVenda.create)
        .not.toHaveBeenCalled();
    });

    it.each([
      ['id divergente', { id: 'outra-saida' }],
      ['empresa divergente', { empresaId: outraEmpresaId }],
      ['produto divergente', { produtoId: 'outro-produto' }],
      ['venda divergente', { referenciaId: 'outra-venda' }],
      ['tipo incorreto', { tipo: 'ENTRADA' }],
      ['quantidade divergente', { quantidade: D('3') }],
      ['lotes insuficientes', {
        lotes: [{
          loteId: 'lote-original-1',
          quantidade: D('1'),
        }],
      }],
    ])('bloqueia movimentacao com %s', async (_, alteracao) => {
      const c = contextoRastreavel();

      c.tx.movimentacaoEstoque.findMany.mockResolvedValue([
        { ...c.saida, ...alteracao },
      ]);

      await expect(
        c.service.criar(
          empresaId, usuarioId, vendaId, pedido(),
        ),
      ).rejects.toThrow(ConflictException);

      expect(c.tx.estornoVenda.create)
        .not.toHaveBeenCalled();

      expect(c.tx.saldoEstoque.update)
        .not.toHaveBeenCalled();

      expect(c.tx.loteEstoque.updateMany)
        .not.toHaveBeenCalled();

      expect(c.auditoria.registrar)
        .not.toHaveBeenCalled();
    });
  });
});
