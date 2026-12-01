import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
} from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { CriarMesaDto } from './dto/criar-mesa.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class MesasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Lista somente as mesas da empresa autenticada.
   *
   * A ocupacao e calculada pela comanda ABERTA,
   * evitando manter dois estados independentes.
   *
   * Esta consulta nao altera mesas ou comandas.
   */
  async listar(empresaId: string) {
    const mesas = await this.prisma.mesa.findMany({
      where: { empresaId },
      orderBy: [
        { numero: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        numero: true,
        nome: true,
        ativa: true,
        comandas: {
          where: { status: 'ABERTA' },
          take: 1,
          select: {
            id: true,
          },
        },
      },
    });

    return mesas.map(({ comandas, ...mesa }) => ({
      ...mesa,
      ocupada: comandas.length > 0,
      comandaAbertaId: comandas[0]?.id ?? null,
    }));
  }
  /**
   * Cadastra uma mesa na empresa autenticada.
   *
   * A validacao e explicita para nao depender
   * de um ValidationPipe global.
   *
   * O cadastro e a auditoria utilizam a mesma
   * transacao: falhar a auditoria impede o cadastro.
   */
  async criar(
    empresaId: string,
    atorId: string,
    entrada: CriarMesaDto,
  ) {
    if (
      !entrada ||
      typeof entrada !== 'object' ||
      Array.isArray(entrada)
    ) {
      throw new BadRequestException(
        'Dados da mesa invalidos.',
      );
    }

    const dto = plainToInstance(CriarMesaDto, entrada);

    const erros = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    if (erros.length > 0) {
      throw new BadRequestException(
        'Informe numero de 1 a 9999 e nome valido.',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const mesa = await tx.mesa.create({
          data: {
            empresaId,
            numero: dto.numero,
            nome: dto.nome ?? null,
          },
          select: {
            id: true,
            numero: true,
            nome: true,
            ativa: true,
          },
        });

        await this.auditoria.registrar({
          empresaId,
          atorId,
          tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
          modulo: 'MESAS',
          acao: 'CRIAR',
          entidade: 'MESA',
          entidadeId: mesa.id,
          resultado: ResultadoAuditoria.SUCESSO,
          dadosPosteriores: {
            numero: mesa.numero,
            nome: mesa.nome,
            ativa: mesa.ativa,
          },
        }, tx);

        return mesa;
      });
    } catch (erro) {
      // A restricao unica do PostgreSQL protege
      // tambem cadastros simultaneos.
      if (
        erro instanceof Prisma.PrismaClientKnownRequestError &&
        erro.code === 'P2002'
      ) {
        throw new ConflictException(
          'Ja existe uma mesa com esse numero nesta empresa.',
        );
      }

      throw erro;
    }
  }

  /**
   * Abre uma nova comanda em uma mesa ativa.
   *
   * A consulta e restrita a empresa autenticada.
   * O indice unico parcial do PostgreSQL impede
   * duas comandas ABERTAS para a mesma mesa.
   *
   * A auditoria participa da mesma transacao.
   * Nenhum estoque ou pagamento e alterado.
   */
  async abrirComanda(
    empresaId: string,
    atorId: string,
    mesaId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const mesa = await tx.mesa.findFirst({
          where: {
            id: mesaId,
            empresaId,
          },
          select: {
            id: true,
            ativa: true,
          },
        });

        if (!mesa) {
          throw new NotFoundException(
            'Mesa nao encontrada.',
          );
        }

        if (!mesa.ativa) {
          throw new ConflictException(
            'A mesa esta inativa.',
          );
        }

        const comanda = await tx.comanda.create({
          data: {
            empresaId,
            mesaId,
            abertaPorId: atorId,
          },
          select: {
            id: true,
            mesaId: true,
            status: true,
            abertaEm: true,
          },
        });

        await this.auditoria.registrar({
          empresaId,
          atorId,
          tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
          modulo: 'COMANDAS',
          acao: 'CRIAR',
          entidade: 'COMANDA',
          entidadeId: comanda.id,
          resultado: ResultadoAuditoria.SUCESSO,
          dadosPosteriores: {
            mesaId,
            status: comanda.status,
          },
        }, tx);

        return comanda;
      });
    } catch (erro) {
      // O indice parcial tambem protege contra
      // duas aberturas concorrentes.
      if (
        erro instanceof Prisma.PrismaClientKnownRequestError &&
        erro.code === 'P2002'
      ) {
        throw new ConflictException(
          'Esta mesa ja possui uma comanda aberta.',
        );
      }

      throw erro;
    }
  }
}
