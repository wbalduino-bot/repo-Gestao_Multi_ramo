import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  ResultadoAuditoria,
  TipoAtorAuditoria,
} from '@prisma/client';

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
 * Testes unitários da persistência financeira.
 *
 * Objetivos:
 * - Validar o estado inicial da operação.
 * - Impedir registros duplicados.
 * - Preservar o isolamento entre empresas.
 * - Verificar a participação da auditoria na transação.
 * - Rejeitar usuários sem autorização.
 *
 * Todas as dependências são simuladas.
 * Nenhuma cobrança real ou conexão PostgreSQL é realizada.
 */
describe('PagamentosService', () => {
  const empresaId =
    '11111111-1111-4111-8111-111111111111';

  const usuarioId =
    '22222222-2222-4222-8222-222222222222';

  const chaveOperacao =
    '33333333-3333-4333-8333-333333333333';

  let service: PagamentosService;

  /**
   * Simula as operações disponíveis dentro
   * de uma transação interativa do Prisma.
   */
  const transacao = {
    usuario: {
      findFirst: vi.fn(),
    },
    operacaoPagamento: {
      create: vi.fn(),
    },
  };

  /**
   * Simula o cliente Prisma principal.
   *
   * findUnique permite verificar as consultas
   * por empresa e chave de operação.
   */
  const prisma = {
    $transaction: vi.fn(),

    // Simula a verificação da identidade antes de recuperar
    // operações existentes ou iniciar novas operações.
    usuario: {
      findFirst: vi.fn(),
    },

    operacaoPagamento: {
      findUnique: vi.fn(),
    },
  };

  // Simula o serviço central de auditoria.
  const auditoria = {
    registrar: vi.fn(),
  };

  /**
   * Retorna uma solicitação financeira fictícia.
   *
   * O snapshot é propositalmente simples.
   * O objetivo é testar a persistência, não
   * representar um pedido comercial completo.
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
   * Representa o registro devolvido pelo Prisma.
   *
   * BigInt é utilizado porque o PostgreSQL
   * armazena valorCentavos como BIGINT.
   */
  function criarRegistro() {
    const entrada = criarEntrada();

    return {
      ...entrada,
      id: '55555555-5555-4555-8555-555555555555',
      valorCentavos: BigInt(entrada.valorCentavos),
      hashRequisicao: 'a'.repeat(64),
      estado: 'CRIADO',
      vendaId: null,
      referenciaProvedor: null,
      codigoAutorizacao: null,
      criadoEm: new Date('2026-11-17T12:00:00Z'),
      atualizadoEm: new Date('2026-11-17T12:00:00Z'),
    };
  }

  /**
   * Prepara um ambiente isolado para cada teste.
   *
   * A transação simulada executa o callback recebido.
   * Isso permite verificar quais operações o serviço
   * tenta realizar dentro da mesma transação.
   *
   * Não simula automaticamente rollback real.
   */
  beforeEach(() => {
    vi.resetAllMocks();

    // O usuário começa ativo na consulta principal.
    // Isso permite testar o fluxo normal de criação.
    prisma.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    prisma.operacaoPagamento.findUnique
      .mockResolvedValue(null);

    transacao.usuario.findFirst.mockResolvedValue({
      id: usuarioId,
    });

    transacao.operacaoPagamento.create
      .mockResolvedValue(criarRegistro());

    auditoria.registrar.mockResolvedValue({
      id: 'evento-auditoria-1',
    });

    prisma.$transaction.mockImplementation(
      async (callback: unknown) => {
        if (typeof callback !== 'function') {
          throw new Error(
            'Era esperada uma transação interativa.',
          );
        }

        return (
          callback as (
            tx: typeof transacao,
          ) => Promise<unknown>
        )(transacao);
      },
    );

    service = new PagamentosService(
      prisma as unknown as PrismaService,
      auditoria as unknown as AuditoriaService,
    );
  });

  /**
   * Uma operação recém-criada não pode ser
   * considerada automaticamente autorizada.
   */
  it('deve criar pagamento no estado CRIADO', async () => {
    const resultado = await service.criar(criarEntrada());

    expect(resultado.estado).toBe('CRIADO');

    expect(
      transacao.operacaoPagamento.create,
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({
        empresaId,
        usuarioId,
        chaveOperacao,
        formaPagamento: 'PIX',
        valorCentavos: 15780n,
        estado: 'CRIADO',
      }),
    });
  });

  /**
   * A auditoria deve receber o mesmo cliente
   * transacional utilizado pela persistência.
   */
  it('deve registrar auditoria na transação', async () => {
    await service.criar(criarEntrada());

    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId,
        atorId: usuarioId,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
        resultado: ResultadoAuditoria.SUCESSO,
      }),
      transacao,
    );
  });

  /**
   * Reenvios idênticos devem recuperar a operação
   * já persistida em vez de criar outra.
   */
  it('deve reutilizar operação existente', async () => {
    await service.criar(criarEntrada());

    const chamada =
      transacao.operacaoPagamento.create.mock.calls[0][0];

    const registro = {
      ...criarRegistro(),
      hashRequisicao: chamada.data.hashRequisicao,
    };

    // Simula uma operação anteriormente persistida.
    prisma.operacaoPagamento.findUnique
      .mockResolvedValue(registro);

    const resultado = await service.criar(criarEntrada());

    expect(resultado).toEqual(registro);

    // A segunda chamada não deve criar outra operação.
    expect(
      transacao.operacaoPagamento.create,
    ).toHaveBeenCalledTimes(1);
  });

  /**
   * Uma chave já utilizada não pode identificar
   * uma solicitação financeira diferente.
   */
  it('deve rejeitar reutilização com outro valor', async () => {
    await service.criar(criarEntrada());

    const chamada =
      transacao.operacaoPagamento.create.mock.calls[0][0];

    prisma.operacaoPagamento.findUnique
      .mockResolvedValue({
        ...criarRegistro(),
        hashRequisicao: chamada.data.hashRequisicao,
      });

    /*
     * Simula uma segunda solicitação financeira válida,
     * porém com valor diferente da operação original.
     *
     * O snapshot e o valor solicitado precisam coincidir.
     * Assim, o teste verifica o conflito de idempotência,
     * sem ser interrompido pela validação do snapshot.
     *
     * A chave de operação permanece a mesma.
     */
    await expect(
      service.criar({
        ...criarEntrada(),
        valorCentavos: 20000,
        pedidoSnapshot: {
          versao: 1,
          totalCentavos: 20000,
        },
      }),
    ).rejects.toThrow(ConflictException);

    expect(
      transacao.operacaoPagamento.create,
    ).toHaveBeenCalledTimes(1);
  });

  /**
   * Um usuário desativado não pode originar
   * uma nova operação financeira.
   */
  it('deve rejeitar usuário inativo', async () => {
    // Simula a desativação na consulta principal,
    // impedindo a criação antes de iniciar a transação.
    prisma.usuario.findFirst.mockResolvedValue(null);

    // Mantém o cenário de usuário inativo também
    // na consulta transacional, caso o fluxo evolua.
    transacao.usuario.findFirst.mockResolvedValue(null);

    await expect(
      service.criar(criarEntrada()),
    ).rejects.toThrow(ForbiddenException);

    expect(
      transacao.operacaoPagamento.create,
    ).not.toHaveBeenCalled();
  });

  /**
   * A falha da auditoria deve ser propagada.
   *
   * O rollback efetivo será comprovado posteriormente
   * em teste E2E com PostgreSQL.
   */
  it('deve propagar falha da auditoria', async () => {
    auditoria.registrar.mockRejectedValue(
      new Error('Falha simulada na auditoria'),
    );

    await expect(
      service.criar(criarEntrada()),
    ).rejects.toThrow(
      'Falha simulada na auditoria',
    );

    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  /**
   * Snapshots semanticamente equivalentes devem gerar
   * a mesma identidade financeira.
   *
   * A ordem de inserção das propriedades JSON não pode
   * provocar conflito em um reenvio idempotente.
   */
  it('deve gerar o mesmo hash para snapshots equivalentes', async () => {
    await service.criar(criarEntrada());

    const primeiraChamada =
      transacao.operacaoPagamento.create.mock.calls[0][0];

    const hashOriginal = primeiraChamada.data.hashRequisicao;

    // Simula o registro confirmado pela primeira transação.
    const registro = {
      ...criarRegistro(),
      hashRequisicao: hashOriginal,
    };

    prisma.operacaoPagamento.findUnique
      .mockResolvedValue(registro);

    /*
     * Reenvia o mesmo pedido com as propriedades
     * em ordem diferente, mantendo todos os valores.
     */
    const resultado = await service.criar({
      ...criarEntrada(),
      pedidoSnapshot: {
        totalCentavos: 15780,
        versao: 1,
      },
    });

    expect(resultado).toEqual(registro);

    // A operação existente deve ser reutilizada.
    expect(
      transacao.operacaoPagamento.create,
    ).toHaveBeenCalledTimes(1);

    // O reenvio não deve iniciar uma segunda transação.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  /**
   * O JSON enviado ao Prisma deve conter apenas
   * os campos permitidos, na ordem normalizada.
   *
   * A validação precisa ser aplicada antes da gravação,
   * e não somente durante o cálculo do hash.
   */
  it('deve persistir o snapshot normalizado', async () => {
    await service.criar({
      ...criarEntrada(),
      pedidoSnapshot: {
        totalCentavos: 15780,
        versao: 1,
      },
    });

    const chamada =
      transacao.operacaoPagamento.create.mock.calls[0][0];

    expect(chamada.data.pedidoSnapshot).toEqual({
      versao: 1,
      totalCentavos: 15780,
    });

    // Verifica também a representação determinística.
    expect(
      JSON.stringify(chamada.data.pedidoSnapshot),
    ).toBe(
      JSON.stringify({
        versao: 1,
        totalCentavos: 15780,
      }),
    );
  });

  /**
   * Um snapshot com dados proibidos não pode alcançar
   * a transação nem o serviço de auditoria.
   *
   * O campo adicional representa uma informação
   * sensível que não pertence ao contrato financeiro.
   */
  it('deve rejeitar snapshot invalido antes da gravacao', async () => {
    await expect(
      service.criar({
        ...criarEntrada(),
        pedidoSnapshot: {
          versao: 1,
          totalCentavos: 15780,
          numeroCartao: '4111111111111111',
        },
      }),
    ).rejects.toThrow(BadRequestException);

    // A rejeição ocorre antes de iniciar a transação.
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // Nenhuma operação financeira pode ser persistida.
    expect(
      transacao.operacaoPagamento.create,
    ).not.toHaveBeenCalled();

    // Não deve registrar auditoria de criação bem-sucedida.
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  /**
   * A consulta deve utilizar a chave composta
   * empresaId + chaveOperacao.
   *
   * Esse filtro impede consultas sem escopo empresarial.
   */
  it('deve consultar pagamento isolado por empresa', async () => {
    await service.consultar(empresaId, chaveOperacao);

    expect(
      prisma.operacaoPagamento.findUnique,
    ).toHaveBeenCalledWith({
      where: {
        empresaId_chaveOperacao: {
          empresaId,
          chaveOperacao,
        },
      },
    });
  });
});
