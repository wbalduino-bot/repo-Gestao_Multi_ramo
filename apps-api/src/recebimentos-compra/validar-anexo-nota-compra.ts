import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/**
 * Limite inicial dos documentos fiscais de compra.
 * Deve permanecer alinhado ao limite de recebimento HTTP.
 */
export const LIMITE_ANEXO_NOTA_COMPRA = 20 * 1024 * 1024;

export type AnexoNotaCompraValidado = {
  nomeOriginal: string;
  mimeType: string;
  tamanhoBytes: number;
  sha256: string;
};

/**
 * Realiza a primeira camada de validação de anexos.
 *
 * Não confia no MIME informado pelo navegador.
 * A inspeção estrutural completa será responsabilidade
 * dos validadores específicos de PDF e imagem.
 *
 * Não armazena arquivos nem movimenta estoque.
 */
export function validarAnexoNotaCompra(
  nomeOriginal: string,
  conteudo: Buffer,
): AnexoNotaCompraValidado {
  const nome = nomeOriginal?.trim();

  // Impede nomes vazios, caminhos e caracteres de controle.
  if (
    typeof nome !== 'string' ||
    nome.length === 0 ||
    nome.length > 200 ||
    /[\\/\x00-\x1f\x7f]/.test(nome)
  ) {
    throw new BadRequestException(
      'Nome do anexo inválido.',
    );
  }

  // Protege o processamento contra arquivos vazios ou excessivos.
  if (
    !Buffer.isBuffer(conteudo) ||
    conteudo.length === 0 ||
    conteudo.length > LIMITE_ANEXO_NOTA_COMPRA
  ) {
    throw new BadRequestException(
      'O anexo deve ter entre 1 byte e 20 MiB.',
    );
  }

  const extensao = nome.match(/\.([^.]+)$/)?.[1]?.toLowerCase();

  const pdf = extensao === 'pdf' &&
    conteudo.subarray(0, 5).toString('ascii') === '%PDF-';

  const jpeg = (extensao === 'jpg' || extensao === 'jpeg') &&
    conteudo.length >= 3 &&
    conteudo[0] === 0xff &&
    conteudo[1] === 0xd8 &&
    conteudo[2] === 0xff;

  const png = extensao === 'png' &&
    conteudo.subarray(0, 8).equals(
      Buffer.from('89504e470d0a1a0a', 'hex'),
    );

  const webp = extensao === 'webp' &&
    conteudo.length >= 12 &&
    conteudo.toString('ascii', 0, 4) === 'RIFF' &&
    conteudo.toString('ascii', 8, 12) === 'WEBP';

  if (!pdf && !jpeg && !png && !webp) {
    throw new BadRequestException(
      'Formato de anexo não permitido ou assinatura inválida.',
    );
  }

  const mimeType = pdf
    ? 'application/pdf'
    : jpeg
      ? 'image/jpeg'
      : png
        ? 'image/png'
        : 'image/webp';

  // O hash identifica conteúdos idênticos dentro da empresa.
  // A unicidade definitiva será controlada pelo PostgreSQL.
  const sha256 = createHash('sha256')
    .update(conteudo)
    .digest('hex');

  return {
    nomeOriginal: nome,
    mimeType,
    tamanhoBytes: conteudo.length,
    sha256,
  };
}
