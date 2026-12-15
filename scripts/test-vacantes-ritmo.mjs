/**
 * Pruebas offline del ritmo de lectura (7 dic 2026; dos crons desde el 14 dic 2026): no sale a internet ni toca D1.
 * Ejecuta el cron real del Worker con una D1 y un fetch simulados y revisa qué portales se consultan cada día.
 * El cron diario lee solo las fuentes diarias; el de Workday (lunes, cada hora) las Workday sin lectura buena ese día.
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
  stdin: { contents: `export * from './src/lib/vacantes-fuentes'; export { default as worker } from './workers/vacantes/index'; export { CRON_DIARIO, CRON_WORKDAY } from './workers/vacantes/crons';`, resolveDir: raiz, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });

const semanales = m.FUENTES.filter(m.esSemanal);
const diarias = m.FUENTES.filter((f) => !m.esSemanal(f));
// 23 hasta el 14 dic 2026; ICON, Novartis, AstraZeneca, Sanofi y Roche pasaron a su portal propio el 14 dic, e IQVIA y
// Fortrea el 15 dic (GSK, MSD y Almirall siguen en Workday).
assert.equal(semanales.length, 16);
for (const id of ['gsk', 'msd', 'almirall']) assert.ok(semanales.some((f) => f.id === id), id);
for (const id of ['icon', 'novartis', 'astrazeneca', 'sanofi', 'roche', 'iqvia', 'fortrea']) assert.ok(diarias.some((f) => f.id === id), id);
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
// `corridasHoy`: filas que la D1 simulada da para la consulta de Workday pendientes ({ fuente, buenas, intentos }).
async function corrida(iso, fn, corridasHoy = []) {
  const registradas = [];
  const hosts = new Set();
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => {
      if (sql.includes('FROM vacantes_corridas WHERE ts >= ?')) {
        assert.equal(args[0], iso.slice(0, 10), 'pendientes del día UTC');
        return { results: corridasHoy };
      }
      return { results: [] };
    },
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
const cron = (env) => m.worker.scheduled({ cron: m.CRON_DIARIO }, env);
const cronWorkday = (env) => m.worker.scheduled({ cron: m.CRON_WORKDAY }, env);
const manual = (q) => (env) => m.worker.fetch(new Request(`https://x/run?key=k${q}`), env);
const ids = (l) => l.map((f) => f.id).sort();

const martes = await corrida('2026-12-08T11:00:41.000Z', cron);
assert.deepEqual(martes.registradas.sort(), ids(diarias));
assert.ok(![...martes.hosts].some((h) => h.includes('myworkdayjobs')), 'en la pausa no se consulta Workday');
// Lunes: el cron diario ya no lee Workday; lo lee el de cada hora.
const lunes = await corrida('2026-12-14T11:00:41.000Z', cron);
assert.deepEqual(lunes.registradas.sort(), ids(diarias));
assert.ok(![...lunes.hosts].some((h) => h.includes('myworkdayjobs')));
const lunesWd = await corrida('2026-12-14T11:20:05.000Z', cronWorkday);
assert.deepEqual(lunesWd.registradas.sort(), ids(semanales));
assert.ok([...lunesWd.hosts].every((h) => h.endsWith('.myworkdayjobs.com')), 'el cron de Workday no toca las diarias');
// Segunda corrida del lunes: solo las que no tienen lectura buena; primero las de menos intentos.
const [a, b, c] = semanales;
const pendientes = await corrida('2026-12-14T12:20:05.000Z', cronWorkday, [
  { fuente: a.id, buenas: 1, intentos: 1 },
  { fuente: b.id, buenas: 0, intentos: 2 },
  { fuente: c.id, buenas: 0, intentos: 1 },
]);
assert.ok(!pendientes.registradas.includes(a.id), 'la que ya leyó bien no se repite');
assert.equal(pendientes.registradas.length, semanales.length - 1);
assert.ok(pendientes.registradas.indexOf(b.id) > pendientes.registradas.indexOf(c.id), 'más intentos, más atrás');
assert.equal(pendientes.registradas.at(-1), b.id);
// Martes: el cron de Workday (no debería correr) no lee nada.
const martesWd = await corrida('2026-12-15T11:20:05.000Z', cronWorkday);
assert.deepEqual(martesWd.registradas, []);
assert.equal(martesWd.hosts.size, 0);
// Sin fuentes pendientes sale sin escribir nada (ni foto diaria ni reprocesar); un cron desconocido no hace nada.
const sentencias = [];
const DBespia = { prepare: (sql) => ({ bind() { return this; }, all: async () => { sentencias.push(sql); return { results: semanales.map((f) => ({ fuente: f.id, buenas: 1, intentos: 1 })) }; }, first: async () => null, run: async () => { sentencias.push(sql); return {}; } }), batch: async () => { sentencias.push('batch'); return []; } };
await corrida('2026-12-14T15:20:05.000Z', () => cronWorkday({ DB: DBespia }));
assert.equal(sentencias.length, 1, 'solo consulta las pendientes');
const errReal = console.error;
const avisos = [];
console.error = (...x) => avisos.push(x.join(' '));
const raro = await corrida('2026-12-14T11:00:41.000Z', (env) => m.worker.scheduled({ cron: '5 5 * * *' }, env));
console.error = errReal;
assert.deepEqual([raro.registradas.length, raro.hosts.size], [0, 0]);
assert.match(avisos.join(), /cron desconocido.*5 5/);
// workerd solo acepta handlers como exportaciones del módulo principal.
const indexTs = (await import('node:fs')).readFileSync(join(raiz, 'workers/vacantes/index.ts'), 'utf8');
assert.deepEqual(indexTs.match(/^export .*/gm), ['export default {']);
// Un evento sin cron (prueba manual de scheduled) se comporta como el diario.
const sinCron = await corrida('2026-12-14T11:00:41.000Z', (env) => m.worker.scheduled({}, env));
assert.deepEqual(sinCron.registradas.sort(), ids(diarias));
// Los crons del Worker coinciden con wrangler.jsonc.
const { readFileSync } = await import('node:fs');
const wr = readFileSync(join(raiz, 'workers/vacantes/wrangler.jsonc'), 'utf8');
const crons = JSON.parse(wr.match(/"crons":\s*(\[[^\]]*\])/)[1]);
assert.deepEqual(crons, [m.CRON_DIARIO, m.CRON_WORKDAY]);
// Cloudflare numera 1 = domingo: el día de la semana va con letras para que no corra un día antes.
for (const c of crons) assert.doesNotMatch(c.split(' ')[4], /\d/);
assert.equal(m.CRON_WORKDAY.split(' ')[4], 'MON');
const manualTodo = await corrida('2026-12-09T18:00:00.000Z', manual(''));
assert.deepEqual(manualTodo.registradas.sort(), ids(diarias));
// Carga manual sin fuente un lunes: el calendario completo (diarias y Workday).
const manualLunes = await corrida('2026-12-14T18:00:00.000Z', manual(''));
assert.deepEqual(manualLunes.registradas.sort(), ids(m.FUENTES));
const manualUna = await corrida('2026-12-09T18:00:00.000Z', manual('&fuente=iqvia'));
assert.deepEqual(manualUna.registradas, ['iqvia']);

console.log(`OK: ritmo de lectura (${semanales.length} semanales, ${diarias.length} diarias)`);
