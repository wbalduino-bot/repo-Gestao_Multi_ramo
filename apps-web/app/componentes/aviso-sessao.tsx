'use client';
import { Suspense, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { dadosSessao, marcarAtividade, type EscopoSessao } from './sessao-api';

/** Informa a expiração absoluta sem simular atividade no monitor de produção. */
function ConteudoAvisoSessao() {
  const pathname = usePathname() ?? '';
  const admin = pathname.startsWith('/admin-plataforma');
  const login = pathname === '/' || pathname === '/admin-plataforma';
  const [mensagem, setMensagem] = useState('');
  useEffect(() => {
    function atualizar() {
      const d = dadosSessao(sessionStorage.getItem(admin ? 'gestao.admin.accessToken' : 'gestao.accessToken'));
      const restante = d ? d.sessaoExp - Date.now() / 1000 : null;
      setMensagem(restante === null && !login ? 'Sessão encerrada. Entre novamente para continuar.' : restante !== null && restante <= 300 ? (restante <= 0 ? 'Sessão encerrada. Entre novamente para continuar.' : 'Sua sessão atingirá o limite de duração em até 5 minutos. Conclua a operação em andamento.') : '');
    }
    function encerrada(e: Event) {
      if ((e as CustomEvent<EscopoSessao>).detail === (admin ? 'admin' : 'empresa')) setMensagem('Sessão encerrada. Entre novamente para continuar.');
    }
    window.addEventListener('pointerdown', marcarAtividade, { passive: true });
    window.addEventListener('keydown', marcarAtividade);
    window.addEventListener('gc:sessao-encerrada', encerrada);
    const timer = window.setInterval(atualizar, 15000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', marcarAtividade);
      window.removeEventListener('keydown', marcarAtividade);
      window.removeEventListener('gc:sessao-encerrada', encerrada);
    };
  }, [admin, login, pathname]);
  if (!mensagem || login) return null;
  return <aside role="alert" style={{ position: 'fixed', zIndex: 1000, top: 8, right: 16, maxWidth: 440, padding: 12, borderRadius: 8, background: '#fff3cd', color: '#664d03', border: '1px solid #ffe69c' }}>
    {mensagem} {mensagem.startsWith('Sessão encerrada') && <a href={admin ? '/admin-plataforma' : '/'}>Entrar novamente</a>}
  </aside>;
}

/** Isola a leitura da rota dinâmica, disponível somente no navegador,
 * sem bloquear a pré-renderização das demais telas do sistema. */
export function AvisoSessao() {
  return <Suspense fallback={null}><ConteudoAvisoSessao /></Suspense>;
}
