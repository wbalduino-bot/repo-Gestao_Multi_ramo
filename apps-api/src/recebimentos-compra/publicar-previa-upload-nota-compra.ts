import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Identifica a reserva responsável pela extração.
 *
 * Esses identificadores são obtidos internamente
 * pela fila OCR e nunca pelo navegador.
 */
export type PublicarPreviaUploadInput = {
  arquivoId: string;
  empresaId: string;
  token: string;
  previa: Prisma.InputJsonObject;
};

/**
 * Verifica os requisitos mínimos da prévia fiscal.
 *
 * Uma extração inconsistente não pode ser publicada
 * como documento pronto para conferência.
 */
function validarPrevia(
  previa: Prisma.InputJsonObject,
): void {
  if (
    !previa ||
    typeof previa !== 'object' ||
    Array.isArray(previa)
  ) {
    throw new BadRequestException(
      'Prévia fiscal inválida.',
    );
  }

  const itens = previa.itens;

  if (
    !Array.isArray(itens) ||
    itens.length < 1 ||
    itens.length > 100 ||
    typeof previa.totalItens !== 'number' ||
    !Number.isInteger(previa.totalItens) ||
    previa.totalItens !== itens.length
  ) {
    throw new BadRequestException(
      'Prévia fiscal com itens inconsistentes.',
    );
  }

  /**
   * O OCR piloto deve declarar explicitamente
   * que não autoriza confirmação automática.
   */
  if (
    previa.modoExtracao === 'OCR_PILOTO' &&
    previa.aptoParaConfirmacaoAutomatica !== false
  ) {
    throw new BadRequestException(
      'Prévia OCR sem bloqueio de segurança.',
    );
  }
}

/**
 * Publica o resultado de uma reserva OCR válida.
 *
 * O updateMany condicional impede que uma tentativa
 * antiga sobrescreva o resultado de outra execução.
 *
 * A operação não registra recebimento de compra,
 * não cria produtos e não movimenta estoque.
 */
export async function publicarPreviaUploadNotaCompra(
  prisma: PrismaService,
  entrada: PublicarPreviaUploadInput,
  agora = new Date(),
): Promise<void> {
  if (Number.isNaN(agora.getTime())) {
    throw new BadRequestException(
      'Data de processamento inválida.',
    );
  }

  const { arquivoId, empresaId, token, previa } = entrada;

  if (
    !arquivoId ||
    !empresaId ||
    !token ||
    typeof arquivoId !== 'string' ||
    typeof empresaId !== 'string' ||
    typeof token !== 'string'
  ) {
    throw new BadRequestException(
      'Identificação da reserva OCR inválida.',
    );
  }

  validarPrevia(previa);

  /**
   * Mesmo a extração textual deverá permanecer
   * sujeita à conferência do usuário.
   *
   * Não confiamos em uma indicação de liberação
   * automática presente na saída do extrator.
   */
  const previaParaConferencia: Prisma.InputJsonObject = {
    ...previa,
    aptoParaConfirmacaoAutomatica: false,
  };

  /**
   * A propriedade da reserva é conferida diretamente
   * na atualização atômica do PostgreSQL.
   *
   * Se o token foi substituído, a reserva expirou
   * ou o status mudou, nenhuma prévia será gravada.
   */
  const resultado = await prisma.arquivoNotaCompra.updateMany({
    where: {
      id: arquivoId,
      empresaId,
      origemArquivo: 'UPLOAD_WEB',
      armazenamento: 'LOCAL_PRIVADO',
      status: 'PENDENTE',
      processamentoToken: token,
      processamentoExpiraEm: {
        gt: agora,
      },
    },

    data: {
      extracao: previaParaConferencia,
      status: 'AGUARDANDO_CONFERENCIA',

      // Libera os campos da reserva concluída.
      processamentoToken: null,
      processamentoExpiraEm: null,
      processamentoDisponivelEm: null,
    },
  });

  if (resultado.count !== 1) {
    throw new ConflictException(
      'Reserva OCR expirada, substituída ou inválida. ' +
      'Nenhuma prévia foi publicada.',
    );
  }
}
