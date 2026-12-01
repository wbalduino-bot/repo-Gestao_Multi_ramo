import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Executa o gerenciador real num navegador simulado, sem acessar uma API.
const fonte = readFileSync(new URL('../app/componentes/sessao-api.ts', import.meta.url), 'utf8');
const codigo = ts.transpileModule(fonte, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const sid = '11111111-1111-4111-8111-111111111111';
const outroSid = '22222222-2222-4222-8222-222222222222';
const agora = Math.floor(Date.now()/1000);
function token(extra = {}) { return `header.${Buffer.from(JSON.stringify({ sid, sub:'usuario-a', empresaId:'empresa-a', perfil:'CAIXA', exp:agora+10, sessaoExp:agora+43200, ...extra })).toString('base64url')}.assinatura`; }
const anterior = token();
const novo = token({ exp:agora+900 });
const url = 'http://localhost:3001/vendas';
function montar(responder) {
  const mapa = new Map([['gestao.accessToken', anterior], ['gestao.venda.pendente.v1.empresa-a.usuario-a', 'PENDENTE']]);
  const chamadas = [], eventos = [];
  const sessionStorage = { getItem:k=>mapa.get(k)??null, setItem:(k,v)=>mapa.set(k,v), removeItem:k=>mapa.delete(k) };
  const exports = {};
  const contexto = { exports, process:{env:{NEXT_PUBLIC_API_URL:'http://localhost:3001'}}, URL, Request, Response, Headers, AbortSignal, DOMException, atob, Date, Map, CustomEvent:class {constructor(type,opts){this.type=type;this.detail=opts.detail;}}, window:{location:{href:'http://localhost:3000/pdv'},dispatchEvent:e=>eventos.push(e)}, sessionStorage, navigator:{locks:{request:async(_nome,fn)=>fn()}}, fetch:async(u,op)=>{chamadas.push([String(u),op]);return responder(String(u),op);}};
  runInNewContext(codigo, contexto);
  return {api:exports,mapa,chamadas,eventos};
}
const op = (method='GET', t=anterior) => ({method,headers:{Authorization:`Bearer ${t}`}});
const json = (v,status=200) => new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});

test('reconhece renovação da mesma sessão e recusa outro usuário, SID ou empresa', () => {
  const {api}=montar(()=>{throw Error('sem rede');});
  assert.equal(api.mesmaSessao(anterior,novo),true);
  for(const x of [null, 'invalido', token({sid:outroSid}), token({sub:'outro'}), token({empresaId:'outra'}), token({perfil:'GERENTE'}), token({sessaoExp:agora+10000})]) assert.equal(api.mesmaSessao(anterior,x),false);
});
test('renova antes de uma venda e envia o POST uma única vez com o novo JWT',async()=>{
  const {api,mapa,chamadas}=montar(u=>u.endsWith('/renovar')?json({accessToken:novo}):json({id:'venda'}));
  assert.equal((await api.fetchAutenticado(url,op('POST'))).status,200);
  assert.equal(chamadas.length,2);assert.equal(chamadas[0][1].credentials,'include');
  assert.equal(chamadas[1][1].headers.get('Authorization'),`Bearer ${novo}`);
  assert.equal(mapa.get('gestao.accessToken'),novo);
});
test('requisições paralelas na mesma aba compartilham uma renovação',async()=>{
  const {api,chamadas}=montar(async u=>u.endsWith('/renovar')?json({accessToken:novo}):json({}));
  await Promise.all([api.fetchAutenticado(url,op()),api.fetchAutenticado(url,op())]);
  assert.equal(chamadas.filter(([u])=>u.endsWith('/renovar')).length,1);
  assert.equal(chamadas.filter(([u])=>u.endsWith('/vendas')).length,2);
});
test('refresh indisponível não envia a venda nem apaga a operação pendente',async()=>{
  const {api,mapa,chamadas}=montar(()=>json({},503));
  assert.equal((await api.fetchAutenticado(url,op('POST'))).status,503);
  assert.equal(chamadas.length,1);assert.equal(mapa.get('gestao.accessToken'),anterior);assert.equal(mapa.get('gestao.venda.pendente.v1.empresa-a.usuario-a'),'PENDENTE');
});
test('sessão revogada não envia a venda e preserva a recuperação comercial',async()=>{
  const {api,mapa,chamadas,eventos}=montar(()=>json({},401));
  assert.equal((await api.fetchAutenticado(url,op('POST'))).status,401);
  assert.equal(chamadas.length,1);assert.equal(mapa.has('gestao.accessToken'),false);assert.equal(mapa.get('gestao.venda.pendente.v1.empresa-a.usuario-a'),'PENDENTE');assert.equal(eventos.length,1);
});
test('uma escrita que retorna 401 nunca é repetida automaticamente',async()=>{
  const {api,mapa,chamadas}=montar(u=>u.endsWith('/renovar')?json({accessToken:novo}):json({},401));
  await api.fetchAutenticado(url,op('POST'));
  assert.equal(chamadas.filter(([u])=>u.endsWith('/vendas')).length,1);
  assert.equal(mapa.get('gestao.venda.pendente.v1.empresa-a.usuario-a'),'PENDENTE');
});
test('troca de operador durante refresh não transmite a escrita nem substitui a identidade',async()=>{
  let mapa; const outro = token({sid:outroSid,sub:'operador-b',exp:agora+900});
  const ambiente=montar(()=>{mapa.set('gestao.accessToken',outro);return json({accessToken:novo});});mapa=ambiente.mapa;
  assert.equal((await ambiente.api.fetchAutenticado(url,op('POST'))).status,409);
  assert.equal(ambiente.chamadas.length,1);assert.equal(mapa.get('gestao.accessToken'),outro);
});
test('não transmite credenciais a destinos externos',async()=>{
  const {api,chamadas}=montar(()=>json({}));
  await assert.rejects(()=>api.fetchAutenticado('https://externo.example/vendas',op()));assert.equal(chamadas.length,0);
});
test('logout aguarda confirmação do servidor e não apaga a operação pendente',async()=>{
  const {api,mapa,chamadas}=montar(()=>new Response(null,{status:204}));
  await api.sairSessao('empresa');assert.equal(chamadas.length,1);assert.equal(mapa.has('gestao.accessToken'),false);assert.equal(mapa.get('gestao.venda.pendente.v1.empresa-a.usuario-a'),'PENDENTE');
});
test('logout indisponível não se apresenta como revogação confirmada',async()=>{
  const {api,mapa}=montar(()=>json({},503));await assert.rejects(()=>api.sairSessao('empresa'));assert.equal(mapa.get('gestao.accessToken'),anterior);
});
