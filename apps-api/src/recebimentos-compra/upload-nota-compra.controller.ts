import {
  BadRequestException,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { GerenciaGuard } from '../auth/guards/gerencia.guard.js';
import {
  JwtAuthGuard,
  type RequisicaoAutenticada,
} from '../auth/strategies/jwt.strategy.js';

import { UploadNotaCompraService } from './upload-nota-compra.service.js';
import { LIMITE_ANEXO_NOTA_COMPRA } from './validar-anexo-nota-compra.js';

/**
 * Representa somente os campos utilizados do arquivo
 * recebido pelo interceptor multipart do NestJS.
 *
 * Evita depender de tipos globais do Multer.
 */
type ArquivoRecebido = {
  originalname: string;
  buffer: Buffer;
};

/**
 * Endpoint para anexar notas fiscais de fornecedores.
 *
 * A empresa e o usuário vêm exclusivamente do JWT.
 * Não aceita identificadores empresariais no corpo.
 *
 * A validação estrutural, o armazenamento, a auditoria
 * e a persistência são responsabilidades do serviço.
 *
 * O envio não executa OCR nem movimenta estoque.
 */
@Controller('recebimentos-compra/notas')
@UseGuards(JwtAuthGuard, GerenciaGuard)
export class UploadNotaCompraController {
  constructor(
    private readonly upload: UploadNotaCompraService,
  ) {}

  /**
   * Recebe um único arquivo multipart no campo "arquivo".
   *
   * O limite é aplicado durante a leitura HTTP, antes
   * de encaminhar os bytes ao serviço de negócio.
   *
   * O interceptor mantém o arquivo em memória;
   * o armazenamento definitivo ocorre após validação.
   */
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('arquivo', {
      limits: {
        fileSize: LIMITE_ANEXO_NOTA_COMPRA,
        files: 1,
        fields: 0,
        parts: 1,
      },
    }),
  )
  async enviar(
    @Req() requisicao: RequisicaoAutenticada,
    @UploadedFile() arquivo?: ArquivoRecebido,
  ) {
    if (
      !arquivo ||
      typeof arquivo.originalname !== 'string' ||
      !Buffer.isBuffer(arquivo.buffer)
    ) {
      throw new BadRequestException(
        'Envie um documento no campo arquivo.',
      );
    }

    const { empresaId, sub: usuarioId } = requisicao.user;

    return this.upload.registrar(
      empresaId,
      usuarioId,
      arquivo.originalname,
      arquivo.buffer,
    );
  }
}
