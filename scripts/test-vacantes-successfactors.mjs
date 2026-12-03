/**
 * Pruebas offline del lector de SAP SuccessFactors Career Site Builder (3 dic 2026). No sale a internet ni toca D1:
 * fetch simulado con respuestas de ejemplo guardadas en scripts/fixtures/successfactors/ (estructura real de los
 * portales, títulos y textos inventados).
 * Cubre: paginación de la búsqueda, sitemap, país (ubicación, campos propios, país truncado), ids estables,
 * fichas, falla de red, 5xx y 429 (sin reintento y sin tumbar a otras fuentes), robots.txt y configuración.
 * Uso: node scripts/test-vacantes-successfactors.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const fx = (n) => readFileSync(join(raiz, 'scripts/fixtures/successfactors', n), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'vacantes-sf-'));
const salida = join(dir, 'plataformas.mjs');
await build({
  stdin: {
    contents: `export * from './workers/vacantes/plataformas'; export { FUENTES, FUENTES_PENDIENTES } from './src/lib/vacantes-fuentes';`,
    resolveDir: raiz, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });
m.SF_RITMO.pausaMs = 0;
m.SF_RITMO.reintentoMs = 0;

let n = 0;
async function prueba(nombre, fn) {
  m.sfReiniciarLimites();
  try { await fn(); n++; } catch (e) { console.error(`FALLÓ: ${nombre}\n`, e); process.exit(1); }
}
const html = (t, status = 200) => new Response(t, { status, headers: { 'Content-Type': 'text/html' } });
let pedidas = [];
/** fetch simulado: `rutas` mapea path+query (o una función) a una respuesta. */
function simular(rutas) {
  pedidas = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    const k = u.pathname + u.search;
    pedidas.push(String(url));
    const r = typeof rutas === 'function' ? rutas(u, k) : rutas[k];
    if (r instanceof Error) throw r;
    if (r === undefined) return html('no encontrada', 404);
    return typeof r === 'string' ? html(r) : r;
  };
}

const fuenteB = { plataforma: 'successfactors', id: 'grifols', alta: '2026-12-03', empresa: 'Grifols', tipo: 'farma', base: 'https://portal.example', listado: 'busqueda' };
const fuenteS = { ...fuenteB, id: 'boehringer', listado: 'sitemap' };
const Q = '/search/?q=&sortColumn=referencedate&sortDirection=desc&startrow=';
const paginas = { [Q + '0']: fx('busqueda-p1.html'), [Q + '2']: fx('busqueda-p2.html'), [Q + '4']: fx('busqueda-p3.html') };

// ── Paginación de la búsqueda
await prueba('búsqueda: recorre todas las páginas avanzando startrow por filas y termina en el total', async () => {
  simular(paginas);
  const l = await m.listar(fuenteB);
  assert.equal(l.completo, true);
  assert.deepEqual(pedidas.map((u) => new URL(u).searchParams.get('startrow')), ['0', '2', '4']);
});
await prueba('búsqueda: solo entran los 7 países (ES, MX, BR) y el id es fuente:número', async () => {
  simular(paginas);
  const l = await m.listar(fuenteB);
  assert.deepEqual(l.items.map((x) => x.id).sort(), ['grifols:1000000001', 'grifols:1000000003', 'grifols:1000000004']);
  const x = l.items.find((i) => i.id === 'grifols:1000000003');
  assert.equal(x.titulo, 'Medical Science Liaison');
  assert.equal(x.llave, 'req');
  assert.equal(x.ref.ruta, '/job/Mexico-City-Medical-Science-Liaison/1000000003/');
  assert.equal(x.ref.fecha, '2026-12-02');
});
await prueba('búsqueda: ids estables entre dos lecturas', async () => {
  simular(paginas);
  const a = (await m.listar(fuenteB)).items.map((x) => x.id);
  const b = (await m.listar(fuenteB)).items.map((x) => x.id);
  assert.deepEqual(a, b);
});
await prueba('búsqueda: una página que repite filas ya vistas corta (sin ciclo infinito) y queda parcial', async () => {
  simular((u) => (u.pathname === '/search/' ? fx('busqueda-p1.html') : undefined));
  const l = await m.listar(fuenteB);
  assert.equal(pedidas.length, 2);
  assert.equal(l.completo, false);
});
await prueba('búsqueda: página sin filas antes del total = parcial (no cierra nada)', async () => {
  simular({ ...paginas, [Q + '4']: fx('busqueda-p3.html').replace(/<tr class="data-row[\s\S]*<\/tr>/, '') });
  const l = await m.listar(fuenteB);
  assert.equal(l.completo, false);
});
await prueba('búsqueda: plantilla sin contador de resultados = error', async () => {
  simular({ [Q + '0']: fx('busqueda-sin-contador.html') });
  await assert.rejects(m.listar(fuenteB), /plantilla desconocida/);
});
await prueba('búsqueda: total 0 = listado vacío pero parcial (un cero pasajero no cierra nada)', async () => {
  simular({ [Q + '0']: '<span class="paginationLabel">Results <b>0 – 0</b> of <b>0</b></span>' });
  const l = await m.listar(fuenteB);
  assert.deepEqual([l.items.length, l.completo], [0, false]);
});
await prueba('búsqueda: con el reloj vencido no pide más páginas y queda parcial', async () => {
  simular(paginas);
  const l = await m.listar(fuenteB, Date.now() - 1);
  assert.equal(pedidas.length, 1);
  assert.equal(l.completo, false);
  assert.equal(l.items.length, 1); // lo leído en la primera página se conserva
});

// ── País
await prueba('país por ubicación: último código de dos letras; los estados no confunden', () => {
  const casos = {
    'Sant Cugat del Valles, ES': 'es', 'Mexico City, Mexico City, MX': 'mx', 'Ciudad de Mexico, MX, 11000': 'mx',
    'Recife, PE, BR': 'br', 'Denver, CO, US': 'us', 'CO-Pueblo, US': 'us', 'Santiago, Chile': 'cl', 'São Paulo, BR': 'br',
    'Others, Brasil': 'br', 'Bogotá, Colombia': 'co', 'Santiago': null,
  };
  for (const [u, iso] of Object.entries(casos)) assert.equal(m.isoUbicacionSF(u), iso, u);
  assert.deepEqual(m.paisesUbicacionSF('Denver, CO, US'), []);
  assert.deepEqual(m.paisesUbicacionSF('Lima, PE'), ['pe']);
});
await prueba('país truncado (Boehringer): prefijo de 4 letras o más de un país objetivo', () => {
  const casos = { 'Méxi': 'mx', Mexi: 'mx', Bras: 'br', Braz: 'br', Arge: 'ar', Colo: 'co', Chil: 'cl', 'Perú': 'pe', Spai: 'es', Espa: 'es', Chin: null, Phil: null, Unit: null, Santiago: null, Ca: null, 'Méx': null };
  for (const [t, iso] of Object.entries(casos)) assert.equal(m.paisPorPrefijo(t), iso, t);
});
await prueba('ficha Boehringer: país en addressRegion truncado; addressCountry "Ca" no es Canadá', () => {
  const r = m.paisFichaSF(fx('ficha-boehringer.html'), fuenteS);
  assert.equal(r.principalIso, 'mx');
  assert.deepEqual(r.paises, ['mx']);
});
await prueba('ficha Grünenthal: solo ciudad "Santiago"; el país sale de camposPais (customfield1)', () => {
  const sin = m.paisFichaSF(fx('ficha-grunenthal.html'), fuenteB);
  assert.deepEqual([sin.principalIso, sin.paises], [null, []]);
  const con = m.paisFichaSF(fx('ficha-grunenthal.html'), { ...fuenteB, camposPais: ['customfield1'] });
  assert.deepEqual([con.principalIso, con.paises, con.ubicacion], ['cl', ['cl'], 'Santiago, Chile']);
});
await prueba('ficha con campo country y streetAddress con código postal', () => {
  const r = m.paisFichaSF(fx('ficha-campo-country.html'), fuenteB);
  assert.deepEqual([r.principalIso, r.paises], ['mx', ['mx']]);
});
await prueba('ficha Novo Nordisk: jobGeoLocation', () => {
  const r = m.paisFichaSF(fx('ficha-novo.html'), fuenteB);
  assert.deepEqual([r.principalIso, r.paises], ['mx', ['mx']]);
  assert.equal(r.ubicacion, 'Mexico City, Mexico City, MX'); // sin el <style> que el portal mete en el campo
});
await prueba('ficha de otro país: sede conocida y sin países objetivo (el worker la descarta)', async () => {
  simular({ '/job/Dublin-Clinical-Scientist/1000000002/': fx('ficha-otro-pais.html') });
  const d = await m.detalle(fuenteB, { ruta: '/job/Dublin-Clinical-Scientist/1000000002/', titulo: 'Clinical Scientist', ubicacion: 'Dublin, IE', fecha: null });
  assert.deepEqual([d.principalIso, d.paises], ['ie', []]);
});

// ── Ficha
await prueba('ficha: título, descripción completa (spans anidados), fecha, URL original', async () => {
  const ruta = '/job/Ciudad-de-Mexico-Enlace-M%C3%A9dico-Cient%C3%ADfico-M%C3%A9xi/2000000001/';
  simular({ [ruta]: fx('ficha-boehringer.html') });
  const d = await m.detalle(fuenteS, { ruta, titulo: '', ubicacion: '', fecha: null });
  assert.equal(d.titulo, 'Enlace Médico Científico');
  assert.equal(d.url, 'https://portal.example' + ruta);
  assert.equal(d.fecha, '2026-11-05');
  assert.match(d.descripcion, /Buscamos un MSL para oncología/);
  assert.match(d.descripcion, /Inglés avanzado & 3 años/);
  assert.doesNotMatch(d.descripcion, /Pie de página/);
  assert.equal(d.ubicacion, 'Ciudad de Mexico, México');
});
await prueba('ficha: un <script> en un campo no es su valor', async () => {
  simular({ '/job/x/1/': fx('ficha-grunenthal.html') });
  const d = await m.detalle({ ...fuenteB, camposPais: ['customfield4', 'customfield1'] }, { ruta: '/job/x/1/', titulo: 't', ubicacion: '', fecha: '2026-12-01' });
  assert.equal(d.principalIso, 'cl');
  assert.equal(d.fecha, '2026-12-01'); // sin datePosted: la fecha del listado
});
await prueba('fechas de SuccessFactors', () => {
  assert.equal(m.fechaSF('Thu Dec 03 02:01:00 UTC 2026'), '2026-12-03');
  assert.equal(m.fechaSF('Dec 3, 2026'), '2026-12-03');
  assert.equal(m.fechaSF('3 Dec 2026'), '2026-12-03');
  assert.equal(m.fechaSF('03/12/2026'), null);
});

// ── Sitemap
await prueba('sitemap: entran las URL que nombran un país objetivo (ciudad o país truncado); sin título', async () => {
  simular({ '/sitemap.xml': fx('sitemap.xml') });
  const l = await m.listar(fuenteS);
  assert.equal(l.completo, true);
  // Méxi, Spai, Bras (y São Paulo), Perú (Lima no se reconoce sola). Phil fuera; Santiago sin país no se reconoce.
  assert.deepEqual(l.items.map((x) => x.id).sort(), ['boehringer:2000000001', 'boehringer:2000000002', 'boehringer:2000000005', 'boehringer:2000000006']);
  assert.ok(l.items.every((x) => x.titulo === '' && x.llave === 'req'));
  assert.equal(l.items.find((x) => x.id === 'boehringer:2000000005').ref.ruta, '/job/Sao-Paulo-Trade-Marketing-&-Insights-Bras/2000000005/');
});
await prueba('sitemap: índice de sitemaps de otro origen = error; sitemap sin vacantes = error', async () => {
  simular({ '/sitemap.xml': fx('sitemap-indice.xml') });
  await assert.rejects(m.listar(fuenteS), /índice de sitemaps/);
  simular({ '/sitemap.xml': '<?xml version="1.0"?><urlset></urlset>' });
  await assert.rejects(m.listar(fuenteS), /sin vacantes/);
});
await prueba('sitemap: índice del mismo origen se lee por partes', async () => {
  const indice = fx('sitemap-indice.xml').replace('https://otro.example/sitemap_2.xml', 'https://portal.example/sitemap_2.xml');
  const [a, b] = fx('sitemap.xml').split('<url><loc>https://portal.example/job/Muntinlupa');
  simular({ '/sitemap.xml': indice, '/sitemap_1.xml': a + '</urlset>', '/sitemap_2.xml': '<urlset><url><loc>https://portal.example/job/Muntinlupa' + b });
  const l = await m.listar(fuenteS);
  assert.equal(l.items.length, 4);
});

// ── Fallas de red, 5xx y 429
await prueba('falla de red: un reintento y luego error (la fuente no cierra nada)', async () => {
  simular(() => new Error('ECONNRESET'));
  await assert.rejects(m.listar(fuenteB), /sin respuesta/);
  assert.equal(pedidas.length, 2);
});
await prueba('5xx: un reintento; si responde, sigue', async () => {
  let primera = true;
  simular((u, k) => {
    if (k === Q + '0' && primera) { primera = false; return html('caído', 503); }
    return paginas[k];
  });
  const l = await m.listar(fuenteB);
  assert.equal(l.completo, true);
  assert.equal(pedidas.filter((u) => u.endsWith('startrow=0')).length, 2);
});
await prueba('429 en el listado: error inmediato, sin reintento', async () => {
  simular(() => html('<html>Security Check</html>', 429));
  await assert.rejects(m.listar(fuenteB), /HTTP 429/);
  assert.equal(pedidas.length, 1);
});
await prueba('429 en una ficha: las fichas siguientes del mismo portal no salen a la red', async () => {
  simular(() => html('lento', 429));
  const ref = { ruta: '/job/x/1/', titulo: 't', ubicacion: '', fecha: null };
  await assert.rejects(m.detalle(fuenteB, ref), /HTTP 429/);
  await assert.rejects(m.detalle(fuenteB, ref), /429 previo/);
  await assert.rejects(m.detalle(fuenteB, ref), /429 previo/);
  assert.equal(pedidas.length, 1);
});
await prueba('un 429 de una corrida anterior no bloquea la siguiente lectura de la fuente', async () => {
  simular(() => html('lento', 429));
  await assert.rejects(m.detalle(fuenteB, { ruta: '/job/x/1/', titulo: 't', ubicacion: '', fecha: null }), /HTTP 429/);
  simular(paginas);
  assert.equal((await m.listar(fuenteB)).completo, true);
});
await prueba('429 de un portal no tumba a otra fuente', async () => {
  simular((u, k) => (u.host === 'portal.example' ? html('x', 429) : paginas[k]));
  await assert.rejects(m.listar(fuenteB), /HTTP 429/);
  const otra = { ...fuenteB, id: 'chiesi', base: 'https://otro.example' };
  const l = await m.listar(otra);
  assert.equal(l.items.length, 3);
});
await prueba('ficha 404 (vacante retirada) = error de esa ficha, no del portal', async () => {
  simular({});
  await assert.rejects(m.detalle(fuenteB, { ruta: '/job/x/1/', titulo: 't', ubicacion: '', fecha: null }), /HTTP 404/);
  simular({ '/job/x/2/': fx('ficha-novo.html') });
  assert.equal((await m.detalle(fuenteB, { ruta: '/job/x/2/', titulo: 't', ubicacion: '', fecha: null })).principalIso, 'mx');
});

// ── robots.txt (texto real de los 6 portales el 3 dic 2026)
const robotsCSB = 'User-agent: *\nDisallow: /applybutton/\nDisallow: /talentcommunity/\nDisallow: /mobile/talentcommunity/\nDisallow: /emailsubscribe/\nDisallow: /email/image/\nDisallow: /services/\nDisallow: /preapply/\nDisallow: /error\nDisallow: /unsubscribe/\nDisallow: /reset/';
await prueba('robots.txt de CSB permite las rutas del lector (búsqueda y sitemap)', async () => {
  for (const f of [fuenteB, fuenteS]) {
    const { origen, rutas } = m.rutasDe(f);
    assert.equal(origen, 'https://portal.example');
    simular({ '/robots.txt': robotsCSB });
    assert.equal((await m.robotsPermite(origen, rutas)).ok, true);
  }
  assert.deepEqual(m.rutasDe(fuenteS).rutas, ['/sitemap.xml', '/job/x/1/']);
});
await prueba('robots.txt que prohíbe /search/ o /job/ salta la fuente', async () => {
  simular({ '/robots.txt': robotsCSB + '\nDisallow: /search/' });
  assert.equal((await m.robotsPermite('https://portal.example', m.rutasDe(fuenteB).rutas)).ok, false);
  simular({ '/robots.txt': robotsCSB + '\nDisallow: /job/' });
  assert.equal((await m.robotsPermite('https://portal.example', m.rutasDe(fuenteS).rutas)).ok, false);
});

// ── Configuración
await prueba('fuentes SuccessFactors: base https sin diagonal final, listado válido, alta con fecha', () => {
  const sf = m.FUENTES.filter((f) => f.plataforma === 'successfactors');
  assert.deepEqual(sf.map((f) => f.id).sort(), ['boehringer', 'chiesi', 'grifols', 'grunenthal', 'novonordisk']);
  for (const f of sf) {
    assert.match(f.base, /^https:\/\/[a-z0-9.-]+$/);
    assert.ok(['busqueda', 'sitemap'].includes(f.listado));
    assert.match(f.alta, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(f.tipo, 'farma');
  }
  assert.equal(sf.find((f) => f.id === 'boehringer').listado, 'sitemap');
  assert.deepEqual(sf.find((f) => f.id === 'grunenthal').camposPais, ['customfield1']);
});
await prueba('Servier no está en ninguna lista (sus términos prohíben robots)', () => {
  assert.ok(![...m.FUENTES, ...m.FUENTES_PENDIENTES].some((f) => /servier/i.test(f.id + f.empresa)));
});
console.log(`ok: ${n} pruebas`);
