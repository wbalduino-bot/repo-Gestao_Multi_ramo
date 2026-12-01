import { BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

/**
 * Testes do armazenamento privado de notas fiscais.
 *
 * Utilizam exclusivamente documentos sintéticos e diretórios
 * temporários, sem acessar bancos de dados ou serviços AWS.
 *
 * O objetivo é proteger a integridade dos arquivos e impedir
 * o acesso a documentos de outra empresa.
 */
describe('ArmazenamentoLocalNotasCompra', () => {
  let raiz: string;
  let armazenamento: ArmazenamentoLocalNotasCompra;

  const empresaA = randomUUID();
  const empresaB = randomUUID();

  const conteudo = Buffer.from(
    '%PDF-1.4\nDocumento sintetico de teste',
  );

  beforeEach(async () => {
    // Cada teste utiliza uma raiz nova e isolada.
    raiz = await mkdtemp(
      join(tmpdir(), 'agc-notas-compra-'),
    );

    armazenamento = new ArmazenamentoLocalNotasCompra(
      raiz,
      'repositorio_e2e',
    );
  });

  afterEach(async () => {
    // Remove somente o diretório criado pelo próprio teste.
    await rm(raiz, {
      recursive: true,
      force: true,
    });
  });

  it('deve gravar e recuperar os bytes originais', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    const recuperado = await armazenamento.ler(
      empresaA,
      referencia,
    );

    expect(recuperado.equals(conteudo)).toBe(true);
    expect(referencia.armazenamento).toBe(
      'LOCAL_PRIVADO',
    );
    expect(referencia.repositorioArmazenamento).toBe(
      'repositorio_e2e',
    );
    expect(referencia.tamanhoBytes).toBe(conteudo.length);
  });

  it('deve calcular corretamente o SHA-256', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    expect(referencia.sha256).toBe(
      createHash('sha256')
        .update(conteudo)
        .digest('hex'),
    );
  });

  it('deve separar os documentos por empresa', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    // Outra empresa não pode utilizar a referência recebida.
    await expect(
      armazenamento.ler(empresaB, referencia),
    ).rejects.toThrow(BadRequestException);

    expect(referencia.chaveArmazenamento).toMatch(
      new RegExp('^' + empresaA + '/'),
    );
  });

  it('deve gerar chaves diferentes para cada gravação', async () => {
    const primeira = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    const segunda = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    expect(primeira.chaveArmazenamento).not.toBe(
      segunda.chaveArmazenamento,
    );

    const arquivos = await readdir(
      join(raiz, empresaA),
    );

    expect(arquivos).toHaveLength(2);
  });

  it('deve detectar alteração do conteúdo armazenado', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    const caminho = join(
      raiz,
      ...referencia.chaveArmazenamento.split('/'),
    );

    // Mantém o tamanho e altera os bytes para testar o hash.
    await writeFile(
      caminho,
      Buffer.alloc(conteudo.length, 65),
    );

    await expect(
      armazenamento.ler(empresaA, referencia),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve rejeitar tentativas de atravessar diretórios', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    await expect(
      armazenamento.ler(empresaA, {
        ...referencia,
        chaveArmazenamento: empresaA + '/../outro.bin',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve rejeitar repositório diferente', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    await expect(
      armazenamento.ler(empresaA, {
        ...referencia,
        repositorioArmazenamento: 'outro_repositorio',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve rejeitar identificador de empresa inválido', async () => {
    await expect(
      armazenamento.gravar(
        '../empresa-invalida',
        conteudo,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve rejeitar arquivos vazios', async () => {
    await expect(
      armazenamento.gravar(
        empresaA,
        Buffer.alloc(0),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('deve preservar o conteúdo gravado em disco', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    const caminho = join(
      raiz,
      ...referencia.chaveArmazenamento.split('/'),
    );

    const gravado = await readFile(caminho);

    expect(gravado.equals(conteudo)).toBe(true);
  });

  /**
   * Confirma que a compensação exclui somente
   * o objeto identificado pela referência interna.
   */
  it('deve descartar somente o arquivo autorizado', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    await armazenamento.descartar(empresaA, referencia);

    const arquivos = await readdir(join(raiz, empresaA));

    expect(arquivos).toEqual([]);

    await expect(
      armazenamento.ler(empresaA, referencia),
    ).rejects.toThrow();
  });

  it('nao deve permitir descarte por outra empresa', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    await expect(
      armazenamento.descartar(empresaB, referencia),
    ).rejects.toThrow(BadRequestException);

    // A tentativa indevida não pode modificar o original.
    const recuperado = await armazenamento.ler(
      empresaA,
      referencia,
    );

    expect(recuperado.equals(conteudo)).toBe(true);
  });

  it('nao deve descartar com SHA-256 incorreto', async () => {
    const referencia = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    await expect(
      armazenamento.descartar(empresaA, {
        ...referencia,
        sha256: '0'.repeat(64),
      }),
    ).rejects.toThrow(BadRequestException);

    // Uma referência adulterada não autoriza exclusão.
    const recuperado = await armazenamento.ler(
      empresaA,
      referencia,
    );

    expect(recuperado.equals(conteudo)).toBe(true);
  });

  it('deve preservar outros documentos durante o descarte', async () => {
    const primeiro = await armazenamento.gravar(
      empresaA,
      conteudo,
    );

    const segundoConteudo = Buffer.from(
      '%PDF-1.4\\nOutro documento sintetico',
    );

    const segundo = await armazenamento.gravar(
      empresaA,
      segundoConteudo,
    );

    await armazenamento.descartar(empresaA, primeiro);

    // A segunda referência deve continuar válida.
    const recuperado = await armazenamento.ler(
      empresaA,
      segundo,
    );

    expect(recuperado.equals(segundoConteudo)).toBe(true);

    const arquivos = await readdir(join(raiz, empresaA));

    expect(arquivos).toHaveLength(1);
    expect(segundo.chaveArmazenamento).toContain(arquivos[0]);
  });


});
