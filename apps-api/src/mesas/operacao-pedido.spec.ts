import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import {
  consultarPedidoDaOperacao,
  prepararOperacaoPedido,
  type EntradaOperacaoPedido,
} from './operacao-pedido.js';

const empresa = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const comanda = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const atendente = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const produtoA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const produtoB = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const chave = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function entrada(): EntradaOperacaoPedido {
  return {
    chaveOperacao: chave,
    itens: [
      { produtoId: produtoA, quantidade: 2, observacao: 'Sem cebola' },
      { produtoId: produtoB, quantidade: 1.125 },
    ],
  };
}

function preparar(
  dados: EntradaOperacaoPedido = entrada(),
  empresaId = empresa,
  comandaId = comanda,
  atorId = atendente,
) {
  return prepararOperacaoPedido(
    empresaId, comandaId, atorId, dados,
  );
}

describe('Idempotencia de pedidos', () => {
  it('gera chave normalizada e hash SHA-256', () => {
    const resultado = preparar();

    expect(resultado.chave).toBe(chave);
    expect(resultado.hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('ignora a ordem dos itens na identificacao', () => {
    const dados = entrada();

    expect(preparar(dados).hash).toBe(
      preparar({
        ...dados,
        itens: [...dados.itens].reverse(),
      }).hash,
    );
  });

  it('normaliza UUIDs e espacos nas observacoes', () => {
    const dados = entrada();

    expect(preparar(dados).hash).toBe(
      preparar({
        chaveOperacao: chave.toUpperCase(),
        itens: [
          {
            produtoId: produtoA.toUpperCase(),
            quantidade: 2,
            observacao: '  Sem cebola  ',
          },
          { produtoId: produtoB, quantidade: 1.125 },
        ],
      }).hash,
    );
  });

  it('diferencia alteracoes de quantidade', () => {
    const dados = entrada();

    expect(preparar(dados).hash).not.toBe(
      preparar({
        ...dados,
        itens: [
          { ...dados.itens[0], quantidade: 3 },
          dados.itens[1],
        ],
      }).hash,
    );
  });

  it('diferencia alteracoes de observacao', () => {
    const dados = entrada();

    expect(preparar(dados).hash).not.toBe(
      preparar({
        ...dados,
        itens: [
          { ...dados.itens[0], observacao: 'Bem passado' },
          dados.itens[1],
        ],
      }).hash,
    );
  });

  it('diferencia empresa, comanda e atendente', () => {
    const original = preparar().hash;

    expect(preparar(entrada(), produtoA).hash).not.toBe(original);
    expect(preparar(entrada(), empresa, produtoA).hash).not.toBe(original);
    expect(preparar(entrada(), empresa, comanda, produtoA).hash)
      .not.toBe(original);
  });

  it('preserva a diferenca entre uma e duas linhas', () => {
    const umItem = {
      chaveOperacao: chave,
      itens: [{ produtoId: produtoA, quantidade: 2 }],
    };

    const doisItens = {
      chaveOperacao: chave,
      itens: [
        { produtoId: produtoA, quantidade: 1 },
        { produtoId: produtoA, quantidade: 1 },
      ],
    };

    expect(preparar(umItem).hash).not.toBe(
      preparar(doisItens).hash,
    );
  });

  it('rejeita UUID invalido e chave ausente', () => {
    expect(() => preparar({
      ...entrada(),
      chaveOperacao: 'invalida',
    })).toThrow(BadRequestException);

    expect(() => preparar({
      ...entrada(),
      chaveOperacao: undefined as unknown as string,
    })).toThrow(BadRequestException);
  });

  it('rejeita quantidades invalidas', () => {
    for (const quantidade of [0, -1, 1.2345, Infinity]) {
      expect(() => preparar({
        ...entrada(),
        itens: [{ produtoId: produtoA, quantidade }],
      })).toThrow(BadRequestException);
    }
  });

  it('rejeita observacao vazia ou excessiva', () => {
    for (const observacao of ['   ', 'a'.repeat(501)]) {
      expect(() => preparar({
        ...entrada(),
        itens: [{ produtoId: produtoA, quantidade: 1, observacao }],
      })).toThrow(BadRequestException);
    }
  });

  it('retorna null quando a chave ainda nao existe', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const prisma = {
      pedido: { findFirst },
    } as unknown as Pick<Prisma.TransactionClient, 'pedido'>;

    const resultado = await consultarPedidoDaOperacao(
      prisma, preparar(),
    );

    expect(resultado).toBeNull();
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          empresaId: empresa,
          chaveOperacao: chave,
        },
      }),
    );
  });

  it('recupera o identificador de um pedido equivalente', async () => {
    const operacao = preparar();

    const prisma = {
      pedido: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pedido-original',
          comandaId: comanda,
          lancadoPorId: atendente,
          hashRequisicao: operacao.hash,
        }),
      },
    } as unknown as Pick<Prisma.TransactionClient, 'pedido'>;

    await expect(
      consultarPedidoDaOperacao(prisma, operacao),
    ).resolves.toBe('pedido-original');
  });

  it('rejeita reutilizacao da chave com outro conteudo', async () => {
    const operacao = preparar();

    const prisma = {
      pedido: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pedido-original',
          comandaId: comanda,
          lancadoPorId: atendente,
          hashRequisicao: '0'.repeat(64),
        }),
      },
    } as unknown as Pick<Prisma.TransactionClient, 'pedido'>;

    await expect(
      consultarPedidoDaOperacao(prisma, operacao),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejeita recuperacao por outro atendente', async () => {
    const operacao = preparar();

    const prisma = {
      pedido: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pedido-original',
          comandaId: comanda,
          lancadoPorId: produtoA,
          hashRequisicao: operacao.hash,
        }),
      },
    } as unknown as Pick<Prisma.TransactionClient, 'pedido'>;

    await expect(
      consultarPedidoDaOperacao(prisma, operacao),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
