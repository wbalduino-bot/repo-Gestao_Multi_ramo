import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  calcularItensPedido,
  type ProdutoParaPedido,
} from './calculo-pedido.js';

const espetinhoId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const produtoKgId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const produtos: ProdutoParaPedido[] = [
  {
    id: espetinhoId,
    nome: 'Espetinho de carne',
    unidadeId: 'unidade-un',
    preco: new Prisma.Decimal('12.50'),
    custo: new Prisma.Decimal('5.250000'),
  },
  {
    id: produtoKgId,
    nome: 'Produto vendido por KG',
    unidadeId: 'unidade-kg',
    preco: new Prisma.Decimal('12.50'),
    custo: new Prisma.Decimal('6.000000'),
  },
];

const unidades = new Map([
  ['unidade-un', 'UN'],
  ['unidade-kg', 'KG'],
]);

describe('Calculo de itens de pedido', () => {
  it('calcula subtotal e total com preco do catalogo', () => {
    const resultado = calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 2 }],
      produtos,
      unidades,
    );

    expect(resultado.itens).toHaveLength(1);
    expect(resultado.itens[0].precoUnitario.toString())
      .toBe('12.5');
    expect(resultado.itens[0].subtotal.toString())
      .toBe('25');
    expect(resultado.total.toString()).toBe('25');
  });

  it('preserva o custo historico do produto', () => {
    const resultado = calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 1 }],
      produtos,
      unidades,
    );

    expect(resultado.itens[0].custoUnitario.toString())
      .toBe('5.25');
  });

  it('preserva linhas repetidas e suas observacoes', () => {
    const resultado = calcularItensPedido(
      [
        {
          produtoId: espetinhoId,
          quantidade: 1,
          observacao: ' Bem passado ',
        },
        {
          produtoId: espetinhoId,
          quantidade: 2,
          observacao: 'Ao ponto',
        },
      ],
      produtos,
      unidades,
    );

    expect(resultado.itens).toHaveLength(2);
    expect(resultado.itens[0].observacao)
      .toBe('Bem passado');
    expect(resultado.itens[1].observacao)
      .toBe('Ao ponto');
    expect(resultado.total.toString()).toBe('37.5');
  });

  it('rejeita quantidade fracionaria em UN', () => {
    expect(() => calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 1.5 }],
      produtos,
      unidades,
    )).toThrow(BadRequestException);
  });

  it('aceita quantidade fracionaria em KG', () => {
    const resultado = calcularItensPedido(
      [{ produtoId: produtoKgId, quantidade: 1.125 }],
      produtos,
      unidades,
    );

    expect(resultado.itens[0].subtotal.toString())
      .toBe('14.06');
  });

  it('rejeita produto ausente do catalogo consultado', () => {
    expect(() => calcularItensPedido(
      [{ produtoId: 'produto-desconhecido', quantidade: 1 }],
      produtos,
      unidades,
    )).toThrow(NotFoundException);
  });

  it('rejeita unidade nao localizada na empresa', () => {
    expect(() => calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 1 }],
      produtos,
      new Map(),
    )).toThrow(BadRequestException);
  });

  it('rejeita pedido sem itens', () => {
    expect(() => calcularItensPedido(
      [],
      produtos,
      unidades,
    )).toThrow(BadRequestException);
  });

  it('rejeita preco negativo no catalogo', () => {
    const catalogoInvalido: ProdutoParaPedido[] = [
      {
        ...produtos[0],
        preco: new Prisma.Decimal('-1'),
      },
    ];

    expect(() => calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 1 }],
      catalogoInvalido,
      unidades,
    )).toThrow(BadRequestException);
  });

  it('rejeita custo negativo no catalogo', () => {
    const catalogoInvalido: ProdutoParaPedido[] = [
      {
        ...produtos[0],
        custo: new Prisma.Decimal('-1'),
      },
    ];

    expect(() => calcularItensPedido(
      [{ produtoId: espetinhoId, quantidade: 1 }],
      catalogoInvalido,
      unidades,
    )).toThrow(BadRequestException);
  });
});
