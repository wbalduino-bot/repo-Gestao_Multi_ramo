import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ResultadoAuditoria,
} from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';
import { MesasService } from './mesas.service.js';

describe('MesasService', () => {
  const auditoria = {
    registrar: vi.fn(),
  } as unknown as AuditoriaService;
  it('deve consultar somente mesas da empresa autenticada', async () => {
    const findMany = vi.fn().mockResolvedValue([]);

    const prisma = {
      mesa: { findMany },
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    const resultado = await service.listar('empresa-teste');

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          empresaId: 'empresa-teste',
        },
      }),
    );

    expect(resultado).toEqual([]);
  });

  it('deve identificar ocupacao pela comanda aberta', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'mesa-1',
        numero: 1,
        nome: null,
        ativa: true,
        comandas: [],
      },
      {
        id: 'mesa-2',
        numero: 2,
        nome: null,
        ativa: true,
        comandas: [{ id: 'comanda-2' }],
      },
    ]);

    const prisma = {
      mesa: { findMany },
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    const resultado = await service.listar('empresa-teste');

    expect(resultado[0]).toMatchObject({
      numero: 1,
      ocupada: false,
      comandaAbertaId: null,
    });

    expect(resultado[1]).toMatchObject({
      numero: 2,
      ocupada: true,
      comandaAbertaId: 'comanda-2',
    });
  });
  it('cadastra mesa com auditoria transacional', async () => {
    const mesa = {
      id: 'mesa-1',
      numero: 2,
      nome: 'Varanda',
      ativa: true,
    };

    const tx = {
      mesa: {
        create: vi.fn().mockResolvedValue(mesa),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const registrar = vi.fn().mockResolvedValue(undefined);

    const auditoriaTeste = {
      registrar,
    } as unknown as AuditoriaService;

    const service = new MesasService(
      prisma,
      auditoriaTeste,
    );

    const resultado = await service.criar(
      'empresa-a',
      'usuario-a',
      { numero: 2, nome: ' Varanda ' },
    );

    expect(resultado).toEqual(mesa);

    expect(tx.mesa.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          empresaId: 'empresa-a',
          numero: 2,
          nome: 'Varanda',
        },
      }),
    );

    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId: 'empresa-a',
        atorId: 'usuario-a',
        modulo: 'MESAS',
        resultado: ResultadoAuditoria.SUCESSO,
      }),
      tx,
    );
  });

  it('rejeita numero invalido antes da transacao', async () => {
    const transacao = vi.fn();

    const prisma = {
      $transaction: transacao,
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    await expect(
      service.criar('empresa-a', 'usuario-a', {
        numero: 0,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(transacao).not.toHaveBeenCalled();
  });

  it('retorna conflito para mesa duplicada', async () => {
    const erro = new Prisma.PrismaClientKnownRequestError(
      'Registro duplicado.',
      {
        code: 'P2002',
        clientVersion: '6.19.3',
      },
    );

    const prisma = {
      $transaction: vi.fn().mockRejectedValue(erro),
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    await expect(
      service.criar('empresa-a', 'usuario-a', {
        numero: 2,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('propaga falha da auditoria', async () => {
    const tx = {
      mesa: {
        create: vi.fn().mockResolvedValue({
          id: 'mesa-1',
          numero: 1,
          nome: null,
          ativa: true,
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const auditoriaFalha = {
      registrar: vi.fn().mockRejectedValue(
        new Error('Falha auditoria'),
      ),
    } as unknown as AuditoriaService;

    const service = new MesasService(
      prisma,
      auditoriaFalha,
    );

    await expect(
      service.criar('empresa-a', 'usuario-a', {
        numero: 1,
      }),
    ).rejects.toThrow('Falha auditoria');
  });

  it('abre comanda na mesa da empresa autenticada', async () => {
    const comanda = {
      id: 'comanda-1',
      mesaId: 'mesa-1',
      status: 'ABERTA',
      abertaEm: new Date(),
    };

    const tx = {
      mesa: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'mesa-1',
          ativa: true,
        }),
      },
      comanda: {
        create: vi.fn().mockResolvedValue(comanda),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const registrar = vi.fn().mockResolvedValue(undefined);

    const auditoriaTeste = {
      registrar,
    } as unknown as AuditoriaService;

    const service = new MesasService(prisma, auditoriaTeste);

    const resultado = await service.abrirComanda(
      'empresa-a',
      'usuario-a',
      'mesa-1',
    );

    expect(resultado).toEqual(comanda);

    expect(tx.mesa.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'mesa-1',
        empresaId: 'empresa-a',
      },
      select: {
        id: true,
        ativa: true,
      },
    });

    expect(tx.comanda.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          empresaId: 'empresa-a',
          mesaId: 'mesa-1',
          abertaPorId: 'usuario-a',
        },
      }),
    );

    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId: 'empresa-a',
        atorId: 'usuario-a',
        modulo: 'COMANDAS',
        resultado: ResultadoAuditoria.SUCESSO,
      }),
      tx,
    );
  });

  it('impede abrir comanda em mesa inexistente', async () => {
    const tx = {
      mesa: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      comanda: {
        create: vi.fn(),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    await expect(
      service.abrirComanda('empresa-a', 'usuario-a', 'mesa-x'),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(tx.comanda.create).not.toHaveBeenCalled();
  });

  it('impede abertura em mesa inativa', async () => {
    const tx = {
      mesa: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'mesa-1',
          ativa: false,
        }),
      },
      comanda: {
        create: vi.fn(),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    await expect(
      service.abrirComanda('empresa-a', 'usuario-a', 'mesa-1'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.comanda.create).not.toHaveBeenCalled();
  });

  it('impede segunda comanda aberta na mesma mesa', async () => {
    const erro = new Prisma.PrismaClientKnownRequestError(
      'Restricao de unicidade.',
      {
        code: 'P2002',
        clientVersion: '6.19.3',
      },
    );

    const prisma = {
      $transaction: vi.fn().mockRejectedValue(erro),
    } as unknown as PrismaService;

    const service = new MesasService(prisma, auditoria);

    await expect(
      service.abrirComanda('empresa-a', 'usuario-a', 'mesa-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('propaga falha da auditoria ao abrir comanda', async () => {
    const tx = {
      mesa: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'mesa-1',
          ativa: true,
        }),
      },
      comanda: {
        create: vi.fn().mockResolvedValue({
          id: 'comanda-1',
          mesaId: 'mesa-1',
          status: 'ABERTA',
          abertaEm: new Date(),
        }),
      },
    };

    const prisma = {
      $transaction: vi.fn().mockImplementation(
        (fn) => fn(tx),
      ),
    } as unknown as PrismaService;

    const auditoriaFalha = {
      registrar: vi.fn().mockRejectedValue(
        new Error('Falha auditoria'),
      ),
    } as unknown as AuditoriaService;

    const service = new MesasService(prisma, auditoriaFalha);

    await expect(
      service.abrirComanda('empresa-a', 'usuario-a', 'mesa-1'),
    ).rejects.toThrow('Falha auditoria');
  });
});
