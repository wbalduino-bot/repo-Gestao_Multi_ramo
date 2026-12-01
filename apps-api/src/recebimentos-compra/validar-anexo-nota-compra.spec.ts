import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  LIMITE_ANEXO_NOTA_COMPRA,
  validarAnexoNotaCompra,
} from './validar-anexo-nota-compra.js';

/**
 * Testa exclusivamente a validação inicial dos anexos fiscais.
 *
 * Os conteúdos utilizados são sintéticos e possuem apenas as
 * assinaturas necessárias para essa primeira camada de validação.
 *
 * A integridade estrutural de PDFs e imagens será testada
 * posteriormente pelos validadores específicos.
 *
 * Nenhum teste acessa bancos, arquivos empresariais ou a AWS.
 */
describe('validarAnexoNotaCompra', () => {
  it('deve aceitar assinatura inicial de PDF', () => {
    const conteudo = Buffer.from('%PDF-1.7\nTeste sintetico');

    const resultado = validarAnexoNotaCompra(
      'nota.pdf',
      conteudo,
    );

    expect(resultado.nomeOriginal).toBe('nota.pdf');
    expect(resultado.mimeType).toBe('application/pdf');
    expect(resultado.tamanhoBytes).toBe(conteudo.length);
    expect(resultado.sha256).toBe(
      createHash('sha256').update(conteudo).digest('hex'),
    );
  });

  it('deve aceitar assinatura inicial de JPEG', () => {
    const conteudo = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

    expect(
      validarAnexoNotaCompra('nota.jpg', conteudo).mimeType,
    ).toBe('image/jpeg');

    expect(
      validarAnexoNotaCompra('nota.jpeg', conteudo).mimeType,
    ).toBe('image/jpeg');
  });

  it('deve aceitar assinatura inicial de PNG', () => {
    const conteudo = Buffer.from(
      '89504e470d0a1a0a',
      'hex',
    );

    expect(
      validarAnexoNotaCompra('nota.png', conteudo).mimeType,
    ).toBe('image/png');
  });

  it('deve aceitar assinatura inicial de WebP', () => {
    const conteudo = Buffer.from('RIFF0000WEBP');

    expect(
      validarAnexoNotaCompra('nota.webp', conteudo).mimeType,
    ).toBe('image/webp');
  });

  it('deve rejeitar extensão incompatível com a assinatura', () => {
    const conteudo = Buffer.from('%PDF-1.7\nTeste');

    expect(() =>
      validarAnexoNotaCompra('nota.png', conteudo),
    ).toThrow(BadRequestException);
  });

  it('deve rejeitar formatos não autorizados', () => {
    expect(() =>
      validarAnexoNotaCompra(
        'nota.exe',
        Buffer.from('%PDF-1.7\nTeste'),
      ),
    ).toThrow(BadRequestException);
  });

  it('deve rejeitar nomes com caminhos ou caracteres de controle', () => {
    const conteudo = Buffer.from('%PDF-1.7\nTeste');

    for (const nome of [
      '../nota.pdf',
      'pasta/nota.pdf',
      'pasta\\nota.pdf',
      'nota\n.pdf',
      '',
    ]) {
      expect(() =>
        validarAnexoNotaCompra(nome, conteudo),
      ).toThrow(BadRequestException);
    }
  });

  it('deve rejeitar arquivos vazios', () => {
    expect(() =>
      validarAnexoNotaCompra('nota.pdf', Buffer.alloc(0)),
    ).toThrow(BadRequestException);
  });

  it('deve rejeitar arquivos acima de 20 MiB', () => {
    const conteudo = Buffer.alloc(
      LIMITE_ANEXO_NOTA_COMPRA + 1,
    );

    expect(() =>
      validarAnexoNotaCompra('nota.pdf', conteudo),
    ).toThrow(BadRequestException);
  });

  it('deve gerar o mesmo hash para conteúdos idênticos', () => {
    const conteudo = Buffer.from('%PDF-1.7\nTeste');

    const primeiro = validarAnexoNotaCompra(
      'primeira.pdf',
      conteudo,
    );

    const segundo = validarAnexoNotaCompra(
      'segunda.pdf',
      Buffer.from(conteudo),
    );

    expect(primeiro.sha256).toBe(segundo.sha256);
  });
});
