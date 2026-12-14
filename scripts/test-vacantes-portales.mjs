/**
 * Pruebas offline de los portales propios que sustituyen a Workday (14 dic 2026): TalentBrew (AstraZeneca, Sanofi, ICON),
 * Novartis y Phenom (Roche). Usan recortes de respuestas reales guardadas en scripts/fixtures/; no salen a internet.
 * Al final, el Worker completo contra una base SQLite en memoria con el esquema real (migrations/): cambio de plataforma,
 * fichas rotas, requisiciones repetidas y países que pasan a 0.
 * Uso: node scripts/test-vacantes-portales.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'vacantes-portales-'));
const salida = join(dir, 'portales.mjs');
await build({
  stdin: { contents: `export * from './workers/vacantes/plataformas'; export * from './src/lib/vacantes-fuentes'; export { default as worker } from './workers/vacantes/index';`, resolveDir: raiz, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });

const fx = (ruta) => readFileSync(join(raiz, 'scripts/fixtures', ruta), 'utf8');
const fuente = (id) => m.FUENTES.find((f) => f.id === id);
let n = 0;
async function prueba(nombre, fn) {
  try { await fn(); n++; } catch (e) { console.error(`FALLA: ${nombre}`); throw e; }
}
// Simula el portal: `rutas` mapea un fragmento de URL a un HTML; lo demás, 404. Anota lo pedido.
async function conPortal(rutas, fn) {
  const original = globalThis.fetch;
  const pedidas = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    pedidas.push(u);
    const k = Object.keys(rutas).find((x) => u.includes(x));
    return k ? new Response(rutas[k], { status: 200, headers: { 'content-type': 'text/html' } }) : new Response('no', { status: 404 });
  };
  try { return await fn(pedidas); } finally { globalThis.fetch = original; }
}
// Las pausas de los lectores lentos (1.5 a 2 s) no se esperan en las pruebas.
const timeoutReal = globalThis.setTimeout;
globalThis.setTimeout = (f, _ms, ...a) => timeoutReal(f, 0, ...a);

// ── Configuración de las cinco fuentes
await prueba('las cinco fuentes conservan id y fecha de alta, con su plataforma nueva', () => {
  const esperado = { icon: 'talentbrew', astrazeneca: 'talentbrew', sanofi: 'talentbrew', novartis: 'novartis', roche: 'phenom' };
  for (const [id, plataforma] of Object.entries(esperado)) {
    const f = fuente(id);
    assert.equal(f.plataforma, plataforma, id);
    assert.equal(f.alta, '2026-10-22', id);
    assert.equal(m.esSemanal(f), false, `${id} pasa a lectura diaria`);
  }
});
await prueba('robots: TalentBrew no usa /search-jobs/ (prohibido en Sanofi e ICON)', () => {
  for (const id of ['icon', 'sanofi', 'astrazeneca']) {
    const r = m.rutasDe(fuente(id));
    assert.ok(r.rutas.every((x) => !x.includes('/search-jobs')), id);
    assert.ok(r.rutas.some((x) => x.includes('/location/mexico-jobs/')), id);
  }
});

// ── TalentBrew
await prueba('URL de localidad: país, organización, GeoNames y paginación por ruta', () => {
  const s = fuente('sanofi');
  assert.equal(m.urlLocalidadTB(s, 'es', 1), 'https://jobs.sanofi.com/en/location/spain-jobs/2649/2510769/2');
  assert.equal(m.urlLocalidadTB(s, 'es', 2), 'https://jobs.sanofi.com/en/location/spain-jobs/2649/2510769/2/2');
  assert.equal(m.urlLocalidadTB(fuente('icon'), 'mx', 3), 'https://careers.iconplc.com/location/mexico-jobs/3784/3996063/2/3');
});
await prueba('paginaTB Sanofi España: total 28, 15 + 13 filas distintas con título y ubicación', () => {
  const p1 = m.paginaTB(fx('talentbrew/sanofi-spain-p1.html'));
  const p2 = m.paginaTB(fx('talentbrew/sanofi-spain-p2.html'));
  assert.equal(p1.total, 28);
  assert.equal(p1.filas.length, 15);
  assert.equal(p2.filas.length, 13);
  const alias = new Set([...p1.filas, ...p2.filas].map((x) => x.alias));
  assert.equal(alias.size, 28);
  for (const x of [...p1.filas, ...p2.filas]) {
    assert.ok(x.titulo.length > 2, JSON.stringify(x));
    assert.match(x.ubicacion, /Spain/, JSON.stringify(x));
    assert.match(x.ruta, /^\/en\/job\/.+\/2649\/\d+$/);
  }
});
await prueba('paginaTB país sin vacantes: total 0 y sin filas', () => {
  const p = m.paginaTB(fx('talentbrew/sanofi-argentina.html'));
  assert.equal(p.total, 0);
  assert.equal(p.filas.length, 0);
});
await prueba('paginaTB plantilla desconocida: total null', () => {
  assert.equal(m.paginaTB('<html><body>Security Check</body></html>').total, null);
});
await prueba('paginaTB ICON México: 15 filas, total 44, ruta sin /en', () => {
  const p = m.paginaTB(fx('talentbrew/icon-mexico-p1.html'));
  assert.equal(p.total, 44);
  assert.equal(p.filas.length, 15);
  assert.ok(p.filas.every((x) => /^\/job\/.+\/3784\/\d+$/.test(x.ruta)));
  assert.ok(p.filas.some((x) => /Mexico City/.test(x.ubicacion)));
});
await prueba('aliasDe: id del portal en la URL guardada; Workday u otro sitio = null', () => {
  const s = fuente('sanofi');
  assert.equal(m.aliasDe(s, 'https://jobs.sanofi.com/en/job/barcelona/regional-access-and-hospital-manager/2649/47083866880'), '47083866880');
  assert.equal(m.aliasDe(s, 'https://sanofi.wd3.myworkdayjobs.com/SanofiCareers/job/Barcelona/X_R2879888'), null);
  assert.equal(m.aliasDe(s, 'https://careers.iconplc.com/job/x/y/3784/1'), null);
  assert.equal(m.aliasDe(s, null), null);
  assert.equal(m.aliasDe(fuente('roche'), 'https://careers.roche.com/global/en/job/202611-129131'), null);
  // AstraZeneca publica con dos organizaciones en la ruta.
  assert.equal(m.aliasDe(fuente('astrazeneca'), 'https://careers.astrazeneca.com/job/buenos-aires/x/43991/123'), '123');
});
await prueba('listar TalentBrew: 7 países, id provisional por ficha, completo si cuadran los totales', async () => {
  const s = fuente('sanofi');
  const vacio = fx('talentbrew/sanofi-argentina.html');
  const rutas = {
    'spain-jobs/2649/2510769/2/2': fx('talentbrew/sanofi-spain-p2.html'),
    'spain-jobs/2649/2510769/2': fx('talentbrew/sanofi-spain-p1.html'),
  };
  for (const p of ['mexico', 'brazil', 'argentina', 'colombia', 'chile', 'peru']) rutas[`/location/${p}-jobs/`] = vacio;
  await conPortal(rutas, async (pedidas) => {
    const l = await m.listar(s);
    assert.equal(l.completo, true);
    assert.equal(l.items.length, 28);
    assert.ok(l.items.every((x) => x.porFicha && x.alias && x.id === `sanofi:${x.alias}`));
    assert.equal(pedidas.length, 8, '6 países vacíos + España en 2 páginas');
    assert.ok(pedidas.every((u) => !u.includes('search-jobs')));
  });
});
await prueba('listar TalentBrew: los 7 países en cero = parcial (no cierra nada)', async () => {
  await conPortal({ '/location/': fx('talentbrew/sanofi-argentina.html') }, async () => {
    const l = await m.listar(fuente('sanofi'));
    assert.equal(l.completo, false);
    assert.equal(l.items.length, 0);
  });
});
await prueba('listar TalentBrew: página que falla tumba la fuente', async () => {
  await conPortal({}, async () => { await assert.rejects(m.listar(fuente('sanofi')), /404/); });
});
await prueba('detalle TalentBrew Sanofi: requisición, fecha, país y descripción del JSON-LD', async () => {
  const s = fuente('sanofi');
  const ref = { ruta: '/en/job/barcelona/regional-access-and-hospital-manager/2649/47083866880', titulo: 'Regional Access and Hospital Manager', ubicacion: 'Barcelona, Spain', paises: ['es'] };
  await conPortal({ '47083866880': fx('talentbrew/sanofi-ficha.html') }, async () => {
    const d = await m.detalle(s, ref);
    assert.equal(d.llave, 'R2879888');
    assert.equal(d.titulo, ref.titulo, 'manda el título del listado');
    assert.match(d.fecha, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(d.paises, ['es']);
    assert.equal(d.principalIso, 'es');
    assert.ok(d.descripcion.length > 200);
    assert.equal(d.url, 'https://jobs.sanofi.com/en/job/barcelona/regional-access-and-hospital-manager/2649/47083866880');
  });
});
await prueba('detalle TalentBrew ICON y AstraZeneca: requisición de Workday (JR…, R-…)', async () => {
  const icon = { ruta: '/job/mexico-city/senior-administrative-assistant/3784/47637688512', titulo: 'senior administrative assistant', ubicacion: 'Mexico City, Mexico City', paises: ['mx'] };
  await conPortal({ '47637688512': fx('talentbrew/icon-ficha.html') }, async () => {
    const d = await m.detalle(fuente('icon'), icon);
    assert.match(d.llave, /^JR\d+$/);
    assert.ok(d.paises.includes('mx'));
  });
  const az = { ruta: '/job/mexico-city/consultor-de-ventas-oncologia-cdmx/7684/104315452304', titulo: 'Consultor de Ventas Oncología - CDMX', ubicacion: 'Mexico City, Mexico City, Mexico', paises: ['mx'] };
  await conPortal({ '104315452304': fx('talentbrew/astrazeneca-ficha.html') }, async () => {
    const d = await m.detalle(fuente('astrazeneca'), az);
    assert.equal(d.llave, 'R-265993');
    assert.deepEqual(d.paises, ['mx']);
    assert.match(d.descripcion, /Oncolog/);
  });
});
await prueba('detalle TalentBrew sin JSON-LD = error (queda sin resolver, la fuente no cierra)', async () => {
  await conPortal({ '/job/': '<html><body>sin datos</body></html>' }, async () => {
    await assert.rejects(m.detalle(fuente('sanofi'), { ruta: '/en/job/x/y/2649/1', titulo: 'X', ubicacion: '', paises: ['es'] }), /sin JobPosting/);
  });
});
await prueba('entidades hexadecimales de TalentBrew se decodifican', () => {
  const html = '<section data-total-results="1"><div id="search-results-list"><ul><li><a href="/job/x/y/7684/9" data-job-id="9"><h2>Consultor de Ventas Oncolog&#xED;a</h2></a><span class="job-location">M&#xE9;xico</span></li></ul></div><nav id="pagination-bottom"></nav>';
  const p = m.paginaTB(html);
  assert.equal(p.filas[0].titulo, 'Consultor de Ventas Oncología');
  assert.equal(p.filas[0].ubicacion, 'México');
});

// ── Novartis
await prueba('paginaNV: contador "Showing N results" y filas con REQ, país, sitio y fecha', () => {
  const p = m.paginaNV(fx('novartis/lista-7paises-p0.html'));
  assert.equal(p.total, 62);
  assert.equal(p.filas.length, 10);
  for (const x of p.filas) {
    assert.match(x.req, /^REQ-\d+$/);
    assert.match(x.ruta, /^\/careers\/career-search\/job\/details\/req-\d+/);
    assert.ok(x.titulo && x.pais, JSON.stringify(x));
  }
});
await prueba('listar Novartis: orden por título, paginación desde 0 y completo', async () => {
  const lista = fx('novartis/lista-7paises-p0.html');
  // Un solo país con las 10 filas del recorte y total 10; los demás, sin resultados.
  const unPais = lista.replace(/Showing\s+62\s+results/, 'Showing 10 results');
  const vacio = lista.replace(/Showing\s+62\s+results/, 'Showing 0 results').replace(/<table[\s\S]*<\/table>/, '');
  const rutas = { 'LOC_MX&sort=asc&order=Title&page=0': unPais, 'career-search?': vacio };
  await conPortal(rutas, async (pedidas) => {
    const l = await m.listar(fuente('novartis'));
    assert.equal(l.completo, true);
    assert.equal(l.items.length, 10);
    assert.ok(l.items.every((x) => /^novartis:REQ-\d+$/.test(x.id) && !x.porFicha));
    assert.ok(pedidas.every((u) => u.includes('&sort=asc&order=Title&page=')));
    assert.equal(pedidas.length, 7);
  });
});
await prueba('listar Novartis: si el corte entre páginas omite una fila, la recupera en orden inverso', async () => {
  const lista = fx('novartis/lista-7paises-p0.html');
  const vacio = lista.replace(/Showing\s+62\s+results/, 'Showing 0 results').replace(/<table[\s\S]*<\/table>/, '');
  const fila = (n) => `<tr><td><a href="/careers/career-search/job/details/req-${n}-x">Puesto ${n}</a></td></tr>`;
  const pag = (total, ns) => `<p>Showing ${total} results</p><table>${ns.map(fila).join('')}</table>`;
  const caso = (total) => ({
    // Ascendente: la 2 se repite y la 4 no sale. Inverso: la primera página solo trae conocidas.
    'LOC_MX&sort=asc&order=Title&page=0': pag(total, [1, 2]),
    'LOC_MX&sort=asc&order=Title&page=1': pag(total, [2, 3]),
    'LOC_MX&sort=asc&order=Title&page=': pag(total, []),
    'LOC_MX&sort=desc&order=Title&page=0': pag(total, [3, 2]),
    'LOC_MX&sort=desc&order=Title&page=1': pag(total, [4, 1]),
    'LOC_MX&sort=desc&order=Title&page=': pag(total, []),
    'career-search?': vacio,
  });
  await conPortal(caso(4), async (pedidas) => {
    const l = await m.listar(fuente('novartis'));
    assert.equal(l.completo, true);
    assert.deepEqual(l.items.map((x) => x.id).sort(), [1, 2, 3, 4].map((n) => `novartis:REQ-${n}`));
    assert.ok(pedidas.filter((u) => u.includes('sort=desc')).every((u) => u.includes('LOC_MX')));
  });
  // Si ni con las dos pasadas se llega al total, sigue incompleto y no cierra nada.
  await conPortal(caso(5), async () => {
    const l = await m.listar(fuente('novartis'));
    assert.equal(l.completo, false);
    assert.equal(l.items.length, 4);
  });
});
await prueba('detalle Novartis: JSON-LD con requisición, fecha y país ISO', async () => {
  const ref = { ruta: '/careers/career-search/job/details/req-10068634-medical-information-agent', titulo: 'Medical Information Agent', ubicacion: 'Mexico', fecha: null, paises: ['mx'] };
  await conPortal({ 'req-10068634': fx('novartis/ficha.html') }, async () => {
    const d = await m.detalle(fuente('novartis'), ref);
    assert.equal(d.llave, 'REQ-10068634');
    assert.match(d.fecha, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(d.paises.includes('mx'));
    assert.ok(d.descripcion.length > 200);
  });
});

// ── Phenom (Roche): el jobId es la requisición de Workday
await prueba('Phenom Roche: el id del listado es roche:<requisición de Workday>', async () => {
  const html = fx('phenom/roche-mexico.html');
  const total = (n) => html.replace(/"totalHits":\d+/, `"totalHits":${n}`).replace(/"jobs":\[[\s\S]*\]\}\}/, '"jobs":[]}}');
  // Sin filtro, el total de todo el portal; México, el recorte (2 vacantes); los otros países, 0.
  await conPortal({ 'qcountry=Mexico': html.replace(/"totalHits":\d+/, '"totalHits":2'), 'qcountry=': total(0), 'search-results': total(9999) }, async () => {
    const l = await m.listar(fuente('roche'));
    const ids = l.items.map((x) => x.id);
    assert.ok(ids.length >= 2);
    assert.ok(ids.every((x) => /^roche:\d{6}-\d{6}$/.test(x)), ids.join(' '));
  });
});

// ── El Worker completo contra una base SQLite con el esquema real (migraciones de vacantes)
const { DatabaseSync } = await import('node:sqlite');
const { readdirSync } = await import('node:fs');
function base() {
  const db = new DatabaseSync(':memory:');
  for (const x of readdirSync(join(raiz, 'migrations')).sort()) {
    if (/^\d+_(vacantes\w*|candados)\.sql$/.test(x)) db.exec(readFileSync(join(raiz, 'migrations', x), 'utf8'));
  }
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  const DB = { prepare: (sql) => stmt(sql), batch: async (l) => { const r = []; for (const x of l) r.push(await x.run()); return r; } };
  return { DB, q: (sql, ...a) => db.prepare(sql).all(...a) };
}
function guardar(b, { id, titulo = 'Otra', url, paises = 'es', activa = 1, ultima = '2026-12-01T11:00:00.000Z' }) {
  b.q(`INSERT INTO vacantes (id, fuente, empresa, tipo_empresa, titulo, url, pais, paises, ubicacion, modalidad, rol, nivel, primera_vez, ultima_vez, activa, clasificacion_version)
       VALUES (?, ?, 'X', 'farma', ?, ?, ?, ?, '', 'no_especificado', 'otro', 'no_especificado', ?, ?, ?, 'x')`,
  id, id.split(':')[0], titulo, url ?? `https://sanofi.wd3.myworkdayjobs.com/S/job/x/${id}`, paises.split(',')[0], paises, ultima, ultima, activa);
}
const RealDate = Date;
/** Carga manual de una fuente en la fecha dada. `paginas`: { pais: [[alias, título], …] }; `ficha(alias)`: HTML o número de estado. */
async function leer(b, id, iso, paginas, ficha, extra = '') {
  const t0 = RealDate.parse(iso);
  const f = fuente(id);
  const pedidas = [];
  const original = globalThis.fetch;
  const [log, err] = [console.log, console.error];
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t0])); } static now() { return t0; } };
  console.log = () => {}; console.error = () => {};
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/robots.txt')) return new Response('', { status: 404 });
    const pais = { spain: 'es', mexico: 'mx', brazil: 'br', argentina: 'ar', colombia: 'co', chile: 'cl', peru: 'pe' }[u.match(/\/location\/(\w+)-jobs/)?.[1]];
    if (pais) {
      const filas = paginas[pais] ?? [];
      return new Response(`<section data-total-results="${filas.length}"><div id="search-results-list"><ul>${filas.map(([a, t]) => `<li><a href="/job/x/y/${f.org}/${a}" data-job-id="${a}"><h2>${t}</h2></a><span class="job-location">Madrid, Spain</span></li>`).join('')}</ul></div><nav id="pagination-bottom"></nav>`);
    }
    const alias = u.match(/\/(\d+)$/)[1];
    pedidas.push(alias);
    const r = ficha(alias);
    return typeof r === 'number' ? new Response('x', { status: r }) : new Response(r);
  };
  try {
    const r = await m.worker.fetch(new Request(`https://x/run?key=k&fuente=${id}${extra}`), { DB: b.DB, RUN_KEY: 'k' });
    return { res: (await r.json())[0], pedidas };
  } finally { globalThis.fetch = original; globalThis.Date = RealDate; console.log = log; console.error = err; }
}
const ld = (req, pais = 'ES') => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'T', ...(req ? { identifier: { value: req } } : {}), datePosted: '2026-12-10', description: 'Texto de la vacante', jobLocation: { address: { addressCountry: pais } } })}</script>`;
const SIN_LD = '<html>vacante vencida</html>';
// 60 vacantes: el alias 1000+i corresponde a la requisición R9000+i.
const lista = (n) => Array.from({ length: n }, (_, i) => [String(1000 + i), `Puesto ${i}`]);
const req = (a) => `R${Number(a) + 8000}`;
const estadoDe = (b, id) => b.q('SELECT activa, url FROM vacantes WHERE id = ?', id)[0];
const ciclos = (b, id) => b.q('SELECT evento, valor FROM vacantes_ciclo WHERE vacante_id = ? ORDER BY rowid', id).map((x) => `${x.evento}:${x.valor}`);

await prueba('cambio de plataforma: conserva ids, cambia URL, reabre, cierra, y marca los eventos', async () => {
  const b = base();
  guardar(b, { id: 'icon:R9000', titulo: 'PUESTO 0', url: 'https://icon.wd3.myworkdayjobs.com/a' });
  guardar(b, { id: 'icon:R9001', titulo: 'Puesto 1', activa: 0 });
  guardar(b, { id: 'icon:R1', titulo: 'Vieja' });
  const r = await leer(b, 'icon', '2026-12-15T16:00:00Z', { es: lista(60) }, (a) => ld(req(a)));
  assert.equal(r.res.estado, 'ok', JSON.stringify(r.res));
  assert.equal(b.q('SELECT COUNT(*) n FROM vacantes')[0].n, 61, 'sin duplicados');
  assert.equal(estadoDe(b, 'icon:R9000').url, 'https://careers.iconplc.com/job/x/y/3784/1000');
  assert.deepEqual(ciclos(b, 'icon:R9000'), ['cambio_plataforma:https://icon.wd3.myworkdayjobs.com/a']);
  assert.equal(ciclos(b, 'icon:R9001')[0], 'reapertura:cambio_plataforma');
  assert.deepEqual(ciclos(b, 'icon:R9002'), ['alta:cambio_plataforma']);
  assert.deepEqual(ciclos(b, 'icon:R1'), ['cierre:cambio_plataforma']);
  assert.equal(estadoDe(b, 'icon:R1').activa, 0);
  // Al día siguiente: ninguna ficha conocida se vuelve a pedir y una alta nueva ya no lleva la marca.
  const r2 = await leer(b, 'icon', '2026-12-16T11:00:00Z', { es: lista(61) }, (a) => ld(req(a)));
  assert.deepEqual(r2.pedidas, ['1060']);
  assert.deepEqual(ciclos(b, 'icon:R9060'), ['alta:null']);
});
await prueba('vacante de Workday guardada con llave de ruta: se reconoce por la requisición del final', async () => {
  const b = base();
  const id = 'icon:/job/Mexico-Mexico-City/Facilities---Admin-Coordinator_JR158444';
  guardar(b, { id, titulo: 'Puesto 0' });
  await leer(b, 'icon', '2026-12-15T16:00:00Z', { es: lista(1) }, () => ld('JR158444'));
  assert.deepEqual(b.q('SELECT id, activa FROM vacantes').map((x) => [x.id, x.activa]), [[id, 1]]);
});
await prueba('2 fichas rotas entre 60 buenas: lectura ok, cierra, y no cierra la guardada con el mismo título', async () => {
  const b = base();
  guardar(b, { id: 'icon:R1', titulo: 'Vieja' });
  guardar(b, { id: 'icon:R9005', titulo: 'Puesto 5' }); // su ficha es una de las rotas
  const rota = (a) => (a === '1005' ? SIN_LD : a === '1030' ? ld(null) : ld(req(a)));
  const { res } = await leer(b, 'icon', '2026-12-15T16:00:00Z', { es: lista(60) }, rota);
  assert.equal(res.estado, 'ok', JSON.stringify(res));
  assert.match(res.error, /2 fichas sin resolver \(toleradas/);
  assert.equal(estadoDe(b, 'icon:R1').activa, 0);
  assert.equal(estadoDe(b, 'icon:R9005').activa, 1);
  assert.equal(estadoDe(b, 'icon:1030'), undefined, 'sin requisición no se guarda con id provisional');
});
await prueba('3 fichas rotas: parcial y sin cierres; al tercer día se descartan, la fuente vuelve a ok y a los 14 días se reintentan', async () => {
  const b = base();
  guardar(b, { id: 'icon:R1', titulo: 'Vieja' });
  const rota = (a) => (['1005', '1020', '1040'].includes(a) ? SIN_LD : ld(req(a)));
  const dia = (d, h = '11') => leer(b, 'icon', `2026-12-${d}T${h}:00:00Z`, { es: lista(60) }, rota);
  const d1 = await dia(15);
  assert.equal(d1.res.estado, 'parcial');
  await dia(15, '16'); // segunda lectura del mismo día: no suma
  assert.equal(estadoDe(b, 'icon:R1').activa, 1, 'no cierra');
  const d2 = await dia(16);
  assert.equal(d2.res.estado, 'parcial');
  assert.match(d2.res.error, /la más persistente, 2 días/);
  const d3 = await dia(17);
  assert.equal(d3.res.estado, 'ok', JSON.stringify(d3.res));
  assert.equal(estadoDe(b, 'icon:R1').activa, 0);
  assert.deepEqual(b.q('SELECT id, motivo FROM vacantes_descartadas ORDER BY id').map((x) => `${x.id} ${x.motivo}`), ['icon:1005 ficha_sin_jsonld', 'icon:1020 ficha_sin_jsonld', 'icon:1040 ficha_sin_jsonld']);
  assert.deepEqual((await dia(18)).pedidas, [], 'descartadas: no se piden');
  // La ficha se arregló: a los 14 días se vuelve a pedir y entra.
  const tras = await leer(b, 'icon', '2027-01-01T11:00:00Z', { es: lista(60) }, (a) => ld(req(a)));
  assert.equal(tras.pedidas.length, 3);
  assert.equal(estadoDe(b, 'icon:R9005').activa, 1);
});
await prueba('portal caído (5 fichas seguidas) o 5xx: no cuenta contra las fichas', async () => {
  const b = base();
  for (const d of [15, 16, 17, 18]) {
    const { res } = await leer(b, 'icon', `2026-12-${d}T11:00:00Z`, { es: lista(60) }, () => SIN_LD);
    assert.equal(res.estado, 'parcial');
  }
  await leer(b, 'icon', '2026-12-19T11:00:00Z', { es: lista(60) }, (a) => (a === '1003' ? 503 : ld(req(a))));
  assert.equal(b.q('SELECT COUNT(*) n FROM vacantes_descartadas')[0].n, 0);
});
await prueba('dos publicaciones con la misma requisición: la URL guardada no alterna', async () => {
  const b = base();
  const ficha = (a) => ld(a === '1001' ? req('1000') : req(a));
  await leer(b, 'astrazeneca', '2026-12-15T11:00:00Z', { es: lista(60) }, ficha);
  const url = estadoDe(b, 'astrazeneca:R9000').url;
  for (const d of [16, 17]) {
    await leer(b, 'astrazeneca', `2026-12-${d}T11:00:00Z`, { es: lista(60) }, ficha);
    assert.equal(estadoDe(b, 'astrazeneca:R9000').url, url);
  }
});
await prueba('país con activas que pasa a 0: parcial ese día; al día siguiente se confirma y cierra', async () => {
  const b = base();
  const todo = { es: lista(60), pe: [['2000', 'Puesto Lima']] };
  const ficha = (a) => ld(req(a), a === '2000' ? 'PE' : 'ES');
  await leer(b, 'sanofi', '2026-12-15T11:00:00Z', todo, ficha);
  const d1 = await leer(b, 'sanofi', '2026-12-17T11:00:00Z', { es: lista(60) }, ficha);
  assert.equal(d1.res.estado, 'parcial');
  assert.match(d1.res.error, /pais_a_cero:pe \(1 activas\).*2 días sin lectura ok/);
  assert.equal((await leer(b, 'sanofi', '2026-12-17T16:00:00Z', { es: lista(60) }, ficha)).res.estado, 'parcial', 'el mismo día no confirma');
  const d2 = await leer(b, 'sanofi', '2026-12-18T11:00:00Z', { es: lista(60) }, ficha);
  assert.equal(d2.res.estado, 'ok', JSON.stringify(d2.res));
  assert.equal(d2.res.cerradas, 1);
  assert.equal((await leer(b, 'sanofi', '2026-12-19T11:00:00Z', { es: lista(60) }, ficha)).res.estado, 'ok');
});

globalThis.setTimeout = timeoutReal;
console.log(`ok: ${n} pruebas de portales`);
