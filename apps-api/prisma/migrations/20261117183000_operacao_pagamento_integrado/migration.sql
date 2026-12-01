-- CreateEnum
CREATE TYPE "EstadoPagamentoIntegrado" AS ENUM ('CRIADO', 'PROCESSANDO', 'AUTORIZADO', 'CONFIRMADO', 'RECUSADO', 'CANCELADO', 'INCERTO');

-- CreateTable
CREATE TABLE "OperacaoPagamento" (
    "id" UUID NOT NULL,
    "empresaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "vendaId" UUID,
    "chaveOperacao" UUID NOT NULL,
    "hashRequisicao" CHAR(64) NOT NULL,
    "provedor" VARCHAR(40) NOT NULL,
    "terminalId" VARCHAR(100) NOT NULL,
    "formaPagamento" "FormaPagamento" NOT NULL,
    "valorCentavos" BIGINT NOT NULL,
    "pedidoSnapshot" JSONB NOT NULL,
    "estado" "EstadoPagamentoIntegrado" NOT NULL DEFAULT 'CRIADO',
    "referenciaProvedor" VARCHAR(200),
    "codigoAutorizacao" VARCHAR(40),
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperacaoPagamento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OperacaoPagamento_empresaId_estado_criadoEm_idx" ON "OperacaoPagamento"("empresaId", "estado", "criadoEm");

-- CreateIndex
CREATE INDEX "OperacaoPagamento_empresaId_terminalId_criadoEm_idx" ON "OperacaoPagamento"("empresaId", "terminalId", "criadoEm");

-- CreateIndex
CREATE INDEX "OperacaoPagamento_empresaId_vendaId_idx" ON "OperacaoPagamento"("empresaId", "vendaId");

-- CreateIndex
CREATE INDEX "OperacaoPagamento_empresaId_provedor_referenciaProvedor_idx" ON "OperacaoPagamento"("empresaId", "provedor", "referenciaProvedor");

-- CreateIndex
CREATE UNIQUE INDEX "OperacaoPagamento_empresaId_chaveOperacao_key" ON "OperacaoPagamento"("empresaId", "chaveOperacao");

-- CreateIndex
CREATE UNIQUE INDEX "Usuario_empresaId_id_key" ON "Usuario"("empresaId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Venda_empresaId_id_key" ON "Venda"("empresaId", "id");

-- AddForeignKey
ALTER TABLE "OperacaoPagamento" ADD CONSTRAINT "OperacaoPagamento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperacaoPagamento" ADD CONSTRAINT "OperacaoPagamento_empresaId_usuarioId_fkey" FOREIGN KEY ("empresaId", "usuarioId") REFERENCES "Usuario"("empresaId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperacaoPagamento" ADD CONSTRAINT "OperacaoPagamento_empresaId_vendaId_fkey" FOREIGN KEY ("empresaId", "vendaId") REFERENCES "Venda"("empresaId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Protecao financeira adicional.
-- Limite compativel com Venda.total Decimal(14,2).
ALTER TABLE "OperacaoPagamento"
ADD CONSTRAINT "OperacaoPagamento_valor_valido_chk"
CHECK (
    "valorCentavos" BETWEEN 1 AND 99999999999999
);

-- Apenas modalidades integradas nesta tabela.
ALTER TABLE "OperacaoPagamento"
ADD CONSTRAINT "OperacaoPagamento_forma_integrada_chk"
CHECK (
    "formaPagamento" IN (
        'PIX',
        'CARTAO_DEBITO',
        'CARTAO_CREDITO'
    )
);
