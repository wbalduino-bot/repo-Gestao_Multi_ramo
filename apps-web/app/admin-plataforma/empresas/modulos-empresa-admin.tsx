"use client";

import { fetchAutenticado } from "../../componentes/sessao-api";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import estilosPainel from "../admin-plataforma.module.css";
import estilos from "./modulos-empresa-admin.module.css";

import {
  API_URL_ADMIN,
  CHAVE_ADMIN_TOKEN,
  lerMensagemErro,
  limparSessaoAdmin,
} from "../sessao-admin";

type ModuloEmpresa = {
  modulo: string;
  habilitado: boolean;
};

type Propriedades = {
  empresaId: string;
  empresaNome: string;
};

/**
 * Identifica estruturas JSON válidas sem confiar em respostas da API.
 */
function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/**
 * Aceita apenas configurações da empresa consultada, com valores booleanos.
 * Em resposta inválida não presumimos que o módulo esteja desabilitado.
 */
function interpretarConsulta(
  dados: unknown,
  empresaId: string,
): ModuloEmpresa[] | null {
  if (
    !ehObjeto(dados) ||
    dados.empresaId !== empresaId ||
    !Array.isArray(dados.modulos)
  ) {
    return null;
  }

  const encontrados = new Set<string>();
  const modulos: ModuloEmpresa[] = [];

  for (const item of dados.modulos as unknown[]) {
    if (
      !ehObjeto(item) ||
      typeof item.modulo !== "string" ||
      item.modulo.length === 0 ||
      typeof item.habilitado !== "boolean" ||
      encontrados.has(item.modulo)
    ) {
      return null;
    }

    encontrados.add(item.modulo);
    modulos.push({ modulo: item.modulo, habilitado: item.habilitado });
  }

  return modulos;
}

/**
 * Compara o resultado da alteração com a operação realmente solicitada.
 * Só atualizamos a interface após confirmação consistente do servidor.
 */
function alteracaoConfirmada(
  dados: unknown,
  empresaId: string,
  modulo: string,
  habilitado: boolean,
): boolean {
  return (
    ehObjeto(dados) &&
    dados.empresaId === empresaId &&
    dados.modulo === modulo &&
    dados.habilitado === habilitado &&
    typeof dados.alterado === "boolean"
  );
}

/**
 * Traduz os módulos conhecidos sem depender de bibliotecas adicionais.
 */
function descricaoModulo(modulo: string) {
  if (modulo === "MESAS_COMANDAS") {
    return {
      nome: "Mesas e Comandas",
      descricao: "Controle de mesas, comandas e lançamento de pedidos.",
    };
  }

  return {
    nome: modulo.replaceAll("_", " "),
    descricao: "Funcionalidade opcional da plataforma.",
  };
}

/**
 * Gerenciamento de módulos exclusivamente pela sessão do administrador SaaS.
 * A autorização real e o isolamento multiempresa permanecem no backend.
 * A página monta este componente com key=empresaId para isolar seus estados.
 */
export function ModulosEmpresaAdmin({ empresaId, empresaNome }: Propriedades) {
  const router = useRouter();
  const [modulos, setModulos] = useState<ModuloEmpresa[] | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState<string | null>(null);
  const [erro, setErro] = useState("");
  const [mensagem, setMensagem] = useState("");
  const [revisao, setRevisao] = useState(0);
  const emOperacao = useRef(false);

  /**
   * Consulta a configuração atual; cancela solicitações quando a empresa
   * muda ou o componente é desmontado. Nenhuma alteração é feita no banco.
   */
  useEffect(() => {
    const controle = new AbortController();

    async function carregar() {
      const token = sessionStorage.getItem(CHAVE_ADMIN_TOKEN);
      if (!token) {
        limparSessaoAdmin();
        router.replace("/admin-plataforma");
        return;
      }

      setCarregando(true);
      setModulos(null);
      setErro("");
      setMensagem("");

      try {
        const resposta = await fetchAutenticado(
          `${API_URL_ADMIN}/empresas/${encodeURIComponent(empresaId)}/modulos`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: controle.signal,
          },
        );

        if (controle.signal.aborted) return;

        if (resposta.status === 401 || resposta.status === 403) {
          limparSessaoAdmin();
          router.replace("/admin-plataforma");
          return;
        }

        if (!resposta.ok) {
          const texto = await lerMensagemErro(
            resposta,
            "Não foi possível consultar os módulos da empresa.",
          );
          if (!controle.signal.aborted) setErro(texto);
          return;
        }

        const dados: unknown = await resposta.json();
        if (controle.signal.aborted) return;

        const retorno = interpretarConsulta(dados, empresaId);
        if (retorno === null) {
          setErro("A API retornou uma configuração de módulos inválida.");
          return;
        }
        setModulos(retorno);
      } catch {
        if (!controle.signal.aborted) {
          setErro("Falha de comunicação. Verifique se a API está disponível.");
        }
      } finally {
        if (!controle.signal.aborted) setCarregando(false);
      }
    }

    void carregar();
    return () => controle.abort();
  }, [empresaId, revisao, router]);

  /**
   * Exige confirmação humana e impede cliques concorrentes.
   * Não reenvia automaticamente operações com resultado incerto.
   */
  async function alterar(configuracao: ModuloEmpresa) {
    if (emOperacao.current || carregando || modulos === null) return;

    const proximoEstado = !configuracao.habilitado;
    const descricao = descricaoModulo(configuracao.modulo);
    const verbo = proximoEstado ? "habilitar" : "desabilitar";

    if (!window.confirm(
      `Deseja ${verbo} o módulo ${descricao.nome} para a empresa ${empresaNome}?`,
    )) return;

    const token = sessionStorage.getItem(CHAVE_ADMIN_TOKEN);
    if (!token) {
      limparSessaoAdmin();
      router.replace("/admin-plataforma");
      return;
    }

    emOperacao.current = true;
    setSalvando(configuracao.modulo);
    setErro("");
    setMensagem("");

    try {
      const resposta = await fetchAutenticado(
        `${API_URL_ADMIN}/empresas/${encodeURIComponent(empresaId)}/modulos/${encodeURIComponent(configuracao.modulo)}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ habilitado: proximoEstado }),
        },
      );

      if (resposta.status === 401 || resposta.status === 403) {
        limparSessaoAdmin();
        router.replace("/admin-plataforma");
        return;
      }

      if (!resposta.ok) {
        setModulos(null);
        setErro(await lerMensagemErro(
          resposta,
          "Não foi possível alterar o módulo. Consulte o estado antes de repetir.",
        ));
        return;
      }

      const dados: unknown = await resposta.json();
      if (!alteracaoConfirmada(
        dados,
        empresaId,
        configuracao.modulo,
        proximoEstado,
      )) {
        setModulos(null);
        setErro("O estado salvo não foi confirmado. Atualize os módulos antes de repetir.");
        return;
      }

      setModulos((anteriores) => anteriores?.map((item) =>
        item.modulo === configuracao.modulo
          ? { ...item, habilitado: proximoEstado }
          : item,
      ) ?? null);

      setMensagem(
        `Módulo ${descricao.nome} ${proximoEstado ? "habilitado" : "desabilitado"} com sucesso.`,
      );
    } catch {
      // Uma falha de rede não comprova se o servidor gravou a alteração.
      setModulos(null);
      setErro("Resposta não confirmada. Atualize os módulos antes de tentar novamente.");
    } finally {
      emOperacao.current = false;
      setSalvando(null);
    }
  }

  return (
    <section
      className={estilosPainel.cartao}
      aria-labelledby="titulo-modulos-empresa"
    >
      <div className={estilosPainel.secaoTopo}>
        <div>
          <h2 id="titulo-modulos-empresa">Módulos da empresa</h2>
          <p className={estilosPainel.mutado}>
            Gerencie as funcionalidades opcionais de <strong>{empresaNome}</strong>.
          </p>
        </div>
        <button
          type="button"
          className={estilosPainel.botaoSecundario}
          disabled={carregando || salvando !== null}
          onClick={() => setRevisao((atual) => atual + 1)}
        >
          Atualizar módulos
        </button>
      </div>

      {erro && <p role="alert" className={estilosPainel.mensagemErro}>{erro}</p>}
      {mensagem && <p role="status" className={estilosPainel.mensagemSucesso}>{mensagem}</p>}

      {carregando ? (
        <p className={estilosPainel.mutado}>Consultando módulos...</p>
      ) : modulos === null ? (
        <p className={estilosPainel.mutado}>
          Estado não confirmado. Clique no botão Atualizar módulos para consultar novamente.
        </p>
      ) : modulos.length === 0 ? (
        <p className={estilosPainel.mutado}>Nenhum módulo opcional disponível.</p>
      ) : (
        <div className={estilos.lista}>
          {modulos.map((configuracao) => {
            const descricao = descricaoModulo(configuracao.modulo);
            const processando = salvando === configuracao.modulo;

            return (
              <div key={configuracao.modulo} className={estilos.modulo}>
                <div className={estilos.informacoes}>
                  <strong>{descricao.nome}</strong>
                  <p className={estilosPainel.mutado}>{descricao.descricao}</p>
                  <span className={configuracao.habilitado
                    ? estilosPainel.ativo
                    : estilosPainel.inativo}
                  >
                    {configuracao.habilitado ? "Habilitado" : "Desabilitado"}
                  </span>
                </div>
                <button
                  type="button"
                  className={configuracao.habilitado
                    ? estilosPainel.botaoPerigo
                    : estilosPainel.botaoPrincipal}
                  disabled={salvando !== null}
                  onClick={() => void alterar(configuracao)}
                  aria-label={`${configuracao.habilitado ? "Desabilitar" : "Habilitar"} ${descricao.nome}`}
                >
                  {processando
                    ? "Salvando..."
                    : configuracao.habilitado
                      ? "Desabilitar módulo"
                      : "Habilitar módulo"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
