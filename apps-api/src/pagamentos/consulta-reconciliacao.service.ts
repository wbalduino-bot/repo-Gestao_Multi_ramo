import { Injectable } from '@nestjs/common';

import {
  consultarCorrespondenciaReconciliacao,
} from './consulta-reconciliacao.js';

import {
  RegistroAdaptadoresConsulta,
} from './registro-adaptadores-consulta.js';

import type {
  DadosCorrespondenciaPagamento,
  AvaliacaoCorrespondenciaReconciliacao,
} from './reconciliacao-pagamento.js';

/**
 * Servico interno de consulta para reconciliacao financeira.
 *
 * Seleciona exclusivamente adaptadores previamente
 * registrados pelo backend.
 *
 * Esta classe NAO:
 * - inicia cobrancas;
 * - confirma pagamentos;
 * - cancela transacoes;
 * - atualiza o PostgreSQL;
 * - altera vendas, caixa ou estoque.
 *
 * COMPATIVEL significa apenas correspondencia
 * estrutural dos dados consultados.
 *
 * A autenticidade das respostas externas ainda
 * depende de implementacao e validacao especificas.
 */
@Injectable()
export class ConsultaReconciliacaoService {
  constructor(
    private readonly registro: RegistroAdaptadoresConsulta,
  ) {}

  /**
   * Consulta uma operacao financeira de resultado INCERTO.
   *
   * O chamador nao escolhe nem fornece diretamente
   * o adaptador financeiro.
   *
   * O registro decide quais provedores possuem
   * uma implementacao disponivel no backend.
   */
  async consultar(
    operacao: DadosCorrespondenciaPagamento,
  ): Promise<AvaliacaoCorrespondenciaReconciliacao> {
    /*
     * Somente operacoes INCERTO participam
     * deste fluxo de consulta.
     *
     * Nenhuma chamada externa e realizada
     * quando o estado nao corresponde.
     */
    if (
      !operacao ||
      operacao.estado !== 'INCERTO' ||
      typeof operacao.provedor !== 'string'
    ) {
      return 'REJEITAR';
    }

    /*
     * Seleciona exclusivamente um adaptador
     * cadastrado no registro interno.
     *
     * Nao aceita adaptador como argumento,
     * nao usa aproximacao e nao possui fallback.
     */
    const adaptador = this.registro.selecionar(
      operacao.provedor,
    );

    if (!adaptador) {
      return 'REJEITAR';
    }

    /*
     * Reutiliza as validacoes existentes:
     * - identidade da empresa e operacao;
     * - referencia conhecida do provedor;
     * - modalidade e valor financeiro;
     * - normalizacao da evidencia;
     * - correspondencia estrutural.
     *
     * Falhas de comunicacao sao tratadas pela
     * funcao de consulta existente como AGUARDAR.
     */
    return consultarCorrespondenciaReconciliacao(
      operacao,
      adaptador,
    );
  }
}
