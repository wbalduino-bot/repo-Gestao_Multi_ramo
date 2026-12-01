import {
  Equals,
  IsIn,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';

import {
  FORMAS_PAGAMENTO_COMANDA,
  type FormaPagamentoComanda,
} from '../operacao-fechamento-comanda.js';

/**
 * Contrato HTTP para confirmar o fechamento comercial.
 *
 * A empresa, o operador e a comanda sao identificados
 * pela sessao autenticada e pelo parametro da rota.
 *
 * Nenhum preco, desconto ou total informado pelo
 * navegador sera utilizado para registrar a venda.
 */
export class FecharComandaDto {
  /**
   * Identificador mantido durante os reenvios
   * da mesma tentativa de fechamento.
   */
  @IsUUID()
  chaveOperacao!: string;

  /**
   * Assinatura comercial devolvida pela pre-conta.
   *
   * Sera comparada com a versao atual do consumo
   * dentro da transacao definitiva.
   */
  @IsString()
  @Length(64, 64)
  @Matches(/^[a-f0-9]{64}$/)
  versaoConta!: string;

  @IsIn([...FORMAS_PAGAMENTO_COMANDA])
  formaPagamento!: FormaPagamentoComanda;

  /**
   * Exige confirmacao explicita do recebimento.
   *
   * Nao representa autorizacao bancaria automatica.
   */
  @Equals(true)
  recebimentoConfirmado!: boolean;

  /**
   * Obrigatorio somente para dinheiro.
   *
   * Utiliza texto decimal para preservar a precisao.
   * A rotina comercial tambem rejeita este campo
   * quando informado para PIX ou cartoes.
   *
   * A declaracao sem inicializacao evita inserir
   * artificialmente a propriedade quando ela estiver
   * ausente na requisicao de pagamento sem dinheiro.
   */
  @ValidateIf(
    (dto: FecharComandaDto, valor: unknown) =>
      dto.formaPagamento === 'DINHEIRO' ||
      valor !== undefined,
  )
  @IsString()
  @Matches(/^\d{1,12}(?:\.\d{1,2})?$/)
  declare valorRecebido?: string;
}
