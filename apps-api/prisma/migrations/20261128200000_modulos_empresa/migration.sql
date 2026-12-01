-- Configuracao dos modulos opcionais do SaaS.
-- Nenhuma empresa recebe ativacao automatica.

CREATE TYPE "TipoModuloEmpresa" AS ENUM (
  'MESAS_COMANDAS'
);

CREATE TABLE "EmpresaModulo" (
  "empresaId" UUID NOT NULL,
  "modulo" "TipoModuloEmpresa" NOT NULL,
  "habilitado" BOOLEAN NOT NULL DEFAULT false,
  "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EmpresaModulo_pkey"
    PRIMARY KEY ("empresaId", "modulo")
);

CREATE INDEX "EmpresaModulo_modulo_habilitado_idx"
ON "EmpresaModulo"("modulo", "habilitado");

ALTER TABLE "EmpresaModulo"
ADD CONSTRAINT "EmpresaModulo_empresaId_fkey"
FOREIGN KEY ("empresaId")
REFERENCES "Empresa"("id")
ON DELETE RESTRICT
ON UPDATE CASCADE;
