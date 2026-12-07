/**
 * Pruebas offline del lector de portales (2 dic 2026), con fetch simulado: no sale a internet ni toca D1.
 * - Workday con varios sitios (BD): une por requisición, la ficha se lee del primer sitio, sitio extra vacío no es error.
 * - robots.txt: 429 (desafío de Cloudflare) se trata como no confirmado; 404 permite.
 * - Tipo de empresa por división (J&J, Abbott).
 * Uso: node scripts/test-vacantes-plataformas.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'vacantes-plat-'));
const salida = join(dir, 'plataformas.mjs');
await build({
  stdin: {
    contents: `export * from './workers/vacantes/plataformas'; export { FUENTES, FUENTES_PENDIENTES } from './src/lib/vacantes-fuentes'; export { tipoEmpresaVacante } from './src/lib/vacantes-clasificar';`,
    resolveDir: raiz, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });

let n = 0;
async function prueba(nombre, fn) {
  try { await fn(); n++; } catch (e) { console.error(`FALLÓ: ${nombre}\n`, e); process.exit(1); }
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const faceta = (ids) => [{ facetParameter: 'Location_Country', descriptor: 'Country', values: ids.map(([id, d]) => ({ id, descriptor: d, count: 1 })) }];
const job = (req, titulo) => ({ title: titulo, externalPath: `/job/x/${req}`, bulletFields: [req], locationsText: 'Mexico City' });

// ── Workday con varios sitios
// Paginación que repite una fila y omite otra: lectura incompleta (7 dic 2026).
await prueba('fila repetida entre páginas deja el listado incompleto', async () => {
  const original = globalThis.fetch;
  const correr = async (segunda) => {
    globalThis.fetch = async (_u, o) => {
      const b = JSON.parse(o.body);
      const todas = Array.from({ length: 20 }, (_, i) => job(`P${i}`, `Puesto ${i}`));
      return json({ total: 21, facets: faceta([['mx1', 'Mexico'], ['us1', 'United States'], ['de1', 'Germany']]), jobPostings: b.offset === 0 ? todas.slice(0, b.limit) : [segunda] });
    };
    try { return await m.listar({ id: 'x', alta: '2026-12-07', empresa: 'X', tipo: 'farma', host: 'h', tenant: 't', site: 'S' }); } finally { globalThis.fetch = original; }
  };
  assert.equal((await correr(job('P19', 'Puesto 19'))).completo, false);
  assert.equal((await correr(job('P20', 'Puesto 20'))).completo, true);
});

const fuenteBD = { id: 'bd', alta: '2026-12-02', empresa: 'BD', tipo: 'medtech', host: 'h', tenant: 't', site: 'MX', sitiosExtra: ['BR', 'PE'] };
const sitios = {
  MX: { facets: faceta([['mx1', 'Mexico'], ['us1', 'United States'], ['de1', 'Germany']]), jobs: [job('R1', 'Sales Rep'), job('R2', 'Regional QA Manager LATAM')] },
  BR: { facets: faceta([['br1', 'Brazil'], ['us1', 'United States'], ['de1', 'Germany']]), jobs: [job('R2', 'Regional QA Manager LATAM'), job('R3', 'Analista')] },
  PE: { facets: [], jobs: [] }, // sitio de país sin vacantes
};
let pedidasFicha = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const s = u.match(/\/wday\/cxs\/t\/([^/]+)\//)?.[1];
  if (init?.method === 'POST') {
    const body = JSON.parse(init.body);
    const d = sitios[s];
    if (body.limit === 1) return json({ total: d.jobs.length, facets: d.facets, jobPostings: d.jobs.slice(0, 1) });
    return json({ total: d.jobs.length, jobPostings: d.jobs.slice(body.offset, body.offset + body.limit) });
  }
  pedidasFicha.push(u);
  return json({ jobPostingInfo: { title: 'x', location: 'Mexico City', country: { alpha2Code: 'MX', descriptor: 'Mexico' } } });
};
await prueba('BD: une por requisición entre sitios', async () => {
  const l = await m.listar(fuenteBD);
  assert.equal(l.completo, true);
  assert.deepEqual(l.items.map((x) => x.id).sort(), ['bd:R1', 'bd:R2', 'bd:R3']);
  assert.equal(l.items.find((x) => x.id === 'bd:R2').ref.site, 'MX');
  assert.equal(l.items.find((x) => x.id === 'bd:R3').ref.site, 'BR');
});
await prueba('BD: la ficha se pide al sitio de la vacante', async () => {
  const l = await m.listar(fuenteBD);
  await m.detalle(fuenteBD, l.items.find((x) => x.id === 'bd:R3').ref);
  assert.match(pedidasFicha.at(-1), /\/wday\/cxs\/t\/BR\/job\/x\/R3$/);
});
await prueba('Workday: sitio principal sin vacantes ni facetas sigue siendo error', async () => {
  await assert.rejects(m.listar({ ...fuenteBD, site: 'PE', sitiosExtra: [] }), /sin facetas/);
});
await prueba('Workday: un sitio extra que falla tumba la fuente (no cierra nada)', async () => {
  const f0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes('/BR/') ? new Response('x', { status: 429 }) : f0(url, init));
  await assert.rejects(m.listar(fuenteBD), /HTTP 429/);
  globalThis.fetch = f0;
});
await prueba('BD: sitio de país con ubicaciones no reconocidas ("Santiago") se lista sin faceta', async () => {
  const f0 = globalThis.fetch;
  const santiago = [{ facetParameter: 'locations', descriptor: 'Locations', values: [{ id: 's1', descriptor: 'Santiago', count: 2 }] }];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/t/CL/') && init?.method === 'POST') {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.appliedFacets, {});
      return json({ total: 2, facets: santiago, jobPostings: [job('R8', 'KAM'), job('R9', 'QA')].slice(body.offset, body.offset + body.limit) });
    }
    return f0(url, init);
  };
  const l = await m.listar({ ...fuenteBD, sitiosExtra: ['CL'], sitiosDePais: ['MX', 'CL'] });
  assert.deepEqual(l.items.map((x) => x.id).sort(), ['bd:R1', 'bd:R2', 'bd:R8', 'bd:R9']);
  // Sin sitiosDePais, el mismo sitio sería error y tumbaría la fuente.
  await assert.rejects(m.listar({ ...fuenteBD, sitiosExtra: ['CL'] }), /sin facetas de país objetivo \(sitio CL\)/);
  globalThis.fetch = f0;
});
await prueba('BD configurada con todos sus sitios como sitios de país', () => {
  const bd = m.FUENTES_PENDIENTES.find((f) => f.id === 'bd');
  assert.deepEqual([...bd.sitiosDePais].sort(), [bd.site, ...bd.sitiosExtra].sort());
});
await prueba('pendientes con alta POR-DEFINIR (no pasan por fecha buena)', () => {
  assert.ok(m.FUENTES_PENDIENTES.every((f) => f.alta === 'POR-DEFINIR'));
  assert.ok(m.FUENTES.every((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.alta)));
});
await prueba('rutasDe: robots.txt revisa todos los sitios', () => {
  const r = m.rutasDe(fuenteBD);
  assert.deepEqual(r.rutas.filter((x) => x.endsWith('/jobs')), ['/wday/cxs/t/MX/jobs', '/wday/cxs/t/BR/jobs', '/wday/cxs/t/PE/jobs']);
});

// ── robots.txt
const robots = async (status, texto = '') => {
  globalThis.fetch = async () => new Response(texto, { status });
  return m.robotsPermite('https://h', ['/wday/cxs/t/s/jobs']);
};
await prueba('robots 429 (desafío) = no confirmado', async () => assert.equal((await robots(429, '<html>Security Check</html>')).ok, false));
await prueba('robots 404 = permitido', async () => assert.equal((await robots(404)).ok, true));
await prueba('robots con Allow del sitio y Disallow /refreshFacet/ = permitido', async () =>
  assert.equal((await robots(200, 'User-agent: *\nAllow: /s/\nDisallow: /refreshFacet/')).ok, true));
await prueba('robots Disallow: / = prohibido', async () => assert.equal((await robots(200, 'User-agent: *\nDisallow: /')).ok, false));
await prueba('robots SmartRecruiters (solo LinkedInBot) = prohibido', async () =>
  assert.equal((await robots(200, 'User-agent: LinkedInBot\nAllow: /\n\nUser-agent: *\nDisallow: /')).ok, false));

// ── Tipo por división
const jnj = m.FUENTES_PENDIENTES.find((f) => f.id === 'jnj');
const abbott = m.FUENTES_PENDIENTES.find((f) => f.id === 'abbott');
const tipo = (f, t, d = '') => m.tipoEmpresaVacante(f, t, d);
// Texto fijo con que abren las fichas (según la revisión; confirmar con modo=probar): nombra todas las divisiones.
const fijoJnj = 'At Johnson & Johnson, we believe health is everything. Through our expertise in Innovative Medicine and MedTech, we are uniquely positioned to innovate.';
const fijoAbbott = 'Abbott is a global healthcare leader that helps people live more fully at all stages of life. Our portfolio of life-changing technologies spans the spectrum of healthcare, with leading businesses and products in diagnostics, medical devices, nutritionals and branded generic medicines.';
await prueba('J&J Innovative Medicine = farma', () => assert.equal(tipo(jnj, 'Key Account Specialist – Johnson & Johnson Innovative Medicine'), 'farma'));
await prueba('J&J: el texto fijo de la ficha no vuelve medtech a farma', () => assert.equal(tipo(jnj, 'Medical Science Liaison – Johnson & Johnson Innovative Medicine', fijoJnj), 'farma'));
await prueba('Abbott: el texto fijo de la ficha no vuelve medtech a EPD', () => assert.equal(tipo(abbott, 'Representante Médico EPD', fijoAbbott), 'farma'));
await prueba('Abbott: "libre" en español no es FreeStyle Libre', () => assert.equal(tipo(abbott, 'Analista de libre comercio'), 'farma'));
await prueba('J&J MedTech = medtech', () => assert.equal(tipo(jnj, 'Sales Consultant, DePuy Synthes – Johnson & Johnson MedTech'), 'medtech'));
await prueba('Abbott EPD = farma', () => assert.equal(tipo(abbott, 'Representante Médico', 'Abbott Established Pharmaceuticals Division (EPD)...'), 'farma'));
await prueba('Abbott Diagnostics = medtech', () => assert.equal(tipo(abbott, 'Field Service Engineer - Core Diagnostics', fijoAbbott), 'medtech'));
await prueba('Fuente sin tipoPorTexto conserva su tipo', () => assert.equal(tipo({ tipo: 'cro' }, 'Medtech Diagnostics Analyst'), 'cro'));

// ── Duplicados entre países (J&J y BD publican la misma oferta con otra requisición por país)
const { agruparSimilares } = await import('../src/lib/vacantes-duplicados.ts');
const parrafos = [
  'Johnson & Johnson Innovative Medicine is recruiting for a Medical Science Liaison to join the oncology medical affairs team.',
  'The MSL builds peer relationships with key opinion leaders, responds to unsolicited medical questions and supports investigator initiated studies.',
  'You will gather field insights, present clinical data at scientific meetings and train internal teams on disease state and product data.',
  'Requirements include a PhD, PharmD or MD, two years of field medical experience and advanced English.',
  'Travel up to sixty percent within the assigned territory is expected, with remote work from home between visits.',
  'We offer competitive compensation, medical insurance, a pension plan and continuous development programs.',
];
const plantilla = parrafos.join(' ');
await prueba('misma oferta en MX y CO con requisiciones distintas = un grupo', () => {
  const g = agruparSimilares([
    { id: 'jnj:R-1', fuente: 'jnj', titulo: 'Medical Science Liaison', descripcion: plantilla + ' Location: Mexico City.', primera_vez: '2026-12-02' },
    { id: 'jnj:R-2', fuente: 'jnj', titulo: 'Medical Science Liaison', descripcion: plantilla + ' Location: Bogota.', primera_vez: '2026-12-02' },
  ]);
  assert.equal(g.get('jnj:R-1'), g.get('jnj:R-2'));
});
await prueba('mismo título con otra área terapéutica y requisitos = grupos distintos', () => {
  const otra = [parrafos[0].replace('oncology', 'immunology'), 'The MSL covers dermatology and rheumatology accounts and leads medical education programs with payers.', parrafos[2], 'Requirements include a life sciences degree and five years in the pharmaceutical industry.', parrafos[4], parrafos[5]].join(' ');
  const g = agruparSimilares([
    { id: 'jnj:R-1', fuente: 'jnj', titulo: 'Medical Science Liaison', descripcion: plantilla, primera_vez: '2026-12-02' },
    { id: 'jnj:R-3', fuente: 'jnj', titulo: 'Medical Science Liaison', descripcion: otra, primera_vez: '2026-12-02' },
  ]);
  assert.notEqual(g.get('jnj:R-1'), g.get('jnj:R-3'));
});

// ── Configuración
await prueba('ids únicos entre activas y pendientes', () => {
  const ids = [...m.FUENTES, ...m.FUENTES_PENDIENTES].map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
});
await prueba('Bayer no está en ninguna lista', () => {
  assert.ok(![...m.FUENTES, ...m.FUENTES_PENDIENTES].some((f) => /bayer/i.test(f.id + f.empresa)));
});
console.log(`ok: ${n} pruebas`);
