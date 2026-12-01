import {
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import type { Prisma } from '@prisma/client';

import type {
  OperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

/**
 * Disponibiliza somente os modelos necessarios
 * para recuperar uma operacao comercial.
 *
 * O cliente transacional deve ser fornecido
 * pelo servico responsavel pelo fechamento.
 */
type BancoConsultaFechamento = Pick<
  Prisma.TransactionClient,
  'usuario' | 'venda'
>;

/**
 * Recupera uma venda anteriormente registrada
 * pela mesma operacao de fechamento.
 *
 * A consulta utiliza empresa e chave de operacao,
 * preservando a restricao de unicidade existente.
 *
 * Nenhuma venda ou movimentacao e criada aqui.
 *
 * O servico chamador ainda devera tratar conflitos
 * concorrentes e repetir esta consulta quando
 * houver resultado incerto da transacao.
 */
export async function consultarFechamentoDaOperacao(
  banco: BancoConsultaFechamento,
  empresaId: string,
  usuarioId: string,
  operacao: OperacaoFechamentoComanda,
) {
  /*
   * Revalida o usuario antes de recuperar
   * qualquer informacao comercial da venda.
   */
  const usuario = await banco.usuario.findFirst({
    where: {
      id: usuarioId,
      empresaId,
      ativo: true,
    },
    select: {
      id: true,
    },
  });

  if (!usuario || usuario.id !== usuarioId) {
    throw new ForbiddenException(
      'Usuário não autorizado nesta empresa.',
    );
  }

  /*
   * A mesma chave e compartilhada pelo dominio
   * de vendas, mas o hash do fechamento possui
   * identificacao comercial propria.
   *
   * Recupera somente campos necessarios para
   * apresentar o resultado da operacao.
   */
  const venda = await banco.venda.findFirst({
    where: {
      empresaId,
      chaveOperacao: operacao.chave,
    },
    select: {
      id: true,
      empresaId: true,
      usuarioId: true,
      hashRequisicao: true,
      formaPagamento: true,
      total: true,
      valorRecebido: true,
      troco: true,
      criadoEm: true,
      comanda: {
        select: {
          id: true,
          empresaId: true,
          mesaId: true,
          status: true,
          vendaId: true,
          encerradaPorId: true,
          encerradaEm: true,
        },
      },
    },
  });

  /*
   * Ausencia de venda permite ao chamador
   * continuar as validacoes de uma nova operacao.
   *
   * Nao significa autorizacao para receber
   * ou fechar a comanda imediatamente.
   */
  if (!venda) {
    return null;
  }

  const comanda = venda.comanda;

  /*
   * Uma chave utilizada por outro operador,
   * outra comanda, outra requisicao ou pelo PDV
   * convencional nao pode ser reaproveitada.
   *
   * A mensagem nao revela dados da venda
   * que provocou o conflito.
   */
  if (
    venda.empresaId !== empresaId ||
    venda.usuarioId !== usuarioId ||
    venda.hashRequisicao !== operacao.hash ||
    venda.formaPagamento !==
      operacao.formaPagamento ||
    !comanda ||
    comanda.empresaId !== empresaId ||
    comanda.id !== operacao.comandaId ||
    comanda.vendaId !== venda.id ||
    comanda.status !== 'ENCERRADA' ||
    comanda.encerradaPorId !== usuarioId ||
    !comanda.encerradaEm
  ) {
    throw new ConflictException(
      'Esta operação já possui um registro incompatível. Consulte o histórico antes de continuar.',
    );
  }

  /*
   * Confere a integridade dos dados financeiros
   * antes de devolver um fechamento recuperado.
   *
   * A recuperacao nao recalcula a venda com
   * precos atuais nem depende do saldo atual.
   */
  const valorRecebidoEsperado =
    operacao.valorRecebido;

  if (
    venda.total.lte(0) ||
    !venda.total.isFinite() ||
    (
      valorRecebidoEsperado === null
        ? venda.valorRecebido !== null ||
          venda.troco !== null
        : venda.valorRecebido === null ||
          venda.troco === null ||
          !venda.valorRecebido.eq(
            valorRecebidoEsperado,
          ) ||
          venda.valorRecebido.lt(venda.total) ||
          !venda.troco.eq(
            venda.valorRecebido.minus(
              venda.total,
            ),
          )
    )
  ) {
    throw new ConflictException(
      'O registro financeiro do fechamento está inconsistente.',
    );
  }

  /*
   * Projecao explicita do resultado recuperado.
   *
   * O hash da requisicao, os custos e demais
   * informacoes internas nao sao devolvidos.
   */
  return {
    comandaId: comanda.id,
    mesaId: comanda.mesaId,
    vendaId: venda.id,
    status: comanda.status,
    formaPagamento: venda.formaPagamento,
    total: venda.total.toFixed(2),
    valorRecebido:
      venda.valorRecebido?.toFixed(2) ?? null,
    troco:
      venda.troco?.toFixed(2) ?? null,
    encerradaEm: comanda.encerradaEm,
    criadoEm: venda.criadoEm,
  };
}
