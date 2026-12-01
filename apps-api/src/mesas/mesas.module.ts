import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { AuditoriaModule } from '../auditoria/auditoria.module.js';
import { GerenciaGuard } from '../auth/guards/gerencia.guard.js';

import {
  JwtAuthGuard,
} from '../auth/strategies/jwt.strategy.js';

import { MesasController } from './mesas.controller.js';
import { PedidosController } from './pedidos.controller.js';
import { ProducaoController } from './producao.controller.js';
import { EntregaDiretaController } from './entrega-direta.controller.js';
import { PreContaComandaController } from './pre-conta-comanda.controller.js';
import { FechamentoComandaController } from './fechamento-comanda.controller.js';
import { CancelamentoComandaController } from './cancelamento-comanda.controller.js';
import { MesasService } from './mesas.service.js';
import { PedidosService } from './pedidos.service.js';
import { ProducaoService } from './producao.service.js';
import { EntregaDiretaService } from './entrega-direta.service.js';
import { PreContaComandaService } from './pre-conta-comanda.service.js';
import { FechamentoComandaService } from './fechamento-comanda.service.js';
import { CancelamentoComandaService } from './cancelamento-comanda.service.js';
import { ModuloEmpresaGuard } from './modulo-empresa.guard.js';

import { RecebimentoManualComandaController } from './recebimento-manual-comanda.controller.js';
import { RecebimentoManualComandaService } from './recebimento-manual-comanda.service.js';

@Module({
  imports: [AuthModule, AuditoriaModule],
  controllers: [
    MesasController,
    PedidosController,
    ProducaoController,
    EntregaDiretaController,
    // Consulta comercial sem confirmar pagamentos.
    PreContaComandaController,
    // Confirma o recebimento e encerra a comanda.
    FechamentoComandaController,
    // Permite cancelar atendimentos sem pedidos.
    CancelamentoComandaController,
    RecebimentoManualComandaController,
  ],
  providers: [
    MesasService,
    PedidosService,
    ProducaoService,
    EntregaDiretaService,
    // Prepara a conta historica sem movimentar estoque.
    PreContaComandaService,
    // Centraliza a transacao comercial de fechamento.
    FechamentoComandaService,
    // Libera comandas vazias sem gerar vendas.
    CancelamentoComandaService,
    RecebimentoManualComandaService,
    ModuloEmpresaGuard,
    JwtAuthGuard,
    GerenciaGuard,
  ],
})
export class MesasModule {}
