/**
 * Pruebas offline de los portales propios que sustituyen a Workday (14 dic 2026): TalentBrew (AstraZeneca, Sanofi, ICON),
 * Novartis y Phenom (Roche). Usan recortes de respuestas reales guardadas en scripts/fixtures/; no salen a internet.
 * Al final, el cambio de plataforma en el Worker con una D1 simulada: las vacantes guardadas en la época de Workday
 * conservan su id (se reconocen por la requisición de la ficha) y al día siguiente por la URL, sin pedir la ficha.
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

// ── Cambio de plataforma en el Worker (D1 simulada)
// `filas`: vacantes guardadas de la fuente. Devuelve las sentencias que el Worker escribió.
async function correrSanofi(filas, activasViejas) {
  const escritas = [];
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => {
      if (sql.startsWith('SELECT id, titulo, activa, url FROM vacantes WHERE fuente')) return { results: filas };
      if (sql.startsWith('SELECT id, ultima_vez FROM vacantes WHERE fuente = ? AND activa = 1')) return { results: activasViejas };
      return { results: [] };
    },
    first: async () => (sql.startsWith('SELECT COUNT(*)') ? { n: filas.filter((x) => x.activa).length } : null),
    run: async () => { escritas.push({ sql, args }); return { meta: { changes: 0 } }; },
  });
  const DB = { prepare: (sql) => stmt(sql), batch: async (l) => { for (const x of l) await x.run(); return l.map(() => ({ results: [] })); } };
  const vacio = fx('talentbrew/sanofi-argentina.html');
  const rutas = {
    'robots.txt': 'User-agent: *\nDisallow: /search-jobs/',
    'spain-jobs/2649/2510769/2/2': fx('talentbrew/sanofi-spain-p2.html'),
    'spain-jobs/2649/2510769/2': fx('talentbrew/sanofi-spain-p1.html'),
    '/location/': vacio,
    // Todas las fichas responden con la de R2879888: la primera la resuelve y las demás son la misma requisición.
    '/en/job/': fx('talentbrew/sanofi-ficha.html'),
  };
  const log = console.log;
  console.log = () => {};
  try {
    return await conPortal(rutas, async (pedidas) => {
      const r = await m.worker.fetch(new Request('https://x/run?key=k&fuente=sanofi'), { DB, RUN_KEY: 'k' });
      return { res: (await r.json())[0], escritas, pedidas };
    });
  } finally { console.log = log; }
}
const URL_WD = 'https://sanofi.wd3.myworkdayjobs.com/SanofiCareers/job/Barcelona/Regional-Access_R2879888';
await prueba('Worker: la vacante de Workday se reconoce por la requisición, cambia su URL y reabre', async () => {
  const { res, escritas } = await correrSanofi(
    [
      { id: 'sanofi:R2879888', titulo: 'Regional Access and Hospital Manager', activa: 0, url: URL_WD },
      { id: 'sanofi:R0000001', titulo: 'Vieja', activa: 1, url: 'https://sanofi.wd3.myworkdayjobs.com/x' },
    ],
    [{ id: 'sanofi:R0000001', ultima_vez: '2026-12-01T11:00:00.000Z' }],
  );
  assert.equal(res.estado, 'ok', JSON.stringify(res));
  const vista = escritas.find((x) => x.sql.startsWith('UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL, url = ?') && x.args.at(-1) === 'sanofi:R2879888');
  assert.ok(vista, 'actualiza la vacante existente');
  assert.match(vista.args[1], /^https:\/\/jobs\.sanofi\.com\/en\/job\//);
  assert.ok(escritas.some((x) => x.sql.startsWith('INSERT INTO vacantes_ciclo') && x.args[0] === 'sanofi:R2879888' && x.args[2] === 'reapertura'));
  assert.ok(!escritas.some((x) => x.sql.startsWith('INSERT INTO vacantes (') && String(x.args[0]).startsWith('sanofi:R2879888')), 'no la duplica');
  assert.ok(!escritas.some((x) => x.sql.startsWith('INSERT INTO vacantes (') && /^sanofi:\d+$/.test(x.args[0])), 'ningún id provisional se guarda');
  // La que no apareció se cierra; la reconocida por su ficha no.
  const cierres = escritas.filter((x) => x.sql.startsWith('UPDATE vacantes SET activa = 0')).map((x) => x.args.at(-1));
  assert.deepEqual(cierres, ['sanofi:R0000001']);
});
await prueba('Worker: al día siguiente la URL guardada basta (no pide la ficha) y sin cambio de título por mayúsculas', async () => {
  const todas = [...m.paginaTB(fx('talentbrew/sanofi-spain-p1.html')).filas, ...m.paginaTB(fx('talentbrew/sanofi-spain-p2.html')).filas];
  // Las 28 ya guardadas con su URL de TalentBrew: ninguna ficha por pedir.
  const filas = todas.map((x, i) => ({ id: `sanofi:R${i}`, titulo: x.titulo.toUpperCase(), activa: 1, url: `https://jobs.sanofi.com${x.ruta}` }));
  const { res, escritas, pedidas } = await correrSanofi(filas, []);
  assert.equal(res.estado, 'ok', JSON.stringify(res));
  assert.ok(!pedidas.some((u) => u.includes('/en/job/')), 'sin fichas');
  assert.ok(!escritas.some((x) => x.sql.includes('vacantes_ciclo') && x.args[2] === 'cambio_titulo'));
  assert.ok(escritas.some((x) => x.sql.startsWith('UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL WHERE id = ?') && x.args[1] === 'sanofi:R0'));
});
await prueba('Worker: una ficha que falla deja la lectura parcial y no cierra nada', async () => {
  const filas = [{ id: 'sanofi:R0000001', titulo: 'Vieja', activa: 1, url: 'https://sanofi.wd3.myworkdayjobs.com/x' }];
  // Fichas sin JSON-LD: ninguna se resuelve.
  const { res, escritas } = await (async () => {
    const escritasLocal = [];
    const stmt = (sql, args = []) => ({
      bind: (...a) => stmt(sql, a),
      all: async () => (sql.startsWith('SELECT id, titulo, activa, url') ? { results: filas } : sql.startsWith('SELECT id, ultima_vez') ? { results: [{ id: 'sanofi:R0000001', ultima_vez: '2026-12-01T11:00:00.000Z' }] } : { results: [] }),
      first: async () => ({ n: 1 }),
      run: async () => { escritasLocal.push({ sql, args }); return { meta: { changes: 0 } }; },
    });
    const DB = { prepare: (sql) => stmt(sql), batch: async (l) => { for (const x of l) await x.run(); return []; } };
    const rutas = { 'robots.txt': '', 'spain-jobs/2649/2510769/2/2': fx('talentbrew/sanofi-spain-p2.html'), 'spain-jobs/2649/2510769/2': fx('talentbrew/sanofi-spain-p1.html'), '/location/': fx('talentbrew/sanofi-argentina.html'), '/en/job/': '<html>mantenimiento</html>' };
    const log = console.log, err = console.error;
    console.log = () => {}; console.error = () => {};
    try {
      return await conPortal(rutas, async () => {
        const r = await m.worker.fetch(new Request('https://x/run?key=k&fuente=sanofi'), { DB, RUN_KEY: 'k' });
        return { res: (await r.json())[0], escritas: escritasLocal };
      });
    } finally { console.log = log; console.error = err; }
  })();
  assert.equal(res.estado, 'parcial', JSON.stringify(res));
  assert.ok(!escritas.some((x) => x.sql.startsWith('UPDATE vacantes SET activa = 0')), 'no cierra');
});

globalThis.setTimeout = timeoutReal;
console.log(`ok: ${n} pruebas de portales`);
