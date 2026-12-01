/** Exibe nomes comerciais em caixa alta sem alterar cadastros históricos, SKU ou observações. */
export function nomeProdutoEmCaixaAlta(nome: string): string {
  return nome.toLocaleUpperCase('pt-BR');
}
