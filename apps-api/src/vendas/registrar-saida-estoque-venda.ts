import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { Prisma } from '@prisma/client';

import {
  movimentarLotes,
} from '../produtos/movimentar-lotes.js';

/**
 * Dados necessarios para registrar a saida comercial
 * de estoque de um item vendido.
 *
 * As quantidades devem ser calculadas e validadas
 * pelo servico comercial responsavel pela operacao.
 *
 * Nenhum preco, custo ou dado de pagamento participa
 * desta rotina, permitindo sua reutilizacao pelo PDV
 * convencional e pelo fechamento de comandas.
 */
export interface EntradaSaidaEstoqueVenda {
  empresaId: string;
  usuarioId: string;
  vendaId: string;
  produtoId: string;
  saldoId: string;
  quantidade: Prisma.Decimal;
}

/**
 * Registra a saida de estoque de um item vendido.
 *
 * A transacao deve ser fornecida pelo servico chamador.
 * Esta funcao nao inicia nem confirma transacoes proprias.
 *
 * Dessa forma, qualquer falha na movimentacao dos lotes,
 * no registro da venda ou no encerramento da comanda
 * podera reverter integralmente a operacao comercial.
 */
export async function registrarSaidaEstoqueVenda(
  transacao: Prisma.TransactionClient,
  entrada: EntradaSaidaEstoqueVenda,
) {
  const {
    empresaId,
    usuarioId,
    vendaId,
    produtoId,
    saldoId,
    quantidade,
  } = entrada;

  /*
   * Impede quantidades invalidas ou incompatíveis
   * com a precisao do estoque persistido no banco.
   */
  if (
    !quantidade.isFinite() ||
    quantidade.lte(0) ||
    quantidade.decimalPlaces() > 3 ||
    quantidade.gt('99999999999.999')
  ) {
    throw new BadRequestException(
      'Quantidade invalida para movimentacao de estoque.',
    );
  }

  /*
   * A atualizacao condicional protege o saldo contra
   * baixas superiores a quantidade disponivel.
   *
   * Os filtros empresariais impedem movimentar um saldo
   * pertencente a outro produto ou estabelecimento.
   *
   * O decremento e calculado pelo proprio PostgreSQL,
   * evitando sobrescrever um saldo com valor desatualizado.
   */
  const alteracao = await transacao.saldoEstoque.updateMany({
    where: {
      id: saldoId,
      empresaId,
      produtoId,
      quantidadeDisponivel: {
        gte: quantidade,
      },
    },
    data: {
      quantidadeDisponivel: {
        decrement: quantidade,
      },
    },
  });

  if (alteracao.count !== 1) {
    throw new ConflictException(
      'Estoque insuficiente ou alterado durante a operacao. ' +
        'Confira o saldo atualizado antes de continuar.',
    );
  }

  /*
   * Recupera o saldo efetivamente gravado nesta transacao.
   *
   * Produtos repetidos em uma comanda utilizarao o saldo
   * resultante da movimentacao anterior, em vez de utilizar
   * repetidamente o saldo original do produto.
   */
  const saldo = await transacao.saldoEstoque.findFirst({
    where: {
      id: saldoId,
      empresaId,
      produtoId,
    },
    select: {
      quantidadeDisponivel: true,
    },
  });

  if (!saldo) {
    throw new ConflictException(
      'Saldo nao localizado apos a movimentacao.',
    );
  }

  /*
   * Cada item vendido recebe sua propria movimentacao.
   *
   * Isso permite distinguir itens do mesmo produto com
   * origens historicas diferentes dentro de uma comanda.
   */
  const movimentacao =
    await transacao.movimentacaoEstoque.create({
      data: {
        empresaId,
        produtoId,
        tipo: 'SAIDA',
        quantidade,
        saldoApos: saldo.quantidadeDisponivel,
        motivo: `Venda ${vendaId}`,
        referenciaId: vendaId,
        usuarioId,
      },
    });

  /*
   * Reutiliza a rotina existente de controle de lotes.
   *
   * A quantidade negativa representa uma saida e
   * permite preservar a estrategia FEFO existente.
   *
   * Se os lotes forem insuficientes ou inconsistentes,
   * a excecao deve ser propagada ao servico chamador.
   */
  await movimentarLotes(
    transacao,
    movimentacao,
    quantidade.negated(),
  );

  /*
   * O identificador da movimentacao sera utilizado
   * para vincular a saida original ao ItemVenda.
   *
   * O retorno nao representa uma venda confirmada:
   * a transacao externa ainda precisa ser concluida.
   */
  return {
    movimentacaoEstoqueId: movimentacao.id,
    saldoApos: saldo.quantidadeDisponivel,
  };
}
