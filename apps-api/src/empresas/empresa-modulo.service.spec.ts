import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  ResultadoAuditoria,
  TipoAtorAuditoria,
} from '@prisma/client';

import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import type {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

import {
  EmpresaModuloService,
} from './empresa-modulo.service.js';

const administradorId =
  '11111111-1111-4111-8111-111111111111';

const empresaId =
  '22222222-2222-4222-8222-222222222222';

const modulo = 'MESAS_COMANDAS';

/**
 * Simula as consultas e a transacao Prisma.
 *
 * Estes testes verificam o comportamento do
 * servico, sem modificar o PostgreSQL.
 *
 * O rollback real sera homologado separadamente.
 */
function preparar(
  existente: { habilitado: boolean } | null = null,
) {
  let estado = existente;

  const transacao = {
    administradorPlataforma: {
      findFirst: vi.fn().mockResolvedValue({
        id: administradorId,
      }),
    },

    $queryRaw: vi.fn().mockResolvedValue([
      { id: empresaId },
    ]),

    empresaModulo: {
      findUnique: vi.fn().mockImplementation(
        async () => estado,
      ),

      upsert: vi.fn().mockImplementation(
        async (args: {
          create: { habilitado: boolean };
          update: { habilitado: boolean };
        }) => {
          const habilitado = estado
            ? args.update.habilitado
            : args.create.habilitado;

          estado = { habilitado };

          return {
            empresaId,
            modulo,
            habilitado,
          };
        },
      ),
    },
  };

  const prisma = {
    administradorPlataforma: {
      findFirst: vi.fn().mockResolvedValue({
        id: administradorId,
      }),
    },

    empresa: {
      findUnique: vi.fn().mockResolvedValue({
        id: empresaId,
      }),
    },

    empresaModulo: {
      findMany: vi.fn().mockResolvedValue(
        existente
          ? [{
              modulo,
              habilitado: existente.habilitado,
            }]
          : [],
      ),
    },

    $transaction: vi.fn().mockImplementation(
      async (executar: (
        tx: typeof transacao,
      ) => Promise<unknown>) => executar(transacao),
    ),
  };

  const auditoria = {
    registrar: vi.fn().mockResolvedValue({
      id: 'auditoria-ficticia',
    }),
  };

  const service = new EmpresaModuloService(
    prisma as unknown as PrismaService,
    auditoria as unknown as AuditoriaService,
  );

  return {
    service,
    prisma,
    transacao,
    auditoria,
  };
}

describe('EmpresaModuloService', () => {
  it('lista modulo desabilitado quando nao existe configuracao', async () => {
    const { service, prisma } = preparar();

    const resultado = await service.listar(
      administradorId,
      empresaId,
    );

    expect(resultado).toEqual({
      empresaId,
      modulos: [{
        modulo,
        habilitado: false,
      }],
    });

    expect(prisma.empresaModulo.findMany)
      .toHaveBeenCalledWith({
        where: { empresaId },
        select: {
          modulo: true,
          habilitado: true,
        },
      });
  });

  it('lista modulo explicitamente habilitado', async () => {
    const { service } = preparar({
      habilitado: true,
    });

    const resultado = await service.listar(
      administradorId,
      empresaId,
    );

    expect(resultado.modulos).toContainEqual({
      modulo,
      habilitado: true,
    });
  });

  it('impede consulta por administrador inativo', async () => {
    const { service, prisma } = preparar();

    prisma.administradorPlataforma.findFirst
      .mockResolvedValueOnce(null);

    await expect(
      service.listar(administradorId, empresaId),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(prisma.empresaModulo.findMany)
      .not.toHaveBeenCalled();
  });

  it('retorna 404 ao consultar empresa inexistente', async () => {
    const { service, prisma } = preparar();

    prisma.empresa.findUnique
      .mockResolvedValueOnce(null);

    await expect(
      service.listar(administradorId, empresaId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('habilita modulo e registra auditoria transacional', async () => {
    const { service, transacao, auditoria } =
      preparar();

    const resultado =
      await service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        true,
      );

    expect(resultado).toEqual({
      empresaId,
      modulo,
      habilitado: true,
      alterado: true,
    });

    expect(transacao.$queryRaw)
      .toHaveBeenCalledOnce();

    expect(transacao.empresaModulo.upsert)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId_modulo: {
              empresaId,
              modulo,
            },
          },
          create: {
            empresaId,
            modulo,
            habilitado: true,
          },
        }),
      );

    expect(auditoria.registrar)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          atorId: administradorId,
          tipoAtor:
            TipoAtorAuditoria.ADMIN_PLATAFORMA,
          modulo: 'EMPRESAS',
          acao: 'ALTERAR_MODULO',
          resultado: ResultadoAuditoria.SUCESSO,
          dadosAnteriores: {
            modulo,
            habilitado: false,
          },
          dadosPosteriores: {
            modulo,
            habilitado: true,
          },
        }),
        transacao,
      );
  });

  it('desabilita modulo previamente ativo', async () => {
    const { service, auditoria } = preparar({
      habilitado: true,
    });

    const resultado =
      await service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        false,
      );

    expect(resultado).toMatchObject({
      habilitado: false,
      alterado: true,
    });

    expect(auditoria.registrar)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          dadosAnteriores: {
            modulo,
            habilitado: true,
          },
          dadosPosteriores: {
            modulo,
            habilitado: false,
          },
        }),
        expect.anything(),
      );
  });

  it('nao grava nem audita desativacao de modulo ja ausente', async () => {
    const {
      service,
      transacao,
      auditoria,
    } = preparar();

    const resultado =
      await service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        false,
      );

    expect(resultado.alterado).toBe(false);

    expect(transacao.empresaModulo.upsert)
      .not.toHaveBeenCalled();

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('nao duplica auditoria quando estado ja esta ativo', async () => {
    const {
      service,
      transacao,
      auditoria,
    } = preparar({
      habilitado: true,
    });

    const resultado =
      await service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        true,
      );

    expect(resultado.alterado).toBe(false);

    expect(transacao.empresaModulo.upsert)
      .not.toHaveBeenCalled();

    expect(auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('bloqueia alteracao para empresa inexistente', async () => {
    const { service, transacao } = preparar();

    transacao.$queryRaw.mockResolvedValueOnce([]);

    await expect(
      service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        true,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(transacao.empresaModulo.upsert)
      .not.toHaveBeenCalled();
  });

  it('bloqueia alteracao por administrador inativo', async () => {
    const { service, transacao } = preparar();

    transacao.administradorPlataforma.findFirst
      .mockResolvedValueOnce(null);

    await expect(
      service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        true,
      ),
    ).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(transacao.$queryRaw)
      .not.toHaveBeenCalled();

    expect(transacao.empresaModulo.upsert)
      .not.toHaveBeenCalled();
  });

  it('preserva erro de auditoria para reverter transacao real', async () => {
    const { service, auditoria } = preparar();

    const erro = new Error(
      'Falha proposital da auditoria',
    );

    auditoria.registrar
      .mockRejectedValueOnce(erro)
      .mockResolvedValueOnce({
        id: 'auditoria-falha',
      });

    await expect(
      service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        true,
      ),
    ).rejects.toBe(erro);

    expect(auditoria.registrar)
      .toHaveBeenCalledTimes(2);

    expect(auditoria.registrar)
      .toHaveBeenLastCalledWith(
        expect.objectContaining({
          resultado: ResultadoAuditoria.FALHA,
          motivo: 'Error',
        }),
      );
  });

  it('rejeita modulo desconhecido', async () => {
    const { service, prisma } = preparar();

    await expect(
      service.alterarHabilitacao(
        administradorId,
        empresaId,
        'MODULO_INVENTADO',
        true,
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('rejeita valor habilitado que nao seja booleano', async () => {
    const { service, prisma } = preparar();

    await expect(
      service.alterarHabilitacao(
        administradorId,
        empresaId,
        modulo,
        'true' as unknown as boolean,
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('rejeita identificador invalido de empresa', async () => {
    const { service, prisma } = preparar();

    await expect(
      service.alterarHabilitacao(
        administradorId,
        'empresa-invalida',
        modulo,
        true,
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.$transaction)
      .not.toHaveBeenCalled();
  });
});
