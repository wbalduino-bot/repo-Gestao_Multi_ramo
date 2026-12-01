BEGIN;
-- Versão durável para impedir que uma sessão antiga volte a valer após reativação.
ALTER TABLE "Empresa" ADD COLUMN "versaoSessao" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Usuario" ADD COLUMN "versaoSessao" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AdministradorPlataforma" ADD COLUMN "versaoSessao" INTEGER NOT NULL DEFAULT 0;

CREATE FUNCTION gc_versao_sessao_usuario() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."hashSenha", NEW."perfil", NEW."ativo", NEW."deveTrocarSenha", NEW."empresaId") IS DISTINCT FROM
     (OLD."hashSenha", OLD."perfil", OLD."ativo", OLD."deveTrocarSenha", OLD."empresaId") THEN
    NEW."versaoSessao" := OLD."versaoSessao" + 1;
  ELSE
    NEW."versaoSessao" := OLD."versaoSessao";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER gc_versao_sessao_usuario BEFORE UPDATE ON "Usuario"
FOR EACH ROW EXECUTE FUNCTION gc_versao_sessao_usuario();

CREATE FUNCTION gc_versao_sessao_empresa() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."ativo" IS DISTINCT FROM OLD."ativo" THEN
    NEW."versaoSessao" := OLD."versaoSessao" + 1;
  ELSE
    NEW."versaoSessao" := OLD."versaoSessao";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER gc_versao_sessao_empresa BEFORE UPDATE ON "Empresa"
FOR EACH ROW EXECUTE FUNCTION gc_versao_sessao_empresa();

CREATE FUNCTION gc_versao_sessao_admin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."hashSenha", NEW."ativo") IS DISTINCT FROM (OLD."hashSenha", OLD."ativo") THEN
    NEW."versaoSessao" := OLD."versaoSessao" + 1;
  ELSE
    NEW."versaoSessao" := OLD."versaoSessao";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER gc_versao_sessao_admin BEFORE UPDATE ON "AdministradorPlataforma"
FOR EACH ROW EXECUTE FUNCTION gc_versao_sessao_admin();
COMMIT;
