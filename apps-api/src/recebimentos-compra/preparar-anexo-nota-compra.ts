import { BadRequestException } from '@nestjs/common';

import {
  ArmazenamentoLocalNotasCompra,
  type ReferenciaAnexoLocal,
} from './armazenamento-notas-compra.service.js';

import {
  validarEstruturaAnexoNotaCompra,
  type AnexoNotaCompraInspecionado,
} from './validar-estrutura-anexo-nota-compra.js';

const UUID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Resultado da preparação de um documento fiscal de compra.
 *
 * Separa os metadados validados da referência de armazenamento.
 * A persistência no Prisma será responsabilidade de outra etapa.
 */
export type AnexoNotaCompraPreparado = {
  validacao: AnexoNotaCompraInspecionado;
  referencia: ReferenciaAnexoLocal;
};

/**
 * Valida e armazena um anexo de nota fiscal de compra.
 *
 * Regras de negócio:
 *
 * 1. Exigir identificador de empresa válido.
 * 2. Validar extensão, assinatura e tamanho do arquivo.
 * 3. Validar a estrutura real pelo processo Python.
 * 4. Somente após aprovação, preservar os bytes originais.
 * 5. Retornar os metadados necessários para futura persistência.
 *
 * Este método não grava registros no PostgreSQL,
 * não realiza OCR e não movimenta estoque.
 *
 * A identidade da empresa deverá ser obtida da sessão
 * autenticada quando o endpoint HTTP for implementado.
 *
 * A compensação de arquivos órfãos após falhas no banco
 * será implementada na camada de persistência do upload.
 */
export async function prepararAnexoNotaCompraLocal(
  empresaId: string,
  nomeOriginal: string,
  conteudo: Buffer,
  armazenamento: ArmazenamentoLocalNotasCompra,
  python?: string,
): Promise<AnexoNotaCompraPreparado> {
  // Impede processamento de documentos para IDs inválidos.
  if (!UUID.test(empresaId)) {
    throw new BadRequestException(
      'Identificador de empresa inválido.',
    );
  }

  // A validação estrutural acontece antes de qualquer gravação.
  const validacao = await validarEstruturaAnexoNotaCompra(
    nomeOriginal,
    conteudo,
    python,
  );

  // Preserva os bytes originais sem conversões de formato.
  const referencia = await armazenamento.gravar(
    empresaId,
    conteudo,
  );

  return {
    validacao,
    referencia,
  };
}
