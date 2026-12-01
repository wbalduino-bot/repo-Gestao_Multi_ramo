import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ResultadoAuditoria, TipoAtorAuditoria, type RecebimentoManualComanda } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { prepararReserva, reservaCorresponde } from './reserva-recebimento.js';
import { prepararFechamentoComanda } from './preparar-fechamento-comanda.js';
import { gerarVersaoConta } from './pre-conta-comanda.service.js';
import { calcularPagamentoComanda } from './operacao-fechamento-comanda.js';

const OPCOES = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5000, timeout: 30000 };

/** A projeção pública não expõe custos, hashes ou credenciais. */
function projetar(r: RecebimentoManualComanda) {
  return { id: r.id, comandaId: r.comandaId, usuarioId: r.usuarioId, chaveOperacao: r.chaveOperacao,
    versaoConta: r.versaoConta, formaPagamento: r.formaPagamento, total: r.total.toFixed(2),
    valorRecebido: r.valorRecebidoPrevisto?.toFixed(2) ?? null, estado: r.estado, vendaId: r.vendaId,
    criadoEm: r.criadoEm, finalizadoEm: r.finalizadoEm };
}

@Injectable()
export class RecebimentoManualComandaService {
  constructor(private readonly prisma: PrismaService, private readonly auditoria: AuditoriaService) {}

  /** Confirma a identidade atual, inclusive em chamadas internas. */
  private async usuario(tx: Pick<Prisma.TransactionClient,'usuario'>, empresaId: string, usuarioId: string) {
    const usuario = await tx.usuario.findFirst({ where: { empresaId, id: usuarioId, ativo: true }, select: { id: true, perfil: true } });
    if (!usuario) throw new ForbiddenException('Operador não autorizado.');
    return usuario;
  }

  /** Todos os escritores da comanda adquirem o mesmo lock antes de consultar reservas. */
  private async bloquear(tx: Prisma.TransactionClient, empresaId: string, comandaId: string) {
    const registros = await tx.$queryRaw<Array<{ id: string; status: string; mesaId: string; vendaId: string | null }>>`
      SELECT "id", "status", "mesaId", "vendaId" FROM "Comanda"
      WHERE "empresaId" = ${empresaId}::uuid AND "id" = ${comandaId}::uuid FOR UPDATE`;
    if (registros.length !== 1) throw new NotFoundException('Comanda não localizada.');
    return registros[0];
  }

  /** Reserva exclusivamente antes de receber. Apenas uma aquisição NOVA permite
   * orientar o operador a receber; um replay exige conferência externa. */
  async reservar(empresaId: string, usuarioId: string, comandaId: string, entrada: unknown) {
    const op = prepararReserva(comandaId, entrada);
    try {
      return await this.prisma.$transaction(async tx => {
        await this.usuario(tx, empresaId, usuarioId);
        const comanda = await this.bloquear(tx, empresaId, op.comandaId);
        const anterior = await tx.recebimentoManualComanda.findUnique({ where: { empresaId_chaveOperacao: { empresaId, chaveOperacao: op.chave } } });
        if (anterior) {
          if (!reservaCorresponde(anterior, empresaId, usuarioId, op)) throw new ConflictException('Chave de recebimento incompatível.');
          return { nova: false, operacao: { ...projetar(anterior), mesaId: comanda.mesaId } };
        }
        if (comanda.status !== 'ABERTA' || comanda.vendaId !== null) throw new ConflictException('Comanda indisponível.');
        const ativa = await tx.recebimentoManualComanda.findFirst({ where: { empresaId, comandaId: op.comandaId, estado: 'RESERVADO' }, select: { id: true } });
        if (ativa) throw new ConflictException('Já existe recebimento reservado. Não cobre novamente.');
        // Uma chave de venda já utilizada não pode iniciar outra tentativa.
        if (await tx.venda.findFirst({ where: { empresaId, chaveOperacao: op.chave }, select: { id: true } })) throw new ConflictException('Chave comercial já utilizada.');
        const preparacao = await prepararFechamentoComanda(tx, empresaId, op.comandaId);
        if (!preparacao.aptaParaReceber || gerarVersaoConta(empresaId, preparacao) !== op.versaoConta) throw new ConflictException('Pré-conta alterada ou impedida. Confira novamente.');
        const pagamento = calcularPagamentoComanda(preparacao.consumo.totalConsumo, op);
        const registro = await tx.recebimentoManualComanda.create({ data: { empresaId, comandaId: op.comandaId, usuarioId,
          chaveOperacao: op.chave, versaoConta: op.versaoConta, formaPagamento: op.formaPagamento,
          total: pagamento.total, valorRecebidoPrevisto: pagamento.valorRecebido } });
        await this.auditoria.registrar({ empresaId, atorId: usuarioId, tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
          modulo: 'COMANDAS', acao: 'RESERVAR_RECEBIMENTO', entidade: 'COMANDA', entidadeId: op.comandaId,
          resultado: ResultadoAuditoria.SUCESSO, dadosPosteriores: { recebimentoId: registro.id, estado: registro.estado, total: registro.total.toFixed(2), formaPagamento: registro.formaPagamento } }, tx);
        return { nova: true, operacao: { ...projetar(registro), mesaId: comanda.mesaId } };
      }, OPCOES);
    } catch (erro) {
      if (erro instanceof Prisma.PrismaClientKnownRequestError && ['P2002','P2034','P2028','P2010'].includes(erro.code)) throw new ConflictException('Reserva não confirmada. Consulte os recebimentos antes de cobrar.');
      throw erro;
    }
  }

  /** Recuperação independente da lista de mesas ocupadas. Operadores veem suas
   * operações; gerentes e administradores podem reconciliar as da empresa. */
  async listar(empresaId: string, usuarioId: string) {
    const usuario = await this.usuario(this.prisma, empresaId, usuarioId);
    const gerencia = usuario.perfil === 'ADMINISTRADOR' || usuario.perfil === 'GERENTE';
    const filtro = { empresaId, ...(gerencia ? {} : { usuarioId }) };
    const incluir = { comanda: { select: { mesaId: true, mesa: { select: { numero: true } } } }, usuario: { select: { nome: true } } } as const;
    const [ativas, recentes] = await this.prisma.$transaction([
      this.prisma.recebimentoManualComanda.findMany({ where: { ...filtro, estado: 'RESERVADO' }, include: incluir, orderBy: { criadoEm: 'asc' } }),
      this.prisma.recebimentoManualComanda.findMany({ where: { ...filtro, estado: 'ENCERRADO' }, include: incluir, orderBy: { finalizadoEm: 'desc' }, take: 50 }),
    ]);
    return { usuarioId, gerencia, operacoes: [...ativas, ...recentes].map(r => ({ ...projetar(r), mesaId: r.comanda.mesaId, numeroMesa: r.comanda.mesa.numero, operadorNome: r.usuario.nome })) };
  }

  /** Comprovante não fiscal consultado do registro definitivo, nunca do cache local. */
  async comprovante(empresaId: string, usuarioId: string, vendaId: string) {
    const usuario = await this.usuario(this.prisma, empresaId, usuarioId);
    const gerencia = ['ADMINISTRADOR','GERENTE'].includes(usuario.perfil);
    const r = await this.prisma.recebimentoManualComanda.findFirst({
      where: { empresaId, vendaId, estado: 'ENCERRADO', ...(gerencia ? {} : { usuarioId }) },
      include: { empresa: { select: { nome: true, cnpj: true } }, comanda: { select: { vendaId: true, status: true, mesa: { select: { numero: true } } } },
        venda: { select: { id: true, total: true, formaPagamento: true, valorRecebido: true, troco: true, criadoEm: true, usuario: { select: { nome: true } }, itens: { orderBy: { id: 'asc' }, select: { id: true, quantidade: true, precoUnitario: true, subtotal: true, produto: { select: { nome: true } } } } } } },
    });
    if (!r?.venda || r.comanda.status !== 'ENCERRADA' || r.comanda.vendaId !== vendaId) throw new NotFoundException('Comprovante não localizado.');
    const v = r.venda;
    // Identifica o operador da venda e a comanda no mesmo comprovante do PDV.
    return { vendaId: v.id, comandaId: r.comandaId, empresa: r.empresa, numeroMesa: r.comanda.mesa.numero, criadoEm: v.criadoEm, responsavel: v.usuario.nome,
      formaPagamento: v.formaPagamento, total: v.total.toFixed(2), valorRecebido: v.valorRecebido?.toFixed(2) ?? null,
      troco: v.troco?.toFixed(2) ?? null, itens: v.itens.map(i => ({ id: i.id, nome: i.produto.nome, quantidade: i.quantidade.toString(), precoUnitario: i.precoUnitario.toFixed(2), subtotal: i.subtotal.toFixed(2) })) };
  }

  /** Só a gerência libera uma reserva após conferir explicitamente que não houve
   * recebimento. A chave antiga continua inutilizável; não existe expiração. */
  async liberar(empresaId: string, usuarioId: string, comandaId: string, entrada: unknown) {
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) throw new BadRequestException('Dados inválidos.');
    const dados = entrada as Record<string, unknown>;
    if (Object.keys(dados).some(c => !['chaveOperacao','semRecebimentoConfirmado','motivo'].includes(c)) ||
        typeof dados.chaveOperacao !== 'string' || !isUUID(dados.chaveOperacao) || dados.semRecebimentoConfirmado !== true ||
        typeof dados.motivo !== 'string' || !dados.motivo.trim() || dados.motivo.trim().length > 500) throw new BadRequestException('Confirme que não houve pagamento e informe a justificativa.');
    const chave = dados.chaveOperacao.toLowerCase();
    const motivo = dados.motivo.trim();
    return this.prisma.$transaction(async tx => {
      const usuario = await this.usuario(tx, empresaId, usuarioId);
      if (!['ADMINISTRADOR','GERENTE'].includes(usuario.perfil)) throw new ForbiddenException('Liberação exclusiva da gerência.');
      const comanda = await this.bloquear(tx, empresaId, comandaId);
      const r = await tx.recebimentoManualComanda.findUnique({ where: { empresaId_chaveOperacao: { empresaId, chaveOperacao: chave } } });
      if (!r || r.comandaId !== comandaId) throw new NotFoundException('Reserva não localizada.');
      if (r.estado === 'LIBERADO_SEM_RECEBIMENTO' && r.finalizadoPorId === usuarioId && r.motivoLiberacao === motivo) return projetar(r);
      if (r.estado !== 'RESERVADO' || comanda.status !== 'ABERTA' || comanda.vendaId !== null) throw new ConflictException('Reserva não pode ser liberada.');
      const atualizada = await tx.recebimentoManualComanda.update({ where: { id: r.id }, data: { estado: 'LIBERADO_SEM_RECEBIMENTO', finalizadoPorId: usuarioId, finalizadoEm: new Date(), motivoLiberacao: motivo } });
      await this.auditoria.registrar({ empresaId, atorId: usuarioId, tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA, modulo: 'COMANDAS', acao: 'LIBERAR_RECEBIMENTO', entidade: 'COMANDA', entidadeId: comandaId, resultado: ResultadoAuditoria.SUCESSO, motivo, metadados: { recebimentoId: r.id, semRecebimentoConfirmado: true } }, tx);
      return projetar(atualizada);
    }, OPCOES);
  }
}
