import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { randomUUID } from 'node:crypto';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';

import type {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  extrairPreviaUploadNotaCompra,
} from './extrair-previa-upload-nota-compra.js';

import {
  publicarPreviaUploadNotaCompra,
} from './publicar-previa-upload-nota-compra.js';

import {
  tratarFalhaUploadNotaCompra,
} from './tratar-falha-upload-nota-compra.js';

import {
  processarUploadReservadoNotaCompra,
} from './processar-upload-reservado-nota-compra.js';

/**
 * Substitui as operações externas por simulações.
 *
 * Isso permite testar a integração das regras
 * sem executar Python, acessar arquivos físicos
 * ou modificar registros no PostgreSQL.
 */
vi.mock('./extrair-previa-upload-nota-compra.js', () => ({
  extrairPreviaUploadNotaCompra: vi.fn(),
}));

vi.mock('./publicar-previa-upload-nota-compra.js', () => ({
  publicarPreviaUploadNotaCompra: vi.fn(),
}));

vi.mock('./tratar-falha-upload-nota-compra.js', () => ({
  tratarFalhaUploadNotaCompra: vi.fn(),
}));

describe('processarUploadReservadoNotaCompra', () => {
  const empresaId = randomUUID();
  const arquivoId = randomUUID();
  const token = randomUUID();
  const chaveId = randomUUID();

  const conteudo = Buffer.from(
    '%PDF-1.4\nDocumento ficticio para teste',
  );

  const reserva = {
    empresaId,
    arquivoId,
    token,
    expiraEm: new Date(Date.now() + 240000),
  };

  const registro = {
    repositorioArmazenamento: 'repositorio_teste',
    chaveArmazenamento: `${empresaId}/${chaveId}.bin`,
    sha256: 'a'.repeat(64),
    tamanhoBytes: conteudo.length,
  };

  const previa = {
    fornecedorNome: 'Fornecedor Ficticio',
    numeroNota: '12345',
    totalItens: 1,
    itens: [
      {
        codigoFornecedor: '001',
        descricaoNota: 'Produto ficticio',
        quantidadeNota: '2',
        valorUnitarioNota: '10.00',
        valorTotalItemNota: '20.00',
      },
    ],
  };

  const buscarMock = vi.fn();
  const lerMock = vi.fn();

  const extrairMock = vi.mocked(
    extrairPreviaUploadNotaCompra,
  );

  const publicarMock = vi.mocked(
    publicarPreviaUploadNotaCompra,
  );

  const tratarFalhaMock = vi.mocked(
    tratarFalhaUploadNotaCompra,
  );

  const prisma = {
    arquivoNotaCompra: {
      findFirst: buscarMock,
    },
  } as unknown as PrismaService;

  const armazenamento = {
    ler: lerMock,
  } as unknown as ArmazenamentoLocalNotasCompra;

  /**
   * Executa a função real com dependências
   * controladas pelos testes.
   */
  function processar(
    reservaAtual = reserva,
    ocrPiloto = false,
  ) {
    return processarUploadReservadoNotaCompra(
      prisma,
      armazenamento,
      reservaAtual,
      'python',
      ocrPiloto,
    );
  }

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');

    buscarMock.mockReset();
    lerMock.mockReset();
    extrairMock.mockReset();
    publicarMock.mockReset();
    tratarFalhaMock.mockReset();

    buscarMock.mockResolvedValue(registro);
    lerMock.mockResolvedValue(conteudo);
    extrairMock.mockResolvedValue(previa);
    publicarMock.mockResolvedValue(undefined);
    tratarFalhaMock.mockResolvedValue('REAGENDADO');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('deve processar documento e publicar previa', async () => {
    const resultado = await processar();

    expect(resultado).toBe('PUBLICADO');

    expect(buscarMock).toHaveBeenCalledWith({
      where: {
        id: arquivoId,
        empresaId,
        origemArquivo: 'UPLOAD_WEB',
        armazenamento: 'LOCAL_PRIVADO',
        status: 'PENDENTE',
        processamentoToken: token,
        processamentoExpiraEm: {
          gt: expect.any(Date),
        },
      },
      select: {
        repositorioArmazenamento: true,
        chaveArmazenamento: true,
        sha256: true,
        tamanhoBytes: true,
      },
    });

    expect(lerMock).toHaveBeenCalledWith(
      empresaId,
      {
        armazenamento: 'LOCAL_PRIVADO',
        ...registro,
      },
    );

    expect(extrairMock).toHaveBeenCalledWith(
      conteudo,
      'python',
      false,
    );

    expect(publicarMock).toHaveBeenCalledWith(
      prisma,
      {
        arquivoId,
        empresaId,
        token,
        previa,
      },
    );

    expect(tratarFalhaMock).not.toHaveBeenCalled();
  });

  it('deve encaminhar configuracao do OCR piloto', async () => {
    const resultado = await processar(
      reserva,
      true,
    );

    expect(resultado).toBe('PUBLICADO');

    expect(extrairMock).toHaveBeenCalledWith(
      conteudo,
      'python',
      true,
    );
  });

  it('deve encerrar documento nao reconhecido', async () => {
    extrairMock.mockResolvedValue(null);

    tratarFalhaMock.mockResolvedValue('FALHA');

    const resultado = await processar();

    expect(resultado).toBe('FALHA');

    expect(tratarFalhaMock).toHaveBeenCalledWith(
      prisma,
      {
        arquivoId,
        empresaId,
        token,
        motivo: 'DOCUMENTO_NAO_RECONHECIDO',
      },
    );

    expect(publicarMock).not.toHaveBeenCalled();
  });

  it('deve reagendar falha de leitura do arquivo', async () => {
    lerMock.mockRejectedValue(
      new Error('Falha simulada de leitura'),
    );

    const resultado = await processar();

    expect(resultado).toBe('REAGENDADO');

    expect(extrairMock).not.toHaveBeenCalled();
    expect(publicarMock).not.toHaveBeenCalled();

    expect(tratarFalhaMock).toHaveBeenCalledWith(
      prisma,
      {
        arquivoId,
        empresaId,
        token,
        motivo: 'ERRO_EXTRATOR',
      },
    );
  });

  it('deve tratar falha operacional do Python', async () => {
    extrairMock.mockRejectedValue(
      new ServiceUnavailableException(
        'Falha simulada do extrator.',
      ),
    );

    tratarFalhaMock.mockResolvedValue('FALHA');

    const resultado = await processar();

    expect(resultado).toBe('FALHA');

    expect(tratarFalhaMock).toHaveBeenCalledWith(
      prisma,
      {
        arquivoId,
        empresaId,
        token,
        motivo: 'ERRO_EXTRATOR',
      },
    );

    expect(publicarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar reserva inexistente ou expirada', async () => {
    buscarMock.mockResolvedValue(null);

    await expect(
      processar(),
    ).rejects.toThrow(ConflictException);

    expect(lerMock).not.toHaveBeenCalled();
    expect(extrairMock).not.toHaveBeenCalled();
    expect(publicarMock).not.toHaveBeenCalled();
    expect(tratarFalhaMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar referencia privada incompleta', async () => {
    buscarMock.mockResolvedValue({
      ...registro,
      chaveArmazenamento: null,
    });

    await expect(
      processar(),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(lerMock).not.toHaveBeenCalled();
    expect(extrairMock).not.toHaveBeenCalled();
    expect(publicarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar identificadores de reserva invalidos', async () => {
    await expect(
      processar({
        ...reserva,
        token: 'token-invalido',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(lerMock).not.toHaveBeenCalled();
  });

  it('deve exigir interpretador Python configurado', async () => {
    await expect(
      processarUploadReservadoNotaCompra(
        prisma,
        armazenamento,
        reserva,
        '',
        false,
      ),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve bloquear armazenamento local em producao', async () => {
    vi.stubEnv('NODE_ENV', 'production');

    await expect(
      processar(),
    ).rejects.toThrow(ServiceUnavailableException);

    expect(buscarMock).not.toHaveBeenCalled();
    expect(lerMock).not.toHaveBeenCalled();
    expect(extrairMock).not.toHaveBeenCalled();
  });

  it('deve preservar conflito durante a publicacao', async () => {
    /**
     * Quando a reserva foi substituída, não devemos
     * converter a rejeição de publicação em falha OCR.
     */
    publicarMock.mockRejectedValue(
      new ConflictException(
        'Reserva substituida durante a publicacao.',
      ),
    );

    await expect(
      processar(),
    ).rejects.toThrow(ConflictException);

    expect(publicarMock).toHaveBeenCalledOnce();

    expect(tratarFalhaMock).not.toHaveBeenCalled();
  });

  it('deve preservar rejeicao durante tratamento de falha', async () => {
    /**
     * Se a reserva expirou durante a extração,
     * o próprio tratamento de falha deverá recusar
     * atualizações feitas pela tentativa anterior.
     */
    extrairMock.mockRejectedValue(
      new Error('Falha simulada do Python'),
    );

    tratarFalhaMock.mockRejectedValue(
      new ConflictException(
        'Reserva expirada ou substituida.',
      ),
    );

    await expect(
      processar(),
    ).rejects.toThrow(ConflictException);

    expect(publicarMock).not.toHaveBeenCalled();
    expect(tratarFalhaMock).toHaveBeenCalledOnce();
  });
});
