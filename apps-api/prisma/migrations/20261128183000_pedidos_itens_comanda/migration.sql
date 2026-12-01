-- ============================================================
-- GESTAO COMERCIAL - PEDIDOS E ITENS DE COMANDA
-- ============================================================
--
-- Depende da migracao 20261128160000_mesas_comandas_base.
--
-- Esta migracao cria somente a estrutura de pedidos.
-- Nao gera vendas, pagamentos ou baixas de estoque.
--
-- Identificadores UUID e campos @updatedAt sao preenchidos
-- pelo Prisma Client. O SQL direto deve informa-los.
-- ============================================================

-- Estados do pedido e de cada item.
CREATE TYPE "StatusPedido" AS ENUM (
  'REGISTRADO',
  'EM_PREPARO',
  'CONCLUIDO',
  'CANCELADO'
);

CREATE TYPE "StatusItemPedido" AS ENUM (
  'PENDENTE',
  'EM_PREPARO',
  'PRONTO',
  'ENTREGUE',
  'CANCELADO'
);

-- ============================================================
-- PEDIDO
-- ============================================================

CREATE TABLE "Pedido" (
  "id" UUID NOT NULL,
  "empresaId" UUID NOT NULL,
  "comandaId" UUID NOT NULL,
  "lancadoPorId" UUID NOT NULL,

  -- Chave obrigatoria para evitar pedidos duplicados.
  "chaveOperacao" UUID NOT NULL,

  -- Hash SHA-256 do conteudo canonico da solicitacao.
  "hashRequisicao" CHAR(64) NOT NULL,

  "status" "StatusPedido" NOT NULL DEFAULT 'REGISTRADO',
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Pedido_pkey" PRIMARY KEY ("id")
);

-- Permite referencias compostas com isolamento por empresa.
CREATE UNIQUE INDEX "Pedido_empresaId_id_key"
ON "Pedido"("empresaId", "id");

-- Garante que somente um pedido utilize a mesma chave
-- de operacao dentro de cada estabelecimento.
CREATE UNIQUE INDEX "Pedido_empresaId_chaveOperacao_key"
ON "Pedido"("empresaId", "chaveOperacao");

CREATE INDEX "Pedido_empresaId_comandaId_criadoEm_idx"
ON "Pedido"("empresaId", "comandaId", "criadoEm");

CREATE INDEX "Pedido_empresaId_status_criadoEm_idx"
ON "Pedido"("empresaId", "status", "criadoEm");

-- A empresa proprietaria precisa existir.
ALTER TABLE "Pedido"
ADD CONSTRAINT "Pedido_empresaId_fkey"
FOREIGN KEY ("empresaId")
REFERENCES "Empresa"("id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- Impede vincular pedido a comanda de outra empresa.
ALTER TABLE "Pedido"
ADD CONSTRAINT "Pedido_empresaId_comandaId_fkey"
FOREIGN KEY ("empresaId", "comandaId")
REFERENCES "Comanda"("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- Impede atribuir o pedido a usuario de outra empresa.
ALTER TABLE "Pedido"
ADD CONSTRAINT "Pedido_empresaId_lancadoPorId_fkey"
FOREIGN KEY ("empresaId", "lancadoPorId")
REFERENCES "Usuario"("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- ============================================================
-- ITEM PEDIDO
-- ============================================================

CREATE TABLE "ItemPedido" (
  "id" UUID NOT NULL,
  "empresaId" UUID NOT NULL,
  "pedidoId" UUID NOT NULL,
  "produtoId" UUID NOT NULL,

  "quantidade" DECIMAL(14,3) NOT NULL,
  "precoUnitario" DECIMAL(12,2) NOT NULL,
  "custoUnitario" DECIMAL(18,6),
  "subtotal" DECIMAL(14,2) NOT NULL,

  "observacao" VARCHAR(500),
  "status" "StatusItemPedido" NOT NULL DEFAULT 'PENDENTE',

  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ItemPedido_pkey" PRIMARY KEY ("id"),

  -- Nao permitir quantidade nula ou negativa.
  CONSTRAINT "ItemPedido_quantidade_positiva_chk"
    CHECK ("quantidade" > 0),

  -- Precos e custos nao podem ser negativos.
  CONSTRAINT "ItemPedido_preco_nao_negativo_chk"
    CHECK ("precoUnitario" >= 0),

  CONSTRAINT "ItemPedido_custo_nao_negativo_chk"
    CHECK (
      "custoUnitario" IS NULL
      OR "custoUnitario" >= 0
    ),

  -- O subtotal e calculado no backend.
  -- O banco confirma a coerencia do valor armazenado.
  CONSTRAINT "ItemPedido_subtotal_coerente_chk"
    CHECK (
      "subtotal" = ROUND(
        "quantidade" * "precoUnitario",
        2
      )
    )
);

CREATE UNIQUE INDEX "ItemPedido_empresaId_id_key"
ON "ItemPedido"("empresaId", "id");

CREATE INDEX "ItemPedido_empresaId_pedidoId_status_idx"
ON "ItemPedido"("empresaId", "pedidoId", "status");

CREATE INDEX "ItemPedido_empresaId_produtoId_idx"
ON "ItemPedido"("empresaId", "produtoId");

-- Item e pedido devem pertencer a mesma empresa.
ALTER TABLE "ItemPedido"
ADD CONSTRAINT "ItemPedido_empresaId_pedidoId_fkey"
FOREIGN KEY ("empresaId", "pedidoId")
REFERENCES "Pedido"("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- Item e produto devem pertencer a mesma empresa.
ALTER TABLE "ItemPedido"
ADD CONSTRAINT "ItemPedido_empresaId_produtoId_fkey"
FOREIGN KEY ("empresaId", "produtoId")
REFERENCES "Produto"("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;
