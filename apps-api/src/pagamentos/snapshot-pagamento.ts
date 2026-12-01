import { BadRequestException } from '@nestjs/common';

/**
 * Representa a primeira versão do snapshot financeiro.
 *
 * O snapshot é gerado e validado internamente pelo backend.
 * Não contém dados de cartão, senhas ou credenciais.
 *
 * O contrato poderá evoluir por meio de novas versões,
 * sem modificar o significado dos registros anteriores.
 */
export interface SnapshotPagamentoV1 {
  versao: 1;
  totalCentavos: number;
}

/**
 * Limite financeiro compatível com a restrição existente
 * na tabela OperacaoPagamento do PostgreSQL.
 */
const VALOR_MAXIMO_CENTAVOS = 99999999999999;

/**
 * Valida e normaliza o snapshot de uma operação financeira.
 *
 * Regras:
 * - Aceita exclusivamente objetos JSON simples.
 * - Exige a versão 1.
 * - Permite somente versao e totalCentavos.
 * - Rejeita números inválidos ou fracionários.
 * - Confere o total com o valor validado pelo backend.
 * - Retorna as propriedades em ordem fixa.
 *
 * A lista restrita de propriedades impede que campos
 * adicionais ou informações sensíveis sejam persistidos
 * por meio deste contrato.
 */
export function validarSnapshotPagamento(
  entrada: unknown,
  valorCentavos: number,
): SnapshotPagamentoV1 {
  /*
   * Garante que a entrada seja um objeto simples.
   *
   * Arrays, valores nulos e objetos com protótipos
   * personalizados não representam snapshots válidos.
   */
  if (
    entrada === null ||
    typeof entrada !== 'object' ||
    Array.isArray(entrada) ||
    Object.getPrototypeOf(entrada) !== Object.prototype
  ) {
    throw new BadRequestException(
      'Snapshot financeiro inválido.',
    );
  }

  const dados = entrada as Record<string, unknown>;

  /*
   * O contrato aceita somente dois campos.
   *
   * Propriedades desconhecidas são rejeitadas,
   * inclusive campos que poderiam conter dados
   * sensíveis de cartão ou credenciais.
   */
  const campos = Object.keys(dados);
  const permitidos = new Set([
    'versao',
    'totalCentavos',
  ]);

  if (
    campos.length !== 2 ||
    campos.some((campo) => !permitidos.has(campo))
  ) {
    throw new BadRequestException(
      'Snapshot contém campos não permitidos.',
    );
  }

  // Impede o uso de versões ainda não implementadas.
  if (dados.versao !== 1) {
    throw new BadRequestException(
      'Versão do snapshot não suportada.',
    );
  }

  /*
   * Confirma a integridade do valor financeiro.
   *
   * O limite é compatível com o PostgreSQL e
   * permanece dentro dos inteiros seguros do JavaScript.
   */
  if (
    !Number.isSafeInteger(valorCentavos) ||
    valorCentavos < 1 ||
    valorCentavos > VALOR_MAXIMO_CENTAVOS ||
    !Number.isSafeInteger(dados.totalCentavos) ||
    Number(dados.totalCentavos) !== valorCentavos
  ) {
    throw new BadRequestException(
      'Total do snapshot financeiro inválido.',
    );
  }

  /*
   * Constrói um novo objeto em ordem fixa.
   *
   * Assim, snapshots equivalentes produzem a mesma
   * representação JSON, independentemente da ordem
   * das propriedades recebidas.
   */
  return {
    versao: 1,
    totalCentavos: valorCentavos,
  };
}
