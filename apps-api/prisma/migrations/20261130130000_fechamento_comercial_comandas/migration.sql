-- ============================================================
-- GESTAO COMERCIAL MULTI-RAMO
-- FECHAMENTO COMERCIAL DE MESAS E COMANDAS
-- ============================================================
--
-- Adiciona rastreabilidade entre comandas, vendas,
-- itens historicos e movimentacoes de estoque.
--
-- Preserva os registros comerciais anteriores.
-- Nao cria vendas nem realiza movimentacoes financeiras.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. CAMPOS DO ENCERRAMENTO DA COMANDA
-- ============================================================

ALTER TABLE "Comanda"
    ADD COLUMN "vendaId" UUID,
    ADD COLUMN "encerradaPorId" UUID;

-- Uma venda nao pode quitar duas comandas.
CREATE UNIQUE INDEX "Comanda_empresaId_vendaId_key"
    ON "Comanda"("empresaId", "vendaId");

CREATE INDEX "Comanda_empresaId_encerradaPorId_idx"
    ON "Comanda"("empresaId", "encerradaPorId");

-- Impede vincular vendas de outra empresa.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_empresaId_vendaId_fkey"
    FOREIGN KEY ("empresaId", "vendaId")
    REFERENCES "Venda"("empresaId", "id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Impede atribuir o encerramento a operador
-- pertencente a outro estabelecimento.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_empresaId_encerradaPorId_fkey"
    FOREIGN KEY ("empresaId", "encerradaPorId")
    REFERENCES "Usuario"("empresaId", "id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Preserva a coerencia entre situacao operacional,
-- venda vinculada e operador de encerramento.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_fechamento_comercial_chk"
    CHECK (
        (
            "status" = 'ABERTA'
            AND "vendaId" IS NULL
            AND "encerradaPorId" IS NULL
        )
        OR
        (
            "status" = 'ENCERRADA'
            AND "encerradaPorId" IS NOT NULL
        )
        OR
        (
            "status" = 'CANCELADA'
            AND "vendaId" IS NULL
            AND "encerradaPorId" IS NOT NULL
        )
    );

-- ============================================================
-- 2. RASTREABILIDADE DOS ITENS VENDIDOS
-- ============================================================

ALTER TABLE "ItemVenda"
    ADD COLUMN "empresaId" UUID,
    ADD COLUMN "itemPedidoId" UUID,
    ADD COLUMN "movimentacaoEstoqueId" UUID;

-- Permite conferir a empresa proprietaria da venda
-- sem alterar a estrutura dos registros anteriores.
ALTER TABLE "ItemVenda"
    ADD CONSTRAINT "ItemVenda_empresaId_vendaId_fkey"
    FOREIGN KEY ("empresaId", "vendaId")
    REFERENCES "Venda"("empresaId", "id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Garante que o produto pertence a mesma empresa
-- quando o item possui identificacao empresarial.
ALTER TABLE "ItemVenda"
    ADD CONSTRAINT "ItemVenda_empresaId_produtoId_fkey"
    FOREIGN KEY ("empresaId", "produtoId")
    REFERENCES "Produto"("empresaId", "id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Impede faturar duas vezes o mesmo item de pedido.
CREATE UNIQUE INDEX "ItemVenda_empresaId_itemPedidoId_key"
    ON "ItemVenda"("empresaId", "itemPedidoId");

-- Uma movimentacao original pertence a somente
-- uma linha de venda rastreavel.
CREATE UNIQUE INDEX "ItemVenda_empresaId_produtoId_movimentacaoEstoqueId_key"
    ON "ItemVenda"(
        "empresaId",
        "produtoId",
        "movimentacaoEstoqueId"
    );

-- Relacionamento com o item historico do pedido.
ALTER TABLE "ItemVenda"
    ADD CONSTRAINT "ItemVenda_empresaId_itemPedidoId_fkey"
    FOREIGN KEY ("empresaId", "itemPedidoId")
    REFERENCES "ItemPedido"("empresaId", "id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Relacionamento com a movimentacao original
-- da mesma empresa e do mesmo produto.
ALTER TABLE "ItemVenda"
    ADD CONSTRAINT "ItemVenda_empresaId_produtoId_movimentacaoEstoqueId_fkey"
    FOREIGN KEY (
        "empresaId",
        "produtoId",
        "movimentacaoEstoqueId"
    )
    REFERENCES "MovimentacaoEstoque"(
        "empresaId",
        "produtoId",
        "id"
    )
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

-- Impede utilizar campos opcionais para contornar
-- as chaves estrangeiras compostas.
ALTER TABLE "ItemVenda"
    ADD CONSTRAINT "ItemVenda_rastreabilidade_coerente_chk"
    CHECK (
        (
            "itemPedidoId" IS NULL
            OR (
                "empresaId" IS NOT NULL
                AND "movimentacaoEstoqueId" IS NOT NULL
            )
        )
        AND
        (
            "movimentacaoEstoqueId" IS NULL
            OR "empresaId" IS NOT NULL
        )
    );

-- ============================================================
-- 3. UNICIDADE DOS PRODUTOS POR ORIGEM COMERCIAL
-- ============================================================

-- Cria a nova protecao antes de remover a anterior.
-- Vendas convencionais continuam sem produtos duplicados.
CREATE UNIQUE INDEX "ItemVenda_produto_pdv_unico_idx"
    ON "ItemVenda"("vendaId", "produtoId")
    WHERE "itemPedidoId" IS NULL;

-- Preserva a eficiencia das consultas por venda e produto.
CREATE INDEX "ItemVenda_vendaId_produtoId_idx"
    ON "ItemVenda"("vendaId", "produtoId");

-- Permite linhas historicas distintas do mesmo produto
-- nas vendas originadas de comandas.
DROP INDEX "ItemVenda_vendaId_produtoId_key";

COMMIT;
