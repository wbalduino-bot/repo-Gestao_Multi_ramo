/** Gerenciador de sessão compartilhado. O refresh nunca é acessível ao JavaScript.
 * O JWT permanece em sessionStorage nesta etapa para compatibilidade com todos os módulos.
 * A identidade estável é o SID, não o texto do JWT que muda a cada renovação.
 */
const API = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/$/, '');
export type EscopoSessao = 'empresa' | 'admin';
const chaves = { empresa: ['gestao.accessToken', 'gestao.usuario'], admin: ['gestao.admin.accessToken', 'gestao.admin.usuario'] } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DadosSessao = { sid: string; sub: string; exp: number; sessaoExp: number; tipo?: string; empresaId?: string; perfil?: string };

/** A leitura do JWT serve apenas para coordenar o cliente; a autorização é feita no servidor. */
export function dadosSessao(token: string | null): DadosSessao | null {
  if (!token) return null;
  try {
    const parte = token.split('.')[1];
    const d = JSON.parse(atob(parte.replace(/-/g, '+').replace(/_/g, '/'))) as DadosSessao;
    if (typeof d.sid !== 'string' || !UUID.test(d.sid) || typeof d.sub !== 'string' || !d.sub || !Number.isSafeInteger(d.exp) || !Number.isSafeInteger(d.sessaoExp) || d.exp > d.sessaoExp) return null;
    if (d.tipo === 'ADMIN_PLATAFORMA') return d.empresaId === undefined ? d : null;
    if (d.tipo !== undefined || typeof d.empresaId !== 'string' || typeof d.perfil !== 'string') return null;
    return d;
  } catch { return null; }
}

export function mesmaSessao(a: string | null, b: string | null): boolean {
  const x = dadosSessao(a), y = dadosSessao(b);
  return !!x && !!y && x.sid === y.sid && x.sub === y.sub && x.tipo === y.tipo && x.empresaId === y.empresaId && x.perfil === y.perfil && x.sessaoExp === y.sessaoExp;
}

let ultimaAtividade = 0;
export function marcarAtividade(evento: Event): void {
  if (evento.isTrusted) ultimaAtividade = Date.now();
}
function atividadeRecente(): boolean { return Date.now() - ultimaAtividade < 60000; }
function cabecalhosAtividade(): Record<string, string> { return atividadeRecente() ? { 'X-GC-Atividade': '1' } : {}; }

function tokenAtual(escopo: EscopoSessao): string | null { return sessionStorage.getItem(chaves[escopo][0]); }
function escopoToken(d: DadosSessao): EscopoSessao { return d.tipo === 'ADMIN_PLATAFORMA' ? 'admin' : 'empresa'; }

function respostaErro(status: number, message: string): Response {
  return new Response(JSON.stringify({ statusCode: status, message }), { status, headers: { 'Content-Type': 'application/json' } });
}

function expirar(escopo: EscopoSessao, token: string): void {
  // Uma resposta antiga não pode remover a sessão recém-iniciada de outro operador.
  const atual = tokenAtual(escopo);
  if (atual !== token && !mesmaSessao(atual, token)) return;
  sessionStorage.removeItem(chaves[escopo][0]);
  sessionStorage.removeItem(chaves[escopo][1]);
  // Não apaga carrinhos persistidos, chaves de idempotência ou recebimentos pendentes.
  window.dispatchEvent(new CustomEvent('gc:sessao-encerrada', { detail: escopo }));
}

const emAndamento = new Map<string, Promise<Response | null>>();
async function comTrava<T>(sid: string, fn: () => Promise<T>): Promise<T> {
  // Web Locks serializa abas do mesmo navegador; sem suporte, não se simula exclusão mútua.
  if (!navigator.locks) throw new Error('Navegador sem suporte ao controle seguro de sessão. Use Edge ou Chrome atualizado em HTTPS/localhost.');
  return navigator.locks.request(`gc-sessao-${sid}`, fn);
}

/** Retorna null se a sessão foi renovada; falhas HTTP são preservadas. */
function renovar(escopo: EscopoSessao, original: string, forcar = false): Promise<Response | null> {
  const d = dadosSessao(original);
  if (!d) return Promise.resolve(respostaErro(401, 'Sessão inválida. Entre novamente.'));
  const existente = emAndamento.get(d.sid);
  if (existente) return existente.then(r => r?.clone() ?? null);
  const tarefa = comTrava(d.sid, async () => {
    const atual = tokenAtual(escopo);
    if (!mesmaSessao(atual, original)) return respostaErro(409, 'A sessão mudou. Consulte novamente.');
    const dados = dadosSessao(atual)!;
    if ((!forcar || atual !== original) && dados.exp > Date.now() / 1000 + 60) return null;
    const resposta = await fetch(`${API}/auth/sessao/renovar`, { method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'X-GC-Sessao': dados.sid, ...cabecalhosAtividade() } });
    if (!mesmaSessao(tokenAtual(escopo), original)) return respostaErro(409, 'A sessão mudou. Consulte novamente.');
    if (!resposta.ok) {
      if (resposta.status === 401) expirar(escopo, original);
      return resposta;
    }
    const corpo: unknown = await resposta.json();
    const token = corpo && typeof corpo === 'object' && 'accessToken' in corpo ? corpo.accessToken : null;
    if (typeof token !== 'string' || !mesmaSessao(original, token) || (dadosSessao(token)?.exp ?? 0) <= Date.now() / 1000) return respostaErro(503, 'Resposta de renovação inválida.');
    sessionStorage.setItem(chaves[escopo][0], token);
    return null;
  }).finally(() => { emAndamento.delete(d.sid); });
  emAndamento.set(d.sid, tarefa);
  return tarefa.then(r => r?.clone() ?? null);
}

/** Substitui apenas o Bearer da MESMA sessão e nunca repete POST/PATCH/PUT/DELETE. */
export const fetchAutenticado: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, window.location.href);
  const base = new URL(API, window.location.href);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const auth = headers.get('Authorization');
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')) {
    if (auth) throw new Error('Credencial não pode ser enviada a um destino externo.');
    return fetch(input, init);
  }
  if (!auth?.startsWith('Bearer ')) return fetch(input, init);
  const original = auth.slice(7);
  const d = dadosSessao(original);
  if (!d) {
    // JWTs anteriores à implantação não possuem SID e não podem ser renovados.
    for (const escopo of ['empresa', 'admin'] as const) if (tokenAtual(escopo) === original) expirar(escopo, original);
    return respostaErro(401, 'Sessão antiga ou inválida. Entre novamente.');
  }
  const escopo = escopoToken(d);
  const metodo = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (!mesmaSessao(tokenAtual(escopo), original)) return respostaErro(409, 'A sessão mudou. Consulte novamente.');
  if (dadosSessao(tokenAtual(escopo))!.exp <= Date.now() / 1000 + 60) {
    const falha = await renovar(escopo, original);
    if (falha) return falha;
  }
  async function enviar(): Promise<Response> {
    const atual = tokenAtual(escopo);
    if (!mesmaSessao(atual, original)) return respostaErro(409, 'A sessão mudou. Consulte novamente.');
    if (init?.signal?.aborted || (input instanceof Request && input.signal.aborted)) throw new DOMException('Consulta cancelada.', 'AbortError');
    headers.set('Authorization', `Bearer ${atual}`);
    headers.delete('X-GC-Atividade');
    if (atividadeRecente()) headers.set('X-GC-Atividade', '1');
    const r = await fetch(input, { ...init, headers, redirect: 'error' });
    return mesmaSessao(tokenAtual(escopo), original) ? r : respostaErro(409, 'A sessão mudou. Consulte novamente.');
  }
  let resposta = await enviar();
  // Apenas leituras podem ser repetidas após expiração em trânsito. Escritas ficam para recuperação explícita.
  if (resposta.status === 401 && (metodo === 'GET' || metodo === 'HEAD') && mesmaSessao(tokenAtual(escopo), original) && (dadosSessao(tokenAtual(escopo))?.exp ?? 0) <= Date.now() / 1000 + 60) {
    const falha = await renovar(escopo, original, true);
    if (falha) return falha;
    resposta = await enviar();
  }
  if (resposta.status === 401) {
    // Se uma escrita encontrou expiração em trânsito, não repete nem remove uma sessão ainda renovável.
    const exp = dadosSessao(tokenAtual(escopo))?.exp ?? 0;
    if (metodo === 'GET' || metodo === 'HEAD' || exp > Date.now() / 1000 + 60) expirar(escopo, original);
    else return respostaErro(503, 'A sessão precisa ser renovada. Consulte a operação pendente antes de repetir.');
  }
  return resposta;
};

/** Só confirma logout após revogar a sessão no servidor; falha de rede não é sucesso. */
export async function sairSessao(escopo: EscopoSessao): Promise<void> {
  const token = tokenAtual(escopo);
  if (!token) return;
  const d = dadosSessao(token);
  if (d) {
    await comTrava(d.sid, async () => {
      if (!mesmaSessao(tokenAtual(escopo), token)) return;
      const resposta = await fetch(`${API}/auth/sessao/sair`, { method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'X-GC-Sessao': d.sid } });
      if (!resposta.ok) throw new Error('Não foi possível confirmar o encerramento da sessão. Tente novamente.');
    });
  }
  if (tokenAtual(escopo) === token || mesmaSessao(tokenAtual(escopo), token)) {
    sessionStorage.removeItem(chaves[escopo][0]);
    sessionStorage.removeItem(chaves[escopo][1]);
  }
}
