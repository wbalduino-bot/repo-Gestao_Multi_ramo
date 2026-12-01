import { ServiceUnavailableException } from '@nestjs/common';

import type { PrismaService } from '../prisma/prisma.service.js';

import type {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  encerrarReservasOcrEsgotadas,
} from './encerrar-reservas-ocr-esgotadas.js';

import {
  processarUploadReservadoNotaCompra,
  type ResultadoProcessamentoUpload,
} from './processar-upload-reservado-nota-compra.js';

import {
  reservarProximoUploadNotaCompra,
} from './reservar-upload-nota-compra.js';

/**
 * Resultado de uma execução individual da fila OCR.
 *
 * Não representa a confirmação de recebimento
 * nem qualquer movimentação de estoque.
 */
export type ResultadoCicloUploadOcr =
  | {
      situacao: 'OCUPADO';
    }
  | {
      situacao: 'SEM_PENDENCIAS';
      reservasEsgotadasEncerradas: number;
    }
  | {
      situacao: 'PROCESSADO';
      arquivoId: string;
      resultado: ResultadoProcessamentoUpload;
      reservasEsgotadasEncerradas: number;
    };

/**
 * Coordena um ciclo de processamento OCR.
 *
 * A instância deverá ser reutilizada pelo futuro
 * agendador para controlar a concorrência local.
 *
 * A exclusividade entre diferentes instâncias
 * continua sendo responsabilidade das reservas
 * atômicas armazenadas no PostgreSQL.
 *
 * Esta classe não cria agendamentos, não consulta
 * o navegador e não movimenta estoque.
 */
export class ExecutorCicloUploadOcr {
  private emExecucao = false;

  async executar(
    prisma: PrismaService,
    armazenamento: ArmazenamentoLocalNotasCompra,
    python: string,
    ocrPilotoHabilitado: boolean,
  ): Promise<ResultadoCicloUploadOcr> {
    /**
     * Impede sobreposição de ciclos dentro
     * desta instância do executor.
     */
    if (this.emExecucao) {
      return {
        situacao: 'OCUPADO',
      };
    }

    /**
     * Bloqueia o processamento local na AWS
     * e em qualquer ambiente de produção.
     *
     * Essa validação ocorre antes de reservar
     * ou modificar documentos no PostgreSQL.
     */
    if (
      process.env.NODE_ENV !== 'development' &&
      process.env.NODE_ENV !== 'test'
    ) {
      throw new ServiceUnavailableException(
        'Fila OCR com armazenamento local indisponível neste ambiente.',
      );
    }

    if (
      typeof python !== 'string' ||
      !python.trim() ||
      !armazenamento ||
      typeof armazenamento.ler !== 'function'
    ) {
      throw new ServiceUnavailableException(
        'Configuração do processamento OCR incompleta.',
      );
    }

    this.emExecucao = true;

    try {
      /**
       * Primeiro encerra reservas abandonadas
       * que já esgotaram todas as tentativas.
       *
       * A rotina possui atualização condicional
       * e não modifica notas em conferência.
       */
      const encerradas =
        await encerrarReservasOcrEsgotadas(prisma);

      /**
       * Reserva somente um documento elegível.
       *
       * A operação atômica no PostgreSQL impede
       * que outra instância assuma a mesma reserva.
       */
      const reserva =
        await reservarProximoUploadNotaCompra(prisma);

      if (!reserva) {
        return {
          situacao: 'SEM_PENDENCIAS',
          reservasEsgotadasEncerradas: encerradas,
        };
      }

      /**
       * Processa o documento reservado:
       * armazenamento privado, Python,
       * publicação ou tratamento de falhas.
       */
      const resultado =
        await processarUploadReservadoNotaCompra(
          prisma,
          armazenamento,
          reserva,
          python,
          ocrPilotoHabilitado,
        );

      return {
        situacao: 'PROCESSADO',
        arquivoId: reserva.arquivoId,
        resultado,
        reservasEsgotadasEncerradas: encerradas,
      };
    } finally {
      /**
       * Libera o ciclo mesmo quando ocorrer
       * erro de banco, leitura ou processamento.
       *
       * A reserva do documento continua
       * protegida independentemente deste lock.
       */
      this.emExecucao = false;
    }
  }
}
