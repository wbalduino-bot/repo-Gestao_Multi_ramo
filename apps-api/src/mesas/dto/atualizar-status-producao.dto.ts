import { StatusItemPedido } from '@prisma/client';
import { IsEnum } from 'class-validator';

/**
 * O cliente informa o estado observado e o proximo
 * estado desejado.
 *
 * O backend valida novamente as transicoes e o estado
 * persistido, sem confiar exclusivamente no DTO.
 */
export class AtualizarStatusProducaoDto {
  @IsEnum(StatusItemPedido)
  statusEsperado!: StatusItemPedido;

  @IsEnum(StatusItemPedido)
  novoStatus!: StatusItemPedido;
}
