import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  MAX_TENTATIVAS_UPLOAD_OCR,
} from './reservar-upload-nota-compra.js';

/**
 * Encerra uploads cuja última reserva OCR expirou
 * sem que o processador tenha publicado resultado
 * ou comunicado uma falha.
 *
 * Destina-se exclusivamente ao processamento
 * interno da fila, nunca a uma rota pública.
 *
 * Não executa Python, não exclui documentos,
 * não confirma recebimentos e não movimenta estoque.
 */
export async function encerrarReservasOcrEsgotadas(
  prisma: PrismaService,
  agora = new Date(),
): Promise<number> {
  if (
    !(agora instanceof Date) ||
    Number.isNaN(agora.getTime())
  ) {
    throw new BadRequestException(
      'Data de recuperação OCR inválida.',
    );
  }

  /**
   * A atualização condicional ocorre diretamente
   * no PostgreSQL.
   *
   * Somente documentos enviados pelo navegador
   * podem ser alcançados por esta rotina.
   *
   * As reservas das primeiras tentativas não são
   * encerradas aqui, pois ainda podem ser recuperadas
   * pelo mecanismo normal de reserva.
   *
   * Uma prévia já existente também é preservada.
   */
  const resultado = await prisma.arquivoNotaCompra.updateMany({
    where: {
      origemArquivo: 'UPLOAD_WEB',
      armazenamento: 'LOCAL_PRIVADO',
      status: 'PENDENTE',

      tentativasProcessamento: {
        gte: MAX_TENTATIVAS_UPLOAD_OCR,
      },

      processamentoToken: {
        not: null,
      },

      processamentoExpiraEm: {
        lte: agora,
      },

      processamentoDisponivelEm: {
        not: null,
      },

      extracao: {
        equals: Prisma.DbNull,
      },
    },

    data: {
      status: 'FALHA',

      /**
       * Registra um código interno controlado.
       * Não expõe dados fiscais, caminhos ou erros
       * detalhados do interpretador Python.
       */
      extracao: {
        falhaProcessamento: {
          codigo: 'RESERVA_EXPIRADA_TENTATIVAS_ESGOTADAS',
          tentativas: MAX_TENTATIVAS_UPLOAD_OCR,
          registradoEm: agora.toISOString(),
        },
      },

      // Libera os campos da tentativa encerrada.
      processamentoToken: null,
      processamentoExpiraEm: null,
      processamentoDisponivelEm: null,
    },
  });

  /**
   * Retorna a quantidade de documentos encerrados.
   * O processador futuro utilizará esse resultado
   * para observabilidade e controle operacional.
   */
  return resultado.count;
}
