import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { entregarCookie, verificarOrigem } from '../auth/sessao-http.js';
import { LoginRateLimitService } from '../auth/login-rate-limit.service.js';
import { AdminPlataformaService } from './admin-plataforma.service.js';
import { LoginAdminPlataformaDto } from './dto/login-admin-plataforma.dto.js';

@Controller('admin-plataforma')
export class AdminPlataformaController {
  constructor(
    private readonly adminPlataformaService: AdminPlataformaService,
    private readonly rateLimit: LoginRateLimitService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginAdminPlataformaDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    verificarOrigem(req, false);
    res.setHeader('Cache-Control', 'no-store');
    // O login global também está sujeito aos limites de tentativas do Redis.
    const reserva = await this.rateLimit.reservarTentativa('ADMIN_PLATAFORMA', dto.email, req.ip ?? '');
    try {
      const { credencial, ...publico } = await this.adminPlataformaService.login(dto);
      await reserva.liberar();
      entregarCookie(res, credencial);
      return publico;
    } catch (erro) {
      if (!(erro instanceof UnauthorizedException)) await reserva.liberar();
      throw erro;
    }
  }
}
