import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  prepararFechamentoComanda,
} from './preparar-fechamento-comanda.js';

/**
 * Resultado interno da preparacao comercial.
 *
 * Contem informacoes financeiras e de estoque
 * que nao devem ser retornadas integralmente
 * aos consumidores da API.
 */
type PreparacaoComercial = Awaited<
  ReturnType<typeof prepararFechamentoComanda>
>;

/**
 * Gera uma versao deterministica da conta apresentada
 * ao operador antes da confirmacao do pagamento.
 *
 * A versao considera os itens comerciais individuais,
 * seus precos historicos, quantidades e entregas.
 *
 * A ordenacao por identificador impede que uma simples
 * mudanca na ordem da consulta altere a assinatura.
 *
 * Custos internos e dados de estoque nao participam
 * da versao comercial apresentada ao cliente.
 *
 * Esta assinatura nao substitui autenticacao,
 * idempotencia ou validacao transacional.
 */
export function gerarVersaoConta(
  empresaId: string,
  preparacao: PreparacaoComercial,
): string {
  const itens = [
    ...preparacao.consumo.itensCobraveis,
  ].sort((a, b) => {
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });

  const dadosCanonicos = {
    versao: 1,
    empresaId,
    comandaId: preparacao.comandaId,
    total:
      preparacao.consumo.totalConsumo.toFixed(2),
    quantidadeItensCancelados:
      preparacao.consumo.quantidadeItensCancelados,
    itens: itens.map(item => ({
      id: item.id,
      pedidoId: item.pedidoId,
      produtoId: item.produtoId,
      quantidade: item.quantidade.toFixed(3),
      precoUnitario: item.precoUnitario.toFixed(2),
      subtotal: item.subtotal.toFixed(2),
      status: item.status,
    })),
  };

  return createHash('sha256')
    .update(JSON.stringify(dadosCanonicos))
    .digest('hex');
}

@Injectable()
export class PreContaComandaService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Consulta a pre-conta de uma comanda aberta.
   *
   * RepeatableRead permite que as consultas de consumo,
   * produtos, saldos e lotes utilizem uma visao consistente
   * dos dados durante a mesma transacao de leitura.
   *
   * Nenhum estoque e reservado e nenhum pagamento
   * e confirmado por esta operacao.
   *
   * O controller devera aplicar os guards de autenticacao
   * e disponibilidade do modulo de mesas.
   */
  async consultar(
    empresaId: string,
    usuarioId: string,
    comandaId: string,
  ) {
    return this.prisma.$transaction(
      async transacao => {
        /*
         * Confirma que o operador continua ativo
         * e pertence a empresa autenticada.
         *
         * Nao utiliza somente os dados historicos
         * presentes no token de autenticacao.
         */
        const usuario =
          await transacao.usuario.findFirst({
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
            'Usuário não autorizado a consultar a pré-conta.',
          );
        }

        const preparacao =
          await prepararFechamentoComanda(
            transacao,
            empresaId,
            comandaId,
          );

        const produtosPorId = new Map(
          preparacao.estoque.map(produto => [
            produto.produtoId,
            produto.produtoNome,
          ]),
        );

        /*
         * Realiza uma projecao explicita da resposta.
         *
         * Nao utiliza spread do resultado interno,
         * evitando expor custos, saldos, identificadores
         * de estoque ou outros campos financeiros.
         */
        const itens =
          preparacao.consumo.itensCobraveis.map(item => {
            const produtoNome =
              produtosPorId.get(item.produtoId);

            if (produtoNome === undefined) {
              throw new ConflictException(
                'Produto histórico não identificado.',
              );
            }

            return {
              itemPedidoId: item.id,
              pedidoId: item.pedidoId,
              produtoId: item.produtoId,
              produtoNome,
              quantidade:
                item.quantidade.toString(),
              precoUnitario:
                item.precoUnitario.toFixed(2),
              subtotal:
                item.subtotal.toFixed(2),
              status: item.status,
            };
          });

        /*
         * Identifica os produtos que impedem o fechamento
         * sem expor ao operador os saldos internos.
         */
        const produtosComPendenciaEstoque =
          preparacao.estoque
            .filter(produto => !produto.suficiente)
            .map(produto => ({
              produtoId: produto.produtoId,
              produtoNome: produto.produtoNome,
              saldoSuficiente: produto.saldoSuficiente,
              lotesSuficientes: produto.lotesSuficientes,
            }));

        /*
         * Valores monetarios sao serializados como texto
         * decimal para preservar a precisao comercial.
         *
         * A versaoConta devera ser enviada posteriormente
         * pelo frontend na confirmacao do fechamento.
         */
        return {
          comandaId: preparacao.comandaId,
          mesaId: preparacao.mesaId,
          status: preparacao.status,
          abertaEm: preparacao.abertaEm,

          versaoConta: gerarVersaoConta(
            empresaId,
            preparacao,
          ),

          total:
            preparacao.consumo.totalConsumo.toFixed(2),

          quantidadeItensCobraveis:
            preparacao.consumo.quantidadeItensCobraveis,

          quantidadeItensCancelados:
            preparacao.consumo.quantidadeItensCancelados,

          quantidadeItensNaoEntregues:
            preparacao.consumo.quantidadeItensNaoEntregues,

          temConsumo:
            preparacao.consumo.temConsumo,

          todosItensEntregues:
            preparacao.consumo.todosItensEntregues,

          estoqueSuficiente:
            preparacao.estoqueSuficiente,

          impedimentos:
            preparacao.impedimentos,

          aptaParaReceber:
            preparacao.aptaParaReceber,

          itens,
          produtosComPendenciaEstoque,
        };
      },
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.RepeatableRead,
      },
    );
  }
}
