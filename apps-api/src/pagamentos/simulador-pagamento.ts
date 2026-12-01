import {
  validarSolicitacaoPagamento,
  type ConsultaPagamento,
  type ProvedorPagamento,
  type ResultadoPagamento,
  type SolicitacaoPagamento,
} from './contrato-pagamento.js';

/**
 * Simulador exclusivo de testes automatizados.
 *
 * Nao utiliza rede, pinpad, API de adquirente,
 * banco de dados ou credenciais financeiras.
 */
export type CenarioSimulado =
  | 'APROVAR'
  | 'RECUSAR'
  | 'INCERTO';

type OperacaoSimulada = {
  assinatura: string;
  resultado: ResultadoPagamento;
};

export class SimuladorPagamento
  implements ProvedorPagamento
{
  private readonly operacoes =
    new Map<string, OperacaoSimulada>();

  constructor(
    private readonly cenarios: Readonly<
      Record<string, CenarioSimulado>
    >,
  ) {
    // Impede ativacao acidental fora dos testes.
    if (process.env.NODE_ENV !== 'test') {
      throw new Error(
        'Simulador permitido somente em testes.',
      );
    }
  }

  private chave(
    consulta: ConsultaPagamento,
  ): string {
    return [
      consulta.empresaId.toLowerCase(),
      consulta.chaveOperacao.toLowerCase(),
    ].join(':');
  }

  private assinatura(
    pedido: SolicitacaoPagamento,
  ): string {
    return JSON.stringify({
      ...pedido,
      empresaId: pedido.empresaId.toLowerCase(),
      usuarioId: pedido.usuarioId.toLowerCase(),
      chaveOperacao: pedido.chaveOperacao.toLowerCase(),
    });
  }

  private localizar(
    consulta: ConsultaPagamento,
  ): OperacaoSimulada {
    const operacao = this.operacoes.get(
      this.chave(consulta),
    );

    if (!operacao) {
      throw new Error(
        'Operacao simulada nao encontrada.',
      );
    }

    return operacao;
  }

  async iniciar(
    pedido: SolicitacaoPagamento,
  ): Promise<ResultadoPagamento> {
    validarSolicitacaoPagamento(pedido);

    const chave = this.chave(pedido);
    const assinatura = this.assinatura(pedido);

    const anterior = this.operacoes.get(chave);

    if (anterior) {
      if (anterior.assinatura !== assinatura) {
        throw new Error(
          'Chave reutilizada com dados diferentes.',
        );
      }

      return { ...anterior.resultado };
    }

    const cenario =
      this.cenarios[
        pedido.chaveOperacao.toLowerCase()
      ];

    // Nenhuma aprovacao implicita.
    if (!cenario) {
      throw new Error(
        'Cenario de teste nao configurado.',
      );
    }

    const estado =
      cenario === 'APROVAR'
        ? 'AUTORIZADO'
        : cenario === 'RECUSAR'
          ? 'RECUSADO'
          : 'INCERTO';

    const resultado: ResultadoPagamento = {
      estado,
      referenciaProvedor:
        `SIMULACAO-${chave}`,
      mensagem:
        'TESTE LOCAL - NENHUMA COBRANCA REAL',
    };

    this.operacoes.set(chave, {
      assinatura,
      resultado,
    });

    return { ...resultado };
  }

  async consultar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento> {
    const operacao = this.localizar(consulta);

    return { ...operacao.resultado };
  }

  async confirmar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento> {
    const operacao = this.localizar(consulta);

    if (operacao.resultado.estado === 'CONFIRMADO') {
      return { ...operacao.resultado };
    }

    if (operacao.resultado.estado !== 'AUTORIZADO') {
      throw new Error(
        'Pagamento nao pode ser confirmado.',
      );
    }

    operacao.resultado = {
      ...operacao.resultado,
      estado: 'CONFIRMADO',
    };

    return { ...operacao.resultado };
  }

  async cancelar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento> {
    const operacao = this.localizar(consulta);

    if (operacao.resultado.estado === 'CANCELADO') {
      return { ...operacao.resultado };
    }

    if (
      operacao.resultado.estado !== 'AUTORIZADO' &&
      operacao.resultado.estado !== 'CONFIRMADO'
    ) {
      throw new Error(
        'Pagamento nao pode ser cancelado.',
      );
    }

    operacao.resultado = {
      ...operacao.resultado,
      estado: 'CANCELADO',
    };

    return { ...operacao.resultado };
  }
}
