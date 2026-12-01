import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { AuditoriaModule } from '../auditoria/auditoria.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';

import {
  JwtAuthGuard,
} from '../auth/strategies/jwt.strategy.js';

import { PagamentosController } from './pagamentos.controller.js';
import { PagamentosService } from './pagamentos.service.js';
import {
  ConsultaReconciliacaoService,
} from './consulta-reconciliacao.service.js';
import {
  RegistroAdaptadoresConsulta,
} from './registro-adaptadores-consulta.js';

/**
 * Módulo de consultas de pagamentos integrados.
 *
 * Nesta etapa, disponibiliza somente consultas
 * financeiras protegidas pela autenticação empresarial.
 *
 * Não inicia, confirma ou cancela cobranças.
 * Não altera vendas, caixa ou estoque.
 */
@Module({
  imports: [
    // Fornece a configuração JWT para o guard.
    AuthModule,

    // Disponibiliza o serviço de auditoria central.
    AuditoriaModule,

    // Disponibiliza acesso ao PostgreSQL via Prisma.
    PrismaModule,
  ],

  // Expõe exclusivamente o controlador de consultas.
  controllers: [
    PagamentosController,
  ],

  // Registra as dependências utilizadas pelo controlador.
  providers: [
    PagamentosService,

    // Consulta interna sem cobranca ou persistencia.
    ConsultaReconciliacaoService,

    JwtAuthGuard,

    /**
     * Registro interno de adaptadores financeiros.
     *
     * Nenhum provedor e habilitado por padrao.
     * A integracao com provedores reais exigira
     * configuracao e autenticacao proprias.
     *
     * Este registro nao executa cobrancas,
     * consultas externas ou conciliacoes.
     */
    {
      provide: RegistroAdaptadoresConsulta,
      useFactory: (): RegistroAdaptadoresConsulta =>
        new RegistroAdaptadoresConsulta([]),
    },
  ],
})
export class PagamentosModule {}
