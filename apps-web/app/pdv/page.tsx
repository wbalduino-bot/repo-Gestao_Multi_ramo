/**
 * Frente de caixa com o layout moderno do PDV.
 * Reutiliza o mesmo fluxo comercial, sem duplicar
 * regras de pagamento, estoque, idempotência ou auditoria.
 */

import VendasPage from "../vendas/tela-vendas";

export default function PDVPage() {
  return <VendasPage modo="pdv" />;
}
