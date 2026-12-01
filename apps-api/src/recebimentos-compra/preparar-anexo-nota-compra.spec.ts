import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  readdir,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  prepararAnexoNotaCompraLocal,
} from './preparar-anexo-nota-compra.js';

import {
  validarEstruturaAnexoNotaCompra,
} from './validar-estrutura-anexo-nota-compra.js';

/**
 * Simula somente o validador estrutural.
 *
 * O armazenamento local permanece real para confirmar
 * que o arquivo somente é gravado após a validação.
 */
vi.mock('./validar-estrutura-anexo-nota-compra.js', () => ({
  validarEstruturaAnexoNotaCompra: vi.fn(),
}));

const validarMock = vi.mocked(
  validarEstruturaAnexoNotaCompra,
);

/**
 * Testes da preparação dos anexos de compra.
 *
 * Não utilizam notas fiscais reais, PostgreSQL ou AWS.
 * Cada teste recebe um diretório temporário independente.
 */
describe('prepararAnexoNotaCompraLocal', () => {
  let raiz: string;
  let armazenamento: ArmazenamentoLocalNotasCompra;

  const empresaA = randomUUID();
  const empresaB = randomUUID();

  const nome = 'nota-sintetica.pdf';

  const conteudo = Buffer.from(
    '%PDF-1.4\nDocumento sintetico sem dados fiscais',
  );

  const sha256 = createHash('sha256')
    .update(conteudo)
    .digest('hex');

  beforeEach(async () => {
    validarMock.mockReset();

    raiz = await mkdtemp(
      join(tmpdir(), 'agc-preparacao-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );

    // Retorna metadados compatíveis com o anexo sintético.
    validarMock.mockResolvedValue({
      nomeOriginal: nome,
      mimeType: 'application/pdf',
      tamanhoBytes: conteudo.length,
      sha256,
      paginas: 1,
    });
  });

  afterEach(async () => {
    // Remove somente o diretório criado por este teste.
    await rm(raiz, {
      recursive: true,
      force: true,
    });
  });

  it('deve validar antes de armazenar o documento', async () => {
    const resultado = await prepararAnexoNotaCompraLocal(
      empresaA,
      nome,
      conteudo,
      armazenamento,
      'python-teste',
    );

    expect(validarMock).toHaveBeenCalledOnce();

    expect(resultado.validacao.mimeType).toBe(
      'application/pdf',
    );

    expect(resultado.referencia.sha256).toBe(sha256);

    const recuperado = await armazenamento.ler(
      empresaA,
      resultado.referencia,
    );

    expect(recuperado.equals(conteudo)).toBe(true);
  });

  it('nao deve armazenar documento rejeitado', async () => {
    validarMock.mockRejectedValue(
      new BadRequestException(
        'Documento estruturalmente invalido.',
      ),
    );

    await expect(
      prepararAnexoNotaCompraLocal(
        empresaA,
        nome,
        conteudo,
        armazenamento,
        'python-teste',
      ),
    ).rejects.toThrow(BadRequestException);

    // Nenhuma pasta empresarial deve ter sido criada.
    expect(await readdir(raiz)).toEqual([]);
  });

  it('nao deve armazenar se o validador falhar', async () => {
    validarMock.mockRejectedValue(
      new ServiceUnavailableException(
        'Validador indisponivel.',
      ),
    );

    await expect(
      prepararAnexoNotaCompraLocal(
        empresaA,
        nome,
        conteudo,
        armazenamento,
        'python-teste',
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(await readdir(raiz)).toEqual([]);
  });

  it('deve rejeitar empresa invalida antes da validacao', async () => {
    await expect(
      prepararAnexoNotaCompraLocal(
        '../empresa-invalida',
        nome,
        conteudo,
        armazenamento,
        'python-teste',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(validarMock).not.toHaveBeenCalled();
    expect(await readdir(raiz)).toEqual([]);
  });

  it('deve preservar o isolamento entre empresas', async () => {
    const resultado = await prepararAnexoNotaCompraLocal(
      empresaA,
      nome,
      conteudo,
      armazenamento,
      'python-teste',
    );

    await expect(
      armazenamento.ler(
        empresaB,
        resultado.referencia,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve encaminhar a configuracao correta ao validador', async () => {
    await prepararAnexoNotaCompraLocal(
      empresaA,
      nome,
      conteudo,
      armazenamento,
      'python-teste',
    );

    expect(validarMock).toHaveBeenCalledWith(
      nome,
      conteudo,
      'python-teste',
    );
  });
});
