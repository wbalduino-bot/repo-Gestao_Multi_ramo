import { SessaoService } from '../src/auth/sessao.service.js';
import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';

import {
  DestinoProducao,
  PerfilAcesso,
  Prisma,
  TipoModuloEmpresa,
} from '@prisma/client';

import request from 'supertest';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { AppModule } from '../src/app.module.js';
import { AuditoriaService } from '../src/auditoria/auditoria.service.js';
import { configurarAplicacao } from '../src/configurar-aplicacao.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Homologacao integrada de pedidos mistos.
 *
 * EXIGE banco PostgreSQL descartavel e exclusivo.
 *
 * Nao permite utilizar:
 * - PostgreSQL de desenvolvimento;
 * - gestao_test compartilhado;
 * - banco de producao;
 * - empresas reais.
 *
 * A remocao do ambiente descartavel sera realizada
 * por um procedimento separado e supervisionado.
 */
describe('Mesas - pedidos mistos e producao (HTTP E2E)', () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService;
  let jwt: JwtService;

  const sufixo = randomUUID().replaceAll('-', '');

  /**
   * Valida a configuracao ANTES de iniciar o NestJS.
   *
   * A flag isoladamente nao concede permissao:
   * o nome, a porta, o host e os parametros da
   * conexao tambem precisam estar corretos.
   */
  function exigirBancoDescartavel(): string {
    const conexao = process.env.DATABASE_URL;

    if (
      process.env.GC_TESTE_DESCARTAVEL !== '1' ||
      process.env.NODE_ENV !== 'test' ||
      !conexao ||
      !process.env.JWT_SECRET
    ) {
      throw new Error(
        'E2E bloqueado: ambiente descartavel nao confirmado.',
      );
    }

    let url: URL;

    try {
      url = new URL(conexao);
    } catch {
      throw new Error(
        'E2E bloqueado: DATABASE_URL invalida.',
      );
    }

    const nomeBanco = decodeURIComponent(
      url.pathname.slice(1),
    );

    const porta = Number(url.port);

    // Rejeita parametros capazes de redirecionar a conexao.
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
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      !Number.isInteger(porta) ||
      porta < 55000 ||
      porta > 55999 ||
      !/^gc_mesas_http_[a-z0-9_]+$/.test(nomeBanco) ||
      redirecionamento
    ) {
      throw new Error(
        'E2E bloqueado: destino PostgreSQL nao autorizado.',
      );
    }

    return nomeBanco;
  }

  /**
   * Emite JWT empresarial assinado.
   *
   * As autorizacoes reais continuam sendo verificadas
   * pelos guards da aplicacao durante as requisicoes.
   */
  async function emitirToken(
    usuarioId: string,
    empresaId: string,
    perfil: PerfilAcesso,
  ): Promise<string> {
    const conta = await prisma!.usuario.findUniqueOrThrow({ where: { id: usuarioId }, include: { empresa: true } });
    const credencial = await app!.get(SessaoService).criar({ tipo: 'EMPRESA', sub: usuarioId, empresaId, perfil, versao: conta.versaoSessao, versaoEmpresa: conta.empresa.versaoSessao });
    return jwt.sign(
      {
        sub: usuarioId,
        sid: credencial.sid, sessaoExp: credencial.sessaoExp,
        empresaId,
        perfil,
      },
      {
        expiresIn: '10m',
      },
    );
  }

  beforeAll(async () => {
    const nomePermitido = exigirBancoDescartavel();

    const fixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = fixture.createNestApplication();

    configurarAplicacao(app);

    await app.init();

    prisma = app.get(PrismaService);

    // Confere tambem a identidade do banco conectado.
    // Nenhum registro e criado antes desta verificacao.
    const resultado = await prisma.$queryRaw<
      Array<{ banco: string }>
    >`
      SELECT current_database() AS banco
    `;

    if (resultado[0]?.banco !== nomePermitido) {
      throw new Error(
        'E2E bloqueado: banco conectado diferente do autorizado.',
      );
    }

    // Exige banco sem empresas preexistentes.
    // Impede reutilizar acidentalmente um banco com dados.
    const empresasExistentes = await prisma.empresa.count();

    if (empresasExistentes !== 0) {
      throw new Error(
        'E2E bloqueado: banco descartavel nao esta vazio.',
      );
    }

    jwt = new JwtService({
      secret: process.env.JWT_SECRET,
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('contabiliza bebida e alimento, mas prepara somente o alimento', async () => {
    /**
     * Empresas, usuarios e produtos sao ficticios
     * e existem exclusivamente neste banco descartavel.
     */
    const empresaA = await prisma.empresa.create({
      data: {
        nome: 'E2E DESCARTAVEL - Restaurante A',
        cnpj: `GC-MESA-${sufixo}-A`,
      },
    });

    const empresaB = await prisma.empresa.create({
      data: {
        nome: 'E2E DESCARTAVEL - Restaurante B',
        cnpj: `GC-MESA-${sufixo}-B`,
      },
    });

    const usuarioA = await prisma.usuario.create({
      data: {
        empresaId: empresaA.id,
        nome: 'Atendente ficticio A',
        email: `atendente-a-${sufixo}@example.invalid`,
        hashSenha: 'TESTE_SEM_LOGIN',
        perfil: PerfilAcesso.GARCOM,
      },
    });

    const usuarioB = await prisma.usuario.create({
      data: {
        empresaId: empresaB.id,
        nome: 'Atendente ficticio B',
        email: `atendente-b-${sufixo}@example.invalid`,
        hashSenha: 'TESTE_SEM_LOGIN',
        perfil: PerfilAcesso.GARCOM,
      },
    });

    for (const empresaId of [empresaA.id, empresaB.id]) {
      await prisma.empresaModulo.create({
        data: {
          empresaId,
          modulo: TipoModuloEmpresa.MESAS_COMANDAS,
          habilitado: true,
        },
      });
    }

    const tokenA = await emitirToken(
      usuarioA.id,
      empresaA.id,
      PerfilAcesso.GARCOM,
    );

    const tokenB = await emitirToken(
      usuarioB.id,
      empresaB.id,
      PerfilAcesso.GARCOM,
    );

    const unidade = await prisma.unidade.create({
      data: {
        empresaId: empresaA.id,
        codigo: 'UN',
        nome: 'Unidade',
      },
    });

    const mesa = await prisma.mesa.create({
      data: {
        empresaId: empresaA.id,
        numero: 1,
        nome: 'Mesa de homologacao',
      },
    });

    const comanda = await prisma.comanda.create({
      data: {
        empresaId: empresaA.id,
        mesaId: mesa.id,
        abertaPorId: usuarioA.id,
      },
    });

    const espetinho = await prisma.produto.create({
      data: {
        empresaId: empresaA.id,
        nome: 'Espetinho de carne E2E',
        sku: `ESP-${sufixo}`,
        unidadeId: unidade.id,
        preco: new Prisma.Decimal('15.00'),
        custo: new Prisma.Decimal('6.00'),
        destinoProducao: DestinoProducao.CHURRASQUEIRA,
      },
    });

    const heineken = await prisma.produto.create({
      data: {
        empresaId: empresaA.id,
        nome: 'Heineken E2E',
        sku: `BEB-${sufixo}`,
        unidadeId: unidade.id,
        preco: new Prisma.Decimal('4.99'),
        custo: new Prisma.Decimal('2.00'),
        destinoProducao: DestinoProducao.ENTREGA_DIRETA,
      },
    });

    const entrada = {
      chaveOperacao: randomUUID(),
      itens: [
        {
          produtoId: heineken.id,
          quantidade: 1,
        },
        {
          produtoId: espetinho.id,
          quantidade: 2,
          observacao: 'Ao ponto',
        },
      ],
    };

    // O lancamento passa pela API real, com JWT e guards.
    const respostaPedido = await request(
      app!.getHttpServer(),
    )
      .post(`/comandas/${comanda.id}/pedidos`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send(entrada)
      .expect(201);

    const pedidoId = respostaPedido.body.id as string;

    expect(pedidoId).toEqual(expect.any(String));
    expect(String(respostaPedido.body.total)).toBe('34.99');

    // Confere os dados realmente persistidos no banco.
    const itens = await prisma.itemPedido.findMany({
      where: {
        empresaId: empresaA.id,
        pedidoId,
      },
      select: {
        id: true,
        produtoId: true,
        status: true,
        destinoProducao: true,
      },
    });

    expect(itens).toHaveLength(2);

    const itemBebida = itens.find(
      (item) => item.produtoId === heineken.id,
    );

    const itemEspetinho = itens.find(
      (item) => item.produtoId === espetinho.id,
    );

    if (!itemBebida || !itemEspetinho) {
      throw new Error(
        'Itens do pedido misto nao foram persistidos.',
      );
    }

    expect(itemBebida.destinoProducao)
      .toBe(DestinoProducao.ENTREGA_DIRETA);

    expect(itemEspetinho.destinoProducao)
      .toBe(DestinoProducao.CHURRASQUEIRA);

    // A fila deve conter somente os espetinhos.
    const fila = await request(app!.getHttpServer())
      .get('/producao/fila?pagina=1')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(fila.body.itens).toHaveLength(1);
    expect(fila.body.itens[0].itemId).toBe(itemEspetinho.id);

    // Bebidas continuam no valor da comanda.
    const resumo = await request(app!.getHttpServer())
      .get(`/comandas/${comanda.id}/resumo`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(resumo.body.total).toBe('34.99');
    expect(resumo.body.pedidos[0].itens).toHaveLength(2);

    // O custo interno nao pode aparecer na resposta.
    expect(respostaPedido.body.itens[0])
      .not.toHaveProperty('custoUnitario');

    // Reenviar a mesma operacao nao duplica o pedido.
    const reenvio = await request(app!.getHttpServer())
      .post(`/comandas/${comanda.id}/pedidos`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send(entrada)
      .expect(201);

    expect(reenvio.body.id).toBe(pedidoId);

    expect(
      await prisma.pedido.count({
        where: {
          empresaId: empresaA.id,
          comandaId: comanda.id,
        },
      }),
    ).toBe(1);

    // Outra empresa nao pode consultar esta comanda.
    await request(app!.getHttpServer())
      .get(`/comandas/${comanda.id}/resumo`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);

    const filaOutraEmpresa = await request(
      app!.getHttpServer(),
    )
      .get('/producao/fila?pagina=1')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);

    expect(filaOutraEmpresa.body.itens).toHaveLength(0);

    // Nem o atendente da propria empresa pode
    // enviar a bebida para a preparacao.
    await request(app!.getHttpServer())
      .patch(`/producao/itens/${itemBebida.id}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        statusEsperado: 'PENDENTE',
        novoStatus: 'EM_PREPARO',
      })
      .expect(409);

    // Uma empresa diferente tambem nao pode
    // alterar o item da comanda da empresa A.
    await request(app!.getHttpServer())
      .patch(`/producao/itens/${itemEspetinho.id}/status`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        statusEsperado: 'PENDENTE',
        novoStatus: 'EM_PREPARO',
      })
      .expect(404);

    // Alterar o cadastro nao reclassifica pedidos antigos.
    await prisma.produto.update({
      where: { id: espetinho.id },
      data: {
        destinoProducao: DestinoProducao.ENTREGA_DIRETA,
      },
    });

    const filaHistorica = await request(
      app!.getHttpServer(),
    )
      .get('/producao/fila?pagina=1')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(filaHistorica.body.itens).toHaveLength(1);
    expect(filaHistorica.body.itens[0].itemId)
      .toBe(itemEspetinho.id);

    // Ciclo de producao somente do espetinho.
    const transicoes = [
      ['PENDENTE', 'EM_PREPARO', 'EM_PREPARO'],
      ['EM_PREPARO', 'PRONTO', 'EM_PREPARO'],
      ['PRONTO', 'ENTREGUE', 'CONCLUIDO'],
    ] as const;

    for (const [anterior, seguinte, agregado] of transicoes) {
      const resposta = await request(
        app!.getHttpServer(),
      )
        .patch(
          `/producao/itens/${itemEspetinho.id}/status`,
        )
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          statusEsperado: anterior,
          novoStatus: seguinte,
        })
        .expect(200);

      expect(resposta.body.status).toBe(seguinte);
      expect(resposta.body.statusPedido).toBe(agregado);
    }

    const estadoBebida = await prisma.itemPedido.findUnique({
      where: { id: itemBebida.id },
      select: { status: true },
    });

    // A cerveja segue pendente de entrega, sem preparo.
    expect(estadoBebida?.status).toBe('PENDENTE');

    const pedidoFinal = await prisma.pedido.findUnique({
      where: { id: pedidoId },
      select: { status: true },
    });

    expect(pedidoFinal?.status).toBe('CONCLUIDO');

    const filaFinal = await request(app!.getHttpServer())
      .get('/producao/fila?pagina=1')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(filaFinal.body.itens).toHaveLength(0);

    // A conclusao da producao nao altera a conta.
    const resumoFinal = await request(
      app!.getHttpServer(),
    )
      .get(`/comandas/${comanda.id}/resumo`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    expect(resumoFinal.body.total).toBe('34.99');

    // Homologação real: confirma a entrega direta e cria estoque fictício.
    await request(app!.getHttpServer()).patch(`/comandas/${comanda.id}/itens/${itemBebida.id}/entrega-direta`)
      .set('Authorization', `Bearer ${tokenA}`).expect(200);
    for (const produto of [heineken, espetinho]) {
      await prisma.saldoEstoque.create({ data: { empresaId: empresaA.id, produtoId: produto.id, quantidadeDisponivel: 10 } });
      await prisma.loteEstoque.create({ data: { empresaId: empresaA.id, produtoId: produto.id, quantidadeInicial: 10, quantidadeRestante: 10 } });
    }
    const gerente = await prisma.usuario.create({ data: { empresaId: empresaA.id, nome: 'Gerente fictício', email: `gerente-${sufixo}@example.invalid`, hashSenha: 'TESTE_SEM_LOGIN', perfil: PerfilAcesso.GERENTE } });
    const tokenG = await emitirToken(gerente.id, empresaA.id, PerfilAcesso.GERENTE);
    const http = request(app!.getHttpServer());
    const rota = `/comandas/${comanda.id}`;
    const pre = await http.get(`${rota}/pre-conta`).set('Authorization', `Bearer ${tokenA}`).expect(200);
    expect(pre.body.aptaParaReceber).toBe(true);
    const base = { versaoConta: pre.body.versaoConta as string, formaPagamento: 'PIX' };
    // Exercita as quatro CHECKs e o isolamento empresarial no próprio PostgreSQL.
    const invalidos = [
      { total:'0.00', versao:base.versaoConta, recebido:null, estado:'RESERVADO', operador:usuarioA.id, codigo:'23514' },
      { total:'34.99', versao:'x'.repeat(64), recebido:null, estado:'RESERVADO', operador:usuarioA.id, codigo:'23514' },
      { total:'34.99', versao:base.versaoConta, recebido:'40.00', estado:'RESERVADO', operador:usuarioA.id, codigo:'23514' },
      { total:'34.99', versao:base.versaoConta, recebido:null, estado:'ENCERRADO', operador:usuarioA.id, codigo:'23514' },
      { total:'34.99', versao:base.versaoConta, recebido:null, estado:'RESERVADO', operador:usuarioB.id, codigo:'23503' },
    ];
    for (const invalido of invalidos) {
      await expect(prisma.$executeRaw`
        INSERT INTO "RecebimentoManualComanda" ("id","empresaId","comandaId","usuarioId","chaveOperacao","versaoConta","formaPagamento","total","valorRecebidoPrevisto","estado","atualizadoEm")
        VALUES (${randomUUID()}::uuid,${empresaA.id}::uuid,${comanda.id}::uuid,${invalido.operador}::uuid,${randomUUID()}::uuid,${invalido.versao},'PIX',${invalido.total}::decimal,${invalido.recebido}::decimal,${invalido.estado}::"EstadoRecebimentoManualComanda",CURRENT_TIMESTAMP)
      `).rejects.toMatchObject({ code:'P2010', meta:expect.objectContaining({ code:invalido.codigo }) });
    }
    const tentativaA = { ...base, chaveOperacao: randomUUID() };
    const tentativaG = { ...base, chaveOperacao: randomUUID() };
    // Nenhum fechamento novo pode ignorar a reserva.
    await http.post(`${rota}/fechar`).set('Authorization', `Bearer ${tokenA}`).send({ ...tentativaA, recebimentoConfirmado: true }).expect(409);
    await http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${tokenB}`).send(tentativaA).expect(404);
    await http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${tokenA}`).send({ ...tentativaA, recebimentoConfirmado: true }).expect(400);
    // Dois operadores disputam a reserva em transações reais.
    const concorrentes = await Promise.all([
      http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${tokenA}`).send(tentativaA),
      http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${tokenG}`).send(tentativaG),
    ]);
    expect(concorrentes.map(r => r.status).sort()).toEqual([200,409]);
    const vencedor = concorrentes[0].status === 200 ? { token: tokenA, dados: tentativaA } : { token: tokenG, dados: tentativaG };
    expect(concorrentes.find(r => r.status === 200)?.body.nova).toBe(true);
    const replay = await http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${vencedor.token}`).send(vencedor.dados).expect(200);
    expect(replay.body.nova).toBe(false);
    expect(await prisma.recebimentoManualComanda.count({ where: { comandaId: comanda.id, estado: 'RESERVADO' } })).toBe(1);
    // O índice parcial protege inclusive uma tentativa direta pelo Prisma.
    await expect(prisma.recebimentoManualComanda.create({ data: { empresaId: empresaA.id, comandaId: comanda.id, usuarioId: usuarioA.id, chaveOperacao: randomUUID(), versaoConta: base.versaoConta, formaPagamento: 'PIX', total: '34.99' } })).rejects.toMatchObject({ code: 'P2002' });
    await http.post(`${rota}/pedidos`).set('Authorization', `Bearer ${tokenA}`).send({ chaveOperacao: randomUUID(), itens: [{ produtoId: heineken.id, quantidade: 1 }] }).expect(409);
    await http.post(`${rota}/cancelar`).set('Authorization', `Bearer ${tokenA}`).send({}).expect(409);
    // Liberação exige gerência e confirmação expressa de ausência de pagamento.
    const liberar = { chaveOperacao: vencedor.dados.chaveOperacao, motivo: 'Cenário fictício sem pagamento', semRecebimentoConfirmado: true };
    await http.post(`${rota}/liberar-recebimento`).set('Authorization', `Bearer ${tokenA}`).send(liberar).expect(403);
    await http.post(`${rota}/liberar-recebimento`).set('Authorization', `Bearer ${tokenG}`).send(liberar).expect(200);
    await http.post(`${rota}/fechar`).set('Authorization', `Bearer ${vencedor.token}`).send({ ...vencedor.dados, recebimentoConfirmado: true }).expect(409);
    const dinheiro = { versaoConta: base.versaoConta, formaPagamento: 'DINHEIRO', valorRecebido: '50.00', chaveOperacao: randomUUID() };
    await http.post(`${rota}/reservar-recebimento`).set('Authorization', `Bearer ${tokenA}`).send(dinheiro).expect(200);
    // Falha de estoque após reserva não libera a comanda nem cria venda.
    await prisma.saldoEstoque.update({ where: { produtoId: heineken.id }, data: { quantidadeDisponivel: 0 } });
    const fechamento = { ...dinheiro, recebimentoConfirmado: true };
    await http.post(`${rota}/fechar`).set('Authorization', `Bearer ${tokenA}`).send(fechamento).expect(409);
    expect(await prisma.venda.count({ where: { empresaId: empresaA.id } })).toBe(0);
    expect(await prisma.recebimentoManualComanda.count({ where: { comandaId: comanda.id, estado: 'RESERVADO' } })).toBe(1);
    await prisma.saldoEstoque.update({ where: { produtoId: heineken.id }, data: { quantidadeDisponivel: 10 } });
    // Simula falha ao auditar a venda e verifica rollback real de todos os efeitos.
    const auditoria = app!.get(AuditoriaService);
    const registrarOriginal = auditoria.registrar.bind(auditoria);
    const falhaAuditoria = vi.spyOn(auditoria, 'registrar').mockImplementation(async (evento, tx) => {
      if (evento.modulo === 'VENDAS' && evento.acao === 'CRIAR') throw new Error('Falha fictícia de auditoria');
      return registrarOriginal(evento, tx);
    });
    try {
      await http.post(`${rota}/fechar`).set('Authorization', `Bearer ${tokenA}`).send(fechamento).expect(500);
    } finally { falhaAuditoria.mockRestore(); }
    expect(await prisma.venda.count({ where: { empresaId: empresaA.id } })).toBe(0);
    expect(await prisma.movimentacaoEstoque.count({ where: { empresaId: empresaA.id, tipo: 'SAIDA' } })).toBe(0);
    expect((await prisma.comanda.findUniqueOrThrow({ where: { id: comanda.id } })).status).toBe('ABERTA');
    expect(await prisma.recebimentoManualComanda.count({ where: { comandaId: comanda.id, estado: 'RESERVADO' } })).toBe(1);
    expect((await prisma.saldoEstoque.findUniqueOrThrow({ where: { produtoId: heineken.id } })).quantidadeDisponivel.toString()).toBe('10');
    // Dois reenvios da mesma operação não duplicam vendas ou baixas.
    const finais = await Promise.all([0,1].map(() => http.post(`${rota}/fechar`).set('Authorization', `Bearer ${tokenA}`).send(fechamento)));
    expect(finais.map(r => r.status)).toEqual([200,200]);
    expect(finais[0].body).toEqual(finais[1].body);
    expect(finais[0].body).toMatchObject({ total:'34.99', valorRecebido:'50.00', troco:'15.01', status:'ENCERRADA' });
    const vendaId = finais[0].body.vendaId as string;
    expect(await prisma.venda.count({ where: { empresaId: empresaA.id } })).toBe(1);
    expect(await prisma.itemVenda.count({ where: { vendaId } })).toBe(2);
    expect(await prisma.movimentacaoEstoque.count({ where: { referenciaId: vendaId, tipo: 'SAIDA' } })).toBe(2);
    expect((await prisma.saldoEstoque.findUniqueOrThrow({ where: { produtoId: heineken.id } })).quantidadeDisponivel.toString()).toBe('9');
    expect((await prisma.saldoEstoque.findUniqueOrThrow({ where: { produtoId: espetinho.id } })).quantidadeDisponivel.toString()).toBe('8');
    const recuperacao = await http.get('/comandas/recebimentos').set('Authorization', `Bearer ${tokenA}`).expect(200);
    expect(recuperacao.body.operacoes).toEqual(expect.arrayContaining([expect.objectContaining({ estado:'ENCERRADO', vendaId })]));
    const comprovante = await http.get(`/comandas/recebimentos/comprovante/${vendaId}`).set('Authorization', `Bearer ${tokenA}`).expect(200);
    // Contrato para a mesma prévia térmica usada nas vendas.
    expect(comprovante.body).toMatchObject({ vendaId, comandaId: comanda.id, numeroMesa: mesa.numero, responsavel: usuarioA.nome });
    expect(comprovante.body.itens).toHaveLength(2);
    expect(comprovante.body.itens.every((i: { id: string }) => typeof i.id === 'string')).toBe(true);
    expect(comprovante.body.itens[0]).not.toHaveProperty('custoUnitario');
    await http.get(`/comandas/recebimentos/comprovante/${vendaId}`).set('Authorization', `Bearer ${tokenB}`).expect(404);
    const mesas = await http.get('/mesas').set('Authorization', `Bearer ${tokenA}`).expect(200);
    expect(mesas.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: mesa.id, ocupada: false })]));
    // Uma nova comanda na mesa liberada pode ser cancelada sem gerar venda.
    const vazia = await prisma.comanda.create({ data: { empresaId: empresaA.id, mesaId: mesa.id, abertaPorId: usuarioA.id } });
    await http.post(`/comandas/${vazia.id}/cancelar`).set('Authorization', `Bearer ${tokenA}`).send({}).expect(200);
    expect(await prisma.venda.count({ where: { empresaId: empresaA.id } })).toBe(1);
    // Valida a normalização no backend, inclusive com acentos, sem movimentar estoque.
    const cadastro = await http.post('/produtos').set('Authorization', `Bearer ${tokenG}`)
      .send({ nome:'Pão de alho', sku:`CAIXA-ALTA-${sufixo}`, preco:10, custo:5 }).expect(201);
    expect(cadastro.body.nome).toBe('PÃO DE ALHO');
    await http.patch(`/produtos/${cadastro.body.id}`).set('Authorization', `Bearer ${tokenG}`)
      .send({ nome:'Água com gás' }).expect(200);
    expect((await prisma.produto.findUniqueOrThrow({ where:{id:cadastro.body.id} })).nome).toBe('ÁGUA COM GÁS');
  }, 120000);
});
