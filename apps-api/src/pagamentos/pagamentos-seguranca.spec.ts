import { ForbiddenException } from '@nestjs/common';

import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';

import {
  PagamentosService,
  type CriarOperacaoPagamentoInterna,
} from './pagamentos.service.js';

/**
 * Testes de regressão de segurança dos pagamentos.
 *
 * Objetivo:
 * Verificar que um usuário desativado não consiga
 * recuperar operações financeiras por meio do
 * reenvio de uma solicitação idempotente.
 *
 * O teste utiliza Prisma e auditoria simulados.
 * Não acessa o PostgreSQL nem realiza cobranças.
 */
describe('Segurança dos pagamentos integrados', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const usuarioId =
    '22222222-2222-4222-8222-222222222222';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  let service: PagamentosService;

  /**
   * Representa uma solicitação interna já validada.
   *
   * Os identificadores são fictícios e o snapshot
   * não contém informações financeiras sensíveis.
   */
  function criarEntrada(): CriarOperacaoPagamentoInterna {
    return {
      empresaId,
      usuarioId,
      chaveOperacao,
      terminalId: 'CAIXA-01',
      formaPagamento: 'PIX',
      valorCentavos: 15780,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
    };
  }

  /**
   * Simula o Prisma principal utilizado pelo serviço.
   *
   * A consulta de usuário permite verificar se a conta
   * continua ativa antes de recuperar uma operação
   * financeira já existente.
   *
   * Nenhuma conexão real ao PostgreSQL é realizada.
   */
  const prisma = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  };
    /**
   * Simula as consultas e gravações executadas
   * dentro de uma transação interativa.
   */
  const transacao = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      create: vi.fn(),
    },
  };

  // Simula o serviço central de auditoria.
  const auditoria = {
    registrar: vi.fn(),
  };

  beforeEach(() => {
    // Impede interferência entre execuções dos testes.
    vi.resetAllMocks();

    // Inicialmente não existe operação registrada.
    prisma.operacaoPagamento.findUnique
      .mockResolvedValue(null);

    /*
     * O usuário começa ativo nas duas consultas.
     *
     * A validação principal protege os reenvios idempotentes.
     * A validação transacional protege a criação da operação.
     *
     * Posteriormente, o teste simulará a desativação
     * alterando os dois mocks para null.
     */
    prisma.usuario.findFirst
      .mockResolvedValue({ id: usuarioId });

    transacao.usuario.findFirst
      .mockResolvedValue({ id: usuarioId });

    /**
     * Simula a criação de uma operação financeira.
     *
     * Preserva o hash calculado pelo serviço para
     * que o reenvio utilize a mesma identidade.
     */
    transacao.operacaoPagamento.create
      .mockImplementation(async ({ data }) => ({
        ...data,
        id: '55555555-5555-4555-8555-555555555555',
        vendaId: null,
        referenciaProvedor: null,
        codigoAutorizacao: null,
        criadoEm: new Date(),
        atualizadoEm: new Date(),
      }));

    auditoria.registrar.mockResolvedValue({
      id: 'evento-auditoria-1',
    });

    // Executa o callback da transação sem banco real.
    prisma.$transaction.mockImplementation(
      async (callback) => callback(transacao),
    );

    service = new PagamentosService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );
  });

  /**
   * Cenário de regressão:
   *
   * 1. Um usuário ativo cria uma operação.
   * 2. A operação fica registrada.
   * 3. O usuário é desativado.
   * 4. A mesma solicitação é reenviada.
   *
   * Resultado esperado:
   * O serviço deve rejeitar o reenvio, mesmo que
   * a operação já exista e seu hash seja válido.
   *
   * A recuperação técnica de pagamentos pendentes
   * deverá utilizar outro fluxo autorizado.
   */
  it('deve impedir reenvio por usuário desativado', async () => {
    // Registra a primeira operação com usuário ativo.
    const operacao = await service.criar(criarEntrada());

    // Simula a existência da operação no PostgreSQL.
    prisma.operacaoPagamento.findUnique
      .mockResolvedValue(operacao);

    /*
     * Simula a desativação da conta no PostgreSQL.
     *
     * A consulta principal e a consulta transacional
     * devem reconhecer que o usuário não está ativo.
     */
    prisma.usuario.findFirst.mockResolvedValue(null);

    transacao.usuario.findFirst.mockResolvedValue(null);

    // Um reenvio não deve contornar a autorização.
    await expect(
      service.criar(criarEntrada()),
    ).rejects.toThrow(ForbiddenException);
  });
});
