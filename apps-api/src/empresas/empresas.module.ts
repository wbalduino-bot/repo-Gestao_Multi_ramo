

import { Module } from '@nestjs/common';

import { EmpresasService } from './empresas.service.js';
import { EmpresaModuloService } from './empresa-modulo.service.js';
import { EmpresasController } from './empresas.controller.js';
import { EmpresasModulosController } from './empresas-modulos.controller.js';
import { MinhaEmpresaModulosController } from './minha-empresa-modulos.controller.js';
import { JwtAuthGuard } from '../auth/strategies/jwt.strategy.js';

import { AdminPlataformaModule } from '../admin-plataforma/admin-plataforma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuditoriaModule } from '../auditoria/auditoria.module.js';

@Module({
  // Disponibiliza o JwtService usado na validação do token.
  imports: [AuthModule, AdminPlataformaModule, AuditoriaModule],

  // Serviço responsável pelas operações de empresas.
  providers: [EmpresasService, EmpresaModuloService, JwtAuthGuard],

  // Controller com as rotas administrativas protegidas.
  controllers: [EmpresasController, EmpresasModulosController, MinhaEmpresaModulosController],
})

export class EmpresasModule {}