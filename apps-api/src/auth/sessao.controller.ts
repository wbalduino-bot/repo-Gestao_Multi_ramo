import { Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { SessaoService } from './sessao.service.js';
import { entregarCookie, lerCredencial, limparCookie } from './sessao-http.js';

/** Rotas de renovação e encerramento compartilhadas sem misturar identidades. */
@Controller('auth/sessao')
export class SessaoController {
  constructor(private readonly sessoes: SessaoService) {}

  @Post('renovar')
  @HttpCode(200)
  async renovar(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const { sid, segredo } = lerCredencial(req);
    const { refreshToken, ...publico } = await this.sessoes.renovar(sid, segredo, req.headers['x-gc-atividade'] === '1');
    entregarCookie(res, { sid, refreshToken, sessaoExp: publico.sessaoExp });
    return publico;
  }

  @Post('sair')
  @HttpCode(204)
  async sair(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { sid, segredo } = lerCredencial(req);
    await this.sessoes.sair(sid, segredo);
    limparCookie(res, sid);
  }
}
