/**
 * Pruebas offline del ritmo de lectura (7 dic 2026): no sale a internet ni toca D1.
 * Ejecuta el cron real del Worker con una D1 y un fetch simulados y revisa qué portales se consultan cada día.
 * Uso: node scripts/test-vacantes-ritmo.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'vacantes-ritmo-'));
const salida = join(dir, 'ritmo.mjs');
await build({
  stdin: { contents: `export * from './src/lib/vacantes-fuentes'; export { default as worker } from './workers/vacantes/index';`, resolveDir: raiz, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });

const semanales = m.FUENTES.filter(m.esSemanal);
const diarias = m.FUENTES.filter((f) => !m.esSemanal(f));
assert.equal(semanales.length, 23);
assert.ok(semanales.every((f) => f.host.endsWith('.myworkdayjobs.com')));
assert.ok(diarias.every((f) => !('host' in f)));

// Calendario: pausa hasta el lunes 14 dic; después solo lunes.
const toca = (iso) => m.tocaLeer(semanales[0], iso);
for (const d of ['2026-12-07', '2026-12-08', '2026-12-13', '2026-12-15', '2026-12-20', '2027-01-01']) assert.equal(toca(`${d}T11:00:41.000Z`), false, d);
for (const d of ['2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04']) assert.equal(toca(`${d}T11:00:41.000Z`), true, d);
for (const d of ['2026-12-08', '2026-12-14', '2026-12-19']) assert.ok(diarias.every((f) => m.tocaLeer(f, `${d}T11:00:41.000Z`)), d);

// Tope de cierre: 30 % entre lecturas diarias, 60 % tras más de 3 días.
assert.equal(m.topeCierre(null, '2026-12-14T11:00:00Z'), 0.3);
assert.equal(m.topeCierre('2026-12-13T11:00:00Z', '2026-12-14T11:00:00Z'), 0.3);
assert.equal(m.topeCierre('2026-12-07T11:00:00Z', '2026-12-14T11:00:00Z'), 0.6);

// Cron real: qué fuentes quedan en la bitácora y qué hosts se consultan. Todo portal responde 403 para cortar rápido.
const RealDate = Date;
async function corrida(iso, fn) {
  const registradas = [];
  const hosts = new Set();
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: [] }),
    first: async () => null,
    run: async () => {
      if (sql.startsWith('INSERT INTO vacantes_corridas')) registradas.push(args[1]);
      return { meta: { changes: 0 } };
    },
  });
  const DB = { prepare: (sql) => stmt(sql), batch: async (l) => l.map(() => ({ results: [] })) };
  const t0 = RealDate.parse(iso);
  globalThis.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [t0])); }
    static now() { return t0; }
  };
  const [fetchReal, log, timeout] = [globalThis.fetch, console.log, globalThis.setTimeout];
  globalThis.fetch = async (u) => { hosts.add(new URL(String(u.url ?? u)).host); return new Response('no', { status: 403 }); };
  globalThis.setTimeout = (f, _ms, ...a) => timeout(f, 0, ...a);
  console.log = () => {};
  try { await fn({ DB, RUN_KEY: 'k' }); } finally {
    globalThis.Date = RealDate; globalThis.fetch = fetchReal; globalThis.setTimeout = timeout; console.log = log;
  }
  return { registradas, hosts };
}
const cron = (env) => m.worker.scheduled({}, env);
const manual = (q) => (env) => m.worker.fetch(new Request(`https://x/run?key=k${q}`), env);
const ids = (l) => l.map((f) => f.id).sort();

const martes = await corrida('2026-12-08T11:00:41.000Z', cron);
assert.deepEqual(martes.registradas.sort(), ids(diarias));
assert.ok(![...martes.hosts].some((h) => h.includes('myworkdayjobs')), 'en la pausa no se consulta Workday');
const lunes = await corrida('2026-12-14T11:00:41.000Z', cron);
assert.deepEqual(lunes.registradas.sort(), ids(m.FUENTES));
const manualTodo = await corrida('2026-12-09T18:00:00.000Z', manual(''));
assert.deepEqual(manualTodo.registradas.sort(), ids(diarias));
const manualUna = await corrida('2026-12-09T18:00:00.000Z', manual('&fuente=iqvia'));
assert.deepEqual(manualUna.registradas, ['iqvia']);

console.log(`OK: ritmo de lectura (${semanales.length} semanales, ${diarias.length} diarias)`);
