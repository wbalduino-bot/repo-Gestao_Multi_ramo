import { ConflictException } from '@nestjs/common';

import {
  Prisma,
  type ItemPedido,
  type Pedido,
} from '@prisma/client';

/**
 * Representa os dados historicos de um item lancado
 * em uma comanda.
 *
 * Os valores comerciais devem ser recuperados dos
 * pedidos persistidos, nunca do navegador ou dos
 * precos atuais do cadastro de produtos.
 */
export type ItemConsumoComanda = Pick<
  ItemPedido,
  | 'id'
  | 'empresaId'
  | 'pedidoId'
  | 'produtoId'
  | 'quantidade'
  | 'precoUnitario'
  | 'custoUnitario'
  | 'subtotal'
  | 'status'
>;

/**
 * Mantem a identificacao do pedido de origem para
 * validar o isolamento empresarial e comercial.
 */
export type PedidoConsumoComanda = Pick<
  Pedido,
  | 'id'
  | 'empresaId'
  | 'comandaId'
  | 'status'
> & {
  itens: readonly ItemConsumoComanda[];
};

/**
 * Calcula o consumo historico sem consultar ou
 * alterar o banco de dados.
 *
 * Pode ser utilizada na apresentacao da pre-conta
 * e dentro da futura transacao de fechamento.
 *
 * Os dados retornados sao internos ao backend.
 * O custo historico nao deve ser exposto aos
 * perfis operacionais sem autorizacao.
 */
export function calcularConsumoComanda(
  empresaId: string,
  comandaId: string,
  pedidos: readonly PedidoConsumoComanda[],
) {
  const pedidosProcessados = new Set<string>();
  const itensProcessados = new Set<string>();

  const itensCobraveis: ItemConsumoComanda[] = [];

  const quantidadesPorProduto = new Map<
    string,
    Prisma.Decimal
  >();

  let totalConsumo = new Prisma.Decimal(0);
  let quantidadeItensCancelados = 0;
  let quantidadeItensNaoEntregues = 0;

  for (const pedido of pedidos) {
    /*
     * A consulta do servico chamador deve filtrar
     * empresa e comanda.
     *
     * Esta validacao adicional impede consolidar
     * pedidos que nao pertencem ao atendimento.
     */
    if (
      pedido.empresaId !== empresaId ||
      pedido.comandaId !== comandaId
    ) {
      throw new ConflictException(
        'Pedido incompatível com a comanda informada.',
      );
    }

    if (pedidosProcessados.has(pedido.id)) {
      throw new ConflictException(
        'Pedido duplicado no cálculo da comanda.',
      );
    }

    pedidosProcessados.add(pedido.id);

    for (const item of pedido.itens) {
      /*
       * Confirma a origem de cada item antes de
       * considerar seus valores no consumo.
       */
      if (
        item.empresaId !== empresaId ||
        item.pedidoId !== pedido.id
      ) {
        throw new ConflictException(
          'Item incompatível com o pedido da comanda.',
        );
      }

      if (itensProcessados.has(item.id)) {
        throw new ConflictException(
          'Item duplicado no cálculo da comanda.',
        );
      }

      itensProcessados.add(item.id);

      /*
       * Itens cancelados nao integram o total
       * comercial nem a necessidade de estoque
       * desta futura venda.
       */
      if (item.status === 'CANCELADO') {
        quantidadeItensCancelados += 1;
        continue;
      }

      /*
       * Um pedido cancelado nao pode possuir itens
       * cobraveis sem uma resolucao da inconsistencia.
       *
       * Nao descartamos silenciosamente o consumo,
       * pois isso poderia provocar perda financeira.
       */
      if (pedido.status === 'CANCELADO') {
        throw new ConflictException(
          'Pedido cancelado possui item não cancelado.',
        );
      }

      const quantidade = item.quantidade;
      const preco = item.precoUnitario;
      const custo = item.custoUnitario;
      const subtotal = item.subtotal;

      /*
       * Valida a integridade dos dados historicos.
       *
       * A quantidade deve respeitar a precisao
       * utilizada pelas movimentacoes de estoque.
       * O custo historico ausente permanece nulo.
       */
      if (
        !quantidade.isFinite() ||
        quantidade.lte(0) ||
        quantidade.decimalPlaces() > 3 ||
        quantidade.gt('99999999999.999') ||
        !preco.isFinite() ||
        preco.lt(0) ||
        preco.decimalPlaces() > 2 ||
        !subtotal.isFinite() ||
        subtotal.lt(0) ||
        (
          custo !== null &&
          (!custo.isFinite() || custo.lt(0))
        )
      ) {
        throw new ConflictException(
          'Valores históricos inválidos no item da comanda.',
        );
      }

      /*
       * Confere a coerencia do subtotal persistido.
       *
       * O calculo nao substitui o valor historico.
       * Uma divergencia interrompe a consolidacao
       * para impedir cobrancas inconsistentes.
       */
      const subtotalEsperado = quantidade
        .mul(preco)
        .toDecimalPlaces(
          2,
          Prisma.Decimal.ROUND_HALF_UP,
        );

      if (!subtotal.eq(subtotalEsperado)) {
        throw new ConflictException(
          'Subtotal histórico inconsistente no item da comanda.',
        );
      }

      /*
       * Preserva cada linha comercial individual.
       *
       * O mesmo produto pode ter sido solicitado
       * em pedidos diferentes e por precos diferentes.
       */
      itensCobraveis.push(item);

      totalConsumo = totalConsumo.plus(subtotal);

      /*
       * Consolida somente as quantidades por produto.
       *
       * Essa consolidacao sera utilizada na validacao
       * acumulada do estoque antes do pagamento.
       */
      const quantidadeAnterior =
        quantidadesPorProduto.get(item.produtoId) ??
        new Prisma.Decimal(0);

      quantidadesPorProduto.set(
        item.produtoId,
        quantidadeAnterior.plus(quantidade),
      );

      /*
       * Um item ainda nao entregue continua fazendo
       * parte da pre-conta, mas deve ser identificado
       * antes de autorizar o fechamento normal.
       */
      if (item.status !== 'ENTREGUE') {
        quantidadeItensNaoEntregues += 1;
      }
    }
  }

  const temConsumo = itensCobraveis.length > 0;

  /*
   * Uma comanda com itens gratuitos nao equivale
   * a uma comanda vazia.
   *
   * O tratamento comercial de valor zero pertence
   * ao futuro servico de fechamento.
   */
  return {
    itensCobraveis,
    totalConsumo,
    quantidadeItensCobraveis: itensCobraveis.length,
    quantidadeItensCancelados,
    quantidadeItensNaoEntregues,
    quantidadeProdutosDistintos:
      quantidadesPorProduto.size,
    quantidadesPorProduto,
    temConsumo,
    todosItensEntregues:
      temConsumo &&
      quantidadeItensNaoEntregues === 0,
  };
}
