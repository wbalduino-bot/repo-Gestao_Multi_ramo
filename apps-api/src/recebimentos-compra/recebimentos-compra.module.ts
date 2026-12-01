import { Module } from '@nestjs/common';
import { MonitorNotasCompraService } from './monitor-notas-compra.service.js';
import { SimuladorNotasCompraService } from './simulador-notas-compra.service.js';
import { AuditoriaModule } from '../auditoria/auditoria.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { GerenciaGuard } from '../auth/guards/gerencia.guard.js';
import { JwtAuthGuard } from '../auth/strategies/jwt.strategy.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProdutosModule } from '../produtos/produtos.module.js';
import { RecebimentosCompraController } from './recebimentos-compra.controller.js';
import { RecebimentosCompraService } from './recebimentos-compra.service.js';
import { UploadNotaCompraService } from './upload-nota-compra.service.js';
import { AgendadorUploadOcrService } from './agendador-upload-ocr.service.js';
import { UploadNotaCompraController } from './upload-nota-compra.controller.js';

@Module({
  imports: [AuthModule, PrismaModule, AuditoriaModule, ProdutosModule],
  controllers: [RecebimentosCompraController, UploadNotaCompraController],
  providers: [
    RecebimentosCompraService,
    // Disponibiliza o upload autenticado sem alterar o monitor OCR.
    UploadNotaCompraService,
    // Permanece desligado ate ativacao explicita no desenvolvimento.
    AgendadorUploadOcrService,
    MonitorNotasCompraService,
    SimuladorNotasCompraService,
    JwtAuthGuard,
    GerenciaGuard,
  ],
})
export class RecebimentosCompraModule {}
