import type {
  AdaptadorConsultaReconciliacao,
} from './consulta-reconciliacao.js';

/**
 * Registro interno de adaptadores financeiros.
 *
 * Somente dependencias previamente configuradas
 * pelo backend podem ser selecionadas.
 *
 * O registro nao realiza cobrancas, consultas
 * financeiras ou atualizacoes de estado.
 *
 * IMPORTANTE:
 * O cadastro de um adaptador nao comprova
 * a autenticidade de respostas externas.
 */
export class RegistroAdaptadoresConsulta {
  private readonly adaptadores: ReadonlyMap<
    string,
    AdaptadorConsultaReconciliacao
  >;

  /**
   * Recebe a lista autorizada na inicializacao.
   *
   * Uma copia independente e criada para impedir
   * que novas inclusoes na lista original alterem
   * os provedores disponiveis no registro.
   */
  constructor(
    adaptadores: readonly AdaptadorConsultaReconciliacao[],
  ) {
    if (!Array.isArray(adaptadores)) {
      throw new Error(
        'Lista de adaptadores financeiros invalida.',
      );
    }

    const registrados = new Map<
      string,
      AdaptadorConsultaReconciliacao
    >();

    for (const adaptador of adaptadores) {
      /*
       * Verifica a estrutura minima do adaptador.
       *
       * Identificadores vazios, extensos ou com
       * caracteres de controle sao rejeitados.
       */
      if (
        !adaptador ||
        typeof adaptador.identificador !== 'string' ||
        adaptador.identificador.length === 0 ||
        adaptador.identificador.length > 40 ||
        adaptador.identificador.trim() !==
          adaptador.identificador ||
        /[\x00-\x1f\x7f]/.test(
          adaptador.identificador,
        ) ||
        typeof adaptador.consultar !== 'function'
      ) {
        throw new Error(
          'Adaptador financeiro invalido.',
        );
      }

      /*
       * Nao permite substituir silenciosamente
       * um adaptador previamente registrado.
       */
      if (
        registrados.has(adaptador.identificador)
      ) {
        throw new Error(
          'Identificador de adaptador duplicado.',
        );
      }

      registrados.set(
        adaptador.identificador,
        adaptador,
      );
    }

    /*
     * Mantem uma copia interna do conjunto
     * de adaptadores autorizados.
     *
     * Nenhum provedor e adicionado
     * automaticamente como alternativa.
     */
    this.adaptadores = registrados;
  }

  /**
   * Seleciona um adaptador previamente registrado.
   *
   * A comparacao e exata:
   * - nao remove espacos;
   * - nao altera maiusculas;
   * - nao escolhe provedores aproximados;
   * - nao utiliza adaptador padrao.
   *
   * Uma dependencia desconhecida retorna null.
   */
  selecionar(
    identificador: string,
  ): AdaptadorConsultaReconciliacao | null {
    if (
      typeof identificador !== 'string'
    ) {
      return null;
    }

    const adaptador =
      this.adaptadores.get(identificador);

    if (!adaptador) {
      return null;
    }

    /*
     * Verificacao defensiva:
     * impede selecionar um objeto cujo identificador
     * tenha sido alterado apos o cadastro.
     */
    if (
      adaptador.identificador !== identificador ||
      typeof adaptador.consultar !== 'function'
    ) {
      return null;
    }

    return adaptador;
  }
}
