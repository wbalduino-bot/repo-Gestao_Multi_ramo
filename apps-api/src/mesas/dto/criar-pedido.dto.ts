import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Produto solicitado durante o atendimento de uma comanda.
 *
 * Preco, custo e subtotal nunca sao recebidos do cliente:
 * serao calculados pelo backend a partir do cadastro.
 */
export class ItemLancamentoPedidoDto {
  @IsUUID()
  produtoId!: string;

  /**
   * Aceita quantidades positivas com ate tres casas decimais.
   *
   * Nao converte texto automaticamente em numero.
   * A compatibilidade com a unidade do produto sera
   * verificada pelo servico antes de gravar o pedido.
   */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  quantidade!: number;

  /**
   * Instrucao de preparo individual, como "sem cebola".
   * Espacos nas extremidades sao removidos.
   */
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value
  )
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  observacao?: string;
}

/**
 * Dados de entrada para registrar um pedido em comanda.
 *
 * Um mesmo produto pode aparecer mais de uma vez,
 * inclusive com observacoes diferentes.
 */
export class CriarPedidoDto {
  /**
   * Identifica unicamente esta solicitacao.
   *
   * A mesma chave deve ser reutilizada somente
   * quando o cliente reenviar o mesmo pedido.
   *
   * A API normalizara o UUID para minusculas
   * antes de calcular e consultar a operacao.
   */
  @IsUUID()
  chaveOperacao!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ItemLancamentoPedidoDto)
  itens!: ItemLancamentoPedidoDto[];
}
