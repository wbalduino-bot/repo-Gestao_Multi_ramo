import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service.js';

import {
  MAX_TENTATIVAS_UPLOAD_OCR,
} from './reservar-upload-nota-compra.js';

const UUID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Motivos controlados de falha.
 *
 * Não armazena mensagens livres do Python,
 * caminhos internos ou conteúdo de notas fiscais.
 */
export type MotivoFalhaUploadOcr =
  | 'DOCUMENTO_NAO_RECONHECIDO'
  | 'ERRO_EXTRATOR';

export type ResultadoFalhaUploadOcr =
  | 'REAGENDADO'
  | 'FALHA';

/**
 * Identifica a tentativa que está comunicando a falha.
 *
 * Empresa, arquivo e token são obtidos internamente
 * da reserva do processador OCR.
 */
export type TratarFalhaUploadInput = {
  arquivoId: string;
  empresaId: string;
  token: string;
  motivo: MotivoFalhaUploadOcr;
};

/**
 * Registra uma falha de processamento OCR.
 *
 * Somente a tentativa proprietária de uma reserva
 * ainda válida pode alterar o documento.
 *
 * Erros temporários são reagendados até o limite
 * de tentativas. Documentos não reconhecidos
 * são encerrados sem novas tentativas.
 *
 * Não movimenta estoque e não executa OCR.
 */
export async function tratarFalhaUploadNotaCompra(
  prisma: PrismaService,
  entrada: TratarFalhaUploadInput,
  agora = new Date(),
): Promise<ResultadoFalhaUploadOcr> {
  if (
    Number.isNaN(agora.getTime()) ||
    !UUID.test(entrada.arquivoId) ||
    !UUID.test(entrada.empresaId) ||
    !UUID.test(entrada.token) ||
    ![
      'DOCUMENTO_NAO_RECONHECIDO',
      'ERRO_EXTRATOR',
    ].includes(entrada.motivo)
  ) {
    throw new BadRequestException(
      'Identificacao ou motivo de falha OCR invalido.',
    );
  }

  /**
   * Condições obrigatórias para qualquer alteração.
   *
   * A reserva precisa pertencer ao upload correto,
   * continuar pendente e não estar expirada.
   */
  const condicoes: Prisma.ArquivoNotaCompraWhereInput = {
    id: entrada.arquivoId,
    empresaId: entrada.empresaId,
    origemArquivo: 'UPLOAD_WEB',
    armazenamento: 'LOCAL_PRIVADO',
    status: 'PENDENTE',
    processamentoToken: entrada.token,
    processamentoExpiraEm: {
      gt: agora,
    },
  };

  /**
   * Consulta a tentativa efetivamente registrada
   * pelo PostgreSQL, nunca uma contagem informada
   * pelo processador.
   */
  const registro = await prisma.arquivoNotaCompra.findFirst({
    where: condicoes,
    select: {
      tentativasProcessamento: true,
    },
  });

  if (
    !registro ||
    registro.tentativasProcessamento < 1 ||
    registro.tentativasProcessamento >
      MAX_TENTATIVAS_UPLOAD_OCR
  ) {
    throw new ConflictException(
      'Reserva OCR inexistente, expirada ou substituida.',
    );
  }

  const tentativas = registro.tentativasProcessamento;

  /**
   * Uma nota não reconhecida não será repetida
   * automaticamente: o mesmo documento provavelmente
   * produziria o mesmo resultado.
   *
   * Erros de execução admitem até três tentativas.
   */
  const definitivo =
    entrada.motivo === 'DOCUMENTO_NAO_RECONHECIDO' ||
    tentativas >= MAX_TENTATIVAS_UPLOAD_OCR;

  /**
   * Intervalos crescentes reduzem repetições imediatas
   * quando o serviço Python está indisponível.
   */
  const atrasoMs =
    tentativas === 1 ? 60_000 : 5 * 60_000;

  const proximaTentativa = definitivo
    ? null
    : new Date(agora.getTime() + atrasoMs);

  /**
   * A prévia de uma falha definitiva contém apenas
   * metadados controlados, nunca dados fiscais
   * incompletos apresentados como nota conferível.
   */
  const dadosFalha = {
    falhaProcessamento: {
      codigo: entrada.motivo,
      tentativas,
      registradoEm: agora.toISOString(),
    },
  };

  /**
   * A atualização condicional impede que uma consulta
   * anterior seja usada para sobrescrever uma reserva
   * substituída por outro processador.
   *
   * Também confere que a contagem de tentativas não
   * mudou desde a leitura.
   */
  const resultado = await prisma.arquivoNotaCompra.updateMany({
    where: {
      AND: [
        condicoes,
        {
          tentativasProcessamento: tentativas,
        },
      ],
    },
    data: {
      status: definitivo
        ? 'FALHA'
        : 'PENDENTE',

      processamentoToken: null,
      processamentoExpiraEm: null,
      processamentoDisponivelEm: proximaTentativa,

      ...(definitivo
        ? { extracao: dadosFalha }
        : {}),
    },
  });

  if (resultado.count !== 1) {
    throw new ConflictException(
      'Reserva OCR alterada durante o tratamento. ' +
      'Nenhuma falha foi registrada.',
    );
  }

  return definitivo ? 'FALHA' : 'REAGENDADO';
}
