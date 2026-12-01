import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Cadastro de mesas do estabelecimento. */
export class CriarMesaDto {
  // Numero informado como inteiro JSON.
  @IsInt()
  @Min(1)
  @Max(9999)
  numero!: number;

  // Nome opcional para identificar o local.
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value
  )
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  nome?: string;
}
