import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';

/**
 * Formas aceitas na primeira versao do fechamento.
 *
 * O recebimento e integral, com uma unica forma
 * de pagamento e confirmacao manual pelo operador.
 *
 * Nenhuma integracao bancaria ou com adquirente
 * e executada por este contrato.
 */
export const FORMAS_PAGAMENTO_COMANDA = [
  'DINHEIRO',
  'PIX',
  'CARTAO_DEBITO',
  'CARTAO_CREDITO',
] as const;

export type FormaPagamentoComanda =
  typeof FORMAS_PAGAMENTO_COMANDA[number];

/**
 * Limite monetario da tabela Venda.
 *
 * Os valores recebidos sao tratados como texto
 * decimal para evitar conversoes imprecisas.
 */
const LIMITE_MONETARIO =
  new Prisma.Decimal('999999999999.99');

const FORMATO_MONETARIO =
  /^\d{1,12}(?:\.\d{1,2})?$/;

const FORMATO_VERSAO_CONTA =
  /^[a-f0-9]{64}$/;

/**
 * Dados normalizados de uma tentativa comercial.
 *
 * A chave identifica o reenvio da mesma operacao.
 * O hash protege contra reutilizacao da chave
 * com dados comerciais diferentes.
 */
export interface OperacaoFechamentoComanda {
  chave: string;
  hash: string;
  comandaId: string;
  versaoConta: string;
  formaPagamento: FormaPagamentoComanda;
  valorRecebido: string | null;
}

/**
 * Valida a forma de pagamento sem converter
 * valores desconhecidos enviados pelo cliente.
 */
function formaPermitida(
  valor: unknown,
): valor is FormaPagamentoComanda {
  return FORMAS_PAGAMENTO_COMANDA.some(
    forma => forma === valor,
  );
}

/**
 * Normaliza os dados da requisicao de fechamento.
 *
 * A funcao nao recebe precos, produtos, custos,
 * descontos ou total determinado pelo navegador.
 *
 * O total definitivo sera recuperado do consumo
 * historico dentro da transacao comercial.
 *
 * Esta etapa nao consulta nem altera o banco.
 */
export function prepararOperacaoFechamentoComanda(
  comandaId: string,
  entrada: unknown,
): OperacaoFechamentoComanda {
  if (
    typeof comandaId !== 'string' ||
    !isUUID(comandaId)
  ) {
    throw new BadRequestException(
      'Identificador da comanda inválido.',
    );
  }

  if (
    entrada === null ||
    typeof entrada !== 'object' ||
    Array.isArray(entrada)
  ) {
    throw new BadRequestException(
      'Dados de fechamento inválidos.',
    );
  }

  const dados = entrada as Record<
    string,
    unknown
  >;

  /*
   * Aceita somente os campos do contrato.
   *
   * Empresa, operador, total e itens comerciais
   * nunca podem ser determinados pela requisicao.
   */
  const camposPermitidos = new Set([
    'chaveOperacao',
    'versaoConta',
    'formaPagamento',
    'valorRecebido',
    'recebimentoConfirmado',
  ]);

  if (
    Object.keys(dados).some(
      campo => !camposPermitidos.has(campo),
    )
  ) {
    throw new BadRequestException(
      'Campo não permitido no fechamento da comanda.',
    );
  }

  const chave = dados.chaveOperacao;
  const versaoConta = dados.versaoConta;
  const formaPagamento = dados.formaPagamento;

  if (
    typeof chave !== 'string' ||
    !isUUID(chave)
  ) {
    throw new BadRequestException(
      'Chave de operação inválida.',
    );
  }

  /*
   * A versao deve corresponder ao formato
   * SHA-256 fornecido pela pre-conta.
   *
   * Sua validade comercial sera conferida
   * novamente dentro da transacao definitiva.
   */
  if (
    typeof versaoConta !== 'string' ||
    versaoConta.length !== 64 ||
    !FORMATO_VERSAO_CONTA.test(versaoConta)
  ) {
    throw new BadRequestException(
      'Versão da conta inválida.',
    );
  }

  if (!formaPermitida(formaPagamento)) {
    throw new BadRequestException(
      'Forma de pagamento não permitida.',
    );
  }

  /*
   * Exige a confirmacao explicita do operador.
   *
   * Esta confirmacao nao representa uma
   * autorizacao emitida por banco ou adquirente.
   */
  if (dados.recebimentoConfirmado !== true) {
    throw new BadRequestException(
      'Confirme o recebimento do pagamento.',
    );
  }

  let valorRecebido: string | null = null;

  if (formaPagamento === 'DINHEIRO') {
    const valor = dados.valorRecebido;

    /*
     * Dinheiro exige valor recebido explicito.
     *
     * Nao permite notacao cientifica, sinais,
     * separadores locais ou precisao excessiva.
     */
    if (
      typeof valor !== 'string' ||
      valor.trim() !== valor ||
      !FORMATO_MONETARIO.test(valor)
    ) {
      throw new BadRequestException(
        'Informe um valor recebido válido em dinheiro.',
      );
    }

    const decimal = new Prisma.Decimal(valor);

    if (
      !decimal.isFinite() ||
      decimal.lte(0) ||
      decimal.gt(LIMITE_MONETARIO)
    ) {
      throw new BadRequestException(
        'Valor recebido fora do limite permitido.',
      );
    }

    valorRecebido = decimal.toFixed(2);
  } else if (
    Object.prototype.hasOwnProperty.call(
      dados,
      'valorRecebido',
    )
  ) {
    /*
     * PIX e cartoes nao possuem troco.
     *
     * O recebimento deve corresponder ao total
     * historico validado no fechamento.
     */
    throw new BadRequestException(
      'Valor recebido é exclusivo do pagamento em dinheiro.',
    );
  }

  const comandaNormalizada =
    comandaId.toLowerCase();

  /*
   * Separa o dominio de fechamento de comandas
   * da idempotencia utilizada no PDV convencional.
   *
   * A mesma chave de operacao nao pode permitir
   * trocar comanda, versao ou forma de pagamento.
   *
   * Valores monetarios equivalentes produzem
   * a mesma representacao canonica.
   */
  const canonico = JSON.stringify({
    dominio: 'FECHAMENTO_COMANDA',
    versao: 1,
    comandaId: comandaNormalizada,
    versaoConta,
    formaPagamento,
    valorRecebido,
    recebimentoConfirmado: true,
  });

  return {
    chave: chave.toLowerCase(),
    hash: createHash('sha256')
      .update(canonico)
      .digest('hex'),
    comandaId: comandaNormalizada,
    versaoConta,
    formaPagamento,
    valorRecebido,
  };
}

/**
 * Calcula os dados financeiros da venda.
 *
 * O total deve ser fornecido pelo backend
 * a partir do consumo historico revalidado.
 *
 * Esta funcao deve ser utilizada somente
 * com uma operacao previamente normalizada.
 */
export function calcularPagamentoComanda(
  total: Prisma.Decimal,
  operacao: OperacaoFechamentoComanda,
) {
  /*
   * Consumo gratuito e comanda vazia possuem
   * tratamentos comerciais proprios.
   *
   * Nao gera pagamento convencional de valor
   * zero ou superior a capacidade da tabela Venda.
   */
  if (
    !total.isFinite() ||
    total.lte(0) ||
    total.decimalPlaces() > 2 ||
    total.gt(LIMITE_MONETARIO)
  ) {
    throw new ConflictException(
      'Total da comanda inválido para recebimento.',
    );
  }

  if (operacao.formaPagamento === 'DINHEIRO') {
    if (operacao.valorRecebido === null) {
      throw new BadRequestException(
        'Informe o valor recebido em dinheiro.',
      );
    }

    const recebido = new Prisma.Decimal(
      operacao.valorRecebido,
    );

    if (
      !recebido.isFinite() ||
      recebido.decimalPlaces() > 2 ||
      recebido.gt(LIMITE_MONETARIO) ||
      recebido.lt(total)
    ) {
      throw new BadRequestException(
        'Valor recebido insuficiente ou inválido.',
      );
    }

    /*
     * O troco utiliza exclusivamente os valores
     * decimais validados pelo backend.
     */
    return {
      formaPagamento: operacao.formaPagamento,
      total,
      valorRecebido: recebido,
      troco: recebido.minus(total),
    };
  }

  /*
   * Pagamentos sem dinheiro nao utilizam
   * os campos valorRecebido e troco.
   *
   * Isso preserva o contrato comercial
   * existente da tabela Venda.
   */
  return {
    formaPagamento: operacao.formaPagamento,
    total,
    valorRecebido: null,
    troco: null,
  };
}
