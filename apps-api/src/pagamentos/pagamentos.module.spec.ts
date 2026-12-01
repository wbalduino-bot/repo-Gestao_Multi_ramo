import 'reflect-metadata';

import type { FactoryProvider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { JwtAuthGuard } from '../auth/strategies/jwt.strategy.js';

import { PagamentosController } from './pagamentos.controller.js';
import { PagamentosModule } from './pagamentos.module.js';
import { PagamentosService } from './pagamentos.service.js';
import {
  RegistroAdaptadoresConsulta,
} from './registro-adaptadores-consulta.js';

/**
 * Recupera o provider efetivamente declarado no PagamentosModule.
 *
 * Utiliza os metadados do decorator @Module.
 *
 * O teste compila somente este provider para evitar
 * conexoes desnecessarias com Redis e PostgreSQL.
 */
function obterProviderRegistro():
  FactoryProvider<RegistroAdaptadoresConsulta> {
  const declarados: unknown = Reflect.getMetadata(
    'providers',
    PagamentosModule,
  );

  if (!Array.isArray(declarados)) {
    throw new Error(
      'Providers do PagamentosModule nao encontrados.',
    );
  }

  const encontrados = declarados.filter(
    (
      item: unknown,
    ): item is FactoryProvider<RegistroAdaptadoresConsulta> =>
      typeof item === 'object' &&
      item !== null &&
      'provide' in item &&
      item.provide === RegistroAdaptadoresConsulta,
  );

  if (encontrados.length !== 1) {
    throw new Error(
      'Registro financeiro deve possuir um unico provider.',
    );
  }

  const provider = encontrados[0];

  if (!provider || typeof provider.useFactory !== 'function') {
    throw new Error(
      'Registro financeiro deve utilizar useFactory.',
    );
  }

  return provider;
}

describe('PagamentosModule: registro financeiro', () => {
  it('deve declarar o registro com useFactory', () => {
    const provider = obterProviderRegistro();

    expect(provider.provide).toBe(
      RegistroAdaptadoresConsulta,
    );

    expect(provider.useFactory).toEqual(
      expect.any(Function),
    );
  });

  it('deve resolver registro vazio pelo NestJS', async () => {
    const modulo = await Test.createTestingModule({
      providers: [obterProviderRegistro()],
    }).compile();

    try {
      const registro = modulo.get(
        RegistroAdaptadoresConsulta,
      );

      expect(registro).toBeInstanceOf(
        RegistroAdaptadoresConsulta,
      );

      expect(
        registro.selecionar('PROVEDOR_TESTE'),
      ).toBeNull();

      expect(
        registro.selecionar('OUTRO_PROVEDOR'),
      ).toBeNull();
    } finally {
      await modulo.close();
    }
  });

  it('deve manter instancias independentes', async () => {
    const provider = obterProviderRegistro();

    const moduloA = await Test.createTestingModule({
      providers: [provider],
    }).compile();

    try {
      const moduloB = await Test.createTestingModule({
        providers: [provider],
      }).compile();

      try {
        const registroA = moduloA.get(
          RegistroAdaptadoresConsulta,
        );

        const registroB = moduloB.get(
          RegistroAdaptadoresConsulta,
        );

        expect(registroA).not.toBe(registroB);

        expect(
          registroA.selecionar('PROVEDOR_TESTE'),
        ).toBeNull();

        expect(
          registroB.selecionar('PROVEDOR_TESTE'),
        ).toBeNull();
      } finally {
        await moduloB.close();
      }
    } finally {
      await moduloA.close();
    }
  });

  it('deve preservar servico guard e controlador', () => {
    const providers: unknown = Reflect.getMetadata(
      'providers',
      PagamentosModule,
    );

    const controllers: unknown = Reflect.getMetadata(
      'controllers',
      PagamentosModule,
    );

    expect(providers).toEqual(
      expect.arrayContaining([
        PagamentosService,
        JwtAuthGuard,
      ]),
    );

    expect(controllers).toEqual(
      expect.arrayContaining([
        PagamentosController,
      ]),
    );
  });
});
