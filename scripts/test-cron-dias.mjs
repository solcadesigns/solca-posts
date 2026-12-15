/**
 * Pruebas offline de los Cron Triggers del sitio · 14 dic 2026.
 * Uso: node scripts/test-cron-dias.mjs            (antes del build)
 *      node scripts/test-cron-dias.mjs --dist     (después de npm run build: revisa también el worker parcheado)
 *
 * Qué revisa:
 *   1. Cada cron de wrangler.jsonc tiene ruta en scripts/patch-cron-handler.mjs con el texto EXACTO
 *      (controller.cron llega tal cual se escribió) y viceversa.
 *   2. Ningún cron usa número en el día de la semana: en Cloudflare 1 = domingo … 7 = sábado,
 *      distinto de cron de Unix. Solo `*` o abreviaturas (MON, FRI…).
 *   3. La ventana semanal del digest del Simulador (src/lib/semana-iso.ts) corriendo en lunes:
 *      semana previa completa, etiqueta ISO correcta en cambios de año y semanas consecutivas.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previousWeekWindow, getIsoYearWeek } from '../src/lib/semana-iso.ts';

let n = 0;
async function prueba(nombre, fn) {
  try { await fn(); n++; } catch (e) { console.error(`FALLÓ: ${nombre}\n`, e); process.exit(1); }
}

// wrangler.jsonc: se quitan solo comentarios de línea completa (los strings traen "*/5").
const wranglerTxt = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
  .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const crons = JSON.parse(wranglerTxt.replace(/,(\s*[}\]])/g, '$1')).triggers.crons;
const patchTxt = readFileSync(new URL('./patch-cron-handler.mjs', import.meta.url), 'utf8');
const rutas = [...patchTxt.matchAll(/cronExpr === '([^']+)'/g)].map((m) => m[1]);

await prueba('cada cron de wrangler.jsonc tiene ruta idéntica en el handler, y al revés', () => {
  assert.deepEqual([...crons].sort(), [...rutas].sort());
});

await prueba('día de la semana sin números (solo * o abreviaturas)', () => {
  for (const c of crons) {
    const campos = c.trim().split(/\s+/);
    assert.equal(campos.length, 5, `cron con ${campos.length} campos: ${c}`);
    assert.match(campos[4], /^(\*|[A-Za-z]{3}(-[A-Za-z]{3})?(,[A-Za-z]{3}(-[A-Za-z]{3})?)*)$/, `día con número en "${c}"`);
  }
});

await prueba('crons semanales: digest en lunes y newsletter en viernes, 14:00 UTC', () => {
  assert.ok(crons.includes('0 14 * * MON'));
  assert.ok(crons.includes('0 14 * * FRI'));
  assert.match(patchTxt, /cronExpr === '0 14 \* \* MON'\) \{[\s\S]{0,300}simulator-weekly-cron/);
  assert.match(patchTxt, /cronExpr === '0 14 \* \* FRI'\) \{[\s\S]{0,300}blog-broadcast/);
});

const iso = (ms) => new Date(ms).toISOString();
await prueba('lunes 21 dic 2026 14:00 UTC → 2026-W51 (14 al 20 dic)', () => {
  const w = previousWeekWindow(new Date('2026-12-21T14:00:00Z'));
  assert.equal(w.weekIso, '2026-W51');
  assert.equal(iso(w.startMs), '2026-12-14T00:00:00.000Z');
  assert.equal(iso(w.endMs), '2026-12-20T23:59:59.999Z');
});

await prueba('lunes 14 dic 2026 → 2026-W50; el domingo 13 (horario viejo) daba 2026-W49, una semana de atraso', () => {
  assert.equal(previousWeekWindow(new Date('2026-12-14T14:00:00Z')).weekIso, '2026-W50');
  assert.equal(previousWeekWindow(new Date('2026-12-13T14:00:00Z')).weekIso, '2026-W49');
});

await prueba('cambio de año: 2026 tiene 53 semanas ISO y 2025-12-29 es 2026-W01', () => {
  assert.equal(previousWeekWindow(new Date('2027-01-04T14:00:00Z')).weekIso, '2026-W53');
  assert.equal(previousWeekWindow(new Date('2027-01-11T14:00:00Z')).weekIso, '2027-W01');
  assert.equal(previousWeekWindow(new Date('2026-01-05T14:00:00Z')).weekIso, '2026-W01');
  assert.deepEqual(getIsoYearWeek(new Date('2027-01-03T12:00:00Z')), { year: 2026, week: 53 });
});

await prueba('todos los lunes de 2025 a 2029: ventana lunes→domingo de 7 días, semanas consecutivas sin huecos', () => {
  let prev = null;
  for (let t = Date.parse('2025-01-06T14:00:00Z'); t < Date.parse('2030-01-01T00:00:00Z'); t += 7 * 864e5) {
    const w = previousWeekWindow(new Date(t));
    assert.equal(new Date(w.startMs).getUTCDay(), 1, 'inicia en lunes');
    assert.equal(w.endMs - w.startMs + 1, 7 * 864e5, 'dura 7 días');
    assert.equal(w.endMs + 1, t - 14 * 3600e3, 'termina justo antes del lunes de la corrida');
    if (prev) {
      const [py, pw] = prev.split('-W').map(Number);
      const [y, wk] = w.weekIso.split('-W').map(Number);
      assert.ok((y === py && wk === pw + 1) || (y === py + 1 && wk === 1 && (pw === 52 || pw === 53)), `${prev} → ${w.weekIso}`);
    }
    prev = w.weekIso;
  }
});

if (process.argv.includes('--dist')) {
  await prueba('dist/_worker.js/index.js trae el handler parcheado con MON/FRI y sin los numéricos', () => {
    const dist = readFileSync(new URL('../dist/_worker.js/index.js', import.meta.url), 'utf8');
    assert.ok(dist.includes('/* SOLCA_CRON_PATCH_v11 */'));
    assert.ok(dist.includes("cronExpr === '0 14 * * MON'"));
    assert.ok(dist.includes("cronExpr === '0 14 * * FRI'"));
    assert.ok(!/cronExpr === '0 14 \* \* [0-7]'/.test(dist));
  });
}

console.log(`OK · ${n} pruebas`);
