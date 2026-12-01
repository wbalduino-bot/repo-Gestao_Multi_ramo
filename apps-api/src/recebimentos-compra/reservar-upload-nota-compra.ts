import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * Configurações iniciais da fila de uploads.
 *
 * A reserva deve durar mais que o timeout máximo
 * do extrator OCR, atualmente de 180 segundos.
 *
 * O limite de tentativas evita reprocessamentos
 * indefinidos de documentos problemáticos.
 */
export const MAX_TENTATIVAS_UPLOAD_OCR = 3;
export const DURACAO_RESERVA_UPLOAD_OCR_MS = 4 * 60 * 1000;

/**
 * Identifica uma reserva concedida a um processador.
 *
 * O token deverá ser conferido em todas as operações
 * de publicação de resultado, falha e renovação.
 */
export type ReservaUploadNotaCompra = {
  arquivoId: string;
  empresaId: string;
  token: string;
  expiraEm: Date;
};

/**
 * Reserva uma nota enviada pelo navegador e elegível
 * para processamento OCR.
 *
 * Regras:
 * - considera somente uploads web pendentes;
 * - exige armazenamento privado local disponível;
 * - respeita a data de liberação;
 * - permite recuperar reservas expiradas;
 * - limita a quantidade de tentativas;
 * - nunca seleciona documentos do monitor legado;
 * - não realiza OCR ou movimentação de estoque.
 *
 * A consulta inicial apenas identifica um candidato.
 * A posse da tarefa só é concedida após updateMany
 * confirmar a atualização condicional de uma linha.
 *
 * Isso impede que duas instâncias obtenham a mesma
 * reserva válida quando disputam o mesmo documento.
 */
export async function reservarProximoUploadNotaCompra(
  prisma: PrismaService,
  agora = new Date(),
): Promise<ReservaUploadNotaCompra | null> {
  if (Number.isNaN(agora.getTime())) {
    throw new Error(
      'Data de referência inválida para reserva OCR.',
    );
  }

  /**
   * Compartilha exatamente as mesmas condições
   * entre a seleção e a atualização atômica.
   *
   * O novo fluxo ainda não possui adaptador S3,
   * portanto seleciona apenas arquivos locais.
   */
  const elegivel: Prisma.ArquivoNotaCompraWhereInput = {
    origemArquivo: 'UPLOAD_WEB',
    armazenamento: 'LOCAL_PRIVADO',
    status: 'PENDENTE',

    processamentoDisponivelEm: {
      lte: agora,
    },

    tentativasProcessamento: {
      lt: MAX_TENTATIVAS_UPLOAD_OCR,
    },

    OR: [
      {
        processamentoToken: null,
        processamentoExpiraEm: null,
      },
      {
        processamentoExpiraEm: {
          lte: agora,
        },
      },
    ],
  };

  /**
   * Reavalia a fila em caso de disputa concorrente.
   * Não bloqueia a thread aguardando outra instância.
   */
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const candidato = await prisma.arquivoNotaCompra.findFirst({
      where: elegivel,

      orderBy: [
        { processamentoDisponivelEm: 'asc' },
        { criadoEm: 'asc' },
        { id: 'asc' },
      ],

      select: {
        id: true,
        empresaId: true,
      },
    });

    if (!candidato) {
      return null;
    }

    const token = randomUUID();

    const expiraEm = new Date(
      agora.getTime() + DURACAO_RESERVA_UPLOAD_OCR_MS,
    );

    /**
     * Atualização condicional atômica no PostgreSQL.
     *
     * Caso outro processador tenha reservado a nota,
     * as condições deixam de ser atendidas e count
     * será zero. Nenhuma reserva será concedida.
     *
     * A contagem de tentativas aumenta somente
     * quando uma reserva é efetivamente concedida.
     */
    const resultado = await prisma.arquivoNotaCompra.updateMany({
      where: {
        id: candidato.id,
        AND: [elegivel],
      },

      data: {
        processamentoToken: token,
        processamentoExpiraEm: expiraEm,
        tentativasProcessamento: {
          increment: 1,
        },
      },
    });

    if (resultado.count === 1) {
      return {
        arquivoId: candidato.id,
        empresaId: candidato.empresaId,
        token,
        expiraEm,
      };
    }
  }

  /**
   * Em alta concorrência, outra execução poderá
   * tentar novamente em seu próximo ciclo.
   */
  return null;
}
