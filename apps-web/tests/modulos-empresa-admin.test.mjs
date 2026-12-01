import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/**
 * Exercita os contratos reais do componente, sem duplicar sua logica.
 *
 * O TypeScript localiza as declaracoes de funcao no TSX e transpila
 * apenas essas funcoes para execucao isolada no Node.js. Isso nao
 * envolve navegador, banco de dados, API nem dependencias adicionais.
 */
const raiz = fileURLToPath(new URL('../', import.meta.url));
const caminhoFonte = new URL(
  '../app/admin-plataforma/empresas/modulos-empresa-admin.tsx',
  import.meta.url,
);
const caminhoPagina = new URL(
  '../app/admin-plataforma/empresas/page.tsx',
  import.meta.url,
);
const fonte = readFileSync(caminhoFonte, 'utf8');
const pagina = readFileSync(caminhoPagina, 'utf8');

const arvore = ts.createSourceFile(
  'modulos-empresa-admin.tsx',
  fonte,
  ts.ScriptTarget.ES2022,
  true,
  ts.ScriptKind.TSX,
);

/**
 * Garante que os testes usem as funcoes realmente implementadas,
 * falhando se a estrutura do componente mudar inesperadamente.
 */
function extrairFuncao(nome) {
  const encontrada = arvore.statements.find(
    (declaracao) =>
      ts.isFunctionDeclaration(declaracao) &&
      declaracao.name?.text === nome,
  );

  assert.ok(encontrada, `Funcao nao encontrada: ${nome}`);
  return encontrada.getText(arvore);
}

const codigos = [
  'ehObjeto',
  'interpretarConsulta',
  'alteracaoConfirmada',
  'descricaoModulo',
].map(extrairFuncao);

const compilado = ts.transpileModule(codigos.join('\n\n'), {
  compilerOptions: {
    module: ts.ModuleKind.None,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

const contratos = runInNewContext(
  `${compilado}\n({ interpretarConsulta, alteracaoConfirmada, descricaoModulo })`,
  Object.create(null),
  { timeout: 2000 },
);

const EMPRESA = '11111111-1111-4111-8111-111111111111';
const OUTRA = '22222222-2222-4222-8222-222222222222';
const MODULO = 'MESAS_COMANDAS';

function resposta(modulos = [{ modulo: MODULO, habilitado: false }]) {
  return { empresaId: EMPRESA, modulos };
}

/** Normaliza resultados do contexto isolado para comparacao confiavel. */
function normalizar(resultado) {
  return JSON.parse(JSON.stringify(resultado));
}

test('consulta aceita modulo inicialmente desabilitado', () => {
  assert.deepEqual(
    normalizar(contratos.interpretarConsulta(resposta(), EMPRESA)),
    [{ modulo: MODULO, habilitado: false }],
  );
});

test('consulta aceita modulo habilitado', () => {
  const modulos = [{ modulo: MODULO, habilitado: true }];
  assert.deepEqual(
    normalizar(contratos.interpretarConsulta(resposta(modulos), EMPRESA)),
    modulos,
  );
});

test('consulta aceita lista de modulos vazia', () => {
  assert.deepEqual(
    normalizar(contratos.interpretarConsulta(resposta([]), EMPRESA)),
    [],
  );
});

test('consulta preserva estados independentes de modulos', () => {
  const modulos = [
    { modulo: MODULO, habilitado: true },
    { modulo: 'OUTRO_MODULO', habilitado: false },
  ];
  assert.deepEqual(
    normalizar(contratos.interpretarConsulta(resposta(modulos), EMPRESA)),
    modulos,
  );
});

const consultasInvalidas = [
  ['resposta nula', null],
  ['resposta sem empresaId', { modulos: [] }],
  ['empresa diferente', { empresaId: OUTRA, modulos: [] }],
  ['modulos ausentes', { empresaId: EMPRESA }],
  ['modulos nao sao array', { empresaId: EMPRESA, modulos: {} }],
  ['item nao e objeto', resposta([null])],
  ['modulo vazio', resposta([{ modulo: '', habilitado: true }])],
  ['modulo nao e texto', resposta([{ modulo: 123, habilitado: true }])],
  ['habilitado como string', resposta([{ modulo: MODULO, habilitado: 'true' }])],
  ['habilitado ausente', resposta([{ modulo: MODULO }])],
  ['identificador duplicado', resposta([
    { modulo: MODULO, habilitado: true },
    { modulo: MODULO, habilitado: false },
  ])],
];

for (const [caso, dados] of consultasInvalidas) {
  test(`consulta rejeita ${caso}`, () => {
    assert.equal(contratos.interpretarConsulta(dados, EMPRESA), null);
  });
}

test('PATCH confirmado com ativacao valida', () => {
  assert.equal(contratos.alteracaoConfirmada({
    empresaId: EMPRESA,
    modulo: MODULO,
    habilitado: true,
    alterado: true,
  }, EMPRESA, MODULO, true), true);
});

test('PATCH confirmado com desativacao valida', () => {
  assert.equal(contratos.alteracaoConfirmada({
    empresaId: EMPRESA,
    modulo: MODULO,
    habilitado: false,
    alterado: true,
  }, EMPRESA, MODULO, false), true);
});

test('PATCH idempotente confirmado quando alterado e false', () => {
  assert.equal(contratos.alteracaoConfirmada({
    empresaId: EMPRESA,
    modulo: MODULO,
    habilitado: true,
    alterado: false,
  }, EMPRESA, MODULO, true), true);
});

const alteracoesInvalidas = [
  ['resposta nula', null],
  ['empresa divergente', { empresaId: OUTRA, modulo: MODULO, habilitado: true, alterado: true }],
  ['modulo divergente', { empresaId: EMPRESA, modulo: 'OUTRO', habilitado: true, alterado: true }],
  ['estado divergente', { empresaId: EMPRESA, modulo: MODULO, habilitado: false, alterado: true }],
  ['alterado ausente', { empresaId: EMPRESA, modulo: MODULO, habilitado: true }],
  ['alterado como string', { empresaId: EMPRESA, modulo: MODULO, habilitado: true, alterado: 'true' }],
];

for (const [caso, dados] of alteracoesInvalidas) {
  test(`PATCH rejeita ${caso}`, () => {
    assert.equal(
      contratos.alteracaoConfirmada(dados, EMPRESA, MODULO, true),
      false,
    );
  });
}

test('descricao amigavel do modulo de Mesas e Comandas', () => {
  assert.equal(contratos.descricaoModulo(MODULO).nome, 'Mesas e Comandas');
});

test('descricao de modulo futuro usa nome generico', () => {
  assert.equal(contratos.descricaoModulo('OUTRO_MODULO').nome, 'OUTRO MODULO');
});

test('integracao seleciona componente por empresaId', () => {
  assert.match(pagina, /<ModulosEmpresaAdmin\s/);
  assert.match(pagina, /key=\{empresaSelecionada\.id\}/);
  assert.match(pagina, /empresaId=\{empresaSelecionada\.id\}/);
});

test('integracao utiliza sessao SaaS e confirmacao humana', () => {
  assert.match(fonte, /CHAVE_ADMIN_TOKEN/);
  assert.match(fonte, /window\.confirm\(/);
  assert.match(fonte, /method:\s*['"]PATCH['"]/);
});
