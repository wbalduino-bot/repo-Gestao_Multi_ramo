"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./cadastro-mesa.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

type Props = {
  onCadastrada: () => void;
};

/**
 * Cadastro de mesas para administradores e gerentes.
 *
 * A consulta de perfil controla somente a interface.
 * O backend continua validando JWT, perfil e modulo.
 */
export function CadastroMesa({ onCadastrada }: Props) {
  const [permitido, setPermitido] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [numero, setNumero] = useState("");
  const [nome, setNome] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const envioEmAndamento = useRef(false);

  useEffect(() => {
    const controlador = new AbortController();
    let ativo = true;
    const token = sessionStorage.getItem("gestao.accessToken");

    if (token) {
      fetchAutenticado(`${API_URL}/usuarios/me`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: controlador.signal,
      })
        .then(async (resposta) => {
          if (!resposta.ok) return null;
          return (await resposta.json()) as unknown;
        })
        .then((dados) => {
          if (!ativo) return;

          const perfil =
            dados && typeof dados === "object" && "perfil" in dados
              ? dados.perfil
              : null;

          setPermitido(
            perfil === "ADMINISTRADOR" || perfil === "GERENTE",
          );
        })
        .catch(() => {
          if (ativo) setPermitido(false);
        });
    }

    return () => {
      ativo = false;
      controlador.abort();
    };
  }, []);

  /** Envia somente numero e nome opcional para a API real. */
  async function cadastrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();

    if (envioEmAndamento.current || !permitido) return;

    setErro("");

    const numeroNormalizado = numero.trim();
    const numeroMesa = Number(numeroNormalizado);
    const nomeMesa = nome.trim();

    if (
      !/^\d+$/.test(numeroNormalizado) ||
      !Number.isInteger(numeroMesa) ||
      numeroMesa < 1 ||
      numeroMesa > 9999
    ) {
      setErro("Informe um numero inteiro entre 1 e 9999.");
      return;
    }

    if (nomeMesa.length > 80) {
      setErro("O nome pode ter no maximo 80 caracteres.");
      return;
    }

    const token = sessionStorage.getItem("gestao.accessToken");

    if (!token) {
      setErro("Sessao nao encontrada. Entre novamente.");
      return;
    }

    envioEmAndamento.current = true;
    setSalvando(true);

    try {
      const resposta = await fetchAutenticado(`${API_URL}/mesas`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          numero: numeroMesa,
          ...(nomeMesa ? { nome: nomeMesa } : {}),
        }),
      });

      const dados: unknown = await resposta.json().catch(() => null);

      if (!resposta.ok) {
        if (resposta.status === 409) {
          setErro("Ja existe uma mesa com esse numero nesta empresa.");
        } else if (resposta.status === 401) {
          setErro("Sessao expirada. Entre novamente.");
        } else if (resposta.status === 403) {
          setErro("Voce nao possui permissao para cadastrar mesas.");
        } else if (resposta.status === 400) {
          setErro("Dados invalidos. Confira numero e nome.");
        } else {
          setErro(
            "Cadastro nao confirmado. Atualize a lista antes de tentar novamente.",
          );
        }
        return;
      }

      /*
       * Uma resposta inesperada nao autoriza novo envio
       * automatico: a gravacao pode ter sido realizada.
       */
      if (
        !dados ||
        typeof dados !== "object" ||
        !("id" in dados) ||
        typeof dados.id !== "string" ||
        dados.id.length === 0
      ) {
        setErro(
          "Resposta inesperada. Atualize a lista antes de tentar novamente.",
        );
        return;
      }

      setNumero("");
      setNome("");
      setAberto(false);
      onCadastrada();
    } catch {
      /*
       * Nao repetir automaticamente um POST quando
       * nao sabemos se o servidor gravou a mesa.
       */
      setErro(
        "Nao foi possivel confirmar o cadastro. Consulte a lista antes de reenviar.",
      );
    } finally {
      envioEmAndamento.current = false;
      setSalvando(false);
    }
  }

  // Perfis operacionais nao recebem controles de cadastro.
  if (!permitido) return null;

  return (
    <section className={styles.painel} aria-label="Cadastro de mesas">
      <div className={styles.cabecalho}>
        <div>
          <h2>Cadastro de mesas</h2>
          <p>Organize as mesas do seu estabelecimento.</p>
        </div>

        <button
          type="button"
          className={styles.botaoAlternar}
          disabled={salvando}
          onClick={() => {
            setErro("");
            setAberto((anterior) => !anterior);
          }}
        >
          {aberto ? "Cancelar" : "Cadastrar mesa"}
        </button>
      </div>

      {aberto && (
        <form className={styles.formulario} onSubmit={cadastrar}>
          <label>
            Numero da mesa
            <input
              type="number"
              min={1}
              max={9999}
              step={1}
              required
              value={numero}
              onChange={(evento) => setNumero(evento.target.value)}
              disabled={salvando}
              placeholder="Ex.: 1"
            />
          </label>

          <label>
            Identificacao opcional
            <input
              type="text"
              maxLength={80}
              value={nome}
              onChange={(evento) => setNome(evento.target.value)}
              disabled={salvando}
              placeholder="Ex.: Salao principal"
            />
          </label>

          <button
            type="submit"
            className={styles.botaoSalvar}
            disabled={salvando}
          >
            {salvando ? "Salvando..." : "Salvar mesa"}
          </button>
        </form>
      )}

      {erro && <p className={styles.erro} role="alert">{erro}</p>}
    </section>
  );
}
