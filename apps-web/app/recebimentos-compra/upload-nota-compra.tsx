"use client";

import { fetchAutenticado } from "../componentes/sessao-api";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import painel from "../configuracao-fiscal/configuracao-fiscal.module.css";
import styles from "./upload-nota-compra.module.css";

type Props = {
  apiUrl: string;
};

type RespostaUpload = {
  id?: unknown;
  status?: unknown;
};

/**
 * Envia notas de fornecedores para processamento OCR.
 *
 * O backend identifica a empresa pelo JWT e mantém
 * a responsabilidade pela validação do documento.
 *
 * O recebimento do arquivo não movimenta estoque.
 */
export function UploadNotaCompra({ apiUrl }: Props) {
  const router = useRouter();
  const campoArquivo = useRef<HTMLInputElement>(null);

  const [arquivo, setArquivo] = useState<File | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [arrastando, setArrastando] = useState(false);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();

    if (enviando) return;

    setErro("");
    setSucesso("");

    if (!arquivo) {
      setErro("Selecione uma nota fiscal para enviar.");
      return;
    }

    // A validação definitiva do arquivo ocorre no backend.
    const extensao = arquivo.name.split(".").pop()?.toLowerCase();

    if (
      !extensao ||
      !["pdf", "jpg", "jpeg", "png", "webp"].includes(extensao)
    ) {
      setErro("Selecione um arquivo PDF, JPG, PNG ou WebP.");
      return;
    }

    if (arquivo.size === 0) {
      setErro("O arquivo selecionado está vazio.");
      return;
    }

    if (arquivo.size > 20 * 1024 * 1024) {
      setErro("O arquivo não pode ultrapassar 20 MB.");
      return;
    }

    const token = sessionStorage.getItem("gestao.accessToken");

    if (!token) {
      router.replace("/");
      return;
    }

    const dados = new FormData();

    // O endpoint espera exatamente o campo multipart "arquivo".
    dados.append("arquivo", arquivo, arquivo.name);

    setEnviando(true);

    try {
      const resposta = await fetchAutenticado(
        `${apiUrl}/recebimentos-compra/notas/upload`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          body: dados,
        },
      );

      // Não definir Content-Type manualmente.
      // O navegador adiciona o boundary do multipart.
      if (resposta.status === 401) {
        sessionStorage.removeItem("gestao.accessToken");
        sessionStorage.removeItem("gestao.usuario");
        router.replace("/");
        return;
      }

      if (resposta.status === 403) {
        setErro("Seu perfil não permite enviar notas fiscais.");
        return;
      }

      if (resposta.status === 409) {
        setErro("Este arquivo já foi enviado para esta empresa.");
        return;
      }

      if (resposta.status === 413) {
        setErro("O arquivo excede o tamanho permitido.");
        return;
      }

      if (resposta.status === 503) {
        setErro(
          "O envio de notas está indisponível neste ambiente. " +
          "Verifique a configuração do servidor.",
        );
        return;
      }

      if (!resposta.ok) {
        setErro(
          "O servidor não aceitou o documento. " +
          "Confira o arquivo antes de tentar novamente.",
        );
        return;
      }

      const retorno = (await resposta.json()) as RespostaUpload;

      // O endpoint confirma apenas o registro PENDENTE,
      // não a conclusão do processamento OCR.
      if (
        typeof retorno?.id !== "string" ||
        !retorno.id ||
        retorno.status !== "PENDENTE"
      ) {
        setErro("O servidor retornou uma resposta inesperada.");
        return;
      }

      setSucesso(
        "Arquivo recebido. Aguardando processamento OCR. " +
        "Após o processamento, atualize as notas do Agente GC " +
        "para iniciar a conferência.",
      );

      setArquivo(null);

      if (campoArquivo.current) {
        campoArquivo.current.value = "";
      }
    } catch {
      setErro(
        "Não foi possível enviar o arquivo. " +
        "Verifique a conexão e tente novamente.",
      );
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section
      className={`${painel.cartao} ${styles.cartaoUpload}`}
      aria-labelledby="titulo-upload-nota"
    >
      <div className={styles.cabecalho}>
        <span className={styles.iconeTitulo} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M7 3h7l4 4v14H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
            <path d="M14 3v5h5M9 13h6M9 17h6" />
          </svg>
        </span>

        <div>
          <h2 id="titulo-upload-nota">
            Enviar nota fiscal de compra
          </h2>
          <p id="descricao-upload-nota">
            Envie o documento do fornecedor em PDF, JPG,
            PNG ou WebP, com até 20 MB.
          </p>
        </div>
      </div>

      <form onSubmit={(evento) => void enviar(evento)}>
        <div className={styles.seletor}>
          <input
            ref={campoArquivo}
            className={styles.campoArquivo}
            id="arquivo-upload-nota"
            type="file"
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            aria-describedby="descricao-upload-nota"
            disabled={enviando}
            onChange={(evento) => {
              setArquivo(evento.target.files?.[0] ?? null);
              setErro("");
              setSucesso("");
            }}
          />

          <label
            htmlFor="arquivo-upload-nota"
            className={`${styles.areaArquivo} ${
              arrastando ? styles.areaArrastando : ""
            } ${enviando ? styles.areaDesabilitada : ""}`}
            onDragOver={(evento) => {
              evento.preventDefault();
              if (!enviando) setArrastando(true);
            }}
            onDragLeave={(evento) => {
              evento.preventDefault();
              setArrastando(false);
            }}
            onDrop={(evento) => {
              evento.preventDefault();
              setArrastando(false);

              if (enviando) return;

              const selecionado =
                evento.dataTransfer.files?.[0] ?? null;

              setArquivo(selecionado);
              setErro("");
              setSucesso("");

              if (campoArquivo.current) {
                campoArquivo.current.value = "";
              }
            }}
          >
            <span className={styles.iconeNuvem} aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M7 18H6a4 4 0 0 1-.5-7.97A6.5 6.5 0 0 1 18 8.5a4.5 4.5 0 0 1 0 9H17" />
                <path d="M12 20V11m-4 4 4-4 4 4" />
              </svg>
            </span>

            <strong>
              Arraste o arquivo aqui ou clique para selecionar
            </strong>

            <span className={styles.dicaArquivo}>
              PDF, JPG, PNG ou WebP • até 20 MB
            </span>
          </label>
        </div>

        {arquivo && (
          <div className={styles.arquivoSelecionado}>
            <span className={styles.iconeDocumento} aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M7 3h7l4 4v14H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
                <path d="M14 3v5h5M9 13h6M9 17h6" />
              </svg>
            </span>

            <div className={styles.dadosArquivo}>
              <strong>{arquivo.name}</strong>
              <span>
                {arquivo.name.split(".").pop()?.toUpperCase()}
                {" • "}
                {new Intl.NumberFormat("pt-BR", {
                  maximumFractionDigits: 1,
                }).format(arquivo.size / (1024 * 1024))}
                {" MB"}
              </span>
            </div>

            <button
              type="button"
              className={styles.removerArquivo}
              aria-label="Remover arquivo selecionado"
              title="Remover arquivo"
              disabled={enviando}
              onClick={() => {
                setArquivo(null);
                setErro("");
                setSucesso("");

                if (campoArquivo.current) {
                  campoArquivo.current.value = "";
                }
              }}
            >
              ×
            </button>
          </div>
        )}

        <button
          type="submit"
          className={styles.botaoEnviar}
          disabled={enviando || !arquivo}
        >
          {enviando ? "Enviando arquivo…" : "↑  Enviar nota fiscal"}
        </button>
      </form>

      {erro && (
        <p className={styles.mensagemErro} role="alert">
          {erro}
        </p>
      )}

      {sucesso && (
        <p className={styles.mensagemSucesso} role="status">
          {sucesso}
        </p>
      )}

      <p className={styles.avisoConferencia}>
        O envio não confirma a entrada no estoque.
        A nota deverá ser processada e conferida.
      </p>
    </section>
  );
}
