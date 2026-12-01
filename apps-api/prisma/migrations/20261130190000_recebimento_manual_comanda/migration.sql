BEGIN;

-- Estados exclusivos do recebimento manual.
-- Nenhum destes estados representa autorizacao
-- financeira emitida por banco ou adquirente.
CREATE TYPE "EstadoRecebimentoManualComanda" AS ENUM (
    'RESERVADO',
    'ENCERRADO',
    'LIBERADO_SEM_RECEBIMENTO'
);

-- Historico persistente das tentativas de recebimento.
-- A tabela nao movimenta estoque nem cria vendas.
CREATE TABLE "RecebimentoManualComanda" (
    "id" UUID NOT NULL,
    "empresaId" UUID NOT NULL,
    "comandaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "chaveOperacao" UUID NOT NULL,
    "versaoConta" CHAR(64) NOT NULL,
    "formaPagamento" "FormaPagamento" NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "valorRecebidoPrevisto" DECIMAL(14,2),
    "estado" "EstadoRecebimentoManualComanda"
        NOT NULL DEFAULT 'RESERVADO',
    "vendaId" UUID,
    "finalizadoPorId" UUID,
    "finalizadoEm" TIMESTAMP(3),
    "motivoLiberacao" VARCHAR(500),
    "criadoEm" TIMESTAMP(3)
        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecebimentoManualComanda_pkey"
        PRIMARY KEY ("id"),

    -- O valor comercial precisa ser positivo,
    -- finito e compativel com a tabela Venda.
    CONSTRAINT "RecebimentoManualComanda_total_chk"
        CHECK (
            "total" > 0
            AND "total" <= 999999999999.99
        ),

    -- A versao comercial corresponde ao SHA-256
    -- apresentado anteriormente pela pre-conta.
    CONSTRAINT "RecebimentoManualComanda_versao_chk"
        CHECK (
            "versaoConta"::text ~ '^[a-f0-9]{64}$'
        ),

    -- Aceita exclusivamente as quatro modalidades
    -- manuais previstas pelo fechamento comercial.
    --
    -- Dinheiro exige valor suficiente e finito.
    -- PIX e cartoes nao utilizam valor recebido
    -- em dinheiro ou calculo de troco.
    CONSTRAINT "RecebimentoManualComanda_pagamento_chk"
        CHECK (
            (
                "formaPagamento" = 'DINHEIRO'
                AND "valorRecebidoPrevisto" IS NOT NULL
                AND "valorRecebidoPrevisto" >= "total"
                AND "valorRecebidoPrevisto" <= 999999999999.99
            )
            OR
            (
                "formaPagamento" IN (
                    'PIX',
                    'CARTAO_DEBITO',
                    'CARTAO_CREDITO'
                )
                AND "valorRecebidoPrevisto" IS NULL
            )
        ),

    -- Uma reserva ativa nao possui dados de
    -- encerramento ou liberacao preenchidos.
    --
    -- Uma operacao encerrada exige venda,
    -- responsavel e data de finalizacao.
    --
    -- Uma liberacao sem recebimento exige
    -- responsavel, data e justificativa nao vazia.
    CONSTRAINT "RecebimentoManualComanda_estado_chk"
        CHECK (
            (
                "estado" = 'RESERVADO'
                AND "vendaId" IS NULL
                AND "finalizadoPorId" IS NULL
                AND "finalizadoEm" IS NULL
                AND "motivoLiberacao" IS NULL
            )
            OR
            (
                "estado" = 'ENCERRADO'
                AND "vendaId" IS NOT NULL
                AND "finalizadoPorId" IS NOT NULL
                AND "finalizadoEm" IS NOT NULL
                AND "motivoLiberacao" IS NULL
            )
            OR
            (
                "estado" = 'LIBERADO_SEM_RECEBIMENTO'
                AND "vendaId" IS NULL
                AND "finalizadoPorId" IS NOT NULL
                AND "finalizadoEm" IS NOT NULL
                AND "motivoLiberacao" IS NOT NULL
                AND "motivoLiberacao" ~ '[^[:space:]]'
            )
        )
);

-- Impede reutilizar uma chave de operacao
-- em outro recebimento manual da mesma empresa.
CREATE UNIQUE INDEX
    "RecebimentoManualComanda_empresaId_chaveOperacao_key"
ON "RecebimentoManualComanda" (
    "empresaId",
    "chaveOperacao"
);

-- Uma venda definitiva nao pode concluir
-- dois recebimentos manuais.
CREATE UNIQUE INDEX
    "RecebimentoManualComanda_empresaId_vendaId_key"
ON "RecebimentoManualComanda" (
    "empresaId",
    "vendaId"
);

-- PRINCIPAL PROTECAO DE EXCLUSIVIDADE.
--
-- Apenas uma reserva ativa pode existir para
-- a mesma comanda, independentemente do operador,
-- navegador ou dispositivo utilizado.
--
-- Reservas finalizadas permanecem no historico.
CREATE UNIQUE INDEX
    "RecebimentoManualComanda_uma_reserva_ativa_idx"
ON "RecebimentoManualComanda" (
    "empresaId",
    "comandaId"
)
WHERE "estado" = 'RESERVADO';

-- Indices para consultas operacionais,
-- recuperacao e historico empresarial.
CREATE INDEX
    "RecebimentoManualComanda_empresaId_comandaId_criadoEm_idx"
ON "RecebimentoManualComanda" (
    "empresaId",
    "comandaId",
    "criadoEm"
);

CREATE INDEX
    "RecebimentoManualComanda_empresaId_estado_criadoEm_idx"
ON "RecebimentoManualComanda" (
    "empresaId",
    "estado",
    "criadoEm"
);

CREATE INDEX
    "RecebimentoManualComanda_empresaId_usuarioId_idx"
ON "RecebimentoManualComanda" (
    "empresaId",
    "usuarioId"
);

CREATE INDEX
    "RecebimentoManualComanda_empresaId_finalizadoPorId_idx"
ON "RecebimentoManualComanda" (
    "empresaId",
    "finalizadoPorId"
);

-- Todas as referencias comerciais respeitam
-- o isolamento empresarial da plataforma.
ALTER TABLE "RecebimentoManualComanda"
ADD CONSTRAINT
    "RecebimentoManualComanda_empresaId_fkey"
FOREIGN KEY ("empresaId")
REFERENCES "Empresa" ("id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

ALTER TABLE "RecebimentoManualComanda"
ADD CONSTRAINT
    "RecebimentoManualComanda_empresaId_comandaId_fkey"
FOREIGN KEY ("empresaId", "comandaId")
REFERENCES "Comanda" ("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

ALTER TABLE "RecebimentoManualComanda"
ADD CONSTRAINT
    "RecebimentoManualComanda_empresaId_usuarioId_fkey"
FOREIGN KEY ("empresaId", "usuarioId")
REFERENCES "Usuario" ("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

ALTER TABLE "RecebimentoManualComanda"
ADD CONSTRAINT
    "RecebimentoManualComanda_empresaId_finalizadoPorId_fkey"
FOREIGN KEY ("empresaId", "finalizadoPorId")
REFERENCES "Usuario" ("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

ALTER TABLE "RecebimentoManualComanda"
ADD CONSTRAINT
    "RecebimentoManualComanda_empresaId_vendaId_fkey"
FOREIGN KEY ("empresaId", "vendaId")
REFERENCES "Venda" ("empresaId", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

COMMIT;
