import { impedirAlteracaoDuranteRecebimento } from './reserva-recebimento.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import {
  Prisma,
  DestinoProducao,
  ResultadoAuditoria,
  StatusItemPedido,
  TipoAtorAuditoria,
  type StatusPedido,
} from '@prisma/client';

/**
 * Cada item pode avancar somente uma etapa.
 * CANCELADO exige um fluxo gerencial separado.
 */
const PROXIMO_STATUS = {
  PENDENTE: StatusItemPedido.EM_PREPARO,
  EM_PREPARO: StatusItemPedido.PRONTO,
  PRONTO: StatusItemPedido.ENTREGUE,
} as const;

// Limita a resposta para evitar consultas excessivas.
// A paginacao permite consultar os demais itens.
const ITENS_POR_PAGINA = 50;

@Injectable()
export class ProducaoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Lista os itens que ainda exigem acompanhamento.
   *
   * Regras:
   * - empresaId vem exclusivamente da autenticacao;
   * - somente comandas abertas entram na fila;
   * - pedidos cancelados ficam de fora;
   * - itens entregues ou cancelados nao aparecem;
   * - a ordem prioriza os lancamentos mais antigos;
   * - custos e precos nao sao consultados.
   *
   * A operacao nao realiza gravacoes.
   */

  /**
   * Atualiza um item individual de producao.
   *
   * Ordem de bloqueio:
   * 1. Comanda (mesma regra dos lancamentos).
   * 2. Item do pedido.
   *
   * Essa ordem protege a operacao contra o futuro
   * fechamento financeiro da mesa e atualizacoes
   * concorrentes do mesmo item.
   */
  async atualizarStatusItem(
    empresaId: string,
    atorId: string,
    itemId: string,
    statusEsperado: StatusItemPedido,
    novoStatus: StatusItemPedido,
  ) {
    const proximoPermitido =
      PROXIMO_STATUS[
        statusEsperado as keyof typeof PROXIMO_STATUS
      ];

    // A verificacao no service protege inclusive chamadas
    // que nao passem pelo ValidationPipe HTTP.
    if (
      !proximoPermitido ||
      proximoPermitido !== novoStatus
    ) {
      throw new BadRequestException(
        'Transicao invalida. Avance somente uma etapa de producao.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // Confirma que o operador ainda possui uma conta
      // ativa na mesma empresa.
      const usuario = await tx.usuario.findFirst({
        where: {
          id: atorId,
          empresaId,
          ativo: true,
        },
        select: { id: true },
      });

      if (!usuario) {
        throw new ForbiddenException(
          'Usuario inativo ou sem acesso a esta empresa.',
        );
      }

      // Identifica a comanda antes de adquirir o bloqueio.
      // Esta consulta nunca procura itens de outra empresa.
      const identificacao = await tx.itemPedido.findFirst({
        where: { id: itemId, empresaId },
        select: {
          pedido: {
            select: { comandaId: true },
          },
        },
      });

      if (!identificacao) {
        throw new NotFoundException(
          'Item de producao nao encontrado nesta empresa.',
        );
      }

      const comandaId = identificacao.pedido.comandaId;

      // A comanda e bloqueada primeiro, mantendo a mesma
      // ordem utilizada no lancamento de novos pedidos.
      const comandas = await tx.$queryRaw<
        Array<{ id: string; status: string }>
      >`
        SELECT "id", "status"
        FROM "Comanda"
        WHERE "empresaId" = ${empresaId}::uuid
          AND "id" = ${comandaId}::uuid
        FOR UPDATE
      `;

      if (!comandas[0]) {
        throw new NotFoundException(
          'Comanda nao encontrada nesta empresa.',
        );
      }

      if (comandas[0].status !== 'ABERTA') {
        throw new ConflictException(
          'Nao e permitido atualizar producao de comanda fechada.',
        );
      }

      // Consulta a reserva depois do bloqueio da comanda.
      await impedirAlteracaoDuranteRecebimento(tx, empresaId, comandaId);

      // Bloqueia o item para impedir duas alteracoes
      // simultaneas baseadas em um estado desatualizado.
      const bloqueados = await tx.$queryRaw<
        Array<{
          id: string;
          pedidoId: string;
          status: StatusItemPedido;
          destinoProducao: DestinoProducao;
        }>
      >`
        SELECT "id", "pedidoId", "status", "destinoProducao"
        FROM "ItemPedido"
        WHERE "empresaId" = ${empresaId}::uuid
          AND "id" = ${itemId}::uuid
        FOR UPDATE
      `;

      const item = bloqueados[0];

      if (!item) {
        throw new NotFoundException(
          'Item de producao nao encontrado nesta empresa.',
        );
      }

      // Somente os destinos expressamente autorizados
      // podem passar pelas etapas de preparacao.
      // Bebidas e demais itens de entrega direta
      // permanecem exclusivamente no consumo da comanda.
      if (
        item.destinoProducao !== DestinoProducao.CHURRASQUEIRA &&
        item.destinoProducao !== DestinoProducao.COZINHA
      ) {
        throw new ConflictException(
          'Este item nao exige preparo e nao pode ser atualizado pela fila de producao.',
        );
      }

      // Depois dos bloqueios, confirma novamente que
      // o pedido ainda pertence a comanda correta.
      const pedido = await tx.pedido.findFirst({
        where: {
          id: item.pedidoId,
          empresaId,
          comandaId,
        },
        select: {
          id: true,
          status: true,
        },
      });

      if (!pedido || pedido.status === 'CANCELADO') {
        throw new ConflictException(
          'O pedido nao permite atualizacao de producao.',
        );
      }

      if (item.status !== statusEsperado) {
        throw new ConflictException(
          'O item foi atualizado por outro operador. Atualize a fila.',
        );
      }

      // A verificacao adicional na atualizacao preserva
      // o estado esperado mesmo dentro da transacao.
      const alteracao = await tx.itemPedido.updateMany({
        where: {
          id: itemId,
          empresaId,
          status: statusEsperado,
        },
        data: { status: novoStatus },
      });

      if (alteracao.count !== 1) {
        throw new ConflictException(
          'O estado do item mudou durante a atualizacao.',
        );
      }

      // O estado agregado acompanha somente os itens
      // que exigem preparo na cozinha ou churrasqueira.
      //
      // ENTREGA_DIRETA continua contabilizada na comanda,
      // sem participar do ciclo de producao.
      const estados = await tx.itemPedido.findMany({
        where: {
          empresaId,
          pedidoId: pedido.id,
        },
        select: {
          status: true,
          destinoProducao: true,
        },
      });

      const ativos = estados.filter(
        (registro) =>
          registro.status !== StatusItemPedido.CANCELADO &&
          (
            registro.destinoProducao ===
              DestinoProducao.CHURRASQUEIRA ||
            registro.destinoProducao ===
              DestinoProducao.COZINHA
          ),
      );

      if (ativos.length === 0) {
        throw new ConflictException(
          'Pedido sem itens ativos para producao.',
        );
      }

      let statusPedido: StatusPedido = 'REGISTRADO';

      if (
        ativos.every(
          (registro) =>
            registro.status === StatusItemPedido.ENTREGUE,
        )
      ) {
        statusPedido = 'CONCLUIDO';
      } else if (
        ativos.some(
          (registro) =>
            registro.status !== StatusItemPedido.PENDENTE,
        )
      ) {
        statusPedido = 'EM_PREPARO';
      }

      if (pedido.status !== statusPedido) {
        const alteracaoPedido = await tx.pedido.updateMany({
          where: {
            id: pedido.id,
            empresaId,
            status: { not: 'CANCELADO' },
          },
          data: { status: statusPedido },
        });

        if (alteracaoPedido.count !== 1) {
          throw new ConflictException(
            'Nao foi possivel atualizar o estado do pedido.',
          );
        }
      }

      // A auditoria integra a mesma transacao.
      // Em caso de erro, o PostgreSQL desfaz as mudancas.
      await this.auditoria.registrar({
        empresaId,
        atorId,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'PRODUCAO',
        acao: 'ATUALIZAR_STATUS',
        entidade: 'ITEM_PEDIDO',
        entidadeId: itemId,
        resultado: ResultadoAuditoria.SUCESSO,
        dadosAnteriores: {
          status: statusEsperado,
        },
        dadosPosteriores: {
          status: novoStatus,
          statusPedido,
        },
        metadados: {
          pedidoId: pedido.id,
          comandaId,
        },
      }, tx);

      return {
        itemId,
        pedidoId: pedido.id,
        comandaId,
        statusAnterior: statusEsperado,
        status: novoStatus,
        statusPedido,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async consultarFila(
    empresaId: string,
    pagina: number,
  ) {
    if (
      !Number.isSafeInteger(pagina) ||
      pagina < 1 ||
      pagina > 10000
    ) {
      throw new BadRequestException(
        'A pagina deve estar entre 1 e 10000.',
      );
    }

    const itens = await this.prisma.itemPedido.findMany({
      where: {
        empresaId,

        // Utiliza o destino gravado no momento do pedido.
        // Alteracoes posteriores no cadastro do produto
        // nao modificam seu historico de producao.
        destinoProducao: {
          in: [
            DestinoProducao.CHURRASQUEIRA,
            DestinoProducao.COZINHA,
          ],
        },

        status: {
          in: [
            'PENDENTE',
            'EM_PREPARO',
            'PRONTO',
          ],
        },

        pedido: {
          is: {
            status: {
              not: 'CANCELADO',
            },

            comanda: {
              is: {
                status: 'ABERTA',
              },
            },
          },
        },
      },

      orderBy: [
        { criadoEm: 'asc' },
        { id: 'asc' },
      ],

      skip: (pagina - 1) * ITENS_POR_PAGINA,

      // Um registro adicional indica se existe
      // uma proxima pagina de resultados.
      take: ITENS_POR_PAGINA + 1,

      select: {
        id: true,
        quantidade: true,
        observacao: true,
        status: true,
        criadoEm: true,

        produto: {
          select: {
            nome: true,
          },
        },

        pedido: {
          select: {
            id: true,
            criadoEm: true,

            lancadoPor: {
              select: {
                nome: true,
              },
            },

            comanda: {
              select: {
                id: true,

                mesa: {
                  select: {
                    numero: true,
                    nome: true,
                  },
                },

                abertaPor: {
                  select: {
                    nome: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const temProximaPagina =
      itens.length > ITENS_POR_PAGINA;

    return {
      pagina,
      limite: ITENS_POR_PAGINA,
      temProximaPagina,

      // Mantem os itens separados. Dois itens do
      // mesmo produto podem ter observacoes diferentes.
      itens: itens
        .slice(0, ITENS_POR_PAGINA)
        .map((item) => ({
          itemId: item.id,
          pedidoId: item.pedido.id,
          comandaId: item.pedido.comanda.id,

          mesaNumero:
            item.pedido.comanda.mesa.numero,

          mesaNome:
            item.pedido.comanda.mesa.nome,

          produtoNome: item.produto.nome,
          quantidade: item.quantidade.toString(),
          observacao: item.observacao,
          status: item.status,

          criadoEm: item.criadoEm,
          pedidoCriadoEm: item.pedido.criadoEm,

          operadorAbertura:
            item.pedido.comanda.abertaPor.nome,

          operadorLancamento:
            item.pedido.lancadoPor.nome,
        })),
    };
  }
}
