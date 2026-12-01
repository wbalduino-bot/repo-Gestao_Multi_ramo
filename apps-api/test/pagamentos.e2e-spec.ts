import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PrismaService } from '../src/prisma/prisma.service.js';
import { AuditoriaService } from '../src/auditoria/auditoria.service.js';
import { PagamentosService } from '../src/pagamentos/pagamentos.service.js';

/**
 * Bloqueia a execução fora do banco E2E local autorizado.
 *
 * A verificação ocorre antes da inicialização do Prisma
 * e é repetida antes da limpeza dos registros fictícios.
 */
function validarAmbienteE2E(): void {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');

    const parametrosProibidos = new Set([
      'host', 'hostaddr', 'port',
      'dbname', 'database', 'service', 'options',
    ]);

    const possuiRedirecionamento = [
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
      possuiRedirecionamento
    ) {
      throw new Error('Ambiente não autorizado.');
    }
  } catch {
    throw new Error(
      'E2E bloqueado: exige NODE_ENV=test e banco local gestao_test na porta 5435.',
    );
  }
}

// Impede inicialização com configuração não autorizada.
validarAmbienteE2E();

describe('Pagamentos: persistência real no PostgreSQL E2E', () => {
  let prisma: PrismaService | undefined;
  let service: PagamentosService;
  let bancoConfirmado = false;

  let empresaId: string | undefined;
  let usuarioId: string | undefined;

  const chaveOperacao = randomUUID();

  /**
   * Confirma o banco efetivamente conectado antes
   * de permitir a criação de qualquer dado fictício.
   */
  beforeAll(async () => {
    validarAmbienteE2E();

    prisma = new PrismaService();
    await prisma.$connect();

    const resultado = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (resultado[0]?.banco !== 'gestao_test') {
      throw new Error(
        'Banco conectado não corresponde ao E2E.',
      );
    }

    bancoConfirmado = true;

    const auditoria = new AuditoriaService(prisma);
    service = new PagamentosService(prisma, auditoria);
  }, 30000);

  /**
   * Remove exclusivamente registros vinculados à empresa
   * fictícia criada durante esta execução.
   *
   * Nunca realiza exclusões globais ou sem filtro.
   * Os filhos são removidos antes dos registros principais.
   */
  afterAll(async () => {
    try {
      if (!prisma || !bancoConfirmado || !empresaId) {
        return;
      }

      validarAmbienteE2E();

      const resultado = await prisma.$queryRaw<
        Array<{ banco: string }>
      >`SELECT current_database() AS banco`;

      if (resultado[0]?.banco !== 'gestao_test') {
        throw new Error(
          'Limpeza bloqueada: banco diferente do E2E.',
        );
      }

      await prisma.$transaction(async (tx) => {
        await tx.operacaoPagamento.deleteMany({
          where: { empresaId },
        });

        await tx.eventoAuditoria.deleteMany({
          where: { empresaId },
        });

        if (usuarioId) {
          await tx.usuario.deleteMany({
            where: { id: usuarioId, empresaId },
          });
        }

        await tx.empresa.deleteMany({
          where: { id: empresaId },
        });
      });
    } finally {
      await prisma?.$disconnect();
    }
  }, 30000);

  /**
   * Comprova a persistência de uma operação financeira
   * e de seu evento de auditoria no PostgreSQL real.
   *
   * Não realiza cobrança, venda ou movimentação de estoque.
   */
  it('deve persistir pagamento CRIADO e auditoria na mesma transação', async () => {
    if (!prisma || !bancoConfirmado) {
      throw new Error('Banco E2E não foi confirmado.');
    }

    validarAmbienteE2E();

    const identificador = randomUUID().replaceAll('-', '');

    // Cria uma empresa exclusivamente para esta execução.
    const empresa = await prisma.empresa.create({
      data: {
        nome: `E2E Pagamentos ${identificador}`,
        cnpj: `E2E-PAG-${identificador}`,
      },
    });

    empresaId = empresa.id;

    // O usuário é fictício e não será utilizado para login.
    const usuario = await prisma.usuario.create({
      data: {
        empresaId,
        nome: 'Caixa E2E Pagamentos',
        email: `pagamentos-${identificador}@exemplo.com`,
        hashSenha: await argon2.hash(randomUUID()),
        perfil: 'CAIXA',
        ativo: true,
      },
    });

    usuarioId = usuario.id;

    // Registra somente a intenção de pagamento.
    const operacao = await service.criar({
      empresaId,
      usuarioId,
      chaveOperacao,
      terminalId: 'CAIXA-E2E-01',
      formaPagamento: 'PIX',
      valorCentavos: 15780,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        totalCentavos: 15780,
        versao: 1,
      },
    });

    expect(operacao.estado).toBe('CRIADO');

    // Consulta novamente o banco, sem depender
    // apenas do retorno fornecido pelo serviço.
    const persistida = await prisma.operacaoPagamento.findUnique({
      where: {
        empresaId_chaveOperacao: {
          empresaId,
          chaveOperacao,
        },
      },
    });

    expect(persistida).not.toBeNull();
    expect(persistida?.estado).toBe('CRIADO');
    expect(persistida?.valorCentavos).toBe(15780n);

    expect(persistida?.pedidoSnapshot).toEqual({
      versao: 1,
      totalCentavos: 15780,
    });

    // Verifica se a auditoria foi realmente registrada
    // para a mesma operação e empresa.
    const eventos = await prisma.eventoAuditoria.findMany({
      where: {
        empresaId,
        atorId: usuarioId,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
        entidade: 'OPERACAO_PAGAMENTO',
        entidadeId: operacao.id,
        resultado: 'SUCESSO',
      },
    });

    expect(eventos).toHaveLength(1);
  }, 30000);

  /**
   * Comprova o rollback real no PostgreSQL.
   *
   * A operação de pagamento é inserida inicialmente
   * dentro da transação, mas a auditoria simulada
   * provoca uma falha antes da confirmação.
   *
   * O resultado esperado é a ausência da operação
   * no banco após o encerramento da transação.
   */
  it('deve desfazer pagamento quando a auditoria falhar', async () => {
    if (
      !prisma ||
      !bancoConfirmado ||
      !empresaId ||
      !usuarioId
    ) {
      throw new Error(
        'Ambiente e dados fictícios E2E não preparados.',
      );
    }

    validarAmbienteE2E();

    // Reconfirma o banco efetivo antes de executar
    // a transação que será revertida intencionalmente.
    const bancoAtual = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (bancoAtual[0]?.banco !== 'gestao_test') {
      throw new Error(
        'Rollback E2E bloqueado: banco não autorizado.',
      );
    }

    // A tentativa de rollback utiliza uma chave exclusiva.
    // Isso evita interferência com o pagamento já aprovado.
    const chaveRollback = randomUUID();

    // Registra a quantidade inicial de eventos financeiros
    // para detectar qualquer auditoria indevida.
    const eventosAntes = await prisma.eventoAuditoria.count({
      where: {
        empresaId,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
      },
    });

    /*
     * Simula uma auditoria que falha intencionalmente.
     *
     * Antes de lançar o erro, consulta a operação usando
     * o próprio cliente transacional recebido do serviço.
     *
     * Isso comprova que o pagamento chegou a ser inserido
     * dentro da transação, evitando um falso positivo.
     */
    const auditoriaComFalha = {
      registrar: async (
        _entrada: unknown,
        transacao?: Prisma.TransactionClient,
      ) => {
        if (!transacao) {
          throw new Error(
            'Auditoria não recebeu o cliente transacional.',
          );
        }

        const operacaoNaTransacao =
          await transacao.operacaoPagamento.findUnique({
            where: {
              empresaId_chaveOperacao: {
                empresaId,
                chaveOperacao: chaveRollback,
              },
            },
          });

        expect(operacaoNaTransacao).not.toBeNull();
        expect(operacaoNaTransacao?.estado).toBe('CRIADO');

        // Provoca a falha depois de confirmar a inserção.
        throw new Error(
          'Falha E2E intencional na auditoria.',
        );
      },
    } as unknown as AuditoriaService;

    // O serviço de produção permanece inalterado.
    // Somente a dependência de auditoria é substituída.
    const servicoComFalha = new PagamentosService(
      prisma,
      auditoriaComFalha,
    );

    await expect(
      servicoComFalha.criar({
        empresaId,
        usuarioId,
        chaveOperacao: chaveRollback,
        terminalId: 'CAIXA-E2E-ROLLBACK',
        formaPagamento: 'PIX',
        valorCentavos: 15780,
        provedor: 'PROVEDOR_TESTE',
        pedidoSnapshot: {
          versao: 1,
          totalCentavos: 15780,
        },
      }),
    ).rejects.toThrow(
      'Falha E2E intencional na auditoria.',
    );

    /*
     * Consulta o banco fora da transação já encerrada.
     *
     * O pagamento não pode existir após o rollback,
     * mesmo tendo sido visto durante a transação.
     */
    const operacaoPersistida =
      await prisma.operacaoPagamento.findUnique({
        where: {
          empresaId_chaveOperacao: {
            empresaId,
            chaveOperacao: chaveRollback,
          },
        },
      });

    expect(operacaoPersistida).toBeNull();

    // Nenhuma auditoria adicional de criação bem-sucedida
    // deve permanecer registrada após a falha.
    const eventosDepois = await prisma.eventoAuditoria.count({
      where: {
        empresaId,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
      },
    });

    expect(eventosDepois).toBe(eventosAntes);
  }, 30000);

  /**
   * Verifica a proteção contra operações duplicadas
   * quando duas solicitações chegam simultaneamente.
   *
   * O PostgreSQL deve preservar a restrição única
   * empresaId + chaveOperacao, independentemente
   * da ordem em que as transações terminarem.
   *
   * Os resultados individuais são preservados para
   * permitir analisar eventuais erros de concorrência.
   */
  it('deve impedir duplicidade em pagamentos concorrentes', async () => {
    if (
      !prisma ||
      !bancoConfirmado ||
      !empresaId ||
      !usuarioId
    ) {
      throw new Error(
        'Ambiente e dados fictícios E2E não preparados.',
      );
    }

    validarAmbienteE2E();

    // Confirma novamente o banco efetivo antes
    // de executar operações que gravam dados.
    const bancoAtual = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (bancoAtual[0]?.banco !== 'gestao_test') {
      throw new Error('Banco E2E não autorizado.');
    }

    // Cada execução utiliza uma chave exclusiva.
    const chaveConcorrente = randomUUID();

    const entrada = {
      empresaId,
      usuarioId,
      chaveOperacao: chaveConcorrente,
      terminalId: 'CAIXA-E2E-CONCORRENCIA',
      formaPagamento: 'PIX' as const,
      valorCentavos: 15780,
      provedor: 'PROVEDOR_TESTE',
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
    };

    /*
     * Inicia duas solicitações sem aguardar
     * individualmente a conclusão da primeira.
     *
     * allSettled permite observar tanto sucessos
     * quanto falhas, sem descartar nenhum resultado.
     */
    const resultados = await Promise.allSettled([
      service.criar(entrada),
      service.criar(entrada),
    ]);

    // Conta as operações realmente persistidas,
    // independentemente dos resultados retornados.
    const operacoes = await prisma.operacaoPagamento.findMany({
      where: {
        empresaId,
        chaveOperacao: chaveConcorrente,
      },
    });

    /*
     * Esta é a garantia obrigatória do banco:
     * nunca pode existir mais de uma operação
     * para a mesma empresa e chave.
     */
    expect(operacoes).toHaveLength(1);

    expect(operacoes[0].estado).toBe('CRIADO');
    expect(operacoes[0].valorCentavos).toBe(15780n);

    // A criação efetiva deve produzir somente
    // um evento de auditoria bem-sucedido.
    const eventos = await prisma.eventoAuditoria.findMany({
      where: {
        empresaId,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
        entidadeId: operacoes[0].id,
        resultado: 'SUCESSO',
      },
    });

    expect(eventos).toHaveLength(1);

    /*
     * Exibe um resumo sem imprimir dados sensíveis.
     *
     * Caso uma solicitação falhe, o código ou tipo
     * do erro poderá orientar a próxima correção.
     */
    for (const [indice, resultado] of resultados.entries()) {
      if (resultado.status === 'fulfilled') {
        expect(resultado.value.id).toBe(operacoes[0].id);

        console.log(
          `Solicitação ${indice + 1}: SUCESSO`,
        );
      } else {
        const erro = resultado.reason;

        console.log(
          `Solicitação ${indice + 1}: FALHA`,
          erro instanceof Error ? erro.name : 'Erro desconhecido',
          erro && typeof erro === 'object' && 'code' in erro
            ? String(erro.code)
            : '',
        );
      }
    }

    // Pelo menos uma solicitação deve concluir
    // com sucesso para justificar a operação criada.
    expect(
      resultados.some(
        (resultado) => resultado.status === 'fulfilled',
      ),
    ).toBe(true);
  }, 30000);

  /**
   * Duas solicitações simultâneas com a mesma chave,
   * mas valores diferentes, não podem ser aceitas juntas.
   *
   * O banco deve manter uma única operação e o serviço
   * deve rejeitar a identidade financeira incompatível.
   */
  it('deve rejeitar valores diferentes na mesma chave concorrente', async () => {
    if (
      !prisma ||
      !bancoConfirmado ||
      !empresaId ||
      !usuarioId
    ) {
      throw new Error(
        'Ambiente e dados fictícios E2E não preparados.',
      );
    }

    validarAmbienteE2E();

    // Confirma o banco efetivamente conectado antes
    // de iniciar operações financeiras fictícias.
    const bancoAtual = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (bancoAtual[0]?.banco !== 'gestao_test') {
      throw new Error('Banco E2E não autorizado.');
    }

    const chaveDivergente = randomUUID();

    // Dados compartilhados pelas duas solicitações.
    const entradaBase = {
      empresaId,
      usuarioId,
      chaveOperacao: chaveDivergente,
      terminalId: 'CAIXA-E2E-DIVERGENCIA',
      formaPagamento: 'PIX' as const,
      provedor: 'PROVEDOR_TESTE',
    };

    /*
     * Os valores são diferentes, mas ambos os snapshots
     * são individualmente válidos.
     *
     * Dessa forma, a rejeição deverá ocorrer por conflito
     * de idempotência, não por inconsistência do snapshot.
     */
    const entradaA = {
      ...entradaBase,
      valorCentavos: 15780,
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 15780,
      },
    };

    const entradaB = {
      ...entradaBase,
      valorCentavos: 20000,
      pedidoSnapshot: {
        versao: 1,
        totalCentavos: 20000,
      },
    };

    // Inicia as duas tentativas sem aguardar a primeira.
    const resultados = await Promise.allSettled([
      service.criar(entradaA),
      service.criar(entradaB),
    ]);

    const sucessos = resultados.filter(
      (resultado) => resultado.status === 'fulfilled',
    );

    const falhas = resultados.filter(
      (resultado) => resultado.status === 'rejected',
    );

    // Exibe apenas o estado e a classificação dos erros.
    // Não imprime dados financeiros sensíveis.
    for (const [indice, resultado] of resultados.entries()) {
      if (resultado.status === 'fulfilled') {
        console.log(
          `Solicitação ${indice + 1}: SUCESSO`,
        );
      } else {
        const erro = resultado.reason;

        console.log(
          `Solicitação ${indice + 1}: FALHA`,
          erro instanceof Error ? erro.name : 'Erro desconhecido',
          erro && typeof erro === 'object' && 'code' in erro
            ? String(erro.code)
            : '',
        );
      }
    }

    /*
     * Confirma a integridade diretamente no PostgreSQL,
     * independentemente dos retornos das duas chamadas.
     */
    const operacoes = await prisma.operacaoPagamento.findMany({
      where: {
        empresaId,
        chaveOperacao: chaveDivergente,
      },
    });

    expect(operacoes).toHaveLength(1);
    expect(operacoes[0].estado).toBe('CRIADO');

    // Apenas um dos valores pode ter sido persistido.
    expect([15780n, 20000n]).toContain(
      operacoes[0].valorCentavos,
    );

    const eventos = await prisma.eventoAuditoria.findMany({
      where: {
        empresaId,
        modulo: 'PAGAMENTOS',
        acao: 'CRIAR_OPERACAO',
        entidadeId: operacoes[0].id,
        resultado: 'SUCESSO',
      },
    });

    expect(eventos).toHaveLength(1);

    /*
     * Uma solicitação deve ter criado a operação.
     * A outra deve ter sido rejeitada por conflito,
     * sem ser confundida com um reenvio idêntico.
     */
    expect(sucessos).toHaveLength(1);
    expect(falhas).toHaveLength(1);

    if (sucessos[0].status === 'fulfilled') {
      expect(sucessos[0].value.id).toBe(operacoes[0].id);
    }

    if (falhas[0].status === 'rejected') {
      expect(falhas[0].reason).toBeInstanceOf(
        ConflictException,
      );
    }
  }, 30000);

  /**
   * Comprova o isolamento financeiro entre duas empresas
   * utilizando a mesma chave de operação.
   *
   * A empresa A é criada pelo primeiro teste E2E.
   * A empresa B é exclusiva deste cenário e possui
   * limpeza independente, mesmo se o teste falhar.
   */
  it('deve isolar pagamentos entre empresas diferentes', async () => {
    if (!prisma || !bancoConfirmado || !empresaId || !usuarioId) {
      throw new Error('Ambiente E2E não preparado.');
    }

    validarAmbienteE2E();

    // Confirma o destino efetivo da conexão.
    const bancoAtual = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (bancoAtual[0]?.banco !== 'gestao_test') {
      throw new Error('Banco E2E não autorizado.');
    }

    // Recupera a operação fictícia da empresa A,
    // criada no primeiro cenário da suíte.
    const operacaoA = await service.consultar(
      empresaId,
      chaveOperacao,
    );

    expect(operacaoA).not.toBeNull();

    const identificador = randomUUID().replaceAll('-', '');

    // Cria uma segunda empresa exclusivamente para este teste.
    const empresaB = await prisma.empresa.create({
      data: {
        nome: `E2E Pagamentos B ${identificador}`,
        cnpj: `E2E-PAG-B-${identificador}`,
      },
    });

    try {
      const usuarioB = await prisma.usuario.create({
        data: {
          empresaId: empresaB.id,
          nome: 'Caixa E2E Empresa B',
          email: `pagamentos-b-${identificador}@exemplo.com`,
          hashSenha: await argon2.hash(randomUUID()),
          perfil: 'CAIXA',
          ativo: true,
        },
      });

      /*
       * A empresa B utiliza a mesma chave da empresa A,
       * mas possui usuário e valor financeiro diferentes.
       *
       * A identidade da operação inclui a empresa,
       * permitindo registros separados e legítimos.
       */
      const operacaoB = await service.criar({
        empresaId: empresaB.id,
        usuarioId: usuarioB.id,
        chaveOperacao,
        terminalId: 'CAIXA-E2E-EMPRESA-B',
        formaPagamento: 'PIX',
        valorCentavos: 20000,
        provedor: 'PROVEDOR_TESTE',
        pedidoSnapshot: {
          versao: 1,
          totalCentavos: 20000,
        },
      });

      expect(operacaoB.empresaId).toBe(empresaB.id);
      expect(operacaoB.valorCentavos).toBe(20000n);
      expect(operacaoB.id).not.toBe(operacaoA?.id);

      // A mesma chave deve recuperar registros diferentes,
      // conforme a empresa informada na consulta interna.
      const consultaA = await service.consultar(
        empresaId,
        chaveOperacao,
      );

      const consultaB = await service.consultar(
        empresaB.id,
        chaveOperacao,
      );

      expect(consultaA?.id).toBe(operacaoA?.id);
      expect(consultaB?.id).toBe(operacaoB.id);
      expect(consultaA?.empresaId).toBe(empresaId);
      expect(consultaB?.empresaId).toBe(empresaB.id);

      /*
       * Um usuário da empresa B não pode utilizar
       * a identidade da empresa A para iniciar
       * ou recuperar pagamentos pelo fluxo criar().
       */
      await expect(
        service.criar({
          empresaId,
          usuarioId: usuarioB.id,
          chaveOperacao,
          terminalId: 'CAIXA-E2E-EMPRESA-B',
          formaPagamento: 'PIX',
          valorCentavos: 20000,
          provedor: 'PROVEDOR_TESTE',
          pedidoSnapshot: {
            versao: 1,
            totalCentavos: 20000,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      // Confere diretamente no PostgreSQL a separação
      // dos registros e das auditorias empresariais.
      expect(
        await prisma.operacaoPagamento.count({
          where: { empresaId, chaveOperacao },
        }),
      ).toBe(1);

      expect(
        await prisma.operacaoPagamento.count({
          where: {
            empresaId: empresaB.id,
            chaveOperacao,
          },
        }),
      ).toBe(1);

      expect(
        await prisma.eventoAuditoria.count({
          where: {
            empresaId: empresaB.id,
            modulo: 'PAGAMENTOS',
            acao: 'CRIAR_OPERACAO',
            entidadeId: operacaoB.id,
            resultado: 'SUCESSO',
          },
        }),
      ).toBe(1);
    } finally {
      /*
       * Remove somente os registros da empresa B,
       * mesmo quando alguma verificação falhar.
       *
       * Confirma novamente o banco antes da limpeza
       * e respeita a ordem dos relacionamentos.
       */
      validarAmbienteE2E();

      const bancoLimpeza = await prisma.$queryRaw<
        Array<{ banco: string }>
      >`SELECT current_database() AS banco`;

      if (bancoLimpeza[0]?.banco !== 'gestao_test') {
        throw new Error(
          'Limpeza da empresa B bloqueada: banco incorreto.',
        );
      }

      await prisma.$transaction(async (tx) => {
        await tx.operacaoPagamento.deleteMany({
          where: { empresaId: empresaB.id },
        });

        await tx.eventoAuditoria.deleteMany({
          where: { empresaId: empresaB.id },
        });

        await tx.usuario.deleteMany({
          where: { empresaId: empresaB.id },
        });

        await tx.empresa.deleteMany({
          where: { id: empresaB.id },
        });
      });
    }
  }, 30000);


  /**
   * Homologa a consulta autorizada diretamente no PostgreSQL.
   *
   * Verifica acesso legítimo, isolamento por usuário,
   * bloqueio de conta desativada e minimização da resposta.
   *
   * Não solicita cobranças, registra vendas ou altera estoque.
   */
  it('deve validar consulta autorizada com PostgreSQL real', async () => {
    if (!prisma || !bancoConfirmado || !empresaId || !usuarioId) {
      throw new Error('Ambiente E2E não preparado.');
    }

    validarAmbienteE2E();

    const bancoAtual = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`SELECT current_database() AS banco`;

    if (bancoAtual[0]?.banco !== 'gestao_test') {
      throw new Error('Banco E2E não autorizado.');
    }

    /*
     * Consulta a operação fictícia persistida no primeiro teste.
     * O usuário responsável deve visualizar somente os campos
     * expressamente autorizados pelo contrato público.
     */
    const consultaPropria = await service.consultarAutorizado(
      empresaId,
      usuarioId,
      chaveOperacao,
    );

    expect(consultaPropria).toEqual({
      situacao: 'LOCALIZADA',
      pagamento: {
        id: expect.any(String),
        chaveOperacao,
        formaPagamento: 'PIX',
        estado: 'CRIADO',
        valorCentavos: 15780,
      },
    });

    const respostaJson = JSON.stringify(consultaPropria);

    for (const campoInterno of [
      'hashRequisicao',
      'pedidoSnapshot',
      'provedor',
      'terminalId',
      'referenciaProvedor',
      'codigoAutorizacao',
    ]) {
      expect(respostaJson).not.toContain(campoInterno);
    }

    /*
     * Um usuário da empresa original não deve conseguir
     * consultar o pagamento assumindo outra empresa.
     */
    await expect(
      service.consultarAutorizado(
        randomUUID(),
        usuarioId,
        chaveOperacao,
      ),
    ).rejects.toThrow(ForbiddenException);

    const identificador = randomUUID().replaceAll('-', '');

    /*
     * Cria um segundo usuário fictício da mesma empresa.
     * Ele permanece ativo inicialmente, mas não é o
     * responsável pelo pagamento utilizado neste teste.
     */
    const segundoUsuario = await prisma.usuario.create({
      data: {
        empresaId,
        nome: 'Segundo Caixa E2E Pagamentos',
        email: `pagamentos-consulta-${identificador}@exemplo.com`,
        hashSenha: await argon2.hash(randomUUID()),
        perfil: 'CAIXA',
        ativo: true,
      },
    });

    try {
      /*
       * Mesmo sendo ativo na mesma empresa, o segundo
       * usuário não pode visualizar operação de outro caixa.
       */
      const consultaOutroUsuario =
        await service.consultarAutorizado(
          empresaId,
          segundoUsuario.id,
          chaveOperacao,
        );

      expect(consultaOutroUsuario).toEqual({
        situacao: 'NAO_LOCALIZADA',
      });

      /*
       * Desativa o segundo usuário no banco real.
       * A consulta deve ser bloqueada antes de recuperar
       * qualquer informação financeira.
       */
      await prisma.usuario.update({
        where: { id: segundoUsuario.id },
        data: { ativo: false },
      });

      await expect(
        service.consultarAutorizado(
          empresaId,
          segundoUsuario.id,
          chaveOperacao,
        ),
      ).rejects.toThrow(ForbiddenException);
    } finally {
      /*
       * Remove somente o segundo usuário criado aqui.
       * A empresa e a operação originais permanecem
       * sob responsabilidade do afterAll existente.
       */
      validarAmbienteE2E();

      const bancoLimpeza = await prisma.$queryRaw<
        Array<{ banco: string }>
      >`SELECT current_database() AS banco`;

      if (bancoLimpeza[0]?.banco !== 'gestao_test') {
        throw new Error(
          'Limpeza bloqueada: banco diferente do E2E.',
        );
      }

      await prisma.usuario.deleteMany({
        where: {
          id: segundoUsuario.id,
          empresaId,
        },
      });
    }
  }, 30000);

});
