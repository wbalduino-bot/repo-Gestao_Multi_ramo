import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
  type OperacaoPagamento,
} from '@prisma/client';

import { createHash } from 'node:crypto';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';

import {
  validarSolicitacaoPagamento,
  type SolicitacaoPagamento,
} from './contrato-pagamento.js';

import {
  validarSnapshotPagamento,
} from './snapshot-pagamento.js';

import {
  avaliarTransicaoPagamento,
} from './transicoes-pagamento.js';


/**
 * Dados internos de uma operação financeira.
 *
 * IMPORTANTE:
 * Esta estrutura não deve ser utilizada diretamente como DTO HTTP.
 *
 * O pedido, o valor e o provedor deverão ser definidos ou
 * validados pelo backend antes da chamada deste serviço.
 */
export interface CriarOperacaoPagamentoInterna
  extends SolicitacaoPagamento {
  provedor: string;
  pedidoSnapshot: Prisma.InputJsonValue;
}

/**
 * Serviço de persistência de pagamentos integrados.
 *
 * Nesta primeira versão:
 * - Não realiza cobranças.
 * - Não se comunica com terminais.
 * - Não confirma pagamentos.
 * - Não registra vendas.
 * - Não movimenta estoque.
 *
 * Sua responsabilidade inicial é armazenar operações
 * previamente validadas e proteger sua identidade.
 */
@Injectable()
export class PagamentosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
 * Valida se o usuário permanece ativo e vinculado à empresa.
 *
 * Esta verificação também deve acontecer nos reenvios
 * idempotentes. A existência de uma operação anterior
 * não concede autorização para um usuário desativado.
 *
 * Rotinas técnicas de reconciliação financeira deverão
 * utilizar um fluxo interno separado e autorizado.
 */
private async validarUsuarioAtivo(
  empresaId: string,
  usuarioId: string,
): Promise<void> {
  // Consulta o estado atual da identidade no PostgreSQL.
  // Não confia exclusivamente nas informações do JWT.
  const usuario = await this.prisma.usuario.findFirst({
    where: {
      id: usuarioId,
      empresaId,
      ativo: true,
    },
    select: {
      id: true,
    },
  });

  // Impede que usuários desativados ou de outra empresa
  // acessem operações pelo fluxo interativo.
  if (!usuario) {
    throw new ForbiddenException(
      'Usuário não está ativo nesta empresa.',
    );
  }
}

  /**
   * Consulta um pagamento no contexto do usuário autenticado.
   *
   * A futura rota HTTP deverá obter empresaId e usuarioId
   * exclusivamente da identidade validada pelo JwtAuthGuard.
   *
   * Esta consulta retorna somente os campos permitidos
   * ao PDV e não revela o registro financeiro completo.
   */
  async consultarAutorizado(
    empresaId: string,
    usuarioId: string,
    chaveOperacao: string,
  ) {
    // Valida a chave antes de realizar consultas no banco.
    const formatoUuid =
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

    if (
      typeof chaveOperacao !== 'string' ||
      !formatoUuid.test(chaveOperacao)
    ) {
      throw new BadRequestException(
        'Chave de pagamento inválida.',
      );
    }

    const chaveNormalizada = chaveOperacao.toLowerCase();

    /*
     * Confirma que a identidade continua ativa
     * e vinculada à empresa informada.
     *
     * Não confia somente no conteúdo do JWT.
     */
    await this.validarUsuarioAtivo(
      empresaId,
      usuarioId,
    );

    /*
     * A consulta exige simultaneamente empresa,
     * usuário responsável e chave da operação.
     */
    const operacao =
      await this.prisma.operacaoPagamento.findFirst({
        where: {
          empresaId,
          usuarioId,
          chaveOperacao: chaveNormalizada,
        },
        select: {
          id: true,
          empresaId: true,
          usuarioId: true,
          chaveOperacao: true,
          formaPagamento: true,
          estado: true,
          valorCentavos: true,
        },
      });

    /*
     * A ausência de registro não revela se existe
     * uma operação com a mesma chave em outro contexto.
     *
     * A conferência adicional impede expor dados caso
     * uma dependência devolva um registro incompatível.
     */
    if (
      !operacao ||
      operacao.empresaId !== empresaId ||
      operacao.usuarioId !== usuarioId ||
      operacao.chaveOperacao !== chaveNormalizada
    ) {
      return {
        situacao: 'NAO_LOCALIZADA' as const,
      };
    }

    /*
     * O PostgreSQL armazena valores em BIGINT.
     * BigInt não pode ser serializado diretamente em JSON.
     *
     * Impedimos arredondamentos ou perda silenciosa
     * de precisão na resposta enviada ao PDV.
     */
    const valorCentavos = Number(
      operacao.valorCentavos,
    );

    if (
      !Number.isSafeInteger(valorCentavos) ||
      valorCentavos <= 0 ||
      valorCentavos > 99999999999999
    ) {
      throw new InternalServerErrorException(
        'Valor financeiro armazenado inválido.',
      );
    }

    // Lista explícita de campos públicos.
    // Nunca retorna hash, snapshot ou credenciais.
    return {
      situacao: 'LOCALIZADA' as const,
      pagamento: {
        id: operacao.id,
        chaveOperacao: operacao.chaveOperacao,
        formaPagamento: operacao.formaPagamento,
        estado: operacao.estado,
        valorCentavos,
      },
    };
  }

  /**
   * Inicia o processamento de uma operacao financeira.
   *
   * Metodo exclusivamente interno.
   * Nao realiza cobranca nem confirma pagamento.
   *
   * A transicao CRIADO -> PROCESSANDO utiliza
   * atualizacao condicional e auditoria transacional.
   */
  async iniciarProcessamento(
    empresaIdEntrada: string,
    usuarioIdEntrada: string,
    chaveOperacaoEntrada: string,
  ): Promise<OperacaoPagamento> {
    const uuid =
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

    if (
      [empresaIdEntrada, usuarioIdEntrada, chaveOperacaoEntrada]
        .some((id) =>
          typeof id !== 'string' || !uuid.test(id),
        )
    ) {
      throw new BadRequestException(
        'Identificador financeiro inválido.',
      );
    }

    const empresaId = empresaIdEntrada.toLowerCase();
    const usuarioId = usuarioIdEntrada.toLowerCase();
    const chaveOperacao =
      chaveOperacaoEntrada.toLowerCase();

    // Revalida a identidade antes da transacao.
    await this.validarUsuarioAtivo(
      empresaId,
      usuarioId,
    );

    return this.prisma.$transaction(
      async (transacao) => {
        // Verifica novamente o usuario ativo.
        const usuario =
          await transacao.usuario.findFirst({
            where: {
              id: usuarioId,
              empresaId,
              ativo: true,
            },
            select: { id: true },
          });

        if (!usuario) {
          throw new ForbiddenException(
            'Usuário não está ativo nesta empresa.',
          );
        }

        const identidade = {
          empresaId_chaveOperacao: {
            empresaId,
            chaveOperacao,
          },
        };

        // Consulta somente a operacao desta empresa.
        const operacao =
          await transacao.operacaoPagamento.findUnique({
            where: identidade,
          });

        // Impede acesso a operacoes de outros usuarios.
        if (
          !operacao ||
          operacao.usuarioId !== usuarioId
        ) {
          throw new ForbiddenException(
            'Operação indisponível para este usuário.',
          );
        }

        // Aplica a politica central de estados.
        const avaliacao = avaliarTransicaoPagamento(
          operacao.estado,
          'PROCESSANDO',
        );

        // Reenvio idempotente: sem nova gravacao.
        if (avaliacao === 'SEM_ALTERACAO') {
          return operacao;
        }

        if (avaliacao !== 'PERMITIDA') {
          throw new ConflictException(
            'Estado financeiro não permite iniciar processamento.',
          );
        }

        /*
         * Atualizacao condicional (compare-and-set).
         * Somente altera se o registro ainda estiver
         * no estado inicial CRIADO.
         */
        const atualizacao =
          await transacao.operacaoPagamento.updateMany({
            where: {
              id: operacao.id,
              empresaId,
              usuarioId,
              chaveOperacao,
              estado: 'CRIADO',
            },
            data: {
              estado: 'PROCESSANDO',
            },
          });

        if (atualizacao.count > 1) {
          throw new InternalServerErrorException(
            'Quantidade inesperada de operações atualizadas.',
          );
        }

        if (atualizacao.count === 1) {
          /*
           * Auditoria na mesma transacao.
           * Falhas devem provocar rollback.
           */
          await this.auditoria.registrar(
            {
              empresaId,
              atorId: usuarioId,
              tipoAtor:
                TipoAtorAuditoria.USUARIO_EMPRESA,
              modulo: 'PAGAMENTOS',
              acao: 'INICIAR_PROCESSAMENTO',
              entidade: 'OPERACAO_PAGAMENTO',
              entidadeId: operacao.id,
              resultado: ResultadoAuditoria.SUCESSO,
              dadosAnteriores: {
                estado: 'CRIADO',
              },
              dadosPosteriores: {
                estado: 'PROCESSANDO',
              },
            },
            transacao,
          );
        }

        /*
         * Reconsulta o estado efetivo.
         *
         * Se outra transacao atualizou primeiro,
         * somente PROCESSANDO e aceito como
         * resultado idempotente.
         */
        const atualizado =
          await transacao.operacaoPagamento.findUnique({
            where: identidade,
          });

        if (
          !atualizado ||
          atualizado.usuarioId !== usuarioId ||
          atualizado.estado !== 'PROCESSANDO'
        ) {
          throw new ConflictException(
            'Operação financeira alterada durante o processamento.',
          );
        }

        return atualizado;
      },
    );
  }

  /**
   * Consulta uma operação restrita à empresa autenticada.
   *
   * A chave deve ser normalizada para preservar a mesma
   * identidade independentemente de letras maiúsculas.
   */
  async consultar(
    empresaId: string,
    chaveOperacao: string,
  ): Promise<OperacaoPagamento | null> {
    return this.prisma.operacaoPagamento.findUnique({
      where: {
        empresaId_chaveOperacao: {
          empresaId,
          chaveOperacao: chaveOperacao.toLowerCase(),
        },
      },
    });
  }

  /**
   * Registra uma operação financeira previamente validada.
   *
   * A transação garante que a criação e a auditoria de
   * sucesso sejam confirmadas ou revertidas juntas.
   *
   * A chave única do PostgreSQL impede que duas operações
   * sejam criadas simultaneamente com a mesma identidade.
   */
  async criar(
    entrada: CriarOperacaoPagamentoInterna,
  ): Promise<OperacaoPagamento> {
    validarSolicitacaoPagamento(entrada);

    // Normaliza os identificadores utilizados na idempotência.
    const empresaId = entrada.empresaId.toLowerCase();
    const usuarioId = entrada.usuarioId.toLowerCase();
    const chaveOperacao = entrada.chaveOperacao.toLowerCase();

    // Impede identificadores vazios ou acima do limite
    // definido para o campo provedor no PostgreSQL.
    const provedor = entrada.provedor?.trim();

    if (
      !provedor ||
      provedor.length > 40 ||
      /[\x00-\x1f\x7f]/.test(provedor)
    ) {
      throw new ConflictException(
        'Provedor de pagamento inválido.',
      );
    }

    /*
     * Calcula a identidade do pedido financeiro.
     *
     * O hash inclui os dados essenciais e o snapshot.
     * Reutilizar a mesma chave com informações diferentes
     * deverá produzir conflito, nunca uma nova cobrança.
     *
     * O snapshot precisa ser montado pelo backend e deve
     * excluir senhas, tokens e dados sensíveis de cartões.
     */
    /*
     * Valida o contrato financeiro antes de calcular o hash.
     *
     * O snapshot normalizado possui campos e ordem definidos.
     * Assim, dados equivalentes geram a mesma identidade,
     * independentemente da ordem recebida originalmente.
     *
     * Campos adicionais e valores divergentes são rejeitados
     * antes de consultar ou persistir a operação.
     */
    const snapshotValidado = validarSnapshotPagamento(
      entrada.pedidoSnapshot,
      entrada.valorCentavos,
    );

    const conteudo = JSON.stringify({
      versao: 1,
      empresaId,
      usuarioId,
      chaveOperacao,
      terminalId: entrada.terminalId,
      formaPagamento: entrada.formaPagamento,
      valorCentavos: entrada.valorCentavos,
      provedor,
      pedidoSnapshot: snapshotValidado,
    });

    if (!conteudo) {
      throw new ConflictException(
        'Snapshot financeiro inválido.',
      );
    }

    const hashRequisicao = createHash('sha256')
      .update(conteudo)
      .digest('hex');

    /**
     * Recupera uma operação existente.
     *
     * Se a assinatura for diferente, a mesma chave foi
     * reutilizada indevidamente e deve ser rejeitada.
     */
    const recuperarExistente = async () => {
      const existente = await this.consultar(
        empresaId,
        chaveOperacao,
      );

      if (!existente) return null;

      if (
        existente.hashRequisicao !== hashRequisicao ||
        existente.usuarioId !== usuarioId
      ) {
        throw new ConflictException(
          'Chave de pagamento já utilizada com outros dados.',
        );
      }

      return existente;
    };

   /*
    * Revalida o usuário antes de consultar ou recuperar
    * uma operação financeira existente.
    *
    * Isso impede que o reenvio idempotente contorne
    * a desativação posterior da conta.
    */
    await this.validarUsuarioAtivo(
    empresaId,
    usuarioId,
    );

    // Evita nova gravação para uma operação já conhecida.
    const existente = await recuperarExistente();

    if (existente) return existente;

    try {
      return await this.prisma.$transaction(
        async (transacao) => {
          /*
           * Consulta a identidade atual no PostgreSQL.
           * A existência de um JWT não substitui a
           * validação de usuário ativo na empresa.
           */
          const usuario = await transacao.usuario.findFirst({
            where: {
              id: usuarioId,
              empresaId,
              ativo: true,
            },
            select: { id: true },
          });

          if (!usuario) {
            throw new ForbiddenException(
              'Usuário não está ativo nesta empresa.',
            );
          }

          // Persiste a operação inicialmente como CRIADO.
          // Nenhuma autorização financeira é presumida.
          const operacao =
            await transacao.operacaoPagamento.create({
              data: {
                empresaId,
                usuarioId,
                chaveOperacao,
                hashRequisicao,
                provedor,
                terminalId: entrada.terminalId,
                formaPagamento: entrada.formaPagamento,
                valorCentavos: BigInt(entrada.valorCentavos),
                /*
                 * Constrói explicitamente o JSON persistido.
                 *
                 * Preserva os dados já validados e normalizados,
                 * em formato compatível com o Prisma InputJsonValue.
                 * Nenhum campo adicional é introduzido.
                 */
                pedidoSnapshot: {
                  versao: snapshotValidado.versao,
                  totalCentavos: snapshotValidado.totalCentavos,
                },
                estado: 'CRIADO',
              },
            });

          /*
           * A auditoria participa da mesma transação.
           * Uma falha na auditoria desfaz a criação.
           */
          await this.auditoria.registrar(
            {
              empresaId,
              atorId: usuarioId,
              tipoAtor:
                TipoAtorAuditoria.USUARIO_EMPRESA,
              modulo: 'PAGAMENTOS',
              acao: 'CRIAR_OPERACAO',
              entidade: 'OPERACAO_PAGAMENTO',
              entidadeId: operacao.id,
              resultado: ResultadoAuditoria.SUCESSO,
              dadosPosteriores: {
                estado: operacao.estado,
                formaPagamento: operacao.formaPagamento,
                provedor: operacao.provedor,
              },
            },
            transacao,
          );

          return operacao;
        },
      );
    } catch (erro) {
      /*
       * P2002 indica violação de uma restrição única.
       *
       * Em chamadas concorrentes, outra transação pode
       * ter registrado a operação após nossa consulta.
       *
       * Recuperamos a operação somente se a identidade
       * financeira completa corresponder à original.
       */
      if (
  erro instanceof Prisma.PrismaClientKnownRequestError &&
  erro.code === 'P2002'
  ) {
    /*
     * Uma operação concorrente pode ter sido registrada
     * enquanto nossa transação estava em andamento.
     *
     * Revalidamos a identidade antes de devolver qualquer
     * informação financeira ao solicitante.
     */
    await this.validarUsuarioAtivo(
      empresaId,
      usuarioId,
    );

    const concorrente = await recuperarExistente();

    if (concorrente) return concorrente;
  }
    throw erro;
    }
  }
}
