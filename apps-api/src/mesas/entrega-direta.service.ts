import { impedirAlteracaoDuranteRecebimento } from './reserva-recebimento.js';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  DestinoProducao,
  ResultadoAuditoria,
  StatusItemPedido,
  TipoAtorAuditoria,
} from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';

/**
 * Controla a entrega de itens que nao exigem preparacao.
 *
 * Esta operacao e independente da fila de producao.
 *
 * Regras:
 * - Somente ENTREGA_DIRETA pode ser confirmada.
 * - A transicao permitida e PENDENTE -> ENTREGUE.
 * - A comanda precisa permanecer aberta.
 * - O pedido nao pode estar cancelado.
 * - A entrega nao altera precos ou quantidades.
 * - A entrega nao encerra a comanda.
 * - A entrega nao registra pagamento.
 * - O status agregado do pedido nao e modificado.
 */
@Injectable()
export class EntregaDiretaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Confirma a entrega fisica de um item da comanda.
   *
   * empresaId e atorId devem vir exclusivamente
   * da sessao autenticada.
   *
   * Ordem dos bloqueios:
   * 1. Comanda;
   * 2. ItemPedido.
   *
   * A ordem e equivalente a utilizada na producao,
   * reduzindo riscos de concorrencia e deadlocks.
   */
  async confirmarEntrega(
    empresaId: string,
    atorId: string,
    comandaId: string,
    itemId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Confirma que o operador continua ativo
      // e vinculado a empresa autenticada.
      const usuario = await tx.usuario.findFirst({
        where: {
          id: atorId,
          empresaId,
          ativo: true,
        },
        select: {
          id: true,
        },
      });

      if (!usuario) {
        throw new ForbiddenException(
          'Usuario inativo ou sem acesso a esta empresa.',
        );
      }

      /*
       * Bloqueia a comanda antes de consultar o item.
       *
       * Isso impede que o fechamento da comanda
       * ocorra simultaneamente a confirmacao da entrega,
       * desde que o fechamento utilize a mesma ordem
       * de bloqueios.
       *
       * O identificador empresarial participa do SQL.
       */
      const comandas = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
        }>
      >`
        SELECT "id", "status"
        FROM "Comanda"
        WHERE "empresaId" = ${empresaId}::uuid
          AND "id" = ${comandaId}::uuid
        FOR UPDATE
      `;

      const comanda = comandas[0];

      if (!comanda) {
        throw new NotFoundException(
          'Comanda nao encontrada nesta empresa.',
        );
      }

      if (comanda.status !== 'ABERTA') {
        throw new ConflictException(
          'Nao e permitido entregar itens de comanda fechada.',
        );
      }

      // Consulta a reserva depois do bloqueio da comanda.
      await impedirAlteracaoDuranteRecebimento(tx, empresaId, comandaId);

      /*
       * Bloqueia o item individualmente.
       *
       * Duas confirmacoes simultaneas nao podem
       * utilizar o mesmo estado PENDENTE.
       *
       * O destino utilizado e o historico salvo
       * no ItemPedido, nao o cadastro atual do produto.
       */
      const itens = await tx.$queryRaw<
        Array<{
          id: string;
          pedidoId: string;
          status: StatusItemPedido;
          destinoProducao: DestinoProducao;
        }>
      >`
        SELECT
          "id",
          "pedidoId",
          "status",
          "destinoProducao"
        FROM "ItemPedido"
        WHERE "empresaId" = ${empresaId}::uuid
          AND "id" = ${itemId}::uuid
        FOR UPDATE
      `;

      const item = itens[0];

      if (!item) {
        throw new NotFoundException(
          'Item nao encontrado nesta empresa.',
        );
      }

      /*
       * Confirma que o item pertence a um pedido
       * vinculado a comanda informada na operacao.
       *
       * Tambem impede entregas de pedidos cancelados.
       */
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

      if (!pedido) {
        throw new NotFoundException(
          'Item nao encontrado nesta comanda.',
        );
      }

      if (pedido.status === 'CANCELADO') {
        throw new ConflictException(
          'Nao e permitido entregar item de pedido cancelado.',
        );
      }

      /*
       * Produtos que exigem preparacao devem continuar
       * utilizando exclusivamente o fluxo de producao.
       */
      if (
        item.destinoProducao !==
        DestinoProducao.ENTREGA_DIRETA
      ) {
        throw new ConflictException(
          'Este item exige preparacao e nao pode utilizar a entrega direta.',
        );
      }

      /*
       * Somente um item ainda pendente pode ser entregue.
       *
       * Uma segunda confirmacao do mesmo item sera
       * rejeitada, evitando duplicidade operacional.
       */
      if (item.status !== StatusItemPedido.PENDENTE) {
        throw new ConflictException(
          'Este item nao esta pendente de entrega.',
        );
      }

      /*
       * Mantem uma condicao adicional na atualizacao
       * para impedir gravacoes em estado divergente.
       */
      const alteracao = await tx.itemPedido.updateMany({
        where: {
          id: itemId,
          empresaId,
          pedidoId: pedido.id,
          destinoProducao:
            DestinoProducao.ENTREGA_DIRETA,
          status: StatusItemPedido.PENDENTE,
        },
        data: {
          status: StatusItemPedido.ENTREGUE,
        },
      });

      if (alteracao.count !== 1) {
        throw new ConflictException(
          'O estado do item mudou durante a entrega.',
        );
      }

      /*
       * Auditoria obrigatoria dentro da mesma transacao.
       *
       * Se o registro falhar, a entrega sera desfeita.
       *
       * Precos, custos, dados de pagamento e informacoes
       * pessoais desnecessarias nao sao registrados.
       */
      await this.auditoria.registrar({
        empresaId,
        atorId,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'COMANDAS',
        acao: 'CONFIRMAR_ENTREGA_DIRETA',
        entidade: 'ITEM_PEDIDO',
        entidadeId: itemId,
        resultado: ResultadoAuditoria.SUCESSO,
        dadosAnteriores: {
          status: StatusItemPedido.PENDENTE,
        },
        dadosPosteriores: {
          status: StatusItemPedido.ENTREGUE,
        },
        metadados: {
          pedidoId: pedido.id,
          comandaId,
          destinoProducao:
            DestinoProducao.ENTREGA_DIRETA,
        },
      }, tx);

      /*
       * Retorna apenas os dados operacionais necessarios.
       *
       * Nao atualiza o status agregado do Pedido:
       * CONCLUIDO continua representando a preparacao.
       *
       * Tambem nao altera valores nem encerra a comanda.
       */
      return {
        itemId,
        pedidoId: pedido.id,
        comandaId,
        destinoProducao:
          DestinoProducao.ENTREGA_DIRETA,
        statusAnterior: StatusItemPedido.PENDENTE,
        status: StatusItemPedido.ENTREGUE,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
