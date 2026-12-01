
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';

import { entregarCookie, verificarOrigem } from './sessao-http.js';
import type { Request, Response } from 'express';

import { AuthService } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { TrocarSenhaInicialDto } from './dto/trocar-senha-inicial.dto.js';

/**
 * Define a rota base deste controller: /auth.
 *
 * Este controller recebe as requisições HTTP e encaminha
 * os dados para o serviço responsável pelas regras de autenticação.
 */
@Controller('auth')
export class AuthController {
  /**
   * Injeta o serviço responsável pelo processamento do login.
   */
  constructor(
    private readonly authService: AuthService,
  ) {}

  /**
   * POST /auth/login
   *
   * Recebe as credenciais e identifica o IP da conexão.
   *
   * O IP é obtido por request.ip, sem confiar diretamente
   * no cabeçalho X-Forwarded-For enviado pelo cliente.
   *
   * Em ambientes com proxy reverso, a configuração de confiança
   * deve ser definida explicitamente no servidor.
   *
   * O código HTTP 200 indica autenticação bem-sucedida.
   */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Req() requisicao: Request,
    @Res({ passthrough: true }) resposta?: Response,
  ) {
    // Obtém o endereço de origem reconhecido pelo Express.
    verificarOrigem(requisicao, false);
    resposta?.setHeader('Cache-Control', 'no-store');
    const ip = requisicao.ip ?? '';

    /**
     * Encaminha credenciais e IP ao AuthService.
     *
     * A validação, os limites Redis, a geração do JWT
     * e a auditoria permanecem sob responsabilidade do serviço.
     */
    const resultado = await this.authService.login(dto, ip);
    // A credencial de renovação nunca faz parte do JSON retornado ao navegador.
    const { credencial, ...publico } = resultado;
    if (credencial && resposta) entregarCookie(resposta, credencial);
    return publico;
  }

  /** Consome a autorização inicial e encerra sem criar uma sessão normal. */
  @Post('primeiro-acesso')
  @HttpCode(HttpStatus.NO_CONTENT)
  async trocarSenhaInicial(
    @Headers('authorization') authorization: string | undefined,
    @Body() dto: TrocarSenhaInicialDto,
  ) {
    await this.authService.trocarSenhaInicial(authorization, dto);
  }
}
