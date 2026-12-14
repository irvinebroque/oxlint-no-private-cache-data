import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import plugin, { rule } from '../src/index.mjs';

const root = resolve(import.meta.dirname, '..');
const oxlintBin =
  process.env.OXLINT_BIN ??
  (existsSync(join(root, 'node_modules/.bin/oxlint'))
    ? join(root, 'node_modules/.bin/oxlint')
    : 'oxlint');

function lintCases(t, cases) {
  const dir = mkdtempSync(join(tmpdir(), 'oxlint-no-private-cache-data-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, '.oxlintrc.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      categories: { correctness: 'off' },
      jsPlugins: [join(root, 'src/index.mjs')],
      rules: {
        'oxlint-no-private-cache-data/no-private-cache-data': 'error',
      },
    }),
  );
  const files = [];
  for (let i = 0; i < cases.length; i++) {
    const file = `case-${i}.ts`;
    writeFileSync(join(dir, file), cases[i].code);
    files.push(file);
  }
  const result = spawnSync(oxlintBin, ['-c', configPath, '-f', 'json', '--', ...files], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.ok([0, 1].includes(result.status), result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  const byFile = new Map(files.map((file) => [file, []]));
  for (const diag of parsed.diagnostics) {
    assert.equal(diag.code, 'oxlint-no-private-cache-data(no-private-cache-data)');
    const list = byFile.get(diag.filename);
    assert.ok(list, `Unexpected file in diagnostics: ${diag.filename}`);
    list.push(diag);
  }
  return files.map((file, i) => ({
    ...cases[i],
    diagnostics: byFile.get(file),
  }));
}

test('exports plugin metadata and standalone rule', () => {
  assert.equal(plugin.meta.name, 'oxlint-no-private-cache-data');
  assert.equal(plugin.rules['no-private-cache-data'], rule);
});

test('flags private credentials and Set-Cookie written to shared caches', (t) => {
  const results = lintCases(t, [
    {
      name: 'caches.open().put() with raw cookie in body',
      code: "async function f() { const bucket = await caches.open('items'); bucket.put(key, new Response(req.headers.get('cookie'))); }",
    },
    {
      name: 'globalThis.caches.open().put() with Set-Cookie tuple header',
      code: "async function f() { const jar = globalThis.caches; const bucket = await jar.open(name); bucket.put(k, new Response('ok', { headers: [['set-cookie', 'x']] })); }",
    },
    {
      name: 'globalThis.caches.default.put() with cloned Response carrying new Headers Set-Cookie',
      code: "const output = new Response('ok', { headers: new Headers({ 'Set-Cookie': 'value' }) }); globalThis.caches.default.put(url, output.clone());",
    },
    {
      name: 'aliased caches.default.put() with mixed-case Cookie header',
      code: "const shared = caches.default; const secret = req.headers.get('cOoKiE'); shared.put(key, new Response(secret));",
    },
    {
      name: 'caches.default.put() with Response.json containing authorization header',
      code: "const data = { token: request.headers.get('authorization') }; const response = Response.json(data); caches.default.put(key, response);",
    },
    {
      name: 'caches.default.put() with Set-Cookie object header',
      code: "caches.default.put(key, new Response('ok', { headers: { 'Set-Cookie': 'session' } }));",
    },
    {
      name: 'caches.default.put() with JSON.stringify wrapping proxy-authorization',
      code: "const payload = JSON.stringify({ auth: req.headers.get('Proxy-Authorization') }); caches.default.put(key, new Response(payload));",
    },
    {
      name: 'caches.default.put() with template literal embedding cookie',
      code: "const body = `cookie=${req.headers.get('cookie')}`; caches.default.put(key, new Response(body));",
    },
    {
      name: 'caches.default.put() forwarding cookie into custom response header',
      code: "caches.default.put(key, new Response('ok', { headers: { 'X-Session': req.headers.get('cookie') ?? '' } }));",
    },
  ]);

  for (const item of results) {
    assert.equal(item.diagnostics.length, 1, item.name);
    assert.match(item.diagnostics[0].message, /Shared cache entries must not contain/u, item.name);
  }
});

test('flags private credentials and Set-Cookie on Cache-Control: public responses', (t) => {
  const results = lintCases(t, [
    {
      name: 'arrow expression returning public response with Set-Cookie tuple',
      code: "const page = () => new Response('ok', { headers: [['cache-control', 'public'], ['Set-Cookie', 'v']] });",
    },
    {
      name: 'return Response.json with raw cookie and Cache-Control: public, max-age=5',
      code: "function page(r: Request) { return Response.json({ raw: r.headers.get('cookie') }, { headers: { 'Cache-Control': 'public, max-age=5' } }); }",
    },
    {
      name: 'return Response with Authorization in body and Cache-Control: public',
      code: "function page(r: Request) { return new Response(r.headers.get('Authorization'), { headers: { 'Cache-Control': 'public, s-maxage=60' } }); }",
    },
    {
      name: 'return Response with new Headers containing public Cache-Control and Set-Cookie',
      code: "function page() { return new Response('ok', { headers: new Headers({ 'Cache-Control': 'public', 'Set-Cookie': 'id=1' }) }); }",
    },
  ]);

  for (const item of results) {
    assert.equal(item.diagnostics.length, 1, item.name);
    assert.match(item.diagnostics[0].message, /Shared cache entries must not contain/u, item.name);
  }
});

test('allows private/no-store responses, public projections, non-sensitive headers, and shadowed caches', (t) => {
  const results = lintCases(t, [
    {
      name: 'shadowed caches parameter with caches.open()',
      code: "async function f(caches) { const bucket = await caches.open(name); bucket.put(url, new Response(req.headers.get('cookie'))); }",
    },
    {
      name: 'shadowed caches parameter with caches.default',
      code: "function f(caches: any) { caches.default.put(key, new Response(req.headers.get('Cookie'))); }",
    },
    {
      name: 'arrow returning private Cache-Control with Set-Cookie',
      code: "const page = () => new Response('ok', { headers: [['cache-control', 'private'], ['Set-Cookie', 'v']] });",
    },
    {
      name: 'return Response with Cache-Control: private and cookie',
      code: "function page(r: Request) { return new Response(r.headers.get('cookie'), { headers: { 'Cache-Control': 'private' } }); }",
    },
    {
      name: 'return Response with Cache-Control: public, no-store and Set-Cookie',
      code: "function page() { return new Response('ok', { headers: { 'Cache-Control': 'public, no-store', 'Set-Cookie': 's=1' } }); }",
    },
    {
      name: 'return Response without public Cache-Control directive',
      code: "function page(r: Request) { return new Response(r.headers.get('cookie'), { headers: { 'Cache-Control': 'max-age=60' } }); }",
    },
    {
      name: 'caching a transformed public projection derived from session',
      code: "const session = req.headers.get('Cookie'); caches.default.put(key, new Response(publicView(session)));",
    },
    {
      name: 'caching non-sensitive Accept header and non-Cache-API store.put',
      code: "caches.default.put(key, new Response(req.headers.get('Accept'))); store.put(key, new Response(req.headers.get('Cookie')));",
    },
  ]);

  for (const item of results) {
    assert.deepEqual(item.diagnostics, [], item.name);
  }
});
