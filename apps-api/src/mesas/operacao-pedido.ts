import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Contrato usado exclusivamente para identificar um pedido.
 * Precos e custos nao participam da entrada do cliente.
 */
export interface EntradaOperacaoPedido {
  chaveOperacao: string;
  itens: Array<{
    produtoId: string;
    quantidade: number;
    observacao?: string | null;
  }>;
}

export interface OperacaoPedido {
  chave: string;
  hash: string;
  empresaId: string;
  comandaId: string;
  lancadoPorId: string;
}

// UUIDs sao normalizados para minusculas antes do hash.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizarUuid(valor: unknown): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) {
    throw new BadRequestException(
      'Identificador UUID invalido no pedido.',
    );
  }

  return valor.toLowerCase();
}

/**
 * Reutiliza o limite de precisao da venda:
 * ate 11 digitos inteiros e tres casas decimais.
 *
 * Quantidades numericamente equivalentes geram
 * a mesma representacao canonica.
 */
function normalizarQuantidade(valor: unknown): string {
  if (
    typeof valor !== 'number' ||
    !Number.isFinite(valor) ||
    valor <= 0 ||
    !/^\d{1,11}(?:\.\d{1,3})?$/.test(String(valor))
  ) {
    throw new BadRequestException(
      'Quantidade invalida para a operacao do pedido.',
    );
  }

  return valor.toFixed(3);
}

function normalizarObservacao(valor: unknown): string | null {
  if (valor === undefined || valor === null) {
    return null;
  }

  if (typeof valor !== 'string') {
    throw new BadRequestException('Observacao invalida.');
  }

  const observacao = valor.trim();

  if (!observacao || observacao.length > 500) {
    throw new BadRequestException('Observacao invalida.');
  }

  return observacao;
}

/**
 * Gera o hash SHA-256 da solicitacao.
 *
 * Inclui a empresa, a comanda e o atendente.
 * Ordena os itens para que uma alteracao apenas
 * na ordem da lista nao produza outro hash.
 *
 * Nao agrupa itens repetidos: duas linhas distintas
 * continuam representando dois lancamentos.
 */
export function prepararOperacaoPedido(
  empresaId: string,
  comandaId: string,
  lancadoPorId: string,
  entrada: EntradaOperacaoPedido,
): OperacaoPedido {
  if (!entrada || typeof entrada !== 'object') {
    throw new BadRequestException('Pedido invalido.');
  }

  const empresa = normalizarUuid(empresaId);
  const comanda = normalizarUuid(comandaId);
  const atendente = normalizarUuid(lancadoPorId);
  const chave = normalizarUuid(entrada.chaveOperacao);

  if (
    !Array.isArray(entrada.itens) ||
    entrada.itens.length < 1 ||
    entrada.itens.length > 100
  ) {
    throw new BadRequestException(
      'O pedido deve conter de 1 a 100 itens.',
    );
  }

  const itens = entrada.itens.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new BadRequestException('Item do pedido invalido.');
    }

    return [
      normalizarUuid(item.produtoId),
      normalizarQuantidade(item.quantidade),
      normalizarObservacao(item.observacao),
    ];
  });

  // Compara as representacoes sem depender da localidade
  // configurada no servidor.
  itens.sort((a, b) => {
    const primeiro = JSON.stringify(a);
    const segundo = JSON.stringify(b);

    return primeiro < segundo ? -1 : primeiro > segundo ? 1 : 0;
  });

  const conteudoCanonico = JSON.stringify([
    'GC_PEDIDO_V1',
    empresa,
    comanda,
    atendente,
    itens,
  ]);

  const hash = createHash('sha256')
    .update(conteudoCanonico, 'utf8')
    .digest('hex');

  return {
    chave,
    hash,
    empresaId: empresa,
    comandaId: comanda,
    lancadoPorId: atendente,
  };
}

/**
 * Consulta uma operacao ja registrada na mesma empresa.
 *
 * Se a chave pertence a outra solicitacao ou atendente,
 * impede sua reutilizacao e informa conflito.
 *
 * O tratamento de concorrencia P2002 sera feito
 * posteriormente no servico de lancamento.
 */
export async function consultarPedidoDaOperacao(
  prisma: Pick<Prisma.TransactionClient, 'pedido'>,
  operacao: OperacaoPedido,
): Promise<string | null> {
  const existente = await prisma.pedido.findFirst({
    where: {
      empresaId: operacao.empresaId,
      chaveOperacao: operacao.chave,
    },
    select: {
      id: true,
      comandaId: true,
      lancadoPorId: true,
      hashRequisicao: true,
    },
  });

  if (!existente) {
    return null;
  }

  if (
    existente.comandaId !== operacao.comandaId ||
    existente.lancadoPorId !== operacao.lancadoPorId ||
    existente.hashRequisicao !== operacao.hash
  ) {
    throw new ConflictException(
      'A chave de operacao ja pertence a outro pedido.',
    );
  }

  return existente.id;
}
