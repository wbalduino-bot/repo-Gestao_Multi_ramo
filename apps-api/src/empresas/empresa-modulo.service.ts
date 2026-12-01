import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
  TipoModuloEmpresa,
} from '@prisma/client';

import { isUUID } from 'class-validator';

import { PrismaService } from '../prisma/prisma.service.js';
import { AuditoriaService } from '../auditoria/auditoria.service.js';

/**
 * Cliente necessario para confirmar a identidade do
 * administrador dentro ou fora de uma transacao.
 */
type ClienteAdministrador = Pick<
  Prisma.TransactionClient,
  'administradorPlataforma'
>;

/**
 * Gerencia as funcionalidades opcionais de cada
 * empresa da plataforma SaaS.
 *
 * A autorizacao HTTP sera aplicada pelo
 * AdminPlataformaGuard em uma etapa posterior.
 *
 * O servico tambem confirma a identidade
 * administrativa para proteger chamadas internas.
 */
@Injectable()
export class EmpresaModuloService {
  private readonly logger = new Logger(
    EmpresaModuloService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /**
   * Valida o identificador da empresa antes
   * de enviar qualquer consulta ao PostgreSQL.
   */
  private validarEmpresaId(empresaId: string): void {
    if (!isUUID(empresaId)) {
      throw new BadRequestException(
        'Identificador de empresa invalido.',
      );
    }
  }

  /**
   * Impede valores desconhecidos para os
   * modulos disponibilizados pela plataforma.
   */
  private validarModulo(
    modulo: string,
  ): TipoModuloEmpresa {
    if (
      !Object.values(TipoModuloEmpresa).includes(
        modulo as TipoModuloEmpresa,
      )
    ) {
      throw new BadRequestException(
        'Modulo nao reconhecido.',
      );
    }

    return modulo as TipoModuloEmpresa;
  }

  /**
   * Confirma que o administrador global ainda
   * existe e permanece ativo.
   *
   * Nao aceita administradores empresariais.
   */
  private async validarAdministrador(
    cliente: ClienteAdministrador,
    administradorId: string,
  ): Promise<void> {
    if (
      typeof administradorId !== 'string' ||
      !isUUID(administradorId)
    ) {
      throw new UnauthorizedException(
        'Identidade administrativa invalida.',
      );
    }

    const administrador =
      await cliente.administradorPlataforma.findFirst({
        where: {
          id: administradorId,
          ativo: true,
        },
        select: {
          id: true,
        },
      });

    if (!administrador) {
      throw new UnauthorizedException(
        'Administrador da plataforma nao autorizado.',
      );
    }
  }

  /**
   * Consulta todos os modulos disponiveis
   * e seus estados em uma empresa.
   *
   * A ausencia de configuracao significa
   * habilitado = false.
   *
   * Nao cria registros durante a consulta.
   */
  async listar(
    administradorId: string,
    empresaId: string,
  ) {
    this.validarEmpresaId(empresaId);

    await this.validarAdministrador(
      this.prisma,
      administradorId,
    );

    const empresa = await this.prisma.empresa.findUnique({
      where: {
        id: empresaId,
      },
      select: {
        id: true,
      },
    });

    if (!empresa) {
      throw new NotFoundException(
        'Empresa nao encontrada.',
      );
    }

    const configuracoes =
      await this.prisma.empresaModulo.findMany({
        where: {
          empresaId,
        },
        select: {
          modulo: true,
          habilitado: true,
        },
      });

    const estados = new Map(
      configuracoes.map((configuracao) => [
        configuracao.modulo,
        configuracao.habilitado,
      ]),
    );

    return {
      empresaId,
      modulos: Object.values(TipoModuloEmpresa).map(
        (modulo) => ({
          modulo,
          habilitado: estados.get(modulo) ?? false,
        }),
      ),
    };
  }

  /**
   * Habilita ou desabilita um modulo para uma
   * empresa especifica.
   *
   * A transacao:
   * 1. Confirma o administrador.
   * 2. Bloqueia a linha da empresa.
   * 3. Consulta o estado anterior.
   * 4. Persiste a alteracao, se necessaria.
   * 5. Registra a auditoria de sucesso.
   *
   * Uma falha na auditoria desfaz a alteracao.
   *
   * O bloqueio da empresa serializa alteracoes
   * concorrentes realizadas por este servico.
   */
  async alterarHabilitacao(
    administradorId: string,
    empresaId: string,
    moduloInformado: string,
    habilitado: boolean,
  ) {
    this.validarEmpresaId(empresaId);

    const modulo = this.validarModulo(moduloInformado);

    if (typeof habilitado !== 'boolean') {
      throw new BadRequestException(
        'Habilitado deve ser verdadeiro ou falso.',
      );
    }

    try {
      return await this.prisma.$transaction(
        async (transacao) => {
          await this.validarAdministrador(
            transacao,
            administradorId,
          );

          /*
           * O bloqueio da empresa e adquirido
           * antes de consultar ou alterar o modulo.
           *
           * Duas alteracoes da mesma empresa
           * nao devem calcular o estado anterior
           * simultaneamente.
           */
          const empresas = await transacao.$queryRaw<
            Array<{ id: string }>
          >`
            SELECT "id"
            FROM "Empresa"
            WHERE "id" = ${empresaId}::uuid
            FOR UPDATE
          `;

          if (empresas.length !== 1) {
            throw new NotFoundException(
              'Empresa nao encontrada.',
            );
          }

          const anterior =
            await transacao.empresaModulo.findUnique({
              where: {
                empresaId_modulo: {
                  empresaId,
                  modulo,
                },
              },
              select: {
                habilitado: true,
              },
            });

          const habilitadoAnterior =
            anterior?.habilitado ?? false;

          /*
           * Reenvios sem mudanca de estado
           * nao geram gravacoes nem auditorias
           * administrativas duplicadas.
           */
          if (habilitadoAnterior === habilitado) {
            return {
              empresaId,
              modulo,
              habilitado,
              alterado: false,
            };
          }

          const atualizado =
            await transacao.empresaModulo.upsert({
              where: {
                empresaId_modulo: {
                  empresaId,
                  modulo,
                },
              },
              create: {
                empresaId,
                modulo,
                habilitado,
              },
              update: {
                habilitado,
              },
              select: {
                habilitado: true,
              },
            });

          /*
           * A auditoria participa da mesma
           * transacao do PostgreSQL.
           *
           * A falha de qualquer etapa impede
           * a confirmacao da nova configuracao.
           */
          await this.auditoria.registrar(
            {
              atorId: administradorId,
              tipoAtor:
                TipoAtorAuditoria.ADMIN_PLATAFORMA,
              modulo: 'EMPRESAS',
              acao: 'ALTERAR_MODULO',
              entidade: 'EMPRESA_MODULO',
              entidadeId: empresaId,
              resultado: ResultadoAuditoria.SUCESSO,

              dadosAnteriores: {
                modulo,
                habilitado: habilitadoAnterior,
              },

              dadosPosteriores: {
                modulo,
                habilitado: atualizado.habilitado,
              },
            },
            transacao,
          );

          return {
            empresaId,
            modulo,
            habilitado: atualizado.habilitado,
            alterado: true,
          };
        },
      );
    } catch (erro) {
      /*
       * A auditoria da tentativa malsucedida
       * fica fora da transacao revertida.
       *
       * Nunca registra dados sensiveis nem
       * utiliza a mensagem interna da falha.
       */
      try {
        await this.auditoria.registrar({
          atorId: administradorId,
          tipoAtor:
            TipoAtorAuditoria.ADMIN_PLATAFORMA,
          modulo: 'EMPRESAS',
          acao: 'ALTERAR_MODULO',
          entidade: 'EMPRESA_MODULO',
          entidadeId: empresaId,
          resultado: ResultadoAuditoria.FALHA,
          motivo:
            erro instanceof Error
              ? erro.constructor.name
              : 'ERRO_DESCONHECIDO',
        });
      } catch {
        /*
         * Uma falha secundaria de auditoria
         * nao pode ocultar o erro original.
         */
        this.logger.warn(
          'Nao foi possivel auditar a falha de alteracao de modulo.',
        );
      }

      throw erro;
    }
  }
}
