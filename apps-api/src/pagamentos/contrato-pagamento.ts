/**
 * Contrato universal de pagamentos integrados.
 *
 * Nao realiza cobrancas e nao acessa pinpads.
 * Adaptadores futuros implementarao esta interface.
 */

export const FORMAS_INTEGRADAS = [
  'CARTAO_DEBITO',
  'CARTAO_CREDITO',
  'PIX',
] as const;

export type FormaIntegrada =
  (typeof FORMAS_INTEGRADAS)[number];

export type EstadoPagamento =
  | 'CRIADO'
  | 'PROCESSANDO'
  | 'AUTORIZADO'
  | 'CONFIRMADO'
  | 'RECUSADO'
  | 'CANCELADO'
  | 'INCERTO';

export interface SolicitacaoPagamento {
  empresaId: string;
  usuarioId: string;
  chaveOperacao: string;
  terminalId: string;
  formaPagamento: FormaIntegrada;
  valorCentavos: number;
}

export interface ConsultaPagamento {
  empresaId: string;
  chaveOperacao: string;
}

export interface ResultadoPagamento {
  estado: EstadoPagamento;
  referenciaProvedor?: string;
  codigoAutorizacao?: string;
  mensagem?: string;
}

/**
 * Interface comum para os adaptadores TEF.
 *
 * AUTORIZADO nao significa necessariamente
 * que a operacao foi confirmada financeiramente.
 */
export interface ProvedorPagamento {
  iniciar(
    solicitacao: SolicitacaoPagamento,
  ): Promise<ResultadoPagamento>;

  consultar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento>;

  confirmar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento>;

  cancelar(
    consulta: ConsultaPagamento,
  ): Promise<ResultadoPagamento>;
}

/**
 * Validacoes basicas, independentes de fornecedor.
 * A API ainda validara empresa, usuario, terminal,
 * pedido e valor calculado no backend.
 */
export function validarSolicitacaoPagamento(
  solicitacao: SolicitacaoPagamento,
): void {
  const uuid =
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

  for (const id of [
    solicitacao.empresaId,
    solicitacao.usuarioId,
    solicitacao.chaveOperacao,
  ]) {
    if (typeof id !== 'string' || !uuid.test(id)) {
      throw new Error('Identificador de pagamento invalido.');
    }
  }

  if (
    typeof solicitacao.terminalId !== 'string' ||
    !solicitacao.terminalId.trim() ||
    solicitacao.terminalId.length > 100 ||
    /[\x00-\x1f\x7f]/.test(solicitacao.terminalId)
  ) {
    throw new Error('Terminal de pagamento invalido.');
  }

  if (
    !(FORMAS_INTEGRADAS as readonly string[]).includes(
      solicitacao.formaPagamento,
    )
  ) {
    throw new Error('Forma de pagamento nao suportada.');
  }

  if (
    !Number.isSafeInteger(solicitacao.valorCentavos) ||
    solicitacao.valorCentavos <= 0 ||
    solicitacao.valorCentavos > 99999999999999
  ) {
    throw new Error('Valor de pagamento invalido.');
  }
}
