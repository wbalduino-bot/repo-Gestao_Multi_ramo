import { IsBoolean } from 'class-validator';

/**
 * Contrato administrativo para ativar ou desativar
 * uma funcionalidade opcional de determinada empresa.
 *
 * Nao aceita empresaId nem administradorId no corpo.
 * A empresa vem da URL e o administrador do JWT.
 */
export class AlterarModuloEmpresaDto {
  /**
   * Exige booleano real:
   * true ou false.
   *
   * Strings como "true" e "false"
   * nao sao consideradas validas.
   */
  @IsBoolean()
  habilitado!: boolean;
}
