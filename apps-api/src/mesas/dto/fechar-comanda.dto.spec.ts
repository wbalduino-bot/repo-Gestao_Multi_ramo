import {
  BadRequestException,
} from '@nestjs/common';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  FecharComandaDto,
} from './fechar-comanda.dto.js';

import {
  prepararOperacaoFechamentoComanda,
} from '../operacao-fechamento-comanda.js';

/**
 * Valida o contrato HTTP e sua compatibilidade
 * com a normalizacao comercial ja homologada.
 */
describe('FecharComandaDto', () => {
  const COMANDA =
    '11111111-1111-4111-8111-111111111111';

  function entrada(
    alteracoes: Record<string, unknown> = {},
  ) {
    return {
      chaveOperacao:
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      versaoConta: 'a'.repeat(64),
      formaPagamento: 'DINHEIRO',
      recebimentoConfirmado: true,
      valorRecebido: '100.00',
      ...alteracoes,
    };
  }

  function transformar(
    dados: Record<string, unknown>,
  ) {
    return plainToInstance(
      FecharComandaDto,
      dados,
    );
  }

  function validar(dto: FecharComandaDto) {
    /*
     * A futura rota deve manter estas protecoes
     * contra campos desconhecidos na requisicao.
     */
    return validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    });
  }

  it('deve aceitar recebimento valido em dinheiro', async () => {
    const dto = transformar(entrada());

    expect(await validar(dto)).toEqual([]);

    expect(
      prepararOperacaoFechamentoComanda(
        COMANDA,
        dto,
      ).valorRecebido,
    ).toBe('100.00');
  });

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve aceitar %s sem inserir valorRecebido',
    async formaPagamento => {
      const dados = entrada({ formaPagamento });

      const {
        valorRecebido: _valorRecebido,
        ...semDinheiro
      } = dados;

      const dto = transformar(semDinheiro);

      expect(await validar(dto)).toEqual([]);

      /*
       * Protege contra incompatibilidade entre
       * a instancia do DTO e o contrato comercial.
       */
      expect(
        Object.prototype.hasOwnProperty.call(
          dto,
          'valorRecebido',
        ),
      ).toBe(false);

      expect(
        prepararOperacaoFechamentoComanda(
          COMANDA,
          dto,
        ).valorRecebido,
      ).toBeNull();
    },
  );

  it.each([
    ['chaveOperacao', 'invalida'],
    ['versaoConta', 'a'.repeat(63)],
    ['versaoConta', 'z'.repeat(64)],
    ['formaPagamento', 'OUTRO'],
    ['recebimentoConfirmado', false],
    ['recebimentoConfirmado', 'true'],
    ['valorRecebido', 100],
    ['valorRecebido', null],
    ['valorRecebido', '100.001'],
    ['valorRecebido', '100,00'],
    ['valorRecebido', '1e2'],
  ] as const)(
    'deve rejeitar campo invalido %s',
    async (campo, valor) => {
      const dto = transformar(
        entrada({ [campo]: valor }),
      );

      const erros = await validar(dto);

      expect(
        erros.some(
          erro => erro.property === campo,
        ),
      ).toBe(true);
    },
  );

  it('deve exigir valor recebido em dinheiro', async () => {
    const dados = entrada();

    const {
      valorRecebido: _valorRecebido,
      ...semValor
    } = dados;

    const erros = await validar(
      transformar(semValor),
    );

    expect(
      erros.some(
        erro => erro.property === 'valorRecebido',
      ),
    ).toBe(true);
  });

  it.each([
    'PIX',
    'CARTAO_DEBITO',
    'CARTAO_CREDITO',
  ])(
    'deve rejeitar no contrato comercial troco para %s',
    async formaPagamento => {
      const dto = transformar(
        entrada({ formaPagamento }),
      );

      /*
       * A validacao comercial complementa a
       * validacao estrutural executada pelo DTO.
       */
      expect(await validar(dto)).toEqual([]);

      expect(() =>
        prepararOperacaoFechamentoComanda(
          COMANDA,
          dto,
        ),
      ).toThrow(BadRequestException);
    },
  );

  it.each([
    'empresaId',
    'usuarioId',
    'total',
    'itens',
    'percentualDesconto',
  ])(
    'deve rejeitar campo desconhecido %s',
    async campo => {
      const dto = transformar(
        entrada({
          [campo]: 'valor-indevido',
        }),
      );

      const erros = await validar(dto);

      expect(
        erros.some(
          erro => erro.property === campo,
        ),
      ).toBe(true);
    },
  );
});
