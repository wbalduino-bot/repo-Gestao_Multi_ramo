import { exigirReservaFechamento } from './reserva-recebimento.js';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
  type StatusComanda,
} from '@prisma/client';

import {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

import {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  registrarSaidaEstoqueVenda,
} from '../vendas/registrar-saida-estoque-venda.js';

import {
  prepararOperacaoFechamentoComanda,
  calcularPagamentoComanda,
  type OperacaoFechamentoComanda,
} from './operacao-fechamento-comanda.js';

import {
  consultarFechamentoDaOperacao,
} from './consultar-fechamento-operacao.js';

import {
  prepararFechamentoComanda,
} from './preparar-fechamento-comanda.js';

import {
  gerarVersaoConta,
} from './pre-conta-comanda.service.js';

type PreparacaoComercial = Awaited<
  ReturnType<typeof prepararFechamentoComanda>
>;

/**
 * Responsavel pelo fechamento comercial definitivo.
 *
 * Venda, itens vendidos, baixas de estoque, lotes,
 * encerramento da comanda e auditoria participam
 * obrigatoriamente da mesma transacao.
 *
 * O servico registra um recebimento confirmado
 * manualmente pelo operador. Nao realiza cobrancas
 * externas nem confirma pagamentos em adquirentes.
 */
@Injectable()
export class FechamentoComandaService {
  private readonly logger = new Logger(
    FechamentoComandaService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Revalida a conta apresentada anteriormente.
   *
   * A assinatura comercial deve corresponder
   * ao consumo atual, mesmo quando uma alteracao
   * dos itens nao modificar o valor total.
   */
  private validarPreparacao(
    empresaId: string,
    operacao: OperacaoFechamentoComanda,
    preparacao: PreparacaoComercial,
  ): void {
    const versaoAtual = gerarVersaoConta(
      empresaId,
      preparacao,
    );

    if (versaoAtual !== operacao.versaoConta) {
      throw new ConflictException({
        codigo: 'CONTA_ALTERADA',
        message:
          'A conta foi alterada. Confira a pré-conta atualizada antes de prosseguir.',
      });
    }

    /*
     * Impede fechamento convencional de comandas
     * vazias, consumos gratuitos, itens pendentes
     * ou produtos sem disponibilidade de estoque.
     */
    if (!preparacao.aptaParaReceber) {
      throw new ConflictException({
        codigo: 'FECHAMENTO_IMPEDIDO',
        message:
          'A comanda possui impedimentos para fechamento.',
        impedimentos: preparacao.impedimentos,
      });
    }
  }

  /**
   * Bloqueia os saldos dos produtos consumidos.
   *
   * Utiliza uma ordem deterministica para reduzir
   * conflitos entre fechamentos de mesas distintas.
   *
   * Os demais fluxos comerciais de estoque devem
   * preservar a ordem saldo -> movimentacoes -> lotes.
   *
   * O bloqueio permanece ativo ate o encerramento
   * da transacao chamadora.
   */
  private async bloquearSaldos(
    tx: Prisma.TransactionClient,
    empresaId: string,
    preparacao: PreparacaoComercial,
  ): Promise<void> {
    const estoques = [
      ...preparacao.estoque,
    ].sort((a, b) => {
      if (a.produtoId < b.produtoId) return -1;
      if (a.produtoId > b.produtoId) return 1;
      return 0;
    });

    for (const estoque of estoques) {
      const saldoId = estoque.saldoId;

      if (!saldoId) {
        throw new ConflictException(
          'Saldo de estoque não localizado.',
        );
      }

      /*
       * A consulta parametrizada protege a identidade
       * empresarial e evita interpolacao insegura de SQL.
       */
      const bloqueados = await tx.$queryRaw<
        Array<{ id: string }>
      >`
        SELECT "id"
        FROM "SaldoEstoque"
        WHERE "id" = ${saldoId}::uuid
          AND "empresaId" = ${empresaId}::uuid
          AND "produtoId" = ${estoque.produtoId}::uuid
        FOR UPDATE
      `;

      if (
        bloqueados.length !== 1 ||
        bloqueados[0]?.id !== saldoId
      ) {
        throw new ConflictException(
          'O saldo de estoque foi alterado ou não está disponível.',
        );
      }
    }
  }

  /**
   * Fecha uma comanda de forma atomica e idempotente.
   *
   * O controller devera fornecer empresa e usuario
   * exclusivamente a partir da sessao autenticada.
   *
   * Nenhum valor comercial informado pelo navegador
   * substitui o consumo historico persistido.
   */
  async fechar(
    empresaId: string,
    usuarioId: string,
    comandaId: string,
    entrada: unknown,
  ) {
    const operacao =
      prepararOperacaoFechamentoComanda(
        comandaId,
        entrada,
      );

    try {
      return await this.prisma.$transaction(
        async tx => {
          /*
           * Adquire o mesmo bloqueio utilizado pelos
           * servicos de pedidos, producao e entrega.
           *
           * As consultas comerciais seguintes devem
           * enxergar os dados confirmados antes da
           * obtencao deste bloqueio.
           */
          const comandas = await tx.$queryRaw<
            Array<{
              id: string;
              status: StatusComanda;
            }>
          >`
            SELECT "id", "status"
            FROM "Comanda"
            WHERE "empresaId" = ${empresaId}::uuid
              AND "id" = ${operacao.comandaId}::uuid
            FOR UPDATE
          `;

          /*
           * Revalida o usuario ativo e consulta a
           * chave de operacao depois do bloqueio.
           *
           * Um reenvio legitimo deve recuperar a
           * venda original mesmo com a comanda
           * ja encerrada.
           */
          const anterior =
            await consultarFechamentoDaOperacao(
              tx,
              empresaId,
              usuarioId,
              operacao,
            );

          const comanda = comandas[0];

          if (
            comandas.length !== 1 ||
            !comanda ||
            comanda.id !== operacao.comandaId
          ) {
            throw new NotFoundException(
              'Comanda não encontrada nesta empresa.',
            );
          }

          if (anterior) {
            return anterior;
          }

          /*
           * Uma comanda encerrada por outra
           * operacao nao pode gerar nova venda.
           */
          if (comanda.status !== 'ABERTA') {
            throw new ConflictException(
              'A comanda não está disponível para fechamento.',
            );
          }

          const preparacaoInicial =
            await prepararFechamentoComanda(
              tx,
              empresaId,
              operacao.comandaId,
            );

          this.validarPreparacao(
            empresaId,
            operacao,
            preparacaoInicial,
          );

          /*
           * A primeira conferencia identifica
           * os produtos envolvidos na venda.
           *
           * Bloqueia os respectivos saldos antes
           * de conferir definitivamente o estoque.
           */
          await this.bloquearSaldos(
            tx,
            empresaId,
            preparacaoInicial,
          );

          /*
           * Reconsulta o consumo, os saldos e os lotes
           * depois de adquirir todos os bloqueios.
           *
           * Nao utiliza os valores de estoque da
           * pre-conta apresentada anteriormente.
           */
          const preparacao =
            await prepararFechamentoComanda(
              tx,
              empresaId,
              operacao.comandaId,
            );

          this.validarPreparacao(
            empresaId,
            operacao,
            preparacao,
          );

          const pagamento =
            calcularPagamentoComanda(
              preparacao.consumo.totalConsumo,
              operacao,
            );

          // A venda só pode ser criada pela reserva original, após revalidar a conta.
          const reserva = await exigirReservaFechamento(tx, empresaId, usuarioId, operacao, pagamento.total);

          /*
           * Cria o cabecalho da venda antes das
           * movimentacoes para utilizar seu ID
           * como referencia comercial do estoque.
           *
           * O fechamento inicial nao aplica descontos.
           */
          const venda = await tx.venda.create({
            data: {
              empresaId,
              usuarioId,
              chaveOperacao: operacao.chave,
              hashRequisicao: operacao.hash,
              formaPagamento:
                pagamento.formaPagamento,
              total: pagamento.total,
              subtotalOriginal: pagamento.total,
              percentualDesconto:
                new Prisma.Decimal(0),
              valorDesconto:
                new Prisma.Decimal(0),
              autorizadorDescontoId: null,
              valorRecebido:
                pagamento.valorRecebido,
              troco: pagamento.troco,
            },
            select: {
              id: true,
            },
          });

          const saldosPorProduto = new Map(
            preparacao.estoque.map(estoque => [
              estoque.produtoId,
              estoque.saldoId,
            ]),
          );

          /*
           * Preserva cada item historico individual.
           *
           * Produtos repetidos permanecem separados
           * na venda e recebem movimentacoes distintas.
           *
           * A ordenacao agrupa produtos iguais e
           * preserva a ordem relativa dos seus itens.
           */
          const itens = [
            ...preparacao.consumo.itensCobraveis,
          ].sort((a, b) => {
            if (a.produtoId < b.produtoId) return -1;
            if (a.produtoId > b.produtoId) return 1;
            return 0;
          });

          for (const item of itens) {
            const saldoId = saldosPorProduto.get(
              item.produtoId,
            );

            if (!saldoId) {
              throw new ConflictException(
                'Saldo do item comercial não localizado.',
              );
            }

            /*
             * Reutiliza a baixa condicional do PDV,
             * incluindo a movimentacao por lotes FEFO.
             *
             * Nenhuma transacao independente e criada.
             */
            const saida =
              await registrarSaidaEstoqueVenda(
                tx,
                {
                  empresaId,
                  usuarioId,
                  vendaId: venda.id,
                  produtoId: item.produtoId,
                  saldoId,
                  quantidade: item.quantidade,
                },
              );

            /*
             * Vincula a linha de venda a origem
             * historica e a sua saida de estoque.
             *
             * Nunca substitui os precos ou custos
             * registrados originalmente no pedido.
             */
            const dadosItem:
              Prisma.ItemVendaUncheckedCreateInput = {
                empresaId,
                vendaId: venda.id,
                produtoId: item.produtoId,
                itemPedidoId: item.id,
                movimentacaoEstoqueId:
                  saida.movimentacaoEstoqueId,
                quantidade: item.quantidade,
                precoUnitario: item.precoUnitario,
                custoUnitario: item.custoUnitario,
                subtotal: item.subtotal,
              };

            await tx.itemVenda.create({
              data: dadosItem,
              select: {
                id: true,
              },
            });
          }

          /*
           * O estado da mesa e derivado da existencia
           * de uma comanda aberta.
           *
           * Nao e necessario gravar um status adicional
           * na tabela Mesa para liberar o atendimento.
           */
          const encerradaEm = new Date();

          const encerramento =
            await tx.comanda.updateMany({
              where: {
                id: operacao.comandaId,
                empresaId,
                status: 'ABERTA',
                vendaId: null,
                encerradaEm: null,
                encerradaPorId: null,
              },
              data: {
                status: 'ENCERRADA',
                vendaId: venda.id,
                encerradaPorId: usuarioId,
                encerradaEm,
              },
            });

          if (encerramento.count !== 1) {
            throw new ConflictException(
              'Não foi possível confirmar o encerramento da comanda.',
            );
          }

          // Encerra a reserva na mesma transação da venda e da baixa de estoque.
          const finalizada = await tx.recebimentoManualComanda.updateMany({
            where: { id: reserva.id, empresaId, estado: 'RESERVADO' },
            data: { estado: 'ENCERRADO', vendaId: venda.id, finalizadoPorId: usuarioId, finalizadoEm: encerradaEm },
          });
          if (finalizada.count !== 1) throw new ConflictException('Reserva não encerrada.');

          /*
           * Registra a criacao da venda no mesmo
           * dominio de auditoria utilizado pelo PDV.
           *
           * A confirmacao manual fica identificada
           * sem afirmar autorizacao bancaria externa.
           */
          await this.auditoria.registrar({
            empresaId,
            atorId: usuarioId,
            tipoAtor:
              TipoAtorAuditoria.USUARIO_EMPRESA,
            modulo: 'VENDAS',
            acao: 'CRIAR',
            entidade: 'VENDA',
            entidadeId: venda.id,
            resultado:
              ResultadoAuditoria.SUCESSO,
            dadosPosteriores: {
              formaPagamento:
                pagamento.formaPagamento,
              total:
                pagamento.total.toFixed(2),
              subtotalOriginal:
                pagamento.total.toFixed(2),
              percentualDesconto: 0,
              valorDesconto: '0.00',
              quantidadeItens: itens.length,
            },
            metadados: {
              origem: 'COMANDA',
              comandaId: operacao.comandaId,
              recebimentoManualConfirmado: true,
              estoqueBaixado: true,
              integracaoFinanceiraAutomatica: false,
              quantidadeProdutos:
                preparacao.consumo
                  .quantidadeProdutosDistintos,
            },
          }, tx);

          /*
           * Registra tambem o encerramento do
           * atendimento no modulo de comandas.
           *
           * Se qualquer auditoria falhar, a venda,
           * os itens, as baixas e o encerramento
           * devem ser integralmente revertidos.
           */
          await this.auditoria.registrar({
            empresaId,
            atorId: usuarioId,
            tipoAtor:
              TipoAtorAuditoria.USUARIO_EMPRESA,
            modulo: 'COMANDAS',
            acao: 'ENCERRAR',
            entidade: 'COMANDA',
            entidadeId: operacao.comandaId,
            resultado:
              ResultadoAuditoria.SUCESSO,
            dadosAnteriores: {
              status: 'ABERTA',
            },
            dadosPosteriores: {
              status: 'ENCERRADA',
              vendaId: venda.id,
              mesaId: preparacao.mesaId,
              encerradaEm:
                encerradaEm.toISOString(),
              total:
                pagamento.total.toFixed(2),
            },
            metadados: {
              formaPagamento:
                pagamento.formaPagamento,
              quantidadeItens: itens.length,
            },
          }, tx);

          /*
           * Reutiliza a projecao da consulta
           * idempotente para devolver exatamente
           * o mesmo contrato em um novo fechamento
           * ou em um reenvio legitimo.
           *
           * Tambem confere o vinculo comercial
           * persistido antes de confirmar a transacao.
           */
          const resultado =
            await consultarFechamentoDaOperacao(
              tx,
              empresaId,
              usuarioId,
              operacao,
            );

          if (!resultado) {
            throw new ConflictException(
              'Registro comercial do fechamento não localizado.',
            );
          }

          return resultado;
        },
        {
          /*
           * ReadCommitted permite consultar os dados
           * confirmados depois da obtencao dos locks.
           *
           * A comanda e os saldos possuem bloqueios
           * explicitos mantidos durante a transacao.
           */
          isolationLevel:
            Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5000,
          timeout: 30000,
        },
      );
    } catch (erro) {
      let falha: unknown = erro;

      /*
       * Trata conflitos de unicidade, concorrencia,
       * expiracao da transacao e deadlocks reportados
       * por consultas SQL parametrizadas.
       *
       * Nao inicia automaticamente outra venda.
       * Primeiro consulta se a operacao original
       * ja possui um fechamento confirmado.
       */
      if (
        erro instanceof
          Prisma.PrismaClientKnownRequestError &&
        (
          erro.code === 'P2002' ||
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
        try {
          const anterior =
            await consultarFechamentoDaOperacao(
              this.prisma,
              empresaId,
              usuarioId,
              operacao,
            );

          if (anterior) {
            return anterior;
          }

          falha = new ConflictException({
            codigo: 'FECHAMENTO_NAO_CONFIRMADO',
            message:
              'Não foi possível confirmar o fechamento. Preserve a chave da operação e consulte o histórico. Não cobre novamente o cliente.',
          });
        } catch (erroConsulta) {
          falha = erroConsulta;
        }
      }

      /*
       * Registra a falha da tentativa fora da
       * transacao comercial.
       *
       * Nao afirma que o pagamento externo foi
       * revertido, nem grava mensagens tecnicas
       * que possam conter dados sensiveis.
       */
      try {
        await this.auditoria.registrar({
          empresaId,
          atorId: usuarioId,
          tipoAtor:
            TipoAtorAuditoria.USUARIO_EMPRESA,
          modulo: 'COMANDAS',
          acao: 'ENCERRAR',
          entidade: 'COMANDA',
          entidadeId: operacao.comandaId,
          resultado: ResultadoAuditoria.FALHA,
          motivo:
            'Fechamento não confirmado nesta tentativa.',
        });
      } catch {
        /*
         * Uma falha secundaria da auditoria
         * nao deve substituir a excecao original.
         */
        this.logger.warn(
          'Não foi possível registrar a falha de fechamento da comanda.',
        );
      }

      throw falha;
    }
  }
}
