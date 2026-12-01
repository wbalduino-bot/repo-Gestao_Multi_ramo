"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { useRef, useState } from "react";
import styles from "./abrir-comanda.module.css";

const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
).replace(/\/$/, "");

type Props = {
  mesaId: string;
  numero: number;
  ativa: boolean;
  ocupada: boolean;
  onComandaAberta: () => void;
};

/**
 * Permite abrir uma comanda somente após confirmação.
 *
 * O backend é responsável por validar empresa, usuário,
 * habilitação do módulo e disponibilidade da mesa.
 */
export function AbrirComanda({
  mesaId,
  numero,
  ativa,
  ocupada,
  onComandaAberta,
}: Props) {
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const envioEmAndamento = useRef(false);

  /**
   * Envia uma única solicitação de abertura.
   *
   * Não repete automaticamente operações POST quando
   * existe dúvida sobre a resposta do servidor.
   */
  async function confirmarAbertura() {
    if (
      envioEmAndamento.current ||
      !confirmando ||
      !ativa ||
      ocupada
    ) {
      return;
    }

    setErro("");

    const token = sessionStorage.getItem("gestao.accessToken");

    if (!token) {
      setErro("Sessão não encontrada. Entre novamente.");
      return;
    }

    envioEmAndamento.current = true;
    setEnviando(true);

    try {
      const resposta = await fetchAutenticado(
        `${API_URL}/mesas/${encodeURIComponent(mesaId)}/comandas`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          cache: "no-store",
        },
      );

      if (!resposta.ok) {
        if (resposta.status === 409) {
          setErro(
            "Esta mesa não está disponível para uma nova comanda. Atualize as mesas.",
          );
        } else if (resposta.status === 404) {
          setErro(
            "Mesa não encontrada nesta empresa. Atualize as mesas.",
          );
        } else if (resposta.status === 401) {
          setErro("Sessão expirada. Entre novamente.");
        } else if (resposta.status === 403) {
          setErro(
            "Acesso não autorizado. Verifique suas permissões e o módulo.",
          );
        } else {
          setErro(
            "Abertura não confirmada. Atualize as mesas antes de tentar novamente.",
          );
        }

        return;
      }

      const dados: unknown = await resposta
        .json()
        .catch(() => null);

      /*
       * Confere os identificadores e o estado retornados
       * antes de informar que a abertura foi concluída.
       */
      if (
        !dados ||
        typeof dados !== "object" ||
        !("id" in dados) ||
        typeof dados.id !== "string" ||
        !dados.id ||
        !("mesaId" in dados) ||
        dados.mesaId !== mesaId ||
        !("status" in dados) ||
        dados.status !== "ABERTA"
      ) {
        setErro(
          "Resposta inesperada. Atualize as mesas para verificar a comanda.",
        );
        return;
      }

      setConfirmando(false);
      onComandaAberta();
    } catch {
      setErro(
        "Não foi possível confirmar a abertura. Atualize as mesas antes de reenviar.",
      );
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  // Não permite abrir comanda em mesa inativa ou ocupada.
  if (!ativa || ocupada) {
    return null;
  }

  return (
    <div className={styles.acoes}>
      {!confirmando ? (
        <button
          type="button"
          className={styles.botaoAbrir}
          onClick={() => {
            setErro("");
            setConfirmando(true);
          }}
        >
          Abrir comanda
        </button>
      ) : (
        <div className={styles.confirmacao}>
          <p>Deseja abrir uma comanda para a Mesa {numero}?</p>

          <div className={styles.botoes}>
            <button
              type="button"
              className={styles.botaoConfirmar}
              disabled={enviando}
              onClick={() => void confirmarAbertura()}
            >
              {enviando ? "Abrindo..." : "Confirmar abertura"}
            </button>

            <button
              type="button"
              className={styles.botaoCancelar}
              disabled={enviando}
              onClick={() => {
                setErro("");
                setConfirmando(false);
              }}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {erro && (
        <p className={styles.erro} role="alert">
          {erro}
        </p>
      )}
    </div>
  );
}
