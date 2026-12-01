import 'reflect-metadata';

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';

import { DestinoProducao, Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import type {
  AuditoriaService,
} from '../auditoria/auditoria.service.js';

import type {
  PrismaService,
} from '../prisma/prisma.service.js';

import {
  PedidosService,
} from './pedidos.service.js';

import {
  prepararOperacaoPedido,
} from './operacao-pedido.js';

const empresaId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const atorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const comandaId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const produtoId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const pedidoId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const chaveOperacao = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const unidadeId = 'unidade-un';

/**
 * Representa dois itens do mesmo produto com
 * observacoes de preparo distintas.
 */
function entrada() {
  return {
    chaveOperacao,
    itens: [
      {
        produtoId,
        quantidade: 1,
        observacao: 'Sem cebola',
      },
      {
        produtoId,
        quantidade: 2,
        observacao: 'Ao ponto',
      },
    ],
  };
}

/**
 * Simula um pedido persistido.
 *
 * Os valores historicos sao intencionalmente
 * independentes dos precos atuais do catalogo.
 */
function pedidoPersistido() {
  return {
    id: pedidoId,
    empresaId,
    comandaId,
    lancadoPorId: atorId,
    status: 'REGISTRADO',
    criadoEm: new Date('2026-11-28T12:00:00Z'),
    itens: [
      {
        id: 'item-1',
        produtoId,
        quantidade: new Prisma.Decimal('1'),
        precoUnitario: new Prisma.Decimal('12.50'),
        custoUnitario: new Prisma.Decimal('5.25'),
        subtotal: new Prisma.Decimal('12.50'),
        observacao: 'Sem cebola',
        status: 'PENDENTE',
      },
      {
        id: 'item-2',
        produtoId,
        quantidade: new Prisma.Decimal('2'),
        precoUnitario: new Prisma.Decimal('12.50'),
        custoUnitario: new Prisma.Decimal('5.25'),
        subtotal: new Prisma.Decimal('25.00'),
        observacao: 'Ao ponto',
        status: 'PENDENTE',
      },
    ],
  };
}

/**
 * Monta o serviço com um cliente Prisma simulado.
 *
 * A transacao utiliza exatamente o mesmo objeto tx
 * nas consultas, gravacoes e chamada de auditoria.
 *
 * Este mock nao executa rollback real: essa garantia
 * sera verificada posteriormente no PostgreSQL isolado.
 */
function prepararAmbiente() {
  const tx = {
      recebimentoManualComanda: { findFirst: vi.fn().mockResolvedValue(null) },
    usuario: {
      findFirst: vi.fn().mockResolvedValue({
        id: atorId,
      }),
    },

    pedido: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: pedidoId,
      }),
    },

    $queryRaw: vi.fn().mockResolvedValue([
      {
        id: comandaId,
        status: 'ABERTA',
      },
    ]),

    produto: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: produtoId,
          nome: 'Espetinho de carne',
          unidadeId,
          destinoProducao: DestinoProducao.CHURRASQUEIRA,
          preco: new Prisma.Decimal('12.50'),
          custo: new Prisma.Decimal('5.250000'),
        },
      ]),
    },

    unidade: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: unidadeId,
          codigo: 'UN',
        },
      ]),
    },

    itemPedido: {
      createMany: vi.fn().mockResolvedValue({
        count: 2,
      }),
    },
  };

  const prisma = {
    $transaction: vi.fn(
      async (
        executar: (
          cliente: typeof tx,
        ) => Promise<unknown>,
      ) => executar(tx),
    ),

    // Usado apenas quando um P2002 exige consultar
    // a operacao depois do rollback da transacao.
    pedido: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };

  const auditoria = {
    registrar: vi.fn().mockResolvedValue({
      id: 'auditoria-1',
    }),
  };

  const service = new PedidosService(
    prisma as unknown as PrismaService,
    auditoria as unknown as AuditoriaService,
  );

  return {
    tx,
    prisma,
    auditoria,
    service,
  };
}

/**
 * Prepara a consulta inicial sem pedido existente
 * e a consulta posterior ao cadastro.
 */
function configurarCadastro(
  ambiente: ReturnType<typeof prepararAmbiente>,
) {
  ambiente.tx.pedido.findFirst
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(pedidoPersistido());
}

/**
 * Simula uma operacao que ja foi registrada
 * na mesma empresa, comanda e pelo mesmo ator.
 */
function configurarReenvio(
  ambiente: ReturnType<typeof prepararAmbiente>,
  hash?: string,
) {
  const operacao = prepararOperacaoPedido(
    empresaId,
    comandaId,
    atorId,
    entrada(),
  );

  ambiente.tx.pedido.findFirst
    .mockResolvedValueOnce({
      id: pedidoId,
      comandaId,
      lancadoPorId: atorId,
      hashRequisicao: hash ?? operacao.hash,
    })
    .mockResolvedValueOnce(pedidoPersistido());
}

/**
 * Simula a restricao unica do PostgreSQL.
 */
function erroChaveDuplicada() {
  return new Prisma.PrismaClientKnownRequestError(
    'Chave de operacao duplicada.',
    {
      code: 'P2002',
      clientVersion: '6.19.3',
    },
  );
}

describe('PedidosService', () => {

  /**
   * Protege novos pedidos contra valores zerados
   * sem modificar o catalogo ou pedidos historicos.
   */
  describe('protecao contra consumo gratuito', () => {
    /*
     * A rejeicao pode ocorrer em uma validacao
     * anterior do calculo ou na protecao comercial.
     *
     * Em ambos os casos, nenhuma gravacao deve
     * ser iniciada.
     */
    async function esperarRejeicaoComercial(
      operacao: Promise<unknown>,
    ) {
      const erro: unknown = await operacao.then(
        () => {
          throw new Error(
            'O pedido deveria ter sido rejeitado.',
          );
        },
        (falha: unknown) => falha,
      );

      expect(erro).toBeInstanceOf(
        HttpException,
      );

      if (!(erro instanceof HttpException)) {
        throw new Error(
          'Excecao comercial esperada.',
        );
      }

      expect([400, 409]).toContain(
        erro.getStatus(),
      );
    }

    function esperarSemGravacoes(
      ambiente: ReturnType<typeof prepararAmbiente>,
    ) {
      expect(ambiente.tx.pedido.create)
        .not.toHaveBeenCalled();

      expect(ambiente.tx.itemPedido.createMany)
        .not.toHaveBeenCalled();

      expect(ambiente.auditoria.registrar)
        .not.toHaveBeenCalled();
    }

    function produto(
      id: string,
      preco: string,
      nome = 'Produto de teste',
    ) {
      return {
        id,
        nome,
        unidadeId,
        destinoProducao:
          DestinoProducao.ENTREGA_DIRETA,
        preco: new Prisma.Decimal(preco),
        custo: new Prisma.Decimal('0.00'),
      };
    }

    it('rejeita novo pedido com produto de preco zero', async () => {
      const ambiente = prepararAmbiente();

      ambiente.tx.produto.findMany
        .mockResolvedValue([
          produto(
            produtoId,
            '0.00',
            'Produto sem preco definido',
          ),
        ]);

      await esperarRejeicaoComercial(
        ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          entrada(),
        ),
      );

      esperarSemGravacoes(ambiente);
    });

    it('rejeita integralmente pedido misto com item gratuito', async () => {
      const ambiente = prepararAmbiente();

      const produtoGratuitoId =
        '11111111-1111-4111-8111-111111111111';

      ambiente.tx.produto.findMany
        .mockResolvedValue([
          produto(
            produtoId,
            '12.50',
            'Espetinho',
          ),
          produto(
            produtoGratuitoId,
            '0.00',
            'Produto gratuito',
          ),
        ]);

      await esperarRejeicaoComercial(
        ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          {
            chaveOperacao,
            itens: [
              {
                produtoId,
                quantidade: 1,
              },
              {
                produtoId: produtoGratuitoId,
                quantidade: 1,
              },
            ],
          },
        ),
      );

      esperarSemGravacoes(ambiente);
    });

    it('rejeita subtotal fracionario arredondado para zero', async () => {
      const ambiente = prepararAmbiente();

      ambiente.tx.unidade.findMany
        .mockResolvedValue([
          {
            id: unidadeId,
            codigo: 'KG',
          },
        ]);

      ambiente.tx.produto.findMany
        .mockResolvedValue([
          produto(produtoId, '0.01'),
        ]);

      /*
       * Um grama de um produto de R$ 0,01/kg
       * resulta em subtotal inferior a um centavo.
       *
       * O subtotal monetario arredondado e zero.
       */
      await esperarRejeicaoComercial(
        ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          {
            chaveOperacao,
            itens: [
              {
                produtoId,
                quantidade: 0.001,
              },
            ],
          },
        ),
      );

      esperarSemGravacoes(ambiente);
    });

    it('preserva lancamento com subtotal positivo de um centavo', async () => {
      const ambiente = prepararAmbiente();

      const persistido = pedidoPersistido();

      ambiente.tx.pedido.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          ...persistido,
          itens: [
            {
              ...persistido.itens[0],
              quantidade:
                new Prisma.Decimal('1'),
              precoUnitario:
                new Prisma.Decimal('0.01'),
              custoUnitario:
                new Prisma.Decimal('0.00'),
              subtotal:
                new Prisma.Decimal('0.01'),
            },
          ],
        });

      ambiente.tx.unidade.findMany
        .mockResolvedValue([
          {
            id: unidadeId,
            codigo: 'KG',
          },
        ]);

      ambiente.tx.produto.findMany
        .mockResolvedValue([
          produto(produtoId, '0.01'),
        ]);

      const resultado =
        await ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          {
            chaveOperacao,
            itens: [
              {
                produtoId,
                quantidade: 1,
              },
            ],
          },
        );

      expect(
        resultado.total.toFixed(2),
      ).toBe('0.01');

      expect(
        ambiente.tx.pedido.create,
      ).toHaveBeenCalledTimes(1);

      const gravacao =
        ambiente.tx.itemPedido.createMany.mock.calls[0][0];

      expect(gravacao.data).toHaveLength(1);

      expect(
        gravacao.data[0].subtotal.toFixed(2),
      ).toBe('0.01');

      expect(
        ambiente.auditoria.registrar,
      ).toHaveBeenCalledTimes(1);
    });

    it('preserva recuperacao de pedido historico gratuito', async () => {
      const ambiente = prepararAmbiente();

      const operacao = prepararOperacaoPedido(
        empresaId,
        comandaId,
        atorId,
        entrada(),
      );

      const persistido = pedidoPersistido();

      ambiente.tx.pedido.findFirst
        .mockResolvedValueOnce({
          id: pedidoId,
          comandaId,
          lancadoPorId: atorId,
          hashRequisicao: operacao.hash,
        })
        .mockResolvedValueOnce({
          ...persistido,
          itens: persistido.itens.map(
            item => ({
              ...item,
              precoUnitario:
                new Prisma.Decimal('0.00'),
              subtotal:
                new Prisma.Decimal('0.00'),
            }),
          ),
        });

      /*
       * A regra nova nao altera o historico.
       * Recuperar um pedido nao significa autorizar
       * um novo consumo gratuito.
       */
      const resultado =
        await ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          entrada(),
        );

      expect(resultado.id).toBe(pedidoId);

      expect(
        resultado.total.toFixed(2),
      ).toBe('0.00');

      expect(
        ambiente.tx.produto.findMany,
      ).not.toHaveBeenCalled();

      expect(
        ambiente.tx.$queryRaw,
      ).not.toHaveBeenCalled();

      esperarSemGravacoes(ambiente);
    });
  });

  it('registra pedido, itens e auditoria na mesma transacao', async () => {
    const ambiente = prepararAmbiente();
    configurarCadastro(ambiente);

    const resultado = await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      entrada(),
    );

    expect(ambiente.prisma.$transaction)
      .toHaveBeenCalledTimes(1);

    expect(ambiente.tx.usuario.findFirst)
      .toHaveBeenCalledWith({
        where: {
          id: atorId,
          empresaId,
          ativo: true,
        },
        select: {
          id: true,
        },
      });

    expect(ambiente.tx.produto.findMany)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            ativo: true,
            id: {
              in: [produtoId],
            },
          },
        }),
      );

    expect(ambiente.tx.pedido.create)
      .toHaveBeenCalledWith({
        data: {
          empresaId,
          comandaId,
          lancadoPorId: atorId,
          chaveOperacao,
          hashRequisicao: expect.stringMatching(
            /^[a-f0-9]{64}$/,
          ),
        },
        select: {
          id: true,
        },
      });

    const gravacao =
      ambiente.tx.itemPedido.createMany.mock.calls[0][0];

    expect(gravacao.data).toHaveLength(2);

    expect(gravacao.data[0].observacao)
      .toBe('Sem cebola');

    expect(gravacao.data[1].observacao)
      .toBe('Ao ponto');

    expect(gravacao.data[0].subtotal.toString())
      .toBe('12.5');

    expect(gravacao.data[1].subtotal.toString())
      .toBe('25');

    // Itens repetidos preservam o mesmo destino historico.
    expect(gravacao.data[0].destinoProducao)
      .toBe(DestinoProducao.CHURRASQUEIRA);

    expect(gravacao.data[1].destinoProducao)
      .toBe(DestinoProducao.CHURRASQUEIRA);

    expect(ambiente.auditoria.registrar)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          empresaId,
          atorId,
          modulo: 'PEDIDOS',
          acao: 'CRIAR',
          entidade: 'PEDIDO',
          entidadeId: pedidoId,
          dadosPosteriores: expect.objectContaining({
            comandaId,
            quantidadeItens: 2,
            total: '37.5',
          }),
        }),
        ambiente.tx,
      );

    expect(resultado.id).toBe(pedidoId);
    expect(resultado.total.toString()).toBe('37.5');
  });


  it('preserva destinos diferentes em pedido misto', async () => {
    const ambiente = prepararAmbiente();

    const bebidaId = '11111111-1111-4111-8111-111111111111';

    // O catalogo e consultado exclusivamente no backend.
    // O espetinho exige preparo; a cerveja nao exige.
    ambiente.tx.produto.findMany.mockResolvedValue([
      {
        id: produtoId,
        nome: 'Espetinho de carne',
        unidadeId,
        preco: new Prisma.Decimal('12.50'),
        custo: new Prisma.Decimal('5.25'),
        destinoProducao: DestinoProducao.CHURRASQUEIRA,
      },
      {
        id: bebidaId,
        nome: 'Heineken',
        unidadeId,
        preco: new Prisma.Decimal('4.99'),
        custo: new Prisma.Decimal('2.00'),
        destinoProducao: DestinoProducao.ENTREGA_DIRETA,
      },
    ]);

    // Simula o pedido persistido com os mesmos itens e
    // valores esperados. O mock nao grava no PostgreSQL.
    const persistido = pedidoPersistido();

    ambiente.tx.pedido.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...persistido,
        itens: [
          {
            ...persistido.itens[0],
            produtoId: bebidaId,
            quantidade: new Prisma.Decimal('1'),
            precoUnitario: new Prisma.Decimal('4.99'),
            custoUnitario: new Prisma.Decimal('2.00'),
            subtotal: new Prisma.Decimal('4.99'),
            observacao: null,
            destinoProducao: DestinoProducao.ENTREGA_DIRETA,
          },
          {
            ...persistido.itens[1],
            produtoId,
            quantidade: new Prisma.Decimal('2'),
            subtotal: new Prisma.Decimal('25.00'),
            destinoProducao: DestinoProducao.CHURRASQUEIRA,
          },
        ],
      });

    // O atendente envia a bebida primeiro. A API deve
    // manter a classificacao correta dos dois produtos,
    // independentemente da ordem retornada pelo catalogo.
    const resultado = await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      {
        chaveOperacao,
        itens: [
          {
            produtoId: bebidaId,
            quantidade: 1,
          },
          {
            produtoId,
            quantidade: 2,
            observacao: 'Ao ponto',
          },
        ],
      },
    );

    expect(ambiente.tx.produto.findMany)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            ativo: true,
            id: {
              in: [bebidaId, produtoId],
            },
          },
          select: expect.objectContaining({
            destinoProducao: true,
          }),
        }),
      );

    const gravacao =
      ambiente.tx.itemPedido.createMany.mock.calls[0][0];

    expect(gravacao.data).toHaveLength(2);

    // Bebida: entra na comanda, mas nao exige preparo.
    expect(gravacao.data[0].produtoId).toBe(bebidaId);
    expect(gravacao.data[0].destinoProducao)
      .toBe(DestinoProducao.ENTREGA_DIRETA);
    expect(gravacao.data[0].subtotal.toString())
      .toBe('4.99');

    // Espetinho: entra na comanda e exige churrasqueira.
    expect(gravacao.data[1].produtoId).toBe(produtoId);
    expect(gravacao.data[1].destinoProducao)
      .toBe(DestinoProducao.CHURRASQUEIRA);
    expect(gravacao.data[1].subtotal.toString())
      .toBe('25');

    expect(gravacao.data[1].observacao)
      .toBe('Ao ponto');

    // O consumo financeiro inclui todos os itens,
    // independentemente do destino de producao.
    expect(resultado.total.toString()).toBe('29.99');

    expect(ambiente.tx.itemPedido.createMany)
      .toHaveBeenCalledTimes(1);

    expect(ambiente.auditoria.registrar)
      .toHaveBeenCalledTimes(1);
  });

  it('nao seleciona custo na resposta operacional', async () => {
    const ambiente = prepararAmbiente();

    configurarCadastro(ambiente);

    await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      entrada(),
    );

    // A consulta de retorno nao pode solicitar o custo.
    // A regra vale tanto na criacao como nos reenvios,
    // pois ambos utilizam a mesma selecao de pedido.
    expect(ambiente.tx.pedido.findFirst)
      .toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            empresaId,
            id: pedidoId,
          },
          select: expect.objectContaining({
            itens: expect.objectContaining({
              select: expect.not.objectContaining({
                custoUnitario: true,
              }),
            }),
          }),
        }),
      );

    // A gravacao do custo historico continua obrigatoria.
    // Apenas a resposta ao operador deixa de inclui-lo.
    const gravacao =
      ambiente.tx.itemPedido.createMany.mock.calls[0][0];

    expect(gravacao.data[0].custoUnitario.toString())
      .toBe('5.25');

    expect(gravacao.data[1].custoUnitario.toString())
      .toBe('5.25');
  });

  it('utiliza bloqueio FOR UPDATE na comanda da empresa', async () => {
    const ambiente = prepararAmbiente();
    configurarCadastro(ambiente);

    await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      entrada(),
    );

    expect(ambiente.tx.$queryRaw)
      .toHaveBeenCalledTimes(1);

    const chamada =
      ambiente.tx.$queryRaw.mock.calls[0];

    const fragmentos =
      chamada[0] as unknown as TemplateStringsArray;

    const sql = fragmentos.join('?');

    expect(sql).toContain('FROM "Comanda"');
    expect(sql).toContain('"empresaId"');
    expect(sql).toContain('"id"');
    expect(sql).toContain('FOR UPDATE');

    expect(chamada.slice(1)).toEqual([
      empresaId,
      comandaId,
    ]);
  });

  it('recupera reenvio sem consultar produtos ou gravar novamente', async () => {
    const ambiente = prepararAmbiente();
    configurarReenvio(ambiente);

    const resultado = await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      entrada(),
    );

    expect(resultado.id).toBe(pedidoId);
    expect(resultado.total.toString()).toBe('37.5');

    expect(ambiente.tx.$queryRaw)
      .not.toHaveBeenCalled();

    expect(ambiente.tx.produto.findMany)
      .not.toHaveBeenCalled();

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();

    expect(ambiente.tx.itemPedido.createMany)
      .not.toHaveBeenCalled();

    expect(ambiente.auditoria.registrar)
      .not.toHaveBeenCalled();
  });

  it('rejeita mesma chave vinculada a outro conteudo', async () => {
    const ambiente = prepararAmbiente();

    configurarReenvio(
      ambiente,
      '0'.repeat(64),
    );

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();
  });

  it('rejeita reenvio atribuido a outro atendente', async () => {
    const ambiente = prepararAmbiente();

    const operacao = prepararOperacaoPedido(
      empresaId,
      comandaId,
      atorId,
      entrada(),
    );

    ambiente.tx.pedido.findFirst.mockResolvedValueOnce({
      id: pedidoId,
      comandaId,
      lancadoPorId: produtoId,
      hashRequisicao: operacao.hash,
    });

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('bloqueia usuario inativo antes de acessar a comanda', async () => {
    const ambiente = prepararAmbiente();

    ambiente.tx.usuario.findFirst
      .mockResolvedValueOnce(null);

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(ambiente.tx.$queryRaw)
      .not.toHaveBeenCalled();
  });

  it('rejeita pedido sem chave de operacao', async () => {
    const ambiente = prepararAmbiente();

    const dados = {
      ...entrada(),
      chaveOperacao: undefined as unknown as string,
    };

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        dados,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(ambiente.prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('rejeita preco informado pelo cliente', async () => {
    const ambiente = prepararAmbiente();

    const dados = {
      ...entrada(),
      itens: [
        {
          produtoId,
          quantidade: 1,
          precoUnitario: 0.01,
        },
      ],
    };

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        dados,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(ambiente.prisma.$transaction)
      .not.toHaveBeenCalled();
  });

  it('rejeita comanda inexistente ou de outra empresa', async () => {
    const ambiente = prepararAmbiente();

    ambiente.tx.$queryRaw.mockResolvedValueOnce([]);

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();
  });

  it.each(['ENCERRADA', 'CANCELADA'] as const)(
    'rejeita lancamento em comanda %s',
    async (status) => {
      const ambiente = prepararAmbiente();

      ambiente.tx.$queryRaw.mockResolvedValueOnce([
        {
          id: comandaId,
          status,
        },
      ]);

      await expect(
        ambiente.service.lancar(
          empresaId,
          atorId,
          comandaId,
          entrada(),
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(ambiente.tx.pedido.create)
        .not.toHaveBeenCalled();
    },
  );

  it('rejeita produto inativo, ausente ou de outra empresa', async () => {
    const ambiente = prepararAmbiente();

    ambiente.tx.produto.findMany
      .mockResolvedValueOnce([]);

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();
  });

  it('rejeita quantidade fracionaria para produto em UN', async () => {
    const ambiente = prepararAmbiente();

    const dados = {
      ...entrada(),
      itens: [
        {
          produtoId,
          quantidade: 1.5,
        },
      ],
    };

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        dados,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();
  });

  it('rejeita unidade de produto nao encontrada na empresa', async () => {
    const ambiente = prepararAmbiente();

    ambiente.tx.unidade.findMany
      .mockResolvedValueOnce([]);

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(ambiente.tx.pedido.create)
      .not.toHaveBeenCalled();
  });

  it('propaga falha da auditoria transacional', async () => {
    const ambiente = prepararAmbiente();

    configurarCadastro(ambiente);

    ambiente.auditoria.registrar.mockRejectedValueOnce(
      new Error('Falha simulada na auditoria'),
    );

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toThrow('Falha simulada na auditoria');

    expect(ambiente.auditoria.registrar)
      .toHaveBeenCalledWith(
        expect.any(Object),
        ambiente.tx,
      );
  });

  it('recupera pedido apos conflito P2002 com mesma chave e hash', async () => {
    const ambiente = prepararAmbiente();

    ambiente.prisma.$transaction
      .mockRejectedValueOnce(erroChaveDuplicada());

    const operacao = prepararOperacaoPedido(
      empresaId,
      comandaId,
      atorId,
      entrada(),
    );

    ambiente.prisma.pedido.findFirst
      .mockResolvedValueOnce({
        id: pedidoId,
        comandaId,
        lancadoPorId: atorId,
        hashRequisicao: operacao.hash,
      })
      .mockResolvedValueOnce(pedidoPersistido());

    const resultado = await ambiente.service.lancar(
      empresaId,
      atorId,
      comandaId,
      entrada(),
    );

    expect(resultado.id).toBe(pedidoId);
    expect(resultado.total.toString()).toBe('37.5');

    expect(ambiente.prisma.pedido.findFirst)
      .toHaveBeenCalledTimes(2);
  });

  it('rejeita P2002 quando o conteudo da chave diverge', async () => {
    const ambiente = prepararAmbiente();

    ambiente.prisma.$transaction
      .mockRejectedValueOnce(erroChaveDuplicada());

    ambiente.prisma.pedido.findFirst
      .mockResolvedValueOnce({
        id: pedidoId,
        comandaId,
        lancadoPorId: atorId,
        hashRequisicao: '0'.repeat(64),
      });

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejeita P2002 quando nao encontra pedido correspondente', async () => {
    const ambiente = prepararAmbiente();

    ambiente.prisma.$transaction
      .mockRejectedValueOnce(erroChaveDuplicada());

    await expect(
      ambiente.service.lancar(
        empresaId,
        atorId,
        comandaId,
        entrada(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
