import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { CriarPedidoDto } from './criar-pedido.dto.js';

const produtoId = '550e8400-e29b-41d4-a716-446655440000';
const chaveOperacao = '11111111-1111-4111-8111-111111111111';

/**
 * Simula a validacao explicita que sera executada
 * pelo servico, independentemente de ValidationPipe global.
 */
async function validar(entrada: Record<string, unknown>) {
  const dto = plainToInstance(CriarPedidoDto, {
    chaveOperacao,
    ...entrada,
  });

  return validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

describe('CriarPedidoDto', () => {
  it('exige chaveOperacao obrigatoria', async () => {
    const erros = await validar({
      chaveOperacao: undefined,
      itens: [{ produtoId, quantidade: 1 }],
    });

    expect(
      erros.some(erro => erro.property === 'chaveOperacao')
    ).toBe(true);
  });

  it('rejeita chaveOperacao com UUID invalido', async () => {
    const erros = await validar({
      chaveOperacao: 'chave-invalida',
      itens: [{ produtoId, quantidade: 1 }],
    });

    expect(
      erros.some(erro => erro.property === 'chaveOperacao')
    ).toBe(true);
  });

  it('rejeita chaveOperacao que nao seja texto', async () => {
    const erros = await validar({
      chaveOperacao: 123,
      itens: [{ produtoId, quantidade: 1 }],
    });

    expect(
      erros.some(erro => erro.property === 'chaveOperacao')
    ).toBe(true);
  });

  it('aceita chaveOperacao UUID em letras maiusculas', async () => {
    const erros = await validar({
      chaveOperacao: chaveOperacao.toUpperCase(),
      itens: [{ produtoId, quantidade: 1 }],
    });

    expect(erros).toHaveLength(0);
  });

  it('rejeita hashRequisicao enviado pelo frontend', async () => {
    const erros = await validar({
      itens: [{ produtoId, quantidade: 1 }],
      hashRequisicao: 'a'.repeat(64),
    });

    expect(
      erros.some(erro => erro.property === 'hashRequisicao')
    ).toBe(true);
  });

  it('aceita pedido com produto, quantidade e observacao', async () => {
    const erros = await validar({
      itens: [{
        produtoId,
        quantidade: 2,
        observacao: ' Sem cebola ',
      }],
    });

    expect(erros).toHaveLength(0);
  });

  it('aceita quantidade fracionaria com tres casas', async () => {
    const erros = await validar({
      itens: [{
        produtoId,
        quantidade: 1.125,
      }],
    });

    expect(erros).toHaveLength(0);
  });

  it('permite repetir produto com observacoes distintas', async () => {
    const erros = await validar({
      itens: [
        { produtoId, quantidade: 1, observacao: 'Bem passado' },
        { produtoId, quantidade: 1, observacao: 'Ao ponto' },
      ],
    });

    expect(erros).toHaveLength(0);
  });

  it('rejeita pedido sem itens', async () => {
    expect(await validar({ itens: [] })).not.toHaveLength(0);
  });

  it('rejeita produto com identificador invalido', async () => {
    expect(await validar({
      itens: [{ produtoId: 'invalido', quantidade: 1 }],
    })).not.toHaveLength(0);
  });

  it('rejeita quantidade zero ou negativa', async () => {
    for (const quantidade of [0, -1]) {
      expect(await validar({
        itens: [{ produtoId, quantidade }],
      })).not.toHaveLength(0);
    }
  });

  it('rejeita mais de tres casas decimais', async () => {
    expect(await validar({
      itens: [{ produtoId, quantidade: 1.2345 }],
    })).not.toHaveLength(0);
  });

  it('rejeita quantidade enviada como texto', async () => {
    expect(await validar({
      itens: [{ produtoId, quantidade: '2' }],
    })).not.toHaveLength(0);
  });

  it('rejeita preco ou subtotal enviados pelo frontend', async () => {
    expect(await validar({
      itens: [{
        produtoId,
        quantidade: 1,
        precoUnitario: 0.01,
        subtotal: 0.01,
      }],
    })).not.toHaveLength(0);
  });

  it('rejeita observacao acima de 500 caracteres', async () => {
    expect(await validar({
      itens: [{
        produtoId,
        quantidade: 1,
        observacao: 'A'.repeat(501),
      }],
    })).not.toHaveLength(0);
  });
});
