import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  validarUnidadeEQuantidadeVenda,
} from '../vendas/unidades-venda.js';

import type {
  ItemLancamentoPedidoDto,
} from './dto/criar-pedido.dto.js';

/**
 * Dados do produto consultados pelo backend.
 *
 * O servico responsavel pela consulta devera restringir
 * os produtos a empresa autenticada e aos produtos ativos.
 */
export interface ProdutoParaPedido {
  id: string;
  nome: string;
  unidadeId: string | null;
  preco: Prisma.Decimal;
  custo: Prisma.Decimal;
}

/**
 * Calcula os valores de cada item sem alterar o estoque.
 *
 * Os precos e custos sao obtidos exclusivamente do catalogo.
 * Itens repetidos sao preservados, pois podem representar
 * preparos e observacoes diferentes.
 */
export function calcularItensPedido(
  itens: readonly ItemLancamentoPedidoDto[],
  produtos: readonly ProdutoParaPedido[],
  unidades: Map<string, string>,
) {
  if (!Array.isArray(itens) || itens.length < 1 || itens.length > 100) {
    throw new BadRequestException(
      'O pedido deve conter de 1 a 100 itens.',
    );
  }

  const produtosPorId = new Map(
    produtos.map((produto) => [produto.id, produto]),
  );

  const itensCalculados = itens.map((item) => {
    const produto = produtosPorId.get(item.produtoId);

    if (!produto) {
      throw new NotFoundException(
        'Produto nao encontrado ou indisponivel nesta empresa.',
      );
    }

    // Reutiliza as regras do PDV: produtos em UN
    // exigem quantidades inteiras; KG admite fracao.
    validarUnidadeEQuantidadeVenda(
      produto.nome,
      produto.unidadeId,
      unidades,
      item.quantidade,
    );

    const quantidade = new Prisma.Decimal(
      item.quantidade.toString(),
    );

    // Nunca utiliza valores financeiros informados
    // pelo cliente. O preco vem do produto consultado.
    const precoUnitario = new Prisma.Decimal(
      produto.preco.toString(),
    );

    const custoUnitario = new Prisma.Decimal(
      produto.custo.toString(),
    );

    if (
      !precoUnitario.isFinite() ||
      !custoUnitario.isFinite() ||
      precoUnitario.isNegative() ||
      custoUnitario.isNegative()
    ) {
      throw new BadRequestException(
        'O produto possui preco ou custo invalido.',
      );
    }

    const subtotal = quantidade
      .mul(precoUnitario)
      .toDecimalPlaces(2);

    return {
      produtoId: produto.id,
      quantidade,
      precoUnitario,
      custoUnitario,
      subtotal,
      observacao: item.observacao?.trim() || null,
    };
  });

  // Soma os subtotais ja arredondados, reproduzindo
  // exatamente o valor persistido em cada ItemPedido.
  const total = itensCalculados.reduce(
    (acumulado, item) => acumulado.plus(item.subtotal),
    new Prisma.Decimal(0),
  ).toDecimalPlaces(2);

  return {
    itens: itensCalculados,
    total,
  };
}
