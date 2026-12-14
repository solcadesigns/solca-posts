/**
 * Pruebas offline del lector de portales (2 dic 2026), con fetch simulado: no sale a internet ni toca D1.
 * - Workday con varios sitios (BD): une por requisición, la ficha se lee del primer sitio, sitio extra vacío no es error.
 * - robots.txt: 429 (desafío de Cloudflare) se trata como no confirmado; 404 permite.
 * - Tipo de empresa por división (J&J, Abbott).
 * - Reintentos de Workday (14 dic 2026): 429 con y sin Retry-After, 5xx, agotamiento y corte por reloj (reloj simulado).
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

// Reloj simulado para los reintentos de Workday: dormir avanza el reloj y anota la espera, sin esperar de verdad.
const reloj = { t: Date.parse('2026-12-14T11:20:00Z'), esperas: [] };
m.reloj.ahora = () => reloj.t;
m.reloj.dormir = async (ms) => { reloj.esperas.push(ms); reloj.t += ms; };
m.reloj.azar = () => 0.5; // centro del ±20 %: las esperas sin Retry-After son exactas
const sinPausas = () => reloj.esperas.filter((ms) => ms !== m.WD_RITMO.pausaMs);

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

// ── Reintentos de Workday (14 dic 2026)
// `respuestas`: lista de [status, cabeceras] que el portal da en orden; después, 200.
async function conRespuestas(respuestas, fn) {
  const original = globalThis.fetch;
  const pedidas = [];
  globalThis.fetch = async (url) => {
    pedidas.push(String(url));
    const r = respuestas.shift();
    if (!r) return json({ ok: 1 });
    if (r === 'red') throw new TypeError('fetch failed');
    return new Response('<html>Security Check</html>', { status: r[0], headers: r[1] ?? {} });
  };
  reloj.esperas = [];
  m.wdReiniciarLimites();
  try { return await fn(pedidas); } finally { globalThis.fetch = original; }
}
const URL_WD = 'https://h.wd3.myworkdayjobs.com/wday/cxs/t/S/jobs';
await prueba('Workday 429 con Retry-After en segundos: espera eso y sigue', async () => {
  await conRespuestas([[429, { 'Retry-After': '7' }]], async (pedidas) => {
    assert.deepEqual(await m.pedirWorkday(URL_WD, {}), { ok: 1 });
    assert.equal(pedidas.length, 2);
    assert.deepEqual(sinPausas(), [7000]);
    assert.equal(reloj.esperas.filter((ms) => ms === m.WD_RITMO.pausaMs).length, 2, 'pausa de 1 s antes de cada petición');
  });
});
await prueba('Workday 429 con Retry-After como fecha HTTP', async () => {
  const fecha = new Date(reloj.t + 45000).toUTCString();
  await conRespuestas([[429, { 'Retry-After': fecha }]], async () => {
    await m.pedirWorkday(URL_WD, {});
    // La fecha HTTP no tiene milisegundos y la pausa de 1 s ya corrió: entre 43 y 45 s.
    const [ms] = sinPausas();
    assert.ok(ms >= 43000 && ms <= 45000, String(ms));
  });
});
await prueba('Workday 429 sin Retry-After: 30 s, 90 s y 180 s', async () => {
  await conRespuestas([[429], [429], [429]], async (pedidas) => {
    await m.pedirWorkday(URL_WD, {});
    assert.deepEqual(sinPausas(), [30000, 90000, 180000]);
    assert.equal(pedidas.length, 4);
  });
});
await prueba('Workday: el azar mueve la espera ±20 %', async () => {
  m.reloj.azar = () => 0;
  await conRespuestas([[429]], async () => { await m.pedirWorkday(URL_WD, {}); assert.deepEqual(sinPausas(), [24000]); });
  m.reloj.azar = () => 1;
  await conRespuestas([[429]], async () => { await m.pedirWorkday(URL_WD, {}); assert.deepEqual(sinPausas(), [36000]); });
  m.reloj.azar = () => 0.5;
});
await prueba('Workday 503 y falla de red también se reintentan; 404 no', async () => {
  await conRespuestas([[503], 'red'], async (pedidas) => { await m.pedirWorkday(URL_WD, null); assert.equal(pedidas.length, 3); });
  await conRespuestas([[404]], async (pedidas) => {
    await assert.rejects(m.pedirWorkday(URL_WD, null), /HTTP 404/);
    assert.equal(pedidas.length, 1);
  });
});
await prueba('Workday: reintentos agotados lanzan error y el host no se vuelve a pedir en esa lectura', async () => {
  await conRespuestas([[429], [429], [429], [429]], async (pedidas) => {
    await assert.rejects(m.pedirWorkday(URL_WD, {}), /HTTP 429 .*tras 3 reintentos/);
    assert.equal(pedidas.length, 4);
    await assert.rejects(m.pedirWorkday(URL_WD.replace('/jobs', '/job/x'), null), /429 previo/);
    assert.equal(pedidas.length, 4, 'sin salir a la red');
    // Otro host no se afecta.
    await m.pedirWorkday('https://otro.wd1.myworkdayjobs.com/wday/cxs/o/S/jobs', {});
  });
});
await prueba('Workday: Retry-After mayor que el máximo no se espera (queda para la siguiente corrida)', async () => {
  await conRespuestas([[429, { 'Retry-After': '3600' }]], async (pedidas) => {
    await assert.rejects(m.pedirWorkday(URL_WD, {}), /Retry-After de 3600 s/);
    assert.equal(pedidas.length, 1);
    assert.deepEqual(sinPausas(), []);
  });
});
await prueba('Workday: corte por reloj, no espera más allá del límite del cron', async () => {
  await conRespuestas([[429], [429]], async (pedidas) => {
    const limite = reloj.t + 60000; // cabe la espera de 30 s, no la de 90 s
    await assert.rejects(m.pedirWorkday(URL_WD, {}, limite), /sin tiempo para reintentar: esperaría 90 s/);
    assert.equal(pedidas.length, 2);
    assert.deepEqual(sinPausas(), [30000]);
    assert.ok(reloj.t <= limite);
  });
});
await prueba('Workday: listado con 429 en una página se recupera y queda completo', async () => {
  const original = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (_u, o) => {
    posts++;
    if (posts === 2) return new Response('x', { status: 429, headers: { 'Retry-After': '5' } });
    const b = JSON.parse(o.body);
    const todas = [job('A1', 'Uno'), job('A2', 'Dos')];
    return json({ total: 2, facets: faceta([['mx1', 'Mexico'], ['us1', 'United States'], ['de1', 'Germany']]), jobPostings: todas.slice(b.offset, b.offset + b.limit) });
  };
  reloj.esperas = [];
  try {
    const l = await m.listar({ id: 'x', alta: '2026-12-14', empresa: 'X', tipo: 'farma', host: 'h2', tenant: 't', site: 'S' });
    assert.equal(l.completo, true);
    assert.equal(l.items.length, 2);
    assert.deepEqual(sinPausas(), [5000]);
  } finally { globalThis.fetch = original; }
});
await prueba('retryAfterMs: vacío o ilegible = null', () => {
  assert.equal(m.retryAfterMs(null, 0), null);
  assert.equal(m.retryAfterMs('pronto', 0), null);
  assert.equal(m.retryAfterMs('0', 0), 0);
});

await prueba('robots.txt de Workday: un 429 espera y se recupera; agotado o sin tiempo, no confirmado', async () => {
  const original = globalThis.fetch;
  const origen = 'https://h.wd3.myworkdayjobs.com';
  const con = async (estados, limite) => {
    reloj.esperas = [];
    globalThis.fetch = async () => { const e = estados.shift() ?? 200; return new Response(e === 200 ? 'User-agent: *\nDisallow: /refreshFacet/' : 'x', { status: e }); };
    return m.robotsPermite(origen, ['/wday/cxs/t/s/jobs'], limite);
  };
  try {
    assert.equal((await con([429, 429])).ok, true);
    assert.deepEqual(sinPausas(), [30000, 90000]);
    const agotado = await con([429, 429, 429, 429]);
    assert.equal(agotado.ok, false);
    assert.match(agotado.regla, /sin confirmar.*429/);
    assert.equal((await con([404])).ok, true);
    assert.match((await con([429], reloj.t + 10000)).regla, /sin tiempo/);
  } finally { globalThis.fetch = original; m.wdReiniciarLimites(); }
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
