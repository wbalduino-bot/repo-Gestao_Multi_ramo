import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
  type ReferenciaAnexoLocal,
} from './armazenamento-notas-compra.service.js';

import {
  extrairPreviaUploadNotaCompra,
} from './extrair-previa-upload-nota-compra.js';

import {
  publicarPreviaUploadNotaCompra,
} from './publicar-previa-upload-nota-compra.js';

import type {
  ReservaUploadNotaCompra,
} from './reservar-upload-nota-compra.js';

import {
  tratarFalhaUploadNotaCompra,
} from './tratar-falha-upload-nota-compra.js';

const UUID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type ResultadoProcessamentoUpload =
  | 'PUBLICADO'
  | 'REAGENDADO'
  | 'FALHA';

/**
 * Processa uma única nota cuja reserva já foi
 * concedida pelo mecanismo de fila OCR.
 *
 * Esta função não reserva novos documentos,
 * não executa agendamentos e não altera estoque.
 *
 * O armazenamento local é permitido somente
 * nos ambientes de desenvolvimento e teste.
 */
export async function processarUploadReservadoNotaCompra(
  prisma: PrismaService,
  armazenamento: ArmazenamentoLocalNotasCompra,
  reserva: ReservaUploadNotaCompra,
  python: string,
  ocrPilotoHabilitado: boolean,
): Promise<ResultadoProcessamentoUpload> {
  /**
   * Impede que o processamento local seja utilizado
   * acidentalmente em produção.
   */
  if (
    process.env.NODE_ENV !== 'development' &&
    process.env.NODE_ENV !== 'test'
  ) {
    throw new ServiceUnavailableException(
      'Processamento OCR local não disponível neste ambiente.',
    );
  }

  if (
    typeof python !== 'string' ||
    !python.trim()
  ) {
    throw new ServiceUnavailableException(
      'Interpretador Python não configurado.',
    );
  }

  if (
    !UUID.test(reserva.arquivoId) ||
    !UUID.test(reserva.empresaId) ||
    !UUID.test(reserva.token)
  ) {
    throw new BadRequestException(
      'Identificação da reserva OCR inválida.',
    );
  }

  /**
   * Confere novamente a propriedade da reserva
   * antes de recuperar o documento original.
   *
   * Não utiliza nome de arquivo ou identificador
   * empresarial fornecido pelo navegador.
   */
  const arquivo = await prisma.arquivoNotaCompra.findFirst({
    where: {
      id: reserva.arquivoId,
      empresaId: reserva.empresaId,
      origemArquivo: 'UPLOAD_WEB',
      armazenamento: 'LOCAL_PRIVADO',
      status: 'PENDENTE',
      processamentoToken: reserva.token,
      processamentoExpiraEm: {
        gt: new Date(),
      },
    },

    select: {
      repositorioArmazenamento: true,
      chaveArmazenamento: true,
      sha256: true,
      tamanhoBytes: true,
    },
  });

  if (!arquivo) {
    throw new ConflictException(
      'Reserva OCR inválida, expirada ou substituída.',
    );
  }

  /**
   * A referência precisa estar completa.
   * Não construímos caminhos usando o nome original.
   */
  if (
    !arquivo.repositorioArmazenamento ||
    !arquivo.chaveArmazenamento
  ) {
    throw new ServiceUnavailableException(
      'Referência privada do documento incompleta.',
    );
  }

  const referencia: ReferenciaAnexoLocal = {
    armazenamento: 'LOCAL_PRIVADO',
    repositorioArmazenamento:
      arquivo.repositorioArmazenamento,
    chaveArmazenamento: arquivo.chaveArmazenamento,
    sha256: arquivo.sha256,
    tamanhoBytes: arquivo.tamanhoBytes,
  };

  /**
   * Somente erros da leitura ou da extração
   * são tratados como falhas do processamento.
   *
   * Erros de publicação por reserva substituída
   * não podem ser convertidos em nova tentativa.
   */
  let previa: Awaited<
    ReturnType<typeof extrairPreviaUploadNotaCompra>
  >;

  try {
    const conteudo = await armazenamento.ler(
      reserva.empresaId,
      referencia,
    );

    previa = await extrairPreviaUploadNotaCompra(
      conteudo,
      python,
      ocrPilotoHabilitado,
    );
  } catch {
    /**
     * Não registra mensagens livres do Python nem
     * informações de caminhos internos no banco.
     *
     * A função de falha valida novamente o token
     * e a validade da reserva no PostgreSQL.
     */
    return tratarFalhaUploadNotaCompra(
      prisma,
      {
        arquivoId: reserva.arquivoId,
        empresaId: reserva.empresaId,
        token: reserva.token,
        motivo: 'ERRO_EXTRATOR',
      },
    );
  }

  /**
   * O extrator retorna null quando o documento
   * não possui um leiaute fiscal reconhecido.
   *
   * Não publicamos uma prévia vazia para conferência.
   */
  if (previa === null) {
    return tratarFalhaUploadNotaCompra(
      prisma,
      {
        arquivoId: reserva.arquivoId,
        empresaId: reserva.empresaId,
        token: reserva.token,
        motivo: 'DOCUMENTO_NAO_RECONHECIDO',
      },
    );
  }

  /**
   * A publicação verifica novamente no PostgreSQL:
   * empresa, status, token e validade da reserva.
   *
   * Se outra tentativa assumiu o documento,
   * a publicação será rejeitada sem sobrescrever
   * uma prévia mais recente.
   *
   * A prévia publicada exige conferência manual.
   */
  await publicarPreviaUploadNotaCompra(
    prisma,
    {
      arquivoId: reserva.arquivoId,
      empresaId: reserva.empresaId,
      token: reserva.token,
      previa,
    },
  );

  return 'PUBLICADO';
}
