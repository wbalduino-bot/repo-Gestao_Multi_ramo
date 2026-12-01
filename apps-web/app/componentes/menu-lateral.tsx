"use client";

import { fetchAutenticado } from "./sessao-api";

/**
 * Menu lateral compartilhado do Gestão Comercial Multi-Ramo.
 *
 * Centraliza a navegação, a identificação da empresa e o botão de saída,
 * evitando que Dashboard, Produtos e Vendas mantenham menus diferentes.
 * A proteção das páginas continua sendo responsabilidade de cada tela.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AvisoTrial } from "./aviso-trial";
import { BotaoSair } from "./botao-sair";
import styles from "./menu-lateral.module.css";

type MenuLateralProps = {
  /** Nome obtido da sessão já carregada pela página atual. */
  nomeEmpresa?: string;
};

type ItemMenu = {
  rotulo: string;
  icone: string;
  href?: string;
};

/**
 * Associa a autorizacao ao caminho consultado.
 * Permissoes de outra rota nao liberam o menu atual.
 */
type PermissaoMenu = {
  rota: string;
  autorizada: boolean;
};

// Os módulos futuros permanecem visíveis, mas não são apresentados como links.
const itensPrincipais: ItemMenu[] = [
  { rotulo: "Visão geral", icone: "▦", href: "/dashboard" },
  { rotulo: "Produtos e estoque", icone: "▤", href: "/produtos" },
  // O PDV é a frente de caixa; o histórico permanece em rota própria.
  { rotulo: "PDV", icone: "↗", href: "/pdv" },
  { rotulo: "Histórico de vendas", icone: "▤", href: "/vendas" },
  { rotulo: "Caixa", icone: "▣", href: "/caixa" },
  { rotulo: "Clientes", icone: "♧" },
];

const itensGestao: ItemMenu[] = [
  { rotulo: "Relatórios", icone: "▥" },
  { rotulo: "Usuários", icone: "♙", href: "/usuarios" },
  { rotulo: "Categorias e unidades", icone: "▤", href: "/cadastros-produtos" },
  { rotulo: "Auditoria", icone: "▧", href: "/auditoria" },
  { rotulo: "Configuração fiscal", icone: "§", href: "/configuracao-fiscal" },
  { rotulo: "Recebimentos de compra", icone: "⇩", href: "/recebimentos-compra" },
  { rotulo: "Configurações", icone: "⚙" },
];

export function MenuLateral({
  nomeEmpresa = "Empresa autenticada",
}: MenuLateralProps) {
  const pathname = usePathname();
  const [permissaoUsuarios, setPermissaoUsuarios] =
    useState<PermissaoMenu | null>(null);

  const [permissaoMesas, setPermissaoMesas] =
    useState<PermissaoMenu | null>(null);

  // Uma autorizacao anterior nao vale automaticamente em outra rota.
  const podeGerenciarUsuarios =
    permissaoUsuarios?.rota === pathname &&
    permissaoUsuarios?.autorizada === true;

  const podeAcessarMesas =
    permissaoMesas?.rota === pathname &&
    permissaoMesas?.autorizada === true;

  /**
   * O link de gestão só aparece após validar o perfil no backend.
   * A API continua sendo responsável por impedir acessos indevidos.
   */
  useEffect(() => {
    let ativo = true;
    const token = sessionStorage.getItem("gestao.accessToken");
    if (!token) {
      return;
    }

    const apiUrl = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/$/, "");
    fetchAutenticado(`${apiUrl}/usuarios/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then(async (resposta) => {
        if (!resposta.ok) return null;
        return resposta.json() as Promise<{ perfil?: string }>;
      })
      .then((usuario) => {
        if (!ativo) return;
        setPermissaoUsuarios({
          rota: pathname,
          autorizada:
            usuario?.perfil === "ADMINISTRADOR" ||
            usuario?.perfil === "GERENTE",
        });
      })
      .catch(() => {
        if (ativo) {
          setPermissaoUsuarios({
            rota: pathname,
            autorizada: false,
          });
        }
      });

    return () => { ativo = false; };
  }, [pathname]);

  /**
   * Consulta os módulos liberados para a empresa autenticada.
   *
   * A resposta da API é apenas utilizada para apresentar
   * a navegação. A autorização das operações continua
   * sendo responsabilidade dos guards do backend.
   *
   * Em qualquer falha, o recurso permanece oculto.
   */
  useEffect(() => {
    let ativo = true;
    const controle = new AbortController();

    const token = sessionStorage.getItem("gestao.accessToken");

    if (!token) {
      return () => {
        ativo = false;
        controle.abort();
      };
    }

    const apiUrl = (
      process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001"
    ).replace(/\/$/, "");

    fetchAutenticado(`${apiUrl}/minha-empresa/modulos`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: controle.signal,
    })
      .then(async (resposta) => {
        if (!resposta.ok) {
          throw new Error("Falha na consulta dos módulos.");
        }

        return resposta.json() as Promise<unknown>;
      })
      .then((dados) => {
        if (!ativo) return;

        // Confere o formato da resposta antes de liberar o menu.
        const modulos =
          dados &&
          typeof dados === "object" &&
          "modulos" in dados
            ? dados.modulos
            : null;

        const habilitado =
          Array.isArray(modulos) &&
          modulos.some(
            (item) =>
              item !== null &&
              typeof item === "object" &&
              item.modulo === "MESAS_COMANDAS" &&
              item.habilitado === true,
          );

        setPermissaoMesas({
          rota: pathname,
          autorizada: habilitado,
        });
      })
      .catch(() => {
        if (ativo) {
          setPermissaoMesas({
            rota: pathname,
            autorizada: false,
          });
        }
      });

    // Impede respostas atrasadas de alterarem uma tela posterior.
    return () => {
      ativo = false;
      controle.abort();
    };
  }, [pathname]);

  const empresa = nomeEmpresa.trim() || "Empresa autenticada";
  const inicialEmpresa = empresa.charAt(0).toUpperCase() || "G";

  /**
   * Renderiza os links ativos e os módulos futuros de forma consistente.
   * A rota é comparada com o caminho atual fornecido pelo Next.js.
   */
  function renderizarItem(item: ItemMenu) {
    if (item.href) {
      const ativo = pathname === item.href;

      return (
        <Link
          key={item.rotulo}
          href={item.href}
          className={`${styles.itemMenu} ${
            ativo ? styles.itemAtivo : ""
          }`}
          aria-current={ativo ? "page" : undefined}
        >
          <span className={styles.iconeItem} aria-hidden="true">
            {item.icone}
          </span>
          <span className={styles.textoItem}>{item.rotulo}</span>
        </Link>
      );
    }

    return (
      <span
        key={item.rotulo}
        className={`${styles.itemMenu} ${styles.itemDesabilitado}`}
        aria-disabled="true"
      >
        <span className={styles.iconeItem} aria-hidden="true">
          {item.icone}
        </span>
        <span className={styles.textoItem}>{item.rotulo}</span>
        <small className={styles.emBreve}>Em breve</small>
      </span>
    );
  }

  return (
    <aside className={styles.menuLateral} aria-label="Navegação lateral">
      <Link href="/dashboard" className={styles.marca}>
        <span className={styles.iconeMarca} aria-hidden="true">
          GC
        </span>

        <span className={styles.textoMarca}>
          <strong>GESTÃO</strong>
          <span>COMERCIAL</span>
        </span>
      </Link>

      <div className={styles.empresa}>
        <span className={styles.iconeEmpresa} aria-hidden="true">
          {inicialEmpresa}
        </span>

        <span className={styles.dadosEmpresa}>
          <strong title={empresa}>{empresa}</strong>
          <small>Empresa autenticada</small>
        </span>
      </div>

      <AvisoTrial />

      <nav className={styles.navegacao} aria-label="Menu principal">
        <span className={styles.tituloSecao}>PRINCIPAL</span>

        {itensPrincipais
          .filter((item) => item.href !== "/caixa" || podeGerenciarUsuarios)
          .map(renderizarItem)}

        {podeAcessarMesas &&
          renderizarItem({
            rotulo: "Mesas e Comandas",
            icone: "▦",
            href: "/mesas",
          })}

        <span className={styles.tituloSecao}>GESTÃO</span>

        {itensGestao
          .filter((item) => !["/usuarios", "/auditoria", "/cadastros-produtos", "/configuracao-fiscal", "/recebimentos-compra"].includes(item.href ?? "") || podeGerenciarUsuarios)
          .map(renderizarItem)}
      </nav>

      <footer className={styles.rodape}>
        <div className={styles.ambiente}>
          <span className={styles.pontoOnline} aria-hidden="true" />
          <span>
            {process.env.NODE_ENV === "production"
              ? "Ambiente de produção"
              : "Ambiente de desenvolvimento"}
          </span>
        </div>

        {/* Reutiliza o encerramento de sessão já existente. */}
        <BotaoSair className={styles.botaoSair}>
          Sair da conta ↗
        </BotaoSair>
      </footer>
    </aside>
  );
}
