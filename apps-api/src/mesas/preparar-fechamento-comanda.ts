import {
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
  calcularConsumoComanda,
} from './calcular-consumo-comanda.js';

/**
 * Limites correspondentes aos campos monetarios
 * e quantitativos utilizados pelo banco de dados.
 *
 * Venda.total: Decimal(14,2).
 * SaldoEstoque.quantidadeDisponivel: Decimal(14,3).
 */
const LIMITE_TOTAL_VENDA =
  new Prisma.Decimal('999999999999.99');

const LIMITE_QUANTIDADE_ESTOQUE =
  new Prisma.Decimal('99999999999.999');

/**
 * Identifica as condicoes comerciais que impedem
 * prosseguir com o recebimento normal da comanda.
 *
 * A interface podera apresentar mensagens amigaveis
 * sem depender do texto interno das excecoes.
 */
export type ImpedimentoFechamentoComanda =
  | 'SEM_CONSUMO'
  | 'CONSUMO_GRATUITO'
  | 'ITENS_NAO_ENTREGUES'
  | 'ESTOQUE_INSUFICIENTE';

/**
 * Informacoes internas utilizadas para conferir
 * e posteriormente movimentar o estoque.
 *
 * O saldoId identifica o registro que devera
 * receber a baixa na transacao definitiva.
 */
export interface EstoqueConsumoComanda {
  produtoId: string;
  produtoNome: string;
  saldoId: string | null;
  quantidadeNecessaria: Prisma.Decimal;
  quantidadeDisponivel: Prisma.Decimal;
  quantidadeDisponivelLotes: Prisma.Decimal;
  saldoSuficiente: boolean;
  lotesSuficientes: boolean;
  suficiente: boolean;
}

/**
 * Define somente os modelos necessarios para
 * preparar o fechamento comercial.
 *
 * O cliente deve ser fornecido pelo servico
 * chamador, permitindo reutilizar a mesma
 * transacao durante o encerramento definitivo.
 */
type BancoPreparacaoComanda = Pick<
  Prisma.TransactionClient,
  | 'comanda'
  | 'produto'
  | 'saldoEstoque'
  | 'loteEstoque'
>;

/**
 * Recupera e valida o consumo comercial de uma
 * comanda aberta da empresa autenticada.
 *
 * Esta rotina executa somente consultas.
 * Nao registra vendas, pagamentos, reservas,
 * movimentacoes ou encerramentos.
 *
 * O resultado e interno ao backend, pois
 * contem custos historicos e dados de estoque.
 *
 * O servico chamador deve validar autenticacao,
 * permissoes e disponibilidade do modulo.
 */
export async function prepararFechamentoComanda(
  banco: BancoPreparacaoComanda,
  empresaId: string,
  comandaId: string,
) {
  /*
   * Recupera os pedidos e itens diretamente
   * da comanda pertencente a empresa autenticada.
   *
   * Inclui itens cancelados para permitir que
   * a rotina de calculo valide sua origem.
   */
  const comanda = await banco.comanda.findFirst({
    where: {
      id: comandaId,
      empresaId,
    },
    select: {
      id: true,
      empresaId: true,
      mesaId: true,
      status: true,
      abertaEm: true,
      vendaId: true,
      pedidos: {
        orderBy: [
          { criadoEm: 'asc' },
          { id: 'asc' },
        ],
        select: {
          id: true,
          empresaId: true,
          comandaId: true,
          status: true,
          itens: {
            orderBy: [
              { criadoEm: 'asc' },
              { id: 'asc' },
            ],
            select: {
              id: true,
              empresaId: true,
              pedidoId: true,
              produtoId: true,
              quantidade: true,
              precoUnitario: true,
              custoUnitario: true,
              subtotal: true,
              status: true,
            },
          },
        },
      },
    },
  });

  if (
    !comanda ||
    comanda.empresaId !== empresaId ||
    comanda.id !== comandaId
  ) {
    throw new NotFoundException(
      'Comanda não encontrada nesta empresa.',
    );
  }

  /*
   * Uma comanda encerrada nao pode iniciar
   * uma nova operacao comercial.
   *
   * A recuperacao de um fechamento idempotente
   * devera ocorrer antes desta rotina.
   */
  if (
    comanda.status !== 'ABERTA' ||
    comanda.vendaId !== null
  ) {
    throw new ConflictException(
      'A comanda não está disponível para fechamento.',
    );
  }

  const consumo = calcularConsumoComanda(
    empresaId,
    comandaId,
    comanda.pedidos,
  );

  /*
   * Impede iniciar um recebimento cujo valor
   * nao possa ser persistido na tabela Venda.
   *
   * Nenhum valor monetario deve ser truncado
   * para permitir a gravacao.
   */
  if (
    !consumo.totalConsumo.isFinite() ||
    consumo.totalConsumo.gt(LIMITE_TOTAL_VENDA)
  ) {
    throw new ConflictException(
      'O total da comanda excede o limite comercial permitido.',
    );
  }

  const impedimentos:
    ImpedimentoFechamentoComanda[] = [];

  const estoque: EstoqueConsumoComanda[] = [];

  /*
   * Comandas vazias e consumos gratuitos sao
   * situacoes comerciais diferentes.
   *
   * Nenhuma delas deve iniciar automaticamente
   * uma cobranca convencional.
   */
  if (!consumo.temConsumo) {
    impedimentos.push('SEM_CONSUMO');
  } else if (consumo.totalConsumo.isZero()) {
    impedimentos.push('CONSUMO_GRATUITO');
  }

  if (consumo.quantidadeItensNaoEntregues > 0) {
    impedimentos.push('ITENS_NAO_ENTREGUES');
  }

  const produtoIds = [
    ...consumo.quantidadesPorProduto.keys(),
  ].sort();

  /*
   * Nao consulta produtos ou estoque quando
   * nao existem itens comerciais cobraveis.
   */
  if (produtoIds.length > 0) {
    /*
     * Recupera somente a identificacao atual
     * dos produtos pertencentes a empresa.
     *
     * Nao consulta precos ou custos atuais.
     *
     * Um produto desativado posteriormente
     * continua fazendo parte do consumo
     * historico registrado na comanda.
     */
    const produtos = await banco.produto.findMany({
      where: {
        empresaId,
        id: {
          in: produtoIds,
        },
      },
      select: {
        id: true,
        empresaId: true,
        nome: true,
      },
    });

    const produtosPorId = new Map(
      produtos.map(produto => [
        produto.id,
        produto,
      ]),
    );

    /*
     * Nao aceita produtos ausentes ou vinculados
     * a uma empresa diferente.
     */
    for (const produtoId of produtoIds) {
      const produto = produtosPorId.get(produtoId);

      if (
        !produto ||
        produto.empresaId !== empresaId
      ) {
        throw new ConflictException(
          'Produto histórico incompatível com a empresa.',
        );
      }
    }

    /*
     * Consulta o saldo geral de cada produto.
     *
     * O filtro empresarial e obrigatorio mesmo
     * quando o identificador do produto e unico.
     */
    const saldos = await banco.saldoEstoque.findMany({
      where: {
        empresaId,
        produtoId: {
          in: produtoIds,
        },
      },
      select: {
        id: true,
        produtoId: true,
        quantidadeDisponivel: true,
      },
    });

    const saldosPorProduto = new Map(
      saldos.map(saldo => [
        saldo.produtoId,
        saldo,
      ]),
    );

    /*
     * Consolida as quantidades restantes dos lotes.
     *
     * Considera a mesma elegibilidade utilizada
     * pela rotina existente movimentarLotes().
     *
     * A ordem FEFO sera aplicada somente durante
     * a movimentacao definitiva, nao nesta consulta.
     */
    const lotesAgrupados =
      await banco.loteEstoque.groupBy({
        by: ['produtoId'],
        where: {
          empresaId,
          produtoId: {
            in: produtoIds,
          },
          quantidadeRestante: {
            gt: 0,
          },
        },
        _sum: {
          quantidadeRestante: true,
        },
      });

    const lotesPorProduto = new Map(
      lotesAgrupados.map(lote => [
        lote.produtoId,
        lote._sum.quantidadeRestante ??
          new Prisma.Decimal(0),
      ]),
    );

    /*
     * Confere a quantidade acumulada necessaria
     * para cada produto, considerando todos os
     * pedidos nao cancelados da comanda.
     */
    for (const produtoId of produtoIds) {
      const produto = produtosPorId.get(produtoId);
      const saldo = saldosPorProduto.get(produtoId);

      const quantidadeNecessaria =
        consumo.quantidadesPorProduto.get(produtoId);

      if (!produto || !quantidadeNecessaria) {
        throw new ConflictException(
          'Inconsistência na preparação do consumo.',
        );
      }

      const quantidadeDisponivel =
        saldo?.quantidadeDisponivel ??
        new Prisma.Decimal(0);

      const quantidadeDisponivelLotes =
        lotesPorProduto.get(produtoId) ??
        new Prisma.Decimal(0);

      /*
       * Impede prosseguir quando o saldo geral
       * ou a disponibilidade por lotes forem
       * insuficientes ou invalidos.
       *
       * Nao exige igualdade entre saldo e lotes:
       * podem existir outras regras de reserva.
       * Ambos devem suportar a quantidade vendida.
       */
      const saldoSuficiente =
        saldo !== undefined &&
        quantidadeNecessaria.lte(
          LIMITE_QUANTIDADE_ESTOQUE,
        ) &&
        quantidadeDisponivel.isFinite() &&
        quantidadeDisponivel.gte(
          quantidadeNecessaria,
        );

      const lotesSuficientes =
        quantidadeDisponivelLotes.isFinite() &&
        quantidadeDisponivelLotes.gte(
          quantidadeNecessaria,
        );

      estoque.push({
        produtoId,
        produtoNome: produto.nome,
        saldoId: saldo?.id ?? null,
        quantidadeNecessaria,
        quantidadeDisponivel,
        quantidadeDisponivelLotes,
        saldoSuficiente,
        lotesSuficientes,
        suficiente:
          saldoSuficiente && lotesSuficientes,
      });
    }
  }

  const estoqueSuficiente = estoque.every(
    produto => produto.suficiente,
  );

  if (!estoqueSuficiente) {
    impedimentos.push('ESTOQUE_INSUFICIENTE');
  }

  /*
   * O resultado representa uma conferencia
   * preliminar, nao uma autorizacao definitiva.
   *
   * O estoque nao foi reservado e o consumo
   * ainda pode sofrer alteracoes concorrentes.
   *
   * O fechamento devera repetir as validacoes
   * dentro da sua propria transacao.
   */
  return {
    comandaId: comanda.id,
    mesaId: comanda.mesaId,
    abertaEm: comanda.abertaEm,
    status: comanda.status,
    consumo,
    estoque,
    estoqueSuficiente,
    impedimentos,
    aptaParaReceber:
      impedimentos.length === 0,
  };
}
