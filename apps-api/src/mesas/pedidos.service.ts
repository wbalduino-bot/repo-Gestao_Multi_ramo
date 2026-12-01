import { impedirAlteracaoDuranteRecebimento } from './reserva-recebimento.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
  type StatusComanda,
} from '@prisma/client';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  consultarUnidadesVenda,
} from '../vendas/unidades-venda.js';

import {
  calcularItensPedido,
} from './calculo-pedido.js';

import {
  CriarPedidoDto,
} from './dto/criar-pedido.dto.js';

import {
  consultarPedidoDaOperacao,
  prepararOperacaoPedido,
} from './operacao-pedido.js';

/**
 * Campos devolvidos na criação e no reenvio.
 *
 * O resultado é sempre consultado no banco.
 * Isso preserva os preços históricos quando
 * um pedido antigo é reenviado.
 */
const SELECAO_PEDIDO = {
  id: true,
  empresaId: true,
  comandaId: true,
  lancadoPorId: true,
  status: true,
  criadoEm: true,
  itens: {
    select: {
      id: true,
      produtoId: true,
      quantidade: true,
      precoUnitario: true,
      subtotal: true,
      observacao: true,
      status: true,
    },
    orderBy: {
      criadoEm: 'asc',
    },
  },
} as const;

@Injectable()
export class PedidosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Recupera um pedido exclusivamente pela empresa
   * autenticada e pelo identificador registrado.
   *
   * O total é reconstruído dos subtotais persistidos.
   * Nunca utiliza os preços atuais em um reenvio.
   */
  private async buscarPedido(
    banco: Pick<Prisma.TransactionClient, 'pedido'>,
    empresaId: string,
    pedidoId: string,
  ) {
    const pedido = await banco.pedido.findFirst({
      where: {
        empresaId,
        id: pedidoId,
      },
      select: SELECAO_PEDIDO,
    });

    if (!pedido) {
      throw new NotFoundException(
        'Pedido nao encontrado nesta empresa.',
      );
    }

    const total = pedido.itens.reduce(
      (acumulado, item) =>
        acumulado.plus(item.subtotal),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);

    return {
      ...pedido,
      total,
    };
  }

  /**
   * Retorna o consumo completo de uma comanda empresarial.
   *
   * O preco e o subtotal sao os valores historicos gravados
   * no pedido, independentemente do cadastro atual.
   *
   * Itens e pedidos cancelados permanecem no historico,
   * mas nao contribuem para o valor a pagar.
   *
   * Custos dos produtos nao sao incluidos na resposta.
   */
  async consultarResumo(
    empresaId: string,
    comandaId: string,
  ) {
    const comanda = await this.prisma.comanda.findFirst({
      where: {
        id: comandaId,
        empresaId,
      },
      select: {
        id: true,
        mesaId: true,
        status: true,
        abertaEm: true,
        encerradaEm: true,
        mesa: {
          select: {
            numero: true,
            nome: true,
          },
        },
        // Consulta a empresa e o usuario que abriu a comanda.
        // Ambos pertencem ao relacionamento empresarial validado.
        empresa: {
          select: {
            nome: true,
          },
        },
        abertaPor: {
          select: {
            nome: true,
          },
        },
        pedidos: {
          orderBy: [
            { criadoEm: 'asc' },
            { id: 'asc' },
          ],
          select: {
            id: true,
            status: true,
            criadoEm: true,
            itens: {
              orderBy: [
                { criadoEm: 'asc' },
                { id: 'asc' },
              ],
              select: {
                id: true,
                produtoId: true,
                quantidade: true,
                precoUnitario: true,
                subtotal: true,
                observacao: true,
                status: true,
                // Preserva o destino registrado no momento do pedido.
                destinoProducao: true,
                produto: {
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

    if (!comanda) {
      throw new NotFoundException(
        'Comanda nao encontrada nesta empresa.',
      );
    }

    // Decimal evita erros de ponto flutuante na soma.
    let totalComanda = new Prisma.Decimal(0);

    const pedidos = comanda.pedidos.map((pedido) => {
      let totalPedido = new Prisma.Decimal(0);

      const itens = pedido.itens.map((item) => {
        /*
         * Mantem itens cancelados visiveis para auditoria,
         * mas exclui seu valor da conta.
         */
        const incluidoNoTotal =
          pedido.status !== 'CANCELADO' &&
          item.status !== 'CANCELADO';

        if (incluidoNoTotal) {
          totalPedido = totalPedido.plus(item.subtotal);
        }

        return {
          id: item.id,
          produtoId: item.produtoId,
          produtoNome: item.produto.nome,
          quantidade: item.quantidade.toString(),
          precoUnitario: item.precoUnitario.toFixed(2),
          subtotal: item.subtotal.toFixed(2),
          observacao: item.observacao,
          status: item.status,
          // Nao utiliza o destino atual do cadastro do produto,
          // pois alteracoes posteriores nao devem mudar o pedido.
          destinoProducao: item.destinoProducao,
          incluidoNoTotal,
        };
      });

      totalComanda = totalComanda.plus(totalPedido);

      return {
        id: pedido.id,
        status: pedido.status,
        criadoEm: pedido.criadoEm,
        itens,
        total: totalPedido.toFixed(2),
      };
    });

    return {
      comandaId: comanda.id,
      mesaId: comanda.mesaId,
      numeroMesa: comanda.mesa.numero,
      nomeMesa: comanda.mesa.nome,
      nomeEmpresa: comanda.empresa.nome,
      operadorAbertura: comanda.abertaPor.nome,
      status: comanda.status,
      abertaEm: comanda.abertaEm,
      encerradaEm: comanda.encerradaEm,
      pedidos,
      total: totalComanda.toFixed(2),
    };
  }

  /**
   * Registra um pedido na comanda da empresa autenticada.
   *
   * Regras:
   * - apenas usuarios ativos podem lancar pedidos;
   * - reenvios identicos recuperam o pedido anterior;
   * - a comanda deve estar ABERTA;
   * - os produtos devem estar ativos na mesma empresa;
   * - precos e custos sao obtidos no backend;
   * - pedido, itens e auditoria usam a mesma transacao.
   *
   * Esta operacao nao cria venda, nao recebe pagamento
   * e nao altera ou reserva estoque.
   */
  async lancar(
    empresaId: string,
    atorId: string,
    comandaId: string,
    entrada: CriarPedidoDto,
  ) {
    if (
      !entrada ||
      typeof entrada !== 'object' ||
      Array.isArray(entrada)
    ) {
      throw new BadRequestException(
        'Dados do pedido invalidos.',
      );
    }

    // O servico valida o DTO explicitamente.
    // Nao depende de ValidationPipe global.
    const dto = plainToInstance(
      CriarPedidoDto,
      entrada,
    );

    const erros = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

    if (erros.length > 0) {
      throw new BadRequestException(
        'Dados do pedido invalidos. Confira a chave, os produtos e as quantidades.',
      );
    }

    // A chave e o hash sao calculados antes da transacao.
    // A mesma solicitacao sempre produz o mesmo hash.
    const operacao = prepararOperacaoPedido(
      empresaId,
      comandaId,
      atorId,
      dto,
    );

    // Os UUIDs do cliente podem chegar em maiusculas.
    // Normalizar evita divergencia entre o Map de produtos
    // e os identificadores devolvidos pelo PostgreSQL.
    const itensNormalizados = dto.itens.map((item) => ({
      produtoId: item.produtoId.toLowerCase(),
      quantidade: item.quantidade,
      observacao: item.observacao,
    }));

    const produtoIds = [
      ...new Set(
        itensNormalizados.map((item) => item.produtoId),
      ),
    ];

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Confirma a identidade atual no banco.
          // O JWT sozinho nao confirma que a conta
          // continua ativa.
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

          // Reenvios nao verificam estado atual da comanda,
          // catalogo, precos nem estoque.
          //
          // Assim o pedido original continua recuperavel
          // mesmo depois que a comanda for encerrada.
          const existente = await consultarPedidoDaOperacao(
            tx,
            operacao,
          );

          if (existente) {
            return this.buscarPedido(
              tx,
              empresaId,
              existente,
            );
          }

          /*
           * Bloqueia a linha da comanda ate o fim da transacao.
           *
           * O futuro encerramento da comanda devera
           * adquirir o mesmo bloqueio FOR UPDATE
           * antes de mudar seu estado.
           *
           * Isso evita que o fechamento e um novo
           * lancamento sejam validados simultaneamente
           * contra um estado desatualizado.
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
              'Nao e permitido lancar pedidos em comanda encerrada ou cancelada.',
            );
          }

          // Consulta a reserva depois do bloqueio da comanda.
          await impedirAlteracaoDuranteRecebimento(tx, empresaId, comandaId);

          // Consulta exclusivamente produtos ativos
          // pertencentes a empresa autenticada.
          const produtos = await tx.produto.findMany({
            where: {
              empresaId,
              ativo: true,
              id: {
                in: produtoIds,
              },
            },
            select: {
              id: true,
              nome: true,
              unidadeId: true,
              preco: true,
              custo: true,
              destinoProducao: true,
            },
          });

          if (produtos.length !== produtoIds.length) {
            throw new NotFoundException(
              'Um ou mais produtos nao foram encontrados ou estao inativos nesta empresa.',
            );
          }

          const unidades = await consultarUnidadesVenda(
            tx,
            empresaId,
            produtos.map((produto) => produto.unidadeId),
          );

          // Valida UN/KG e calcula cada item com
          // a precisao decimal utilizada nas vendas.
          const calculo = calcularItensPedido(
            itensNormalizados,
            produtos,
            unidades,
          );

          /*
           * A primeira versao do fechamento comercial
           * exige consumo com valor positivo.
           *
           * Produtos sem preco definido podem continuar
           * cadastrados no catalogo, inclusive aqueles
           * provenientes de recebimentos de compra.
           *
           * Entretanto, nao devem ser lancados em novas
           * comandas enquanto nao existir um tratamento
           * especifico para cortesias e consumo gratuito.
           *
           * Valida o subtotal depois do arredondamento,
           * pois quantidades fracionarias tambem podem
           * produzir um valor comercial igual a zero.
           *
           * A rejeicao ocorre antes da criacao do pedido,
           * dos seus itens e da auditoria de sucesso.
           *
           * Pedidos historicos permanecem recuperaveis.
           */
          const itemSemValor = calculo.itens.find(
            item => item.subtotal.lte(0),
          );

          if (itemSemValor) {
            const produto = produtos.find(
              registro =>
                registro.id === itemSemValor.produtoId,
            );

            throw new ConflictException({
              codigo: 'ITEM_PEDIDO_SEM_VALOR_COMERCIAL',
              message:
                'O produto ' +
                (produto?.nome ?? itemSemValor.produtoId) +
                ' possui subtotal igual ou inferior a zero. Confira o preço e a quantidade antes de lançar o pedido.',
              produtoId: itemSemValor.produtoId,
            });
          }

          // Preserva o destino do produto no momento do pedido.
          // Cada item recebe seu proprio destino historico.
          // A consulta continua vinculada a empresa autenticada.
          const destinosPorProduto = new Map(
            produtos.map(
              (produto) =>
                [produto.id, produto.destinoProducao] as const,
            ),
          );

          // Nunca utiliza uma classificacao presumida quando
          // o produto consultado nao possui destino valido.
          const obterDestinoHistorico = (produtoId: string) => {
            const destino = destinosPorProduto.get(produtoId);

            if (destino === undefined) {
              throw new ConflictException(
                'Destino de producao indisponivel para o produto.',
              );
            }

            return destino;
          };

          // Primeiro grava o cabecalho, vinculando a
          // comanda, a empresa e o atendente.
          const pedido = await tx.pedido.create({
            data: {
              empresaId,
              comandaId,
              lancadoPorId: atorId,
              chaveOperacao: operacao.chave,
              hashRequisicao: operacao.hash,
            },
            select: {
              id: true,
            },
          });

          // Todas as linhas pertencem ao mesmo pedido
          // e usam os precos historicos calculados.
          await tx.itemPedido.createMany({
            data: calculo.itens.map((item) => ({
              empresaId,
              pedidoId: pedido.id,
              produtoId: item.produtoId,

              // O destino passa a pertencer ao historico do item.
              destinoProducao: obterDestinoHistorico(item.produtoId),

              quantidade: item.quantidade,
              precoUnitario: item.precoUnitario,
              custoUnitario: item.custoUnitario,
              subtotal: item.subtotal,
              observacao: item.observacao,
            })),
          });

          // A auditoria e obrigatoria e transacional.
          // Evita registrar observacoes de preparo
          // ou outros dados desnecessarios no log.
          await this.auditoria.registrar({
            empresaId,
            atorId,
            tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
            modulo: 'PEDIDOS',
            acao: 'CRIAR',
            entidade: 'PEDIDO',
            entidadeId: pedido.id,
            resultado: ResultadoAuditoria.SUCESSO,
            dadosPosteriores: {
              comandaId,
              quantidadeItens: calculo.itens.length,
              total: calculo.total.toString(),
              status: 'REGISTRADO',
            },
          }, tx);

          return this.buscarPedido(
            tx,
            empresaId,
            pedido.id,
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (erro) {
      /*
       * Duas solicitacoes simultaneas podem consultar
       * a chave antes de qualquer uma ter sido gravada.
       *
       * O indice UNIQUE do PostgreSQL decide qual vence.
       * A transacao perdedora e desfeita antes de consultar
       * novamente o pedido originalmente registrado.
       */
      if (
        erro instanceof Prisma.PrismaClientKnownRequestError &&
        erro.code === 'P2002'
      ) {
        const existente = await consultarPedidoDaOperacao(
          this.prisma,
          operacao,
        );

        if (existente) {
          return this.buscarPedido(
            this.prisma,
            empresaId,
            existente,
          );
        }

        throw new ConflictException(
          'Conflito ao registrar o pedido. Consulte a comanda antes de tentar novamente.',
        );
      }

      throw erro;
    }
  }
}
