import 'reflect-metadata';

import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';

import { Reflector } from '@nestjs/core';
import { TipoModuloEmpresa } from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  ModuloEmpresaGuard,
  RequerModuloEmpresa,
} from './modulo-empresa.guard.js';

const empresaA =
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const empresaB =
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const usuarioId =
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/**
 * Controller ficticio com modulo declarado.
 * Nao registra nenhuma rota HTTP real.
 */
class RecursoProtegido {
  acessar() {}
}

RequerModuloEmpresa(
  TipoModuloEmpresa.MESAS_COMANDAS,
)(RecursoProtegido);

/**
 * Controller sem declaracao de modulo.
 * Deve ser bloqueado por seguranca.
 */
class RecursoSemModulo {
  acessar() {}
}

function criarContexto(
  empresaId: string | null = empresaA,
  recurso:
    | typeof RecursoProtegido
    | typeof RecursoSemModulo = RecursoProtegido,
): ExecutionContext {
  const requisicao = {
    user: empresaId === null
      ? undefined
      : {
          empresaId,
          sub: usuarioId,
          perfil: 'GARCOM',
        },

    // Este valor nao e confiavel e nunca
    // deve ser utilizado na autorizacao.
    body: {
      empresaId: empresaA,
    },
  };

  return {
    getClass: () => recurso,
    getHandler: () => recurso.prototype.acessar,

    switchToHttp: () => ({
      getRequest: () => requisicao,
    }),
  } as unknown as ExecutionContext;
}

/**
 * O guard usa o Reflector real.
 * Somente a consulta ao PostgreSQL e simulada.
 */
function prepararAmbiente(
  resposta: { habilitado: boolean } | null = {
    habilitado: true,
  },
) {
  const findUnique = vi.fn()
    .mockResolvedValue(resposta);

  const prisma = {
    empresaModulo: {
      findUnique,
    },
  };

  const guard = new ModuloEmpresaGuard(
    prisma as unknown as PrismaService,
    new Reflector(),
  );

  return {
    guard,
    findUnique,
  };
}

describe('ModuloEmpresaGuard', () => {
  it('permite acesso quando o modulo esta habilitado', async () => {
    const ambiente = prepararAmbiente();

    await expect(
      ambiente.guard.canActivate(criarContexto()),
    ).resolves.toBe(true);

    expect(ambiente.findUnique)
      .toHaveBeenCalledWith({
        where: {
          empresaId_modulo: {
            empresaId: empresaA,
            modulo: TipoModuloEmpresa.MESAS_COMANDAS,
          },
        },
        select: {
          habilitado: true,
        },
      });
  });

  it('bloqueia modulo explicitamente desabilitado', async () => {
    const ambiente = prepararAmbiente({
      habilitado: false,
    });

    await expect(
      ambiente.guard.canActivate(criarContexto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('bloqueia empresa sem configuracao do modulo', async () => {
    const ambiente = prepararAmbiente(null);

    await expect(
      ambiente.guard.canActivate(criarContexto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('bloqueia requisicao sem identidade autenticada', async () => {
    const ambiente = prepararAmbiente();

    await expect(
      ambiente.guard.canActivate(
        criarContexto(null),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(ambiente.findUnique)
      .not.toHaveBeenCalled();
  });

  it('bloqueia identidade com empresaId vazio', async () => {
    const ambiente = prepararAmbiente();

    await expect(
      ambiente.guard.canActivate(
        criarContexto(''),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(ambiente.findUnique)
      .not.toHaveBeenCalled();
  });

  it('bloqueia rota sem declaracao de modulo', async () => {
    const ambiente = prepararAmbiente();

    await expect(
      ambiente.guard.canActivate(
        criarContexto(
          empresaA,
          RecursoSemModulo,
        ),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(ambiente.findUnique)
      .not.toHaveBeenCalled();
  });

  it('consulta somente a empresa autenticada', async () => {
    const ambiente = prepararAmbiente();

    await ambiente.guard.canActivate(
      criarContexto(empresaB),
    );

    expect(ambiente.findUnique)
      .toHaveBeenCalledWith({
        where: {
          empresaId_modulo: {
            empresaId: empresaB,
            modulo: TipoModuloEmpresa.MESAS_COMANDAS,
          },
        },
        select: {
          habilitado: true,
        },
      });
  });

  it('nao libera acesso quando a consulta falha', async () => {
    const ambiente = prepararAmbiente();

    ambiente.findUnique.mockRejectedValueOnce(
      new Error('PostgreSQL indisponivel'),
    );

    await expect(
      ambiente.guard.canActivate(criarContexto()),
    ).rejects.toThrow('PostgreSQL indisponivel');
  });

  it('respeita desativacao em nova requisicao', async () => {
    const ambiente = prepararAmbiente();

    ambiente.findUnique
      .mockResolvedValueOnce({
        habilitado: true,
      })
      .mockResolvedValueOnce({
        habilitado: false,
      });

    const contexto = criarContexto();

    await expect(
      ambiente.guard.canActivate(contexto),
    ).resolves.toBe(true);

    await expect(
      ambiente.guard.canActivate(contexto),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(ambiente.findUnique)
      .toHaveBeenCalledTimes(2);
  });
});
