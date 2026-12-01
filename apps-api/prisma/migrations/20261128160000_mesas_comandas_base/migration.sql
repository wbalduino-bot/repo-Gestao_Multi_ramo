-- Gestão Comercial Multi-Ramo
-- Primeira etapa do módulo de Mesas e Comandas.
-- Não cria pedidos, pagamentos ou movimentações de estoque.

CREATE TYPE "StatusComanda" AS ENUM (
    'ABERTA',
    'ENCERRADA',
    'CANCELADA'
);

-- Cadastro permanente das mesas de cada estabelecimento.
CREATE TABLE "Mesa" (
    "id" UUID NOT NULL,
    "empresaId" UUID NOT NULL,
    "numero" INTEGER NOT NULL,
    "nome" VARCHAR(80),
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mesa_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Mesa_numero_positivo_chk"
        CHECK ("numero" > 0)
);

-- Uma empresa não pode cadastrar duas mesas com o mesmo número.
CREATE UNIQUE INDEX "Mesa_empresaId_numero_key"
    ON "Mesa"("empresaId", "numero");

-- Permite chaves estrangeiras compostas com isolamento por empresa.
CREATE UNIQUE INDEX "Mesa_empresaId_id_key"
    ON "Mesa"("empresaId", "id");

CREATE INDEX "Mesa_empresaId_ativa_idx"
    ON "Mesa"("empresaId", "ativa");

ALTER TABLE "Mesa"
    ADD CONSTRAINT "Mesa_empresaId_fkey"
    FOREIGN KEY ("empresaId")
    REFERENCES "Empresa"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Cada ocupação de uma mesa gera uma comanda independente.
CREATE TABLE "Comanda" (
    "id" UUID NOT NULL,
    "empresaId" UUID NOT NULL,
    "mesaId" UUID NOT NULL,
    "abertaPorId" UUID NOT NULL,
    "status" "StatusComanda" NOT NULL DEFAULT 'ABERTA',
    "abertaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "encerradaEm" TIMESTAMP(3),
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Comanda_pkey" PRIMARY KEY ("id"),

    -- Comandas abertas não podem possuir data de encerramento.
    -- Comandas encerradas ou canceladas exigem essa data.
    CONSTRAINT "Comanda_encerramento_coerente_chk"
    CHECK (
        ("status" = 'ABERTA' AND "encerradaEm" IS NULL)
        OR
        ("status" <> 'ABERTA' AND "encerradaEm" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "Comanda_empresaId_id_key"
    ON "Comanda"("empresaId", "id");

CREATE INDEX "Comanda_empresaId_mesaId_status_idx"
    ON "Comanda"("empresaId", "mesaId", "status");

CREATE INDEX "Comanda_empresaId_status_abertaEm_idx"
    ON "Comanda"("empresaId", "status", "abertaEm");

-- Proteção contra abertura simultânea de duas comandas.
-- O índice é parcial: não impede comandas históricas.
CREATE UNIQUE INDEX "Comanda_uma_aberta_por_mesa_idx"
    ON "Comanda"("empresaId", "mesaId")
    WHERE "status" = 'ABERTA';

-- Isolamento da empresa.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_empresaId_fkey"
    FOREIGN KEY ("empresaId")
    REFERENCES "Empresa"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Impede associar uma comanda à mesa de outra empresa.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_empresaId_mesaId_fkey"
    FOREIGN KEY ("empresaId", "mesaId")
    REFERENCES "Mesa"("empresaId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- Impede vincular a comanda a usuário de outra empresa.
ALTER TABLE "Comanda"
    ADD CONSTRAINT "Comanda_empresaId_abertaPorId_fkey"
    FOREIGN KEY ("empresaId", "abertaPorId")
    REFERENCES "Usuario"("empresaId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
