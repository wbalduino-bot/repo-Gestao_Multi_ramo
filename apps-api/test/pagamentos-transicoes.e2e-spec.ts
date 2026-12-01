import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';

import {
  ForbiddenException,
} from '@nestjs/common';

import type { Prisma } from '@prisma/client';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { AuditoriaService } from '../src/auditoria/auditoria.service.js';
import { PagamentosService } from '../src/pagamentos/pagamentos.service.js';

/**
 * Garante que os testes utilizem exclusivamente
 * o PostgreSQL ficticio local de homologacao.
 */
function validarAmbienteE2E(): void {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');

    const parametrosProibidos = new Set([
      'host',
      'hostaddr',
      'port',
      'dbname',
      'database',
      'service',
      'options',
    ]);

    const redirecionamento = [
      ...url.searchParams.keys(),
    ].some((chave) =>
      parametrosProibidos.has(chave.toLowerCase()),
    );

    if (
      process.env.NODE_ENV !== 'test' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5435' ||
      decodeURIComponent(url.pathname.slice(1)) !== 'gestao_test' ||
      redirecionamento
    ) {
      throw new Error('Ambiente nao autorizado.');
    }
  } catch {
    throw new Error(
      'E2E bloqueado: exige banco local gestao_test na porta 5435.',
    );
  }
}

// Bloqueia o arquivo antes de inicializar o Prisma.
validarAmbienteE2E();

describe('Pagamentos: transicoes no PostgreSQL E2E', () => {
  let prisma: PrismaService | undefined;
  let service: PagamentosService;
  let bancoConfirmado = false;

  const empresasCriadas: string[] = [];

  let empresaAId: string;
  let empresaBId: string;
  let usuarioAId: string;
  let outroUsuarioAId: string;
  let usuarioBId: string;

  /**
   * Confirma o nome real do banco conectado.
   */
  async function confirmarBanco(): Promise<void> {
    validarAmbienteE2E();

    if (!prisma || !bancoConfirmado) {
      throw new Error('Banco E2E nao inicializado.');
    }

    const resultado = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (resultado[0]?.banco !== 'gestao_test') {
      throw new Error('Banco conectado nao autorizado.');
    }
  }

  /**
   * Cria exclusivamente uma operacao ficticia.
   *
   * Nenhum provedor e chamado e nenhuma cobranca
   * financeira e realizada.
   */
  async function criarOperacao(
    empresaId: string,
    usuarioId: string,
    chaveOperacao: string = randomUUID(),
  ) {
    await confirmarBanco();

    const operacao = await service.criar({
      empresaId,
      usuarioId,
      chaveOperacao,
      terminalId: 'TERMINAL-E2E-TRANSICOES',
      formaPagamento: 'PIX',
      valorCentavos: 15780,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
    });

    expect(operacao.estado).toBe('CRIADO');

    return operacao;
  }

  /**
   * Conta somente auditorias da transicao
   * vinculadas a uma operacao especifica.
   */
  async function contarTransicoes(
    empresaId: string,
    operacaoId: string,
  ): Promise<number> {
    if (!prisma) {
      throw new Error('Prisma nao inicializado.');
    }

    return prisma.eventoAuditoria.count({
      where: {
        empresaId,
        modulo: 'PAGAMENTOS',
        acao: 'INICIAR_PROCESSAMENTO',
        entidade: 'OPERACAO_PAGAMENTO',
        entidadeId: operacaoId,
        resultado: 'SUCESSO',
      },
    });
  }

  /**
   * Prepara duas empresas ficticias e tres usuarios.
   */
  beforeAll(async () => {
    validarAmbienteE2E();

    prisma = new PrismaService();
    await prisma.$connect();

    const resultado = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (resultado[0]?.banco !== 'gestao_test') {
      throw new Error('Banco E2E incorreto.');
    }

    bancoConfirmado = true;

    const auditoria = new AuditoriaService(prisma);
    service = new PagamentosService(prisma, auditoria);

    const sufixo = randomUUID().replaceAll('-', '');

    const empresaA = await prisma.empresa.create({
      data: {
        nome: `E2E Transicoes A ${sufixo}`,
        cnpj: `E2E-PAG-TR-${sufixo}-A`,
      },
    });

    empresaAId = empresaA.id;
    empresasCriadas.push(empresaAId);

    const empresaB = await prisma.empresa.create({
      data: {
        nome: `E2E Transicoes B ${sufixo}`,
        cnpj: `E2E-PAG-TR-${sufixo}-B`,
      },
    });

    empresaBId = empresaB.id;
    empresasCriadas.push(empresaBId);

    const hashSenha = await argon2.hash(randomUUID());

    const usuarioA = await prisma.usuario.create({
      data: {
        empresaId: empresaAId,
        nome: 'Operador A E2E',
        email: `trans-a-${sufixo}@exemplo.com`,
        hashSenha,
        perfil: 'CAIXA',
        ativo: true,
      },
    });

    usuarioAId = usuarioA.id;

    const outroUsuarioA = await prisma.usuario.create({
      data: {
        empresaId: empresaAId,
        nome: 'Segundo Operador A E2E',
        email: `trans-a2-${sufixo}@exemplo.com`,
        hashSenha,
        perfil: 'CAIXA',
        ativo: true,
      },
    });

    outroUsuarioAId = outroUsuarioA.id;

    const usuarioB = await prisma.usuario.create({
      data: {
        empresaId: empresaBId,
        nome: 'Operador B E2E',
        email: `trans-b-${sufixo}@exemplo.com`,
        hashSenha,
        perfil: 'CAIXA',
        ativo: true,
      },
    });

    usuarioBId = usuarioB.id;
  }, 30000);

  /**
   * Reconfirma o banco antes de cada teste.
   */
  beforeEach(async () => {
    await confirmarBanco();
  });

  /**
   * Remove somente os registros das empresas
   * ficticias criadas nesta execucao.
   *
   * Nenhuma exclusao global e realizada.
   */
  afterAll(async () => {
    try {
      if (
        !prisma ||
        !bancoConfirmado ||
        empresasCriadas.length === 0
      ) {
        return;
      }

      await confirmarBanco();

      await prisma.$transaction(async (tx) => {
        await tx.operacaoPagamento.deleteMany({
          where: {
            empresaId: { in: empresasCriadas },
          },
        });

        await tx.eventoAuditoria.deleteMany({
          where: {
            empresaId: { in: empresasCriadas },
          },
        });

        await tx.usuario.deleteMany({
          where: {
            empresaId: { in: empresasCriadas },
          },
        });

        await tx.empresa.deleteMany({
          where: {
            id: { in: empresasCriadas },
          },
        });
      });
    } finally {
      await prisma?.$disconnect();
    }
  }, 30000);

  it('deve persistir PROCESSANDO e auditoria', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    const resultado = await service.iniciarProcessamento(
      empresaAId,
      usuarioAId,
      operacao.chaveOperacao,
    );

    expect(resultado.estado).toBe('PROCESSANDO');

    const persistida =
      await prisma!.operacaoPagamento.findUnique({
        where: { id: operacao.id },
      });

    expect(persistida?.estado).toBe('PROCESSANDO');

    expect(
      await contarTransicoes(empresaAId, operacao.id),
    ).toBe(1);
  }, 30000);

  it('deve preservar idempotencia sem nova auditoria', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    await service.iniciarProcessamento(
      empresaAId,
      usuarioAId,
      operacao.chaveOperacao,
    );

    const repetida = await service.iniciarProcessamento(
      empresaAId,
      usuarioAId,
      operacao.chaveOperacao,
    );

    expect(repetida.estado).toBe('PROCESSANDO');

    expect(
      await contarTransicoes(empresaAId, operacao.id),
    ).toBe(1);
  }, 30000);

  it('deve reverter a transicao se a auditoria falhar', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    /*
     * Substitui somente a dependencia de auditoria.
     *
     * A transacao e a atualizacao continuam sendo
     * executadas no PostgreSQL real.
     */
    const auditoriaComFalha = {
      registrar: async (
        entrada: { acao?: string },
        transacao?: Prisma.TransactionClient,
      ) => {
        expect(entrada.acao).toBe(
          'INICIAR_PROCESSAMENTO',
        );

        if (!transacao) {
          throw new Error(
            'Cliente transacional nao recebido.',
          );
        }

        const registroNaTransacao =
          await transacao.operacaoPagamento.findUnique({
            where: { id: operacao.id },
          });

        // A atualizacao ocorreu antes do rollback.
        expect(registroNaTransacao?.estado).toBe(
          'PROCESSANDO',
        );

        throw new Error(
          'Falha E2E intencional na transicao.',
        );
      },
    } as unknown as AuditoriaService;

    const servicoComFalha = new PagamentosService(
      prisma!,
      auditoriaComFalha,
    );

    await expect(
      servicoComFalha.iniciarProcessamento(
        empresaAId,
        usuarioAId,
        operacao.chaveOperacao,
      ),
    ).rejects.toThrow(
      'Falha E2E intencional na transicao.',
    );

    const persistida =
      await prisma!.operacaoPagamento.findUnique({
        where: { id: operacao.id },
      });

    expect(persistida?.estado).toBe('CRIADO');

    expect(
      await contarTransicoes(empresaAId, operacao.id),
    ).toBe(0);
  }, 30000);

  it('deve proteger transicoes concorrentes', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    const resultados = await Promise.allSettled([
      service.iniciarProcessamento(
        empresaAId,
        usuarioAId,
        operacao.chaveOperacao,
      ),
      service.iniciarProcessamento(
        empresaAId,
        usuarioAId,
        operacao.chaveOperacao,
      ),
    ]);

    /*
     * Pelo menos uma solicitacao deve concluir.
     * A outra pode concluir idempotentemente ou
     * sofrer um conflito transacional.
     */
    expect(
      resultados.some(
        (resultado) => resultado.status === 'fulfilled',
      ),
    ).toBe(true);

    const persistida =
      await prisma!.operacaoPagamento.findUnique({
        where: { id: operacao.id },
      });

    expect(persistida?.estado).toBe('PROCESSANDO');

    // Nunca deve ocorrer uma segunda transicao efetiva.
    expect(
      await contarTransicoes(empresaAId, operacao.id),
    ).toBe(1);
  }, 30000);

  it('deve bloquear outro usuario da mesma empresa', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    await expect(
      service.iniciarProcessamento(
        empresaAId,
        outroUsuarioAId,
        operacao.chaveOperacao,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const persistida =
      await prisma!.operacaoPagamento.findUnique({
        where: { id: operacao.id },
      });

    expect(persistida?.estado).toBe('CRIADO');

    expect(
      await contarTransicoes(empresaAId, operacao.id),
    ).toBe(0);
  }, 30000);

  it('deve preservar isolamento entre empresas', async () => {
    const chaveCompartilhada = randomUUID();

    const operacaoA = await criarOperacao(
      empresaAId,
      usuarioAId,
      chaveCompartilhada,
    );

    const operacaoB = await criarOperacao(
      empresaBId,
      usuarioBId,
      chaveCompartilhada,
    );

    await service.iniciarProcessamento(
      empresaBId,
      usuarioBId,
      chaveCompartilhada,
    );

    const [persistidaA, persistidaB] =
      await Promise.all([
        prisma!.operacaoPagamento.findUnique({
          where: { id: operacaoA.id },
        }),
        prisma!.operacaoPagamento.findUnique({
          where: { id: operacaoB.id },
        }),
      ]);

    expect(persistidaA?.estado).toBe('CRIADO');
    expect(persistidaB?.estado).toBe('PROCESSANDO');

    expect(
      await contarTransicoes(empresaAId, operacaoA.id),
    ).toBe(0);

    expect(
      await contarTransicoes(empresaBId, operacaoB.id),
    ).toBe(1);
  }, 30000);

  it('deve bloquear usuario desativado', async () => {
    const operacao = await criarOperacao(
      empresaAId,
      usuarioAId,
    );

    await prisma!.usuario.update({
      where: { id: usuarioAId },
      data: { ativo: false },
    });

    try {
      await expect(
        service.iniciarProcessamento(
          empresaAId,
          usuarioAId,
          operacao.chaveOperacao,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const persistida =
        await prisma!.operacaoPagamento.findUnique({
          where: { id: operacao.id },
        });

      expect(persistida?.estado).toBe('CRIADO');

      expect(
        await contarTransicoes(empresaAId, operacao.id),
      ).toBe(0);
    } finally {
      // Restaura somente o usuario ficticio.
      await confirmarBanco();

      await prisma!.usuario.update({
        where: { id: usuarioAId },
        data: { ativo: true },
      });
    }
  }, 30000);
});
