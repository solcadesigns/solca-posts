/**
 * Prueba real de solo lectura de una fuente del buscador de vacantes (14 dic 2026): sale a internet, no toca D1.
 * Usa las funciones reales del worker (robotsPermite, listar, detalle) y la clasificación, igual que /run?modo=probar,
 * pero desde la Mac. Respeta el ritmo de cada lector (pausas y reintentos del worker).
 *
 * Uso:
 *   node scripts/probar-vacantes-fuente.mjs <id> [fichas]          fuente de FUENTES o FUENTES_PENDIENTES
 *   node scripts/probar-vacantes-fuente.mjs --json '<fuente>' [fichas]
 * `fichas`: cuántas fichas leer (por omisión 5; "todas" lee todas). Imprime un JSON con conteos por país y ejemplos.
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'vacantes-probar-'));
const salida = join(dir, 'probar.mjs');
await build({
  stdin: {
    contents: `export * from './workers/vacantes/plataformas';
      export { FUENTES, FUENTES_PENDIENTES } from './src/lib/vacantes-fuentes';
      export { tipoEmpresaVacante, clasificarRolEmpresa, clasificarNivel } from './src/lib/vacantes-clasificar';
      export { extraerDescriptores } from './src/lib/vacantes-descriptores';`,
    resolveDir: raiz, loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', outfile: salida, logLevel: 'silent',
});
const m = await import(salida);
rmSync(dir, { recursive: true, force: true });

const args = process.argv.slice(2);
let f;
if (args[0] === '--json') {
  f = JSON.parse(args[1]);
  args.splice(0, 2);
} else {
  f = [...m.FUENTES, ...m.FUENTES_PENDIENTES].find((x) => x.id === args[0]);
  args.shift();
  if (!f) {
    console.error('fuente desconocida');
    process.exit(2);
  }
}
const nFichas = args[0] === 'todas' ? Infinity : Number(args[0] ?? 5);

const t0 = Date.now();
const peticiones = { n: 0 };
const fetchReal = globalThis.fetch;
globalThis.fetch = (...a) => { peticiones.n++; return fetchReal(...a); };

const { origen, rutas } = m.rutasDe(f);
const robots = await m.robotsPermite(origen, rutas);
if (!robots.ok) {
  console.log(JSON.stringify({ fuente: f.id, robots }, null, 2));
  process.exit(0);
}
const listado = await m.listar(f);
const tListado = Date.now() - t0;
const pListado = peticiones.n;
const porPais = {};
const sede = {};
const ejemplos = [];
const errores = [];
let leidas = 0;
let sinPais = 0;
const llaves = new Set();
for (const x of listado.items) {
  if (leidas >= nFichas) break;
  leidas++;
  try {
    const d = await m.detalle(f, x.ref);
    if (!d) continue;
    if (!d.paises.length) { sinPais++; continue; }
    for (const p of d.paises) porPais[p] = (porPais[p] ?? 0) + 1;
    sede[d.principalIso ?? 'null'] = (sede[d.principalIso ?? 'null'] ?? 0) + 1;
    const id = x.porFicha ? `${f.id}:${d.llave ?? x.alias}` : x.id;
    llaves.add(id);
    if (ejemplos.length < 3) {
      const titulo = d.titulo || x.titulo;
      const desc = m.extraerDescriptores(d.descripcion, titulo);
      const tipo = m.tipoEmpresaVacante(f, titulo, d.descripcion);
      ejemplos.push({
        id, titulo, url: d.url, ubicacion: d.ubicacion, paises: d.paises, sede: d.principalIso, fecha: d.fecha,
        rol: m.clasificarRolEmpresa(titulo, tipo), nivel: m.clasificarNivel(titulo, desc.anios_min),
        descripcion: d.descripcion ? `${d.descripcion.length} caracteres: ${d.descripcion.slice(0, 160).replace(/\s+/g, ' ')}…` : null,
      });
    }
  } catch (err) {
    errores.push(`${x.id}: ${String(err).slice(0, 160)}`);
  }
}
console.log(JSON.stringify({
  fuente: f.id, plataforma: f.plataforma ?? 'workday', robots, completo: listado.completo, listadas: listado.items.length,
  fichasLeidas: leidas, sinPaisObjetivo: sinPais, idsDefinitivos: llaves.size,
  paises: porPais, sedes: sede, errores,
  peticiones: { listado: pListado, total: peticiones.n }, ms: { listado: tListado, total: Date.now() - t0 },
  ids: [...llaves].sort(), ejemplos,
  idsListado: process.env.IDS_LISTADO ? listado.items.map((x) => x.id) : undefined,
}, null, 2));
