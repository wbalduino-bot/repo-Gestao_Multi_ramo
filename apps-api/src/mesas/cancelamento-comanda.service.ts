import { impedirAlteracaoDuranteRecebimento } from './reserva-recebimento.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
  type Comanda,
} from '@prisma/client';

import { isUUID } from 'class-validator';

import {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

/**
 * Dados recuperados sob bloqueio da comanda.
 *
 * Nenhum valor comercial ou financeiro precisa
 * ser informado pelo navegador.
 */
type ComandaBloqueada = Pick<
  Comanda,
  | 'id'
  | 'mesaId'
  | 'status'
  | 'vendaId'
  | 'encerradaPorId'
  | 'encerradaEm'
>;

/**
 * Cancela exclusivamente comandas sem pedidos.
 *
 * O cancelamento libera a mesa sem gerar venda,
 * movimentacao de estoque ou recebimento financeiro.
 *
 * Comandas com historico de pedidos exigem um
 * tratamento comercial especifico, mesmo quando
 * todos os seus itens estiverem cancelados.
 */
@Injectable()
export class CancelamentoComandaService {
  private readonly logger = new Logger(
    CancelamentoComandaService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Mantem o mesmo contrato de resposta em um
   * cancelamento original ou em um reenvio valido.
   *
   * Nao informa que a mesa esta atualmente livre,
   * pois outro atendimento pode ter sido aberto
   * depois do cancelamento original.
   */
  private resumir(
    comanda: ComandaBloqueada,
    encerradaEm: Date,
  ) {
    return {
      comandaId: comanda.id,
      mesaId: comanda.mesaId,
      status: 'CANCELADA' as const,
      vendaId: null,
      encerradaEm,
    };
  }

  async cancelar(
    empresaId: string,
    usuarioId: string,
    comandaId: string,
  ) {
    /*
     * A rota tambem devera validar o UUID.
     * Esta verificacao protege chamadas internas.
     */
    if (
      typeof comandaId !== 'string' ||
      !isUUID(comandaId)
    ) {
      throw new BadRequestException(
        'Identificador da comanda inválido.',
      );
    }

    const idComanda = comandaId.toLowerCase();

    /*
     * Somente registra auditoria de falha quando
     * a identidade e a comanda empresarial tiverem
     * sido efetivamente confirmadas.
     */
    let contextoValidado = false;

    try {
      return await this.prisma.$transaction(
        async tx => {
          /*
           * Revalida a identidade do operador
           * antes de acessar dados da comanda.
           */
          const usuario =
            await tx.usuario.findFirst({
              where: {
                id: usuarioId,
                empresaId,
                ativo: true,
              },
              select: {
                id: true,
              },
            });

          if (
            !usuario ||
            usuario.id !== usuarioId
          ) {
            throw new ForbiddenException(
              'Usuário não autorizado nesta empresa.',
            );
          }

          /*
           * Utiliza o mesmo bloqueio adquirido
           * durante o lancamento de pedidos,
           * entrega, producao e fechamento.
           *
           * ReadCommitted permite enxergar os
           * pedidos confirmados enquanto esta
           * operacao aguardava o bloqueio.
           */
          const comandas = await tx.$queryRaw<
            ComandaBloqueada[]
          >`
            SELECT
              "id",
              "mesaId",
              "status",
              "vendaId",
              "encerradaPorId",
              "encerradaEm"
            FROM "Comanda"
            WHERE "empresaId" = ${empresaId}::uuid
              AND "id" = ${idComanda}::uuid
            FOR UPDATE
          `;

          const comanda = comandas[0];

          if (
            comandas.length !== 1 ||
            !comanda ||
            comanda.id !== idComanda
          ) {
            throw new NotFoundException(
              'Comanda não encontrada nesta empresa.',
            );
          }

          contextoValidado = true;

          /*
           * Uma comanda encerrada comercialmente
           * nunca pode ser convertida em cancelada.
           */
          if (
            comanda.status === 'ENCERRADA' ||
            comanda.vendaId !== null
          ) {
            throw new ConflictException(
              'Comanda encerrada ou vinculada a uma venda não pode ser cancelada.',
            );
          }

          /*
           * A consulta ocorre depois do bloqueio.
           *
           * Qualquer pedido historico impede
           * o cancelamento simples, inclusive
           * pedidos integralmente cancelados.
           */
          // Consulta a reserva depois do bloqueio da comanda.
          await impedirAlteracaoDuranteRecebimento(tx, empresaId, idComanda);

          const quantidadePedidos =
            await tx.pedido.count({
              where: {
                empresaId,
                comandaId: idComanda,
              },
            });

          if (quantidadePedidos !== 0) {
            throw new ConflictException({
              codigo:
                'COMANDA_POSSUI_PEDIDOS',
              message:
                'A comanda possui histórico de pedidos e exige tratamento comercial específico.',
            });
          }

          /*
           * Recupera um cancelamento anterior
           * do mesmo operador sem alterar a data,
           * repetir auditoria de sucesso ou tocar
           * em um novo atendimento da mesa.
           */
          if (
            comanda.status === 'CANCELADA'
          ) {
            if (
              comanda.encerradaPorId !== usuarioId ||
              !comanda.encerradaEm
            ) {
              throw new ConflictException(
                'A comanda já foi cancelada por outra operação.',
              );
            }

            return this.resumir(
              comanda,
              comanda.encerradaEm,
            );
          }

          if (
            comanda.status !== 'ABERTA' ||
            comanda.encerradaPorId !== null ||
            comanda.encerradaEm !== null
          ) {
            throw new ConflictException(
              'A comanda não está disponível para cancelamento.',
            );
          }

          const encerradaEm = new Date();

          /*
           * Reforca a ausencia de pedidos e venda
           * no proprio comando de atualizacao.
           *
           * Nenhuma alteracao na tabela Mesa
           * e necessaria: a ocupacao depende
           * da existencia de uma comanda aberta.
           */
          const cancelamento =
            await tx.comanda.updateMany({
              where: {
                id: idComanda,
                empresaId,
                status: 'ABERTA',
                vendaId: null,
                encerradaPorId: null,
                encerradaEm: null,
                pedidos: {
                  none: {},
                },
              },
              data: {
                status: 'CANCELADA',
                encerradaPorId: usuarioId,
                encerradaEm,
              },
            });

          if (cancelamento.count !== 1) {
            throw new ConflictException(
              'Não foi possível confirmar o cancelamento da comanda.',
            );
          }

          /*
           * A auditoria participa obrigatoriamente
           * da mesma transacao.
           *
           * Caso ela falhe, o cancelamento deve
           * ser revertido pelo PostgreSQL.
           */
          await this.auditoria.registrar({
            empresaId,
            atorId: usuarioId,
            tipoAtor:
              TipoAtorAuditoria.USUARIO_EMPRESA,
            modulo: 'COMANDAS',
            acao: 'CANCELAR',
            entidade: 'COMANDA',
            entidadeId: idComanda,
            resultado:
              ResultadoAuditoria.SUCESSO,
            dadosAnteriores: {
              status: 'ABERTA',
            },
            dadosPosteriores: {
              status: 'CANCELADA',
              mesaId: comanda.mesaId,
              encerradaEm:
                encerradaEm.toISOString(),
              vendaId: null,
            },
            metadados: {
              motivo: 'SEM_PEDIDOS',
              quantidadePedidos: 0,
              vendaGerada: false,
              estoqueMovimentado: false,
            },
          }, tx);

          return this.resumir(
            comanda,
            encerradaEm,
          );
        },
        {
          isolationLevel:
            Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5000,
          timeout: 30000,
        },
      );
    } catch (erro) {
      /*
       * A falha comercial e registrada fora
       * da transacao revertida, sem substituir
       * o erro original por falha de auditoria.
       */
      if (contextoValidado) {
        try {
          await this.auditoria.registrar({
            empresaId,
            atorId: usuarioId,
            tipoAtor:
              TipoAtorAuditoria.USUARIO_EMPRESA,
            modulo: 'COMANDAS',
            acao: 'CANCELAR',
            entidade: 'COMANDA',
            entidadeId: idComanda,
            resultado:
              ResultadoAuditoria.FALHA,
            motivo:
              'Cancelamento não confirmado nesta tentativa.',
          });
        } catch {
          this.logger.warn(
            'Não foi possível registrar a falha de cancelamento da comanda.',
          );
        }
      }

      /*
       * Nao executa um segundo cancelamento
       * automaticamente apos conflito de banco.
       *
       * O operador deve consultar o atendimento
       * e pode reenviar a mesma solicitacao.
       */
      if (
        erro instanceof
          Prisma.PrismaClientKnownRequestError &&
        (
          erro.code === 'P2034' ||
          erro.code === 'P2028' ||
          (
            erro.code === 'P2010' &&
            (
              erro.meta?.code === '40P01' ||
              erro.meta?.code === '40001'
            )
          )
        )
      ) {
        throw new ConflictException({
          codigo:
            'CANCELAMENTO_NAO_CONFIRMADO',
          message:
            'Não foi possível confirmar o cancelamento. Consulte o estado atualizado da comanda.',
        });
      }

      throw erro;
    }
  }
}
