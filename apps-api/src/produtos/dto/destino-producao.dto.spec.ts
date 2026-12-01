import { DestinoProducao } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { CriarProdutoDto } from './criar-produto.dto.js';
import { AtualizarProdutoDto } from './atualizar-produto.dto.js';

/**
 * Garante que os destinos de producao sejam validados
 * antes de chegar as operacoes de cadastro e edicao.
 */
describe('Destino de producao nos DTOs', () => {
  const produtoBase = {
    nome: 'Hamburguer artesanal',
    sku: 'HAMB-001',
    preco: 28,
    custo: 12,
  };

  it('aceita cadastro sem destino informado', () => {
    const dto = plainToInstance(CriarProdutoDto, produtoBase);
    expect(validateSync(dto)).toHaveLength(0);
  });

  for (const destino of Object.values(DestinoProducao)) {
    it(`aceita ${destino} no cadastro`, () => {
      const dto = plainToInstance(CriarProdutoDto, {
        ...produtoBase,
        destinoProducao: destino,
      });

      expect(validateSync(dto)).toHaveLength(0);
    });

    it(`aceita ${destino} na edicao`, () => {
      const dto = plainToInstance(AtualizarProdutoDto, {
        destinoProducao: destino,
      });

      expect(validateSync(dto)).toHaveLength(0);
    });
  }

  for (const invalido of [null, '', 'BAR', 'OUTRO']) {
    it(`rejeita destino invalido: ${String(invalido)}`, () => {
      const cadastro = plainToInstance(CriarProdutoDto, {
        ...produtoBase,
        destinoProducao: invalido,
      });

      const edicao = plainToInstance(AtualizarProdutoDto, {
        destinoProducao: invalido,
      });

      expect(
        validateSync(cadastro).some(
          (erro) => erro.property === 'destinoProducao',
        ),
      ).toBe(true);

      expect(
        validateSync(edicao).some(
          (erro) => erro.property === 'destinoProducao',
        ),
      ).toBe(true);
    });
  }
});
