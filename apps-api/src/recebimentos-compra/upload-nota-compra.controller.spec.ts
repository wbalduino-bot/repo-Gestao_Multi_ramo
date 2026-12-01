import {
  ConflictException,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { GerenciaGuard } from '../auth/guards/gerencia.guard.js';
import { JwtAuthGuard } from '../auth/strategies/jwt.strategy.js';

import {
  UploadNotaCompraController,
} from './upload-nota-compra.controller.js';

import {
  UploadNotaCompraService,
} from './upload-nota-compra.service.js';

import {
  LIMITE_ANEXO_NOTA_COMPRA,
} from './validar-anexo-nota-compra.js';

/**
 * Testes HTTP do controller de upload.
 *
 * Exercitam o interceptor multipart real do NestJS.
 * A autenticação e o serviço de persistência são simulados.
 *
 * Não acessam PostgreSQL, AWS, arquivos empresariais
 * ou processos Python.
 *
 * A integração com os guards reais será homologada
 * posteriormente em testes E2E específicos.
 */
describe('UploadNotaCompraController HTTP', () => {
  let app: INestApplication;

  const empresaId = randomUUID();
  const usuarioId = randomUUID();
  const arquivoId = randomUUID();

  const rota = '/recebimentos-compra/notas/upload';

  const documento = Buffer.from(
    '%PDF-1.4\nDocumento sintetico para teste HTTP',
  );

  const registrarMock = vi.fn();

  /**
   * Simula apenas a identidade fornecida pelo JWT.
   *
   * Um token fictício representa o gerente autorizado.
   * Outro representa um usuário operacional sem permissão.
   */
  const autenticacaoSimulada = {
    canActivate(contexto: ExecutionContext) {
      const requisicao = contexto.switchToHttp().getRequest();

      const autorizacao = requisicao.headers.authorization;

      if (
        autorizacao !== 'Bearer token-gerente' &&
        autorizacao !== 'Bearer token-caixa'
      ) {
        throw new UnauthorizedException(
          'Autenticacao obrigatoria.',
        );
      }

      requisicao.user = {
        empresaId,
        sub: usuarioId,
        perfil: autorizacao === 'Bearer token-gerente'
          ? 'GERENTE'
          : 'CAIXA',
      };

      return true;
    },
  };

  /**
   * Simula a decisão de permissão para isolar o
   * comportamento HTTP das dependências do banco.
   *
   * Não substitui a homologação do GerenciaGuard real.
   */
  const permissaoSimulada = {
    canActivate(contexto: ExecutionContext) {
      const requisicao = contexto.switchToHttp().getRequest();

      return requisicao.user?.perfil === 'GERENTE';
    },
  };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [UploadNotaCompraController],
      providers: [
        {
          provide: UploadNotaCompraService,
          useValue: {
            registrar: registrarMock,
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(autenticacaoSimulada)
      .overrideGuard(GerenciaGuard)
      .useValue(permissaoSimulada)
      .compile();

    app = modulo.createNestApplication();

    await app.init();
  });

  beforeEach(() => {
    registrarMock.mockReset();

    registrarMock.mockResolvedValue({
      id: arquivoId,
      status: 'PENDENTE',
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  /**
   * Envia um PDF sintético com o campo multipart correto.
   */
  function enviarPdf(token = 'token-gerente') {
    return request(app.getHttpServer())
      .post(rota)
      .set('Authorization', `Bearer ${token}`)
      .attach('arquivo', documento, {
        filename: 'nota-sintetica.pdf',
        contentType: 'application/pdf',
      });
  }

  it('deve receber o arquivo e utilizar a identidade autenticada', async () => {
    const resposta = await enviarPdf().expect(201);

    expect(resposta.body).toEqual({
      id: arquivoId,
      status: 'PENDENTE',
    });

    expect(registrarMock).toHaveBeenCalledOnce();

    const chamada = registrarMock.mock.calls[0];

    expect(chamada[0]).toBe(empresaId);
    expect(chamada[1]).toBe(usuarioId);
    expect(chamada[2]).toBe('nota-sintetica.pdf');

    // Confirma que o interceptor preservou os bytes.
    expect(Buffer.isBuffer(chamada[3])).toBe(true);
    expect(chamada[3].equals(documento)).toBe(true);
  });

  it('deve bloquear requisicao sem autenticacao', async () => {
    await request(app.getHttpServer())
      .post(rota)
      .attach('arquivo', documento, 'nota.pdf')
      .expect(401);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve bloquear perfil sem permissao', async () => {
    await enviarPdf('token-caixa').expect(403);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar requisicao sem arquivo', async () => {
    await request(app.getHttpServer())
      .post(rota)
      .set('Authorization', 'Bearer token-gerente')
      .send({})
      .expect(400);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve rejeitar campo multipart incorreto', async () => {
    await request(app.getHttpServer())
      .post(rota)
      .set('Authorization', 'Bearer token-gerente')
      .attach('documento', documento, 'nota.pdf')
      .expect(400);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve impedir multiplos arquivos', async () => {
    await request(app.getHttpServer())
      .post(rota)
      .set('Authorization', 'Bearer token-gerente')
      .attach('arquivo', documento, 'primeira.pdf')
      .attach('arquivo', documento, 'segunda.pdf')
      .expect(400);

    expect(registrarMock).not.toHaveBeenCalled();
  });

  it('deve bloquear arquivo maior que 20 MiB', async () => {
    /**
     * Os bytes são gerados em memória.
     * O limite deve atuar no interceptor, antes
     * de chamar o serviço de persistência.
     */
    const arquivoGrande = Buffer.alloc(
      LIMITE_ANEXO_NOTA_COMPRA + 1,
      65,
    );

    await request(app.getHttpServer())
      .post(rota)
      .set('Authorization', 'Bearer token-gerente')
      .attach('arquivo', arquivoGrande, 'grande.pdf')
      .expect(413);

    expect(registrarMock).not.toHaveBeenCalled();
  }, 30000);

  it('deve preservar conflito retornado pelo servico', async () => {
    registrarMock.mockRejectedValueOnce(
      new ConflictException(
        'Documento ja registrado.',
      ),
    );

    await enviarPdf().expect(409);

    expect(registrarMock).toHaveBeenCalledOnce();
  });
});
