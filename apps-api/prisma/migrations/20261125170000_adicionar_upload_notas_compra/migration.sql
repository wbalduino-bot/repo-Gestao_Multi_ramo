-- Etapa 63.3. Prepara a referência privada do original e a reserva de processamento.
-- Os campos opcionais preservam registros antigos sem inferir origem, localização
-- ou usuário. O contador começa em zero e a disponibilidade nula evita enfileirar
-- automaticamente esses registros. A execução do processador será uma etapa posterior.
-- O histórico de falhas sanitizadas utilizará a auditoria central existente.
-- A transação mantém as adições atômicas. ALTER TABLE e CREATE INDEX podem bloquear
-- operações concorrentes durante a futura aplicação, que exige planejamento próprio.
BEGIN;

-- A origem do arquivo e seu armazenamento possuem domínios independentes.
CREATE TYPE "OrigemArquivoNotaCompra" AS ENUM ('MONITOR_LOCAL', 'UPLOAD_WEB');
CREATE TYPE "ArmazenamentoArquivoNotaCompra" AS ENUM ('LOCAL_PRIVADO', 'S3');

-- Referências de armazenamento são identificadores internos, sem URLs assinadas
-- ou credenciais. enviadoPorId é histórico, sem FK, com vínculo validado pelo serviço.
ALTER TABLE "ArquivoNotaCompra"
ADD COLUMN "origemArquivo" "OrigemArquivoNotaCompra",
ADD COLUMN "armazenamento" "ArmazenamentoArquivoNotaCompra",
ADD COLUMN "repositorioArmazenamento" TEXT,
ADD COLUMN "chaveArmazenamento" TEXT,
ADD COLUMN "enviadoPorId" UUID,
ADD COLUMN "mimeType" VARCHAR(100),
ADD COLUMN "tentativasProcessamento" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "processamentoDisponivelEm" TIMESTAMP(3),
ADD COLUMN "processamentoToken" UUID,
ADD COLUMN "processamentoExpiraEm" TIMESTAMP(3);

ALTER TABLE "ArquivoNotaCompra"
-- Protege o contador inclusive contra gravações feitas fora do Prisma.
ADD CONSTRAINT "ArquivoNotaCompra_tentativas_nao_negativas_chk"
    CHECK ("tentativasProcessamento" >= 0),
-- Evita referências parciais. A combinação toda nula mantém compatibilidade legada.
-- A validação de strings vazias e do conteúdo das referências caberá ao serviço.
ADD CONSTRAINT "ArquivoNotaCompra_armazenamento_completo_chk"
    CHECK (
        (
            "armazenamento" IS NULL
            AND "repositorioArmazenamento" IS NULL
            AND "chaveArmazenamento" IS NULL
        )
        OR (
            "armazenamento" IS NOT NULL
            AND "repositorioArmazenamento" IS NOT NULL
            AND "chaveArmazenamento" IS NOT NULL
        )
    ),
-- Uma reserva exige identificador da tentativa e vencimento para permitir recuperação.
-- A exclusividade e a rejeição de resultados atrasados dependem de atualização atômica.
ADD CONSTRAINT "ArquivoNotaCompra_reserva_completa_chk"
    CHECK (
        ("processamentoToken" IS NULL AND "processamentoExpiraEm" IS NULL)
        OR (
            "processamentoToken" IS NOT NULL
            AND "processamentoExpiraEm" IS NOT NULL
        )
    );

-- Apoia a seleção de tarefas cujo instante de liberação já foi atingido.
CREATE INDEX "ArquivoNotaCompra_fila_idx"
    ON "ArquivoNotaCompra"("status", "processamentoDisponivelEm");

-- Apoia a busca de reservas abandonadas após falha ou reinício do processador.
CREATE INDEX "ArquivoNotaCompra_reserva_idx"
    ON "ArquivoNotaCompra"("status", "processamentoExpiraEm");

COMMIT;
