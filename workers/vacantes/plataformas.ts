/**
 * Lectores por plataforma (23 oct 2026). Cada plataforma sabe listar las vacantes de
 * los países objetivo y leer el detalle de una vacante; el resto del proceso (guardar,
 * clasificar, cerrar, controles) es común y vive en index.ts.
 *
 * - Workday: API pública /wday/cxs/<tenant>/<site>/jobs y detalle por externalPath.
 * - Phenom: página search-results con los resultados embebidos (eagerLoadRefineSearch),
 *   filtrada por país con qcountry, y ficha /job/<id> con JSON-LD JobPosting (schema.org).
 * - Jibe: /api/jobs?country=<país>&limit=100 con la descripción completa en el listado.
 * - Jobvite: lista HTML /<empresa>/jobs en una página y ficha /<empresa>/job/<id> con JSON-LD JobPosting.
 * - SuccessFactors (Career Site Builder): /search/ paginada o /sitemap.xml, y ficha /job/<slug>/<id>/ con microdatos
 *   schema.org (sin JSON-LD). Una petición a la vez, pausa de 1 s, y un 429 detiene la fuente sin reintentar.
 * - TalentBrew (Radancy: AstraZeneca, Sanofi, ICON; 14 dic 2026): páginas de localidad por país y ficha con JSON-LD.
 *   La requisición sale de la ficha: ver `porFicha` en ItemListado y la resolución en index.ts.
 * - Novartis (portal propio, 14 dic 2026): tabla /careers/career-search filtrada por país y ficha con JSON-LD.
 * - IQVIA (portal propio, 15 dic 2026): /jobs con todas las vacantes embebidas, sitemap como control y ficha con JSON-LD.
 *
 * Workday (14 dic 2026): ante 429 o 5xx se reintenta con espera (Retry-After si viene; si no, 30 s, 90 s y 180 s con
 * ±20 % de azar), una petición a la vez con pausa de 1 s, y nunca más allá del reloj del cron. Ver pedirWorkday.
 */
import {
  PAISES_OBJETIVO,
  PAIS_EN,
  PAIS_NOMBRE,
  paisesEnTexto,
  type Fuente,
  type FuenteWorkday,
  type FuentePhenom,
  type FuenteJibe,
  type FuenteJobvite,
  type FuenteSuccessFactors,
  type FuenteTalentBrew,
  type FuenteNovartis,
  type FuenteIqvia,
  type PaisObjetivo,
} from '../../src/lib/vacantes-fuentes';

export const UA = 'Mozilla/5.0 (compatible; SolcaVacantes/1.0; +https://solcaciencia.com/vacantes)';
const PAGE = 20;
const MAX_PAGES = 60;
const DESC_MAX = 20000;

export interface ItemListado {
  id: string;            // fuente:llave (provisional si porFicha: fuente:<alias>)
  titulo: string;
  llave: 'req' | 'ruta';
  ref: unknown;          // lo que necesita detalle() para leer la ficha
  // Plataformas cuyo listado no trae la requisición (TalentBrew): `alias` es el id del portal y el id definitivo
  // (fuente:<requisición>) sale de la ficha (Detalle.llave). index.ts reconoce las ya guardadas por su URL (aliasDe).
  alias?: string;
  porFicha?: boolean;
  // URL pública de la ficha, si el listado la conoce (Phenom, TalentBrew, Novartis, IQVIA). index.ts la usa para cambiar la URL
  // guardada cuando la fuente cambia de plataforma (14 dic 2026: las URL de Workday pasan a la del portal).
  url?: string;
}

export interface Listado {
  items: ItemListado[];
  completo: boolean;     // false si no se pudieron leer todas las páginas
  // Total del portal en cada país objetivo (TalentBrew y Novartis lo anuncian país por país; en IQVIA se cuenta). index.ts deja la
  // lectura parcial un día si un país con vacantes activas en D1 pasa a 0 (puede ser un cambio del portal).
  totalesPais?: Partial<Record<PaisObjetivo, number>>;
  motivo?: string;       // por qué no está completo, para la bitácora (vacantes_corridas.error)
  // Ids que otra página del portal (el sitemap de IQVIA) da por publicados aunque no salgan en el listado: no se cierran.
  publicadas?: Set<string>;
}

export interface Detalle {
  titulo: string;
  url: string;
  principalIso: string | null;   // país de la ubicación principal (ISO-2, minúsculas), aunque no sea objetivo
  paises: PaisObjetivo[];
  ubicacion: string;
  nUbicaciones: number;
  modalidad: string | null;      // texto crudo para clasificarModalidad
  fecha: string | null;          // YYYY-MM-DD
  descripcion: string | null;    // texto plano
  llave?: string | null;         // requisición leída en la ficha (solo plataformas con porFicha)
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reloj y espera de los reintentos de Workday. Las pruebas los reemplazan para simular el tiempo sin esperar. */
export const reloj = {
  ahora: () => Date.now(),
  dormir: (ms: number) => espera(ms) as Promise<unknown>,
  azar: () => Math.random(),
};

/**
 * Ritmo con Workday (14 dic 2026). Workday está detrás de la protección de bots de Cloudflare y responde 429 de forma
 * intermitente (diagnóstico en _docs/VACANTES_WORKDAY_429_2026-12-14.md). Pausa antes de cada petición (listado y
 * fichas, una a la vez); ante 429, 5xx o falla de red, hasta 3 reintentos: si la respuesta trae Retry-After se espera
 * eso (hasta `retryAfterMaxMs`; más que eso, se deja para la siguiente corrida); si no, 30 s, 90 s y 180 s con ±20 % de
 * azar. Ninguna espera pasa del reloj del cron (`limite`). No se cambia nada para pasar el desafío: solo se espera.
 */
export const WD_RITMO = { pausaMs: 1000, esperasMs: [30000, 90000, 180000], azar: 0.2, retryAfterMaxMs: 300000, timeoutMs: 25000 };

/** Hosts de Workday que agotaron los reintentos con 429 en esta lectura: lo que falta de esa fuente no sale a la red. */
const wdAgotados = new Set<string>();

/** Para las pruebas y al empezar cada lectura de una fuente Workday. */
export function wdReiniciarLimites(host?: string): void {
  if (host) wdAgotados.delete(host);
  else wdAgotados.clear();
}

/** Retry-After en milisegundos: segundos ("120") o fecha HTTP. Vacío o ilegible: null. */
export function retryAfterMs(valor: string | null | undefined, ahora: number): number | null {
  const v = (valor ?? '').trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - ahora) : null;
}

/**
 * Petición JSON a la API de Workday con pausa y reintentos (WD_RITMO). `body` null = GET (ficha); objeto = POST (listado).
 * `limite`: Date.now() después del cual no se espera más; si el siguiente reintento no cabe, lanza "sin tiempo para
 * reintentar" y la fuente queda en error o parcial sin cerrar nada (index.ts). Tras agotar los reintentos con 429, el
 * host queda marcado para el resto de la lectura.
 */
export async function pedirWorkday(url: string, body: unknown | null, limite = Number.POSITIVE_INFINITY): Promise<any> {
  const r = await respuestaWorkday(url, body, limite, 'application/json');
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json(); // JSON inválido con 200 lanza: un reintento no lo arregla
}

/**
 * Núcleo de pedirWorkday: devuelve la respuesta si es 2xx o un 4xx que no se reintenta (404, 403…), y lanza si se
 * agotan los reintentos de 429, 5xx o red. El robots.txt de Workday también pasa por aquí (con Accept de texto).
 */
async function respuestaWorkday(url: string, body: unknown | null, limite: number, accept: string): Promise<Response> {
  const host = new URL(url).host;
  if (wdAgotados.has(host)) throw new Error(`HTTP 429 previo en ${host}: reintentos agotados en esta lectura`);
  for (let intento = 0; ; intento++) {
    await reloj.dormir(WD_RITMO.pausaMs);
    let status = 0;
    let r: Response | null = null;
    try {
      r = await fetch(url, body === null
        ? { headers: { Accept: accept, 'User-Agent': UA }, signal: AbortSignal.timeout(WD_RITMO.timeoutMs) }
        : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(WD_RITMO.timeoutMs),
        });
      status = r.status;
    } catch {
      r = null; // falla de red o tiempo agotado: se reintenta como un 5xx
    }
    if (r && r.ok) return r;
    const queEs = status ? `HTTP ${status}` : 'sin respuesta';
    if (r && status !== 429 && status < 500) return r; // otro 4xx: no se reintenta; quien llama decide
    if (intento >= WD_RITMO.esperasMs.length) {
      if (status === 429) wdAgotados.add(host);
      throw new Error(`${queEs} ${url} (tras ${intento} reintentos)`);
    }
    const ra = status === 429 || status === 503 ? retryAfterMs(r?.headers.get('Retry-After'), reloj.ahora()) : null;
    if (ra !== null && ra > WD_RITMO.retryAfterMaxMs) {
      if (status === 429) wdAgotados.add(host);
      throw new Error(`${queEs} ${url} (Retry-After de ${Math.round(ra / 1000)} s: queda para la siguiente corrida)`);
    }
    const ms = ra ?? Math.round(WD_RITMO.esperasMs[intento] * (1 - WD_RITMO.azar + 2 * WD_RITMO.azar * reloj.azar()));
    if (reloj.ahora() + ms > limite) throw new Error(`${queEs} ${url} (sin tiempo para reintentar: esperaría ${Math.round(ms / 1000)} s)`);
    await reloj.dormir(ms);
  }
}

/** HTML de un portal. Phenom responde 410/429 si se le pide rápido: se espera y se reintenta una vez. */
async function getTexto(url: string): Promise<string> {
  for (let intento = 0; intento < 2; intento++) {
    const r = await fetch(url, { headers: { Accept: 'text/html', 'User-Agent': UA } });
    if (r.ok) return r.text();
    if (intento === 0 && (r.status === 410 || r.status === 429 || r.status >= 500)) {
      await espera(2500);
      continue;
    }
    throw new Error(`HTTP ${r.status} ${url}`);
  }
  throw new Error(`HTTP sin respuesta ${url}`);
}

/** Pausa entre fichas de Phenom para no saturar el portal. */
export const PAUSA_PHENOM_MS = 400;

/** Decodifica entidades HTML (Phenom manda el HTML de la descripción escapado: &lt;p&gt;…). */
export function decodificarEntidades(t: string): string {
  return t
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    // TalentBrew escribe los acentos en hexadecimal ("Oncolog&#xED;a", 14 dic 2026).
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

export function textoPlano(html: string): string {
  return html
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, DESC_MAX);
}

// ──────────────────────────────── robots.txt

/**
 * ¿El robots.txt del portal permite las rutas que usamos? (RFC 9309, simplificado)
 * - Grupos de varias líneas User-agent seguidas; se usa el grupo de "solcavacantes" si existe, si no el de "*".
 * - Comentarios con # se ignoran; "*" es comodín y "$" es fin de ruta.
 * - Gana la regla más larga que coincida (Allow o Disallow); empate: gana Allow.
 * - 404 = todo permitido; 5xx, 429 (tras un reintento) o falla de red = se salta la fuente (se asume prohibido).
 */
export async function robotsPermite(origen: string, rutas: string[], limite = Number.POSITIVE_INFINITY): Promise<{ ok: boolean; regla?: string }> {
  let txt = '';
  // Workday (14 dic 2026): el robots.txt va con la misma política que el resto de sus consultas (pausa, Retry-After,
  // esperas de 30, 90 y 180 s, corte por reloj). Antes un 429 aquí dejaba la fuente en error sin esperar.
  if (new URL(origen).host.endsWith('.myworkdayjobs.com')) {
    wdReiniciarLimites(new URL(origen).host);
    try {
      const r = await respuestaWorkday(`${origen}/robots.txt`, null, limite, 'text/plain');
      if (!r.ok) return { ok: true }; // 404 u otro 4xx: sin robots.txt
      txt = await r.text();
    } catch (err) {
      const m = String(err);
      return { ok: false, regla: /429/.test(m) ? `sin confirmar: robots.txt respondió 429 tras reintentos (${m.slice(0, 120)})` : `robots.txt no respondió (${m.slice(0, 120)})` };
    }
    return reglasPermiten(txt, rutas);
  }
  try {
    let r = await fetch(`${origen}/robots.txt`, { headers: { 'User-Agent': UA } });
    // 429 es un límite de velocidad o un desafío de Cloudflare (página HTML, no el robots.txt): no se puede
    // confirmar el permiso. Se reintenta una vez; si sigue, se trata como 5xx (2 dic 2026, caso Bayer).
    if (r.status === 429) {
      await espera(3000);
      r = await fetch(`${origen}/robots.txt`, { headers: { 'User-Agent': UA } });
    }
    if (r.status === 429) return { ok: false, regla: 'sin confirmar: robots.txt respondió 429 (límite o desafío)' };
    if (r.status >= 500) return { ok: false, regla: `robots.txt respondió ${r.status}` };
    if (!r.ok) return { ok: true };
    txt = await r.text();
  } catch {
    return { ok: false, regla: 'robots.txt no respondió' };
  }
  return reglasPermiten(txt, rutas);
}

/** ¿El texto de un robots.txt permite todas las rutas? (grupo de SolcaVacantes o, si no hay, el de "*"). */
function reglasPermiten(txt: string, rutas: string[]): { ok: boolean; regla?: string } {
  type Regla = { allow: boolean; ruta: string };
  const grupos: Array<{ agentes: string[]; reglas: Regla[] }> = [];
  let actual: { agentes: string[]; reglas: Regla[] } | null = null;
  let ultimaFueAgente = false;
  for (const cruda of txt.split(/\r?\n/)) {
    const linea = cruda.replace(/#.*$/, '').trim();
    if (!linea) continue;
    const idx = linea.indexOf(':');
    if (idx < 0) continue;
    const clave = linea.slice(0, idx).trim().toLowerCase();
    const valor = linea.slice(idx + 1).trim();
    if (clave === 'user-agent') {
      if (!actual || !ultimaFueAgente) {
        actual = { agentes: [], reglas: [] };
        grupos.push(actual);
      }
      actual.agentes.push(valor.toLowerCase());
      ultimaFueAgente = true;
    } else if ((clave === 'allow' || clave === 'disallow') && actual) {
      ultimaFueAgente = false;
      if (valor) actual.reglas.push({ allow: clave === 'allow', ruta: valor });
    } else {
      ultimaFueAgente = false;
    }
  }
  const grupo = grupos.find((g) => g.agentes.some((a) => a.includes('solcavacantes'))) ?? grupos.find((g) => g.agentes.includes('*'));
  if (!grupo) return { ok: true };
  // "*" = cualquier cosa; "$" final = fin de ruta; cualquier otro "$" se toma literal.
  const aRegex = (r: string) => {
    const fin = r.endsWith('$');
    const cuerpo = (fin ? r.slice(0, -1) : r).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + cuerpo + (fin ? '$' : ''));
  };
  for (const ruta of rutas) {
    let mejor: Regla | null = null;
    for (const regla of grupo.reglas) {
      if (!aRegex(regla.ruta).test(ruta)) continue;
      if (!mejor || regla.ruta.length > mejor.ruta.length || (regla.ruta.length === mejor.ruta.length && regla.allow)) mejor = regla;
    }
    if (mejor && !mejor.allow) return { ok: false, regla: `${mejor.ruta} (bloquea ${ruta})` };
  }
  return { ok: true };
}

/** Rutas reales que pide el lector (con su query), para revisarlas contra robots.txt. */
export function rutasDe(f: Fuente): { origen: string; rutas: string[] } {
  if (f.plataforma === 'jibe') return { origen: f.base, rutas: ['/api/jobs?country=Mexico&limit=100&page=1', '/jobs/0'] };
  if (f.plataforma === 'jobvite') {
    const u = new URL(f.base);
    return { origen: u.origin, rutas: [`${u.pathname}/jobs`, `${u.pathname}/job/x`] };
  }
  if (f.plataforma === 'successfactors') {
    // Rutas exactas que pide el lector: la lista (búsqueda o sitemap) y una ficha.
    const lista = f.listado === 'sitemap' ? '/sitemap.xml' : SF_RUTA_BUSQUEDA + '0';
    return { origen: new URL(f.base).origin, rutas: [lista, '/job/x/1/'] };
  }
  if (f.plataforma === 'phenom') {
    const u = new URL(f.base);
    return { origen: u.origin, rutas: [`${u.pathname}/search-results`, `${u.pathname}/search-results?qcountry=Mexico&from=0`, `${u.pathname}/job/0`] };
  }
  if (f.plataforma === 'talentbrew') {
    const u = new URL(f.base);
    return {
      origen: u.origin,
      rutas: [new URL(urlLocalidadTB(f, 'mx', 1)).pathname, new URL(urlLocalidadTB(f, 'mx', 2)).pathname, `${u.pathname.replace(/\/$/, '')}/job/x/y/${f.org}/1`],
    };
  }
  if (f.plataforma === 'novartis') {
    return { origen: new URL(f.base).origin, rutas: [`${NV_RUTA_LISTA}LOC_MX${NV_ORDEN}&page=0`, `${NV_RUTA_LISTA}LOC_MX${NV_ORDEN_INVERSO}&page=0`, '/careers/career-search/job/details/req-1-x'] };
  }
  if (f.plataforma === 'iqvia') {
    const u = new URL(f.base);
    return { origen: u.origin, rutas: [`${u.pathname}/jobs`, `${u.pathname}/sitemap.xml`, `${u.pathname}/jobs/R1-0`] };
  }
  const sitios = [f.site, ...(f.sitiosExtra ?? [])];
  return { origen: `https://${f.host}`, rutas: sitios.flatMap((s) => [`/wday/cxs/${f.tenant}/${s}/jobs`, `/wday/cxs/${f.tenant}/${s}/job/x`]) };
}

// ──────────────────────────────── Workday

const RX_PAIS_EN = /^(United States( of America)?|United Kingdom.*|Germany|China|India|Japan|France|Canada|Switzerland|Italy|Netherlands|Belgium|Poland|Ireland|Australia)$/i;

/** Busca en las facetas de ubicación los ids de los países objetivo. Prefiere la faceta de país. */
function facetasPais(facets: any[]): { param: string; ids: string[] } | 'ninguno' | null {
  const found: Record<string, string[]> = {};
  let paisesReconocidos = 0; // valores de una faceta de país (Country) que el portal sí publica
  let enIngles = 0; // de esos, cuántos son países conocidos en inglés: prueba de que el idioma se puede leer
  const walk = (list: any[], parent?: string) => {
    for (const f of list ?? []) {
      const param: string | undefined = f.facetParameter ?? parent;
      for (const v of f.values ?? []) {
        if (Array.isArray(v.values) && v.values.length) {
          walk([v], v.facetParameter ?? param);
          continue;
        }
        if (!param || !/ocation|ountry/i.test(param)) continue;
        if (/ountry/i.test(f.descriptor ?? '') || /ountry/i.test(param)) {
          paisesReconocidos++;
          if (RX_PAIS_EN.test(v.descriptor ?? '')) enIngles++;
        }
        if (paisesEnTexto(v.descriptor).length) (found[param] ??= []).push(v.id);
      }
    }
  };
  walk(facets);
  const params = Object.keys(found);
  // Workday solo lista países con al menos una vacante. Si hay faceta de país pero ninguno es objetivo,
  // la empresa no tiene vacantes en los 7 países hoy: es un listado vacío, no un error (BMS, 19 nov 2026).
  // Si las facetas vienen en otro idioma o formato (p. ej. "Mexique" o "MX"), no se puede saber: sigue siendo error.
  if (!params.length) return paisesReconocidos >= 3 && enIngles >= 1 ? 'ninguno' : null;
  const pref = params.find((p) => /ountry/i.test(p)) ?? params.find((p) => p === 'locations') ?? params[0];
  return { param: pref, ids: found[pref] };
}

/**
 * Listado de Workday. Con `sitiosExtra` (BD: un sitio por país; Parexel: egresados) recorre cada sitio y une por id:
 * la misma requisición publicada en varios sitios queda una sola vez y su ficha se lee del primer sitio que la trae.
 * Si cualquier sitio falla, la fuente entera falla (no se cierra nada); si un sitio queda incompleto, la fuente es parcial.
 */
async function listarWorkday(f: FuenteWorkday, limite: number): Promise<Listado> {
  const vistos = new Map<string, ItemListado>();
  let completo = true;
  wdReiniciarLimites(f.host); // cada lectura empieza sin los 429 de una lectura anterior del mismo isolate
  for (const site of [f.site, ...(f.sitiosExtra ?? [])]) {
    const r = await listarSitioWorkday(f, site, site !== f.site, limite);
    if (!r.completo) completo = false;
    for (const x of r.items) if (!vistos.has(x.id)) vistos.set(x.id, x);
  }
  return { items: [...vistos.values()], completo };
}

async function listarSitioWorkday(f: FuenteWorkday, site: string, extra: boolean, limite: number): Promise<Listado> {
  const base = `https://${f.host}/wday/cxs/${f.tenant}/${site}`;
  const first = await pedirWorkday(`${base}/jobs`, { appliedFacets: {}, limit: 1, offset: 0, searchText: '' }, limite);
  // Un sitio adicional por país (BD Perú) puede quedarse sin vacantes: sin facetas, pero no es un error.
  // Riesgo aceptado: un 429 o un sitio renombrado lanzan error (no llegan aquí); solo un JSON válido con total 0 pasa.
  if (extra && (first.total ?? 0) === 0 && !(first.jobPostings ?? []).length) return { items: [], completo: true };
  // Sitio de un solo país (BD): sin filtro de faceta; la ficha decide el país y las de fuera se descartan.
  const dePais = f.sitiosDePais?.includes(site) ?? false;
  const fac = dePais ? { param: '', ids: [] as string[] } : facetasPais(first.facets);
  if (!fac) throw new Error(`sin facetas de país objetivo${extra ? ` (sitio ${site})` : ''}`);
  if (fac === 'ninguno') return { items: [], completo: (first.total ?? 0) > 0 };
  const filtro = dePais ? {} : { [fac.param]: fac.ids };
  const items: ItemListado[] = [];
  let total = Infinity;
  let leidas = 0;
  const rutas = new Set<string>();
  for (let p = 0; p < MAX_PAGES && p * PAGE < total; p++) {
    const d = await pedirWorkday(`${base}/jobs`, { appliedFacets: filtro, limit: PAGE, offset: p * PAGE, searchText: '' }, limite);
    if (p === 0) total = d.total ?? 0;
    const page: Array<{ title?: string; externalPath?: string; bulletFields?: string[]; locationsText?: string }> = d.jobPostings ?? [];
    if (!page.length) break;
    // Una fila repetida entre páginas no cuenta: si la paginación repite una y omite otra, la lectura queda parcial y no
    // cierra nada (con lectura semanal basta una ausencia para cerrar).
    for (const x of page) {
      if (x.externalPath && rutas.has(x.externalPath)) continue;
      if (x.externalPath) rutas.add(x.externalPath);
      leidas++;
    }
    // Workday a veces devuelve entradas incompletas (solo bulletFields): no se pueden leer.
    for (const x of page) {
      if (!x.externalPath || !x.title || RX_PRUEBA.test(x.title)) continue;
      const req = x.bulletFields?.[0];
      items.push({
        id: `${f.id}:${req ?? x.externalPath}`, titulo: x.title, llave: req ? 'req' : 'ruta',
        ref: { externalPath: x.externalPath, locationsText: x.locationsText ?? '', site },
      });
    }
  }
  return { items, completo: leidas >= Math.min(total, MAX_PAGES * PAGE) };
}

async function detalleWorkday(f: FuenteWorkday, ref: unknown, limite: number): Promise<Detalle | null> {
  const { externalPath, locationsText, site: sitioRef } = ref as { externalPath: string; locationsText: string; site?: string };
  const site = sitioRef ?? f.site;
  const det = await pedirWorkday(`https://${f.host}/wday/cxs/${f.tenant}/${site}${externalPath}`, null, limite);
  const info = det.jobPostingInfo ?? {};
  const titulo: string = info.title ?? '';
  const adicionales: string[] = Array.isArray(info.additionalLocations) ? info.additionalLocations : [];
  const ubic = [info.location, ...adicionales, info.country?.descriptor, locationsText].filter(Boolean).join(' | ');
  const alpha2: string | undefined = info.jobRequisitionLocation?.country?.alpha2Code ?? info.country?.alpha2Code;
  const principalIso = alpha2 ? alpha2.toLowerCase() : null;
  const paises = [...new Set<PaisObjetivo>([
    ...(principalIso && (PAISES_OBJETIVO as readonly string[]).includes(principalIso) ? [principalIso as PaisObjetivo] : []),
    ...paisesEnTexto(ubic),
  ])];
  return {
    titulo,
    url: typeof info.externalUrl === 'string' && info.externalUrl.startsWith('https://') ? info.externalUrl : `https://${f.host}/${site}${externalPath}`,
    principalIso,
    paises,
    ubicacion: String(info.location ?? locationsText ?? '').slice(0, 300),
    nUbicaciones: 1 + adicionales.length,
    modalidad: info.remoteType ?? null,
    fecha: typeof info.startDate === 'string' ? info.startDate.slice(0, 10) : null,
    descripcion: info.jobDescription ? textoPlano(String(info.jobDescription)) : null,
  };
}

// ──────────────────────────────── Phenom

/** Extrae el objeto JSON que sigue a una clave dentro del HTML (balanceando llaves). */
function objetoTras(html: string, clave: string): any | null {
  const i = html.indexOf(clave);
  if (i < 0) return null;
  const j = html.indexOf('{', i);
  if (j < 0) return null;
  let prof = 0;
  let enCadena = false;
  for (let k = j; k < html.length; k++) {
    const c = html[k];
    if (enCadena) {
      if (c === '\\') k++;
      else if (c === '"') enCadena = false;
      continue;
    }
    if (c === '"') enCadena = true;
    else if (c === '{') prof++;
    else if (c === '}' && --prof === 0) {
      try {
        return JSON.parse(html.slice(j, k + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

const ISO_POR_NOMBRE: Record<string, string> = {
  mexico: 'mx', 'méxico': 'mx', brazil: 'br', brasil: 'br', argentina: 'ar', colombia: 'co', chile: 'cl',
  peru: 'pe', 'perú': 'pe', spain: 'es', 'españa': 'es',
  // Fuera de los 7 países (para es_principal = 0 con país conocido, como en Workday).
  'united states': 'us', 'united states of america': 'us', 'united kingdom': 'gb', germany: 'de', france: 'fr',
  italy: 'it', portugal: 'pt', switzerland: 'ch', ireland: 'ie', belgium: 'be', netherlands: 'nl', poland: 'pl',
  india: 'in', china: 'cn', canada: 'ca', 'puerto rico': 'pr', bulgaria: 'bg', hungary: 'hu', 'czech republic': 'cz',
  // 15 dic 2026: sedes europeas y de la región que comparten vacante con los 7 países en el portal de IQVIA.
  greece: 'gr', romania: 'ro', serbia: 'rs', croatia: 'hr', slovakia: 'sk', slovenia: 'si', austria: 'at', denmark: 'dk',
  sweden: 'se', finland: 'fi', norway: 'no', latvia: 'lv', lithuania: 'lt', estonia: 'ee', ukraine: 'ua', turkey: 'tr',
  israel: 'il', 'south africa': 'za', kenya: 'ke', egypt: 'eg', 'costa rica': 'cr', guatemala: 'gt', panama: 'pa', ecuador: 'ec',
};

interface JobPhenom {
  jobId?: string;
  title?: string;
  country?: string;
  location?: string;
  multi_location?: string[];
  postedDate?: string;
}

/** Vacantes de prueba que algunos portales dejan publicadas ("DO NOT APPLY - TEST REQ"). */
export const RX_PRUEBA = /(do not apply|test req|\btest posting\b|no aplicar)/i;

async function listarPhenom(f: FuentePhenom): Promise<Listado> {
  const vistos = new Map<string, ItemListado>();
  let completo = true;
  // Total sin filtro: si un país no existe en el portal, Phenom ignora qcountry y devuelve todo.
  // Ojo: el parámetro s=1 también hace que ignore qcountry; la paginación usa solo from.
  const sinFiltro = objetoTras(await getTexto(`${f.base}/search-results`), '"eagerLoadRefineSearch"');
  const totalGlobal: number = sinFiltro?.totalHits ?? -1;
  for (const p of PAISES_OBJETIVO) {
    let total = Infinity;
    let leidas = 0;
    for (let from = 0, pagina = 0; from < total && pagina < MAX_PAGES; pagina++) {
      const html = await getTexto(`${f.base}/search-results?qcountry=${encodeURIComponent(PAIS_EN[p])}&from=${from}`);
      const o = objetoTras(html, '"eagerLoadRefineSearch"');
      if (!o) throw new Error('página de resultados sin datos embebidos');
      const jobs: JobPhenom[] = o.data?.jobs ?? [];
      if (pagina === 0) {
        total = o.totalHits ?? 0;
        // Filtro ignorado: mismo total que sin filtro, o la mayoría de la primera página es de otros países.
        const delPais = jobs.filter((x) => paisesEnTexto([x.country, x.location, ...(x.multi_location ?? [])].filter(Boolean).join(' | ')).includes(p)).length;
        if (total === totalGlobal || (jobs.length >= 5 && delPais < jobs.length / 2)) {
          total = 0;
          break;
        }
      }
      if (!jobs.length) break;
      leidas += jobs.length;
      from += jobs.length;
      for (const j of jobs) {
        if (!j.jobId || !j.title || RX_PRUEBA.test(j.title)) continue;
        // Solo si el país pedido aparece en sus ubicaciones (doble control del filtro).
        const ubic = [j.country, j.location, ...(j.multi_location ?? [])].filter(Boolean).join(' | ');
        if (!paisesEnTexto(ubic).includes(p)) continue;
        vistos.set(`${f.id}:${j.jobId}`, { id: `${f.id}:${j.jobId}`, titulo: j.title, llave: 'req', ref: j, url: `${f.base}/job/${encodeURIComponent(String(j.jobId))}` });
      }
    }
    if (leidas < total) completo = false;
  }
  return { items: [...vistos.values()], completo };
}

async function detallePhenom(f: FuentePhenom, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobPhenom;
  const url = `${f.base}/job/${encodeURIComponent(String(j.jobId))}`;
  await espera(PAUSA_PHENOM_MS);
  const html = await getTexto(url);
  // JSON-LD JobPosting (puede venir solo o dentro de @graph).
  let jp: any = null;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const o = JSON.parse(m[1]);
      const lista = Array.isArray(o) ? o : o['@graph'] ?? [o];
      jp = lista.find((x: any) => x?.['@type'] === 'JobPosting') ?? jp;
    } catch {
      /* bloque inválido: se ignora */
    }
    if (jp) break;
  }
  // Si la ficha no trae JSON-LD JobPosting, Phenom suele traer los mismos datos embebidos en "jobDetail".
  const embebido = jp ? null : objetoTras(html, '"jobDetail"')?.data?.job;
  const ubicaciones = [j.location, ...(j.multi_location ?? []), j.country].filter(Boolean) as string[];
  const principalIso = ISO_POR_NOMBRE[(j.country ?? '').trim().toLowerCase()] ?? null;
  const paises = [...new Set<PaisObjetivo>([
    ...(principalIso && (PAISES_OBJETIVO as readonly string[]).includes(principalIso) ? [principalIso as PaisObjetivo] : []),
    ...paisesEnTexto(ubicaciones.join(' | ')),
  ])];
  // postedDate del listado es la fecha de publicación; datePosted del JSON-LD parece de actualización.
  const fecha = (j.postedDate ?? (typeof jp?.datePosted === 'string' ? jp.datePosted : embebido?.postedDate) ?? '').slice(0, 10) || null;
  const descHtml: unknown = jp?.description ?? embebido?.description;
  return {
    titulo: (jp?.title as string) ?? (embebido?.title as string) ?? j.title ?? '',
    url,
    principalIso,
    paises,
    ubicacion: String(j.location ?? '').slice(0, 300),
    nUbicaciones: Math.max(1, j.multi_location?.length ?? 1),
    // jobLocationType (TELECOMMUTE = remoto) casi nunca viene; respaldo: la ubicación ("Remote, Mexico").
    modalidad: [typeof jp?.jobLocationType === 'string' ? jp.jobLocationType : '', ...ubicaciones].join(' ') || null,
    fecha,
    descripcion: typeof descHtml === 'string' ? textoPlano(decodificarEntidades(descHtml)) : null,
  };
}

/** Primer JobPosting de los bloques JSON-LD de una página (solo o dentro de @graph). */
function jobPostingLd(html: string): any | null {
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const o = JSON.parse(m[1]);
      const lista = Array.isArray(o) ? o : o['@graph'] ?? [o];
      const jp = lista.find((x: any) => x?.['@type'] === 'JobPosting');
      if (jp) return jp;
    } catch {
      /* bloque inválido: se ignora */
    }
  }
  return null;
}

/** ISO-2 de un nombre de país en inglés o español, si lo conocemos. */
function isoDe(nombre: string | null | undefined): string | null {
  return ISO_POR_NOMBRE[(nombre ?? '').trim().toLowerCase()] ?? null;
}

// ──────────────────────────────── Jibe (Medpace)

/** robots.txt de Medpace pide crawl-delay: 5. */
const PAUSA_JIBE_MS = 5000;

interface JobJibe {
  req_id?: string;
  country_code?: string;
  multipleLocations?: Array<{ country?: string; country_code?: string }> | false;
  slug?: string;
  title?: string;
  country?: string;
  city?: string | null;
  full_location?: string;
  location_type?: string;
  posted_date?: string;
  description?: string;
  qualifications?: string;
  responsibilities?: string;
}

async function listarJibe(f: FuenteJibe): Promise<Listado> {
  const items: ItemListado[] = [];
  let completo = true;
  for (const p of PAISES_OBJETIVO) {
    let total = Infinity;
    let leidas = 0;
    for (let page = 1; leidas < total && page <= 10; page++) {
      await espera(PAUSA_JIBE_MS);
      const d = await getJson(`${f.base}/api/jobs?country=${encodeURIComponent(PAIS_EN[p])}&limit=100&page=${page}`);
      // Sin arreglo de vacantes la respuesta cambió de forma: error, para no cerrar todo por una lectura vacía.
      if (!Array.isArray(d?.jobs)) throw new Error('respuesta de Jibe sin jobs');
      const jobs: JobJibe[] = d.jobs.map((x: { data: JobJibe }) => x.data);
      if (page === 1) total = d.count ?? jobs.length;
      if (!jobs.length) break;
      leidas += jobs.length;
      for (const j of jobs) {
        if (!j.req_id || !j.title || RX_PRUEBA.test(j.title)) continue;
        // Doble control: el país pedido tiene que estar entre los de la vacante (sede o ubicaciones adicionales).
        if (!paisesJibe(j).includes(p)) continue;
        items.push({ id: `${f.id}:${j.req_id}`, titulo: j.title, llave: 'req', ref: j });
      }
    }
    if (leidas < total) completo = false;
  }
  return { items, completo };
}

function isoJibe(nombre?: string, codigo?: string): string | null {
  return codigo ? codigo.toLowerCase() : isoDe(nombre);
}

/** Países de una vacante Jibe: la sede y las ubicaciones adicionales. */
function paisesJibe(j: JobJibe): string[] {
  const extra = Array.isArray(j.multipleLocations) ? j.multipleLocations.map((x) => isoJibe(x.country, x.country_code)) : [];
  return [isoJibe(j.country, j.country_code), ...extra].filter((x): x is string => Boolean(x));
}

/** Jibe trae todo en el listado: la ficha no se pide. */
async function detalleJibe(f: FuenteJibe, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobJibe;
  const principalIso = isoJibe(j.country, j.country_code);
  const ubicacion = [j.city, j.country].filter(Boolean).join(', ') || String(j.full_location ?? '');
  const todos = paisesJibe(j);
  // description ya incluye responsabilidades y requisitos; los campos sueltos solo si falta.
  const html = j.description || [j.responsibilities, j.qualifications].filter(Boolean).join('\n');
  return {
    titulo: j.title ?? '',
    url: `${f.base}/jobs/${encodeURIComponent(String(j.slug ?? j.req_id))}`,
    principalIso,
    paises: [...new Set(todos.filter((x) => (PAISES_OBJETIVO as readonly string[]).includes(x)))] as PaisObjetivo[],
    ubicacion: ubicacion.slice(0, 300),
    nUbicaciones: Math.max(1, todos.length),
    modalidad: j.location_type === 'ANY' ? 'remote' : null,
    fecha: (j.posted_date ?? '').slice(0, 10) || null,
    descripcion: html ? textoPlano(html) : null,
  };
}

// ──────────────────────────────── Jobvite (BioMarin)

interface JobJobvite {
  ruta: string;          // /<empresa>/job/<id>
  titulo: string;
  ubicacion: string;
}

async function listarJobvite(f: FuenteJobvite): Promise<Listado> {
  const html = await getTexto(`${f.base}/jobs`);
  const filas = html.split(/<tr[\s>]/i).slice(1);
  const items: ItemListado[] = [];
  let conVacante = 0;
  let conUbicacion = 0;
  for (const fila of filas) {
    const a = fila.match(/<a href="([^"]*\/job\/([A-Za-z0-9]+))"[^>]*>([\s\S]*?)<\/a>/i);
    const loc = fila.match(/jv-job-list-location[^>]*>([\s\S]*?)<\/td>/i);
    if (!a) continue;
    conVacante++;
    const titulo = textoPlano(decodificarEntidades(a[3])).replace(/\s+/g, ' ').trim();
    const ubicacion = textoPlano(loc?.[1] ?? '').replace(/\s+/g, ' ').trim();
    if (ubicacion) conUbicacion++;
    // "3 Locations" no dice cuáles: se pide la ficha y ahí se decide (sin país objetivo, se descarta).
    const varias = /\d+\s+locations?/i.test(ubicacion);
    if (!titulo || RX_PRUEBA.test(titulo) || (!varias && !paisesEnTexto(ubicacion).length)) continue;
    items.push({ id: `${f.id}:${a[2]}`, titulo, llave: 'req', ref: { ruta: a[1].startsWith('http') ? new URL(a[1]).pathname : a[1], titulo, ubicacion } satisfies JobJobvite });
  }
  // La lista viene completa en una sola página. Si no trae vacantes, o la mayoría llega sin ubicación,
  // el portal cambió de formato: error, para no cerrar todo por una lectura mal interpretada.
  if (!conVacante) throw new Error('lista de Jobvite sin vacantes');
  if (conUbicacion < conVacante / 2) throw new Error('lista de Jobvite sin ubicaciones');
  return { items, completo: true };
}

async function detalleJobvite(f: FuenteJobvite, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobJobvite;
  const url = `${new URL(f.base).origin}${j.ruta}`;
  await espera(PAUSA_PHENOM_MS);
  const jp = jobPostingLd(await getTexto(url));
  const lugares: any[] = Array.isArray(jp?.jobLocation) ? jp.jobLocation : jp?.jobLocation ? [jp.jobLocation] : [];
  const paisPrincipal = lugares[0]?.address?.addressCountry;
  const principalIso = isoDe(typeof paisPrincipal === 'string' ? paisPrincipal : paisPrincipal?.name);
  const paises = [...new Set<PaisObjetivo>([
    ...(principalIso && (PAISES_OBJETIVO as readonly string[]).includes(principalIso) ? [principalIso as PaisObjetivo] : []),
    ...paisesEnTexto(j.ubicacion),
  ])];
  return {
    titulo: (jp?.title as string) ?? j.titulo,
    url,
    principalIso,
    paises,
    ubicacion: j.ubicacion.slice(0, 300),
    nUbicaciones: Math.max(1, lugares.length),
    modalidad: [typeof jp?.jobLocationType === 'string' ? jp.jobLocationType : '', j.ubicacion].join(' ') || null,
    fecha: typeof jp?.datePosted === 'string' ? jp.datePosted.slice(0, 10) : null,
    descripcion: typeof jp?.description === 'string' ? textoPlano(decodificarEntidades(jp.description)) : null,
  };
}

// ──────────────────────────────── SuccessFactors Career Site Builder (Grifols, Boehringer, Grünenthal, Novo Nordisk, Chiesi)

/**
 * Ritmo con los portales SuccessFactors: pausa antes de cada petición (listado y fichas; sus robots.txt no piden
 * crawl-delay) y espera antes del único reintento ante 5xx o falla de red. Las pruebas offline lo ponen en 0.
 */
export const SF_RITMO = { pausaMs: 1000, reintentoMs: 3000 };
/** Tope de páginas de búsqueda por fuente (Grifols: 36 de 25 filas el 3 dic 2026). Más allá, la lectura queda parcial. */
const SF_MAX_PAGINAS = 80;
/** Orden fijo por fecha: la paginación sin orden explícito puede cambiar entre páginas. */
export const SF_RUTA_BUSQUEDA = '/search/?q=&sortColumn=referencedate&sortDirection=desc&startrow=';

/**
 * Orígenes que respondieron 429 en esta ejecución del worker. Tras el primero no se pide nada más a ese portal:
 * las fichas que faltan fallan sin salir a la red y la fuente se corta (FALLAS_SEGUIDAS_MAX en index.ts).
 * No se reintenta un 429 ni se cambia nada para pasarlo. Solo afecta a la fuente de ese origen.
 * Vale para SuccessFactors, TalentBrew, Novartis e IQVIA (getTextoLento); Workday tiene su propia política (pedirWorkday).
 */
const limitados = new Set<string>();

/** Para las pruebas: olvida los 429 vistos. */
export function sfReiniciarLimites(): void {
  limitados.clear();
}

/**
 * HTML de un portal lento (SuccessFactors, TalentBrew, Novartis, IQVIA): pausa previa (SF_RITMO), tiempo máximo, un reintento
 * solo ante 5xx o falla de red. 429 = alto.
 */
async function getTextoSF(url: string): Promise<string> {
  const origen = new URL(url).origin;
  if (limitados.has(origen)) throw new Error(`HTTP 429 previo en ${origen}: no se piden más páginas hoy`);
  for (let intento = 0; intento < 2; intento++) {
    await espera(intento === 0 ? SF_RITMO.pausaMs : SF_RITMO.reintentoMs);
    let r: Response;
    try {
      r = await fetch(url, { headers: { Accept: 'text/html,application/xml', 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
    } catch (err) {
      if (intento === 0) continue;
      throw new Error(`sin respuesta ${url}: ${String(err).slice(0, 80)}`);
    }
    if (r.ok) return r.text();
    if (r.status === 429) {
      limitados.add(origen);
      throw new Error(`HTTP 429 ${url}`);
    }
    if (intento === 0 && r.status >= 500) continue;
    throw new Error(`HTTP ${r.status} ${url}`);
  }
  throw new Error(`HTTP sin respuesta ${url}`);
}

const getTextoLento = getTextoSF;

const MESES: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** "Thu Dec 03 02:01:00 UTC 2026", "Dec 3, 2026" o "3 Dec 2026" → 2026-12-03. Otro formato → null. */
export function fechaSF(t: string | null | undefined): string | null {
  const s = (t ?? '').trim();
  let m = s.match(/^\w{3} (\w{3}) (\d{1,2}) [\d:]+ \w+ (\d{4})$/);
  if (m && MESES[m[1].toLowerCase()]) return `${m[3]}-${MESES[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(\w{3}) (\d{1,2}), (\d{4})$/);
  if (m && MESES[m[1].toLowerCase()]) return `${m[3]}-${MESES[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2}) (\w{3}) (\d{4})$/);
  if (m && MESES[m[2].toLowerCase()]) return `${m[3]}-${MESES[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
  return null;
}

const sinAcentos = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Nombres de los 7 países en inglés, español y portugués, sin acentos (para prefijos truncados). */
const NOMBRES_OBJETIVO: Array<[string, PaisObjetivo]> = [
  ['mexico', 'mx'], ['brazil', 'br'], ['brasil', 'br'], ['argentina', 'ar'], ['colombia', 'co'], ['chile', 'cl'],
  ['peru', 'pe'], ['spain', 'es'], ['espana', 'es'], ['espanha', 'es'],
];

/**
 * País objetivo de un nombre truncado a 4 o más letras ("Méxi", "Bras", "Spai", "Espa", "Perú"). Boehringer pone así el
 * país en addressRegion y al final de la URL. Debe ser una palabra sola: "Santiago" o "Bogotá" no son prefijos de país.
 */
export function paisPorPrefijo(t: string | null | undefined): PaisObjetivo | null {
  const s = sinAcentos((t ?? '').trim());
  if (s.length < 4 || !/^[a-z]+$/.test(s)) return null;
  return NOMBRES_OBJETIVO.find(([n]) => n.startsWith(s))?.[1] ?? null;
}

/**
 * País de la sede a partir de una ubicación de SuccessFactors. Formatos vistos el 3 dic 2026:
 * "Sant Cugat del Valles, ES" (Grifols), "Mexico City, Mexico City, MX" (Novo Nordisk), "Ciudad de Mexico, MX, 11000"
 * (Servier), "São Paulo, BR" (Chiesi), "Santiago, Chile" (Grünenthal).
 * Regla: el último segmento de exactamente dos mayúsculas es el código ISO del país (los estados van antes:
 * "Recife, PE, BR" es Brasil, no Perú). Sin código, un segmento que sea un nombre de país conocido.
 * Riesgo aceptado: "Recife, PE" sin país al final se leería como Perú; no se vio en estos portales.
 */
export function isoUbicacionSF(ubicacion: string | null | undefined): string | null {
  const segs = (ubicacion ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (segs.length >= 2) {
    for (let i = segs.length - 1; i >= 1; i--) if (/^[A-Z]{2}$/.test(segs[i])) return segs[i].toLowerCase();
  }
  for (let i = segs.length - 1; i >= 0; i--) {
    const iso = isoDe(segs[i]);
    if (iso) return iso;
  }
  return null;
}

/** Países objetivo de una ubicación: la sede (código o nombre) y las pistas de paisesEnTexto. */
export function paisesUbicacionSF(ubicacion: string | null | undefined): PaisObjetivo[] {
  const iso = isoUbicacionSF(ubicacion);
  return [...new Set<PaisObjetivo>([
    ...(iso && (PAISES_OBJETIVO as readonly string[]).includes(iso) ? [iso as PaisObjetivo] : []),
    ...paisesEnTexto(ubicacion),
  ])];
}

interface JobSF {
  ruta: string;          // /job/<slug>/<id>/
  titulo: string;        // vacío en el listado por sitemap (el título sale de la ficha)
  ubicacion: string;     // vacía en el listado por sitemap
  fecha: string | null;
}

/** Ruta /job/<slug>/<id>/ y su número. El número es el id de la publicación en el portal: es estable mientras siga publicada. */
function rutaJobSF(href: string): { ruta: string; num: string } | null {
  let ruta = decodificarEntidades(href.trim());
  if (/^https?:/i.test(ruta)) ruta = new URL(ruta).pathname;
  const m = ruta.match(/^\/job\/[^?#]*?\/(\d{5,})\/?$/);
  return m ? { ruta: ruta.endsWith('/') ? ruta : ruta + '/', num: m[1] } : null;
}

/** Total de resultados de la tabla de búsqueda: el último número en negritas de "Results 1 – 25 of 895". */
function totalBusquedaSF(html: string): number | null {
  const m = html.match(/class="paginationLabel"[^>]*>([\s\S]*?)<\/span>/);
  if (!m) return null;
  const nums = [...m[1].matchAll(/<b>\s*([\d.,\s]+?)\s*<\/b>/g)].map((x) => Number(x[1].replace(/[.,\s]/g, '')));
  const n = nums.at(-1);
  return n !== undefined && Number.isFinite(n) ? n : null;
}

/** Filas de la tabla de búsqueda (plantilla "data-row"). */
export function filasBusquedaSF(html: string): Array<{ num: string; ruta: string; titulo: string; ubicacion: string; fecha: string | null }> {
  const out: Array<{ num: string; ruta: string; titulo: string; ubicacion: string; fecha: string | null }> = [];
  for (const fila of html.split(/<tr class="data-row/).slice(1)) {
    const cuerpo = fila.split(/<\/tr>/)[0];
    const a = cuerpo.match(/<a[^>]*class="jobTitle-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) ?? cuerpo.match(/<a[^>]*href="([^"]+)"[^>]*class="jobTitle-link"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const r = rutaJobSF(a[1]);
    if (!r) continue;
    const loc = cuerpo.match(/<span class="jobLocation">([\s\S]*?)<\/span>/);
    const fecha = cuerpo.match(/<span class="jobDate[^"]*">([\s\S]*?)<\/span>/);
    out.push({
      num: r.num,
      ruta: r.ruta,
      titulo: decodificarEntidades(textoPlano(a[2])).replace(/\s+/g, ' ').trim(),
      ubicacion: decodificarEntidades(textoPlano(loc?.[1] ?? '')).replace(/\s+/g, ' ').trim(),
      fecha: fechaSF(textoPlano(fecha?.[1] ?? '').replace(/\s+/g, ' ')),
    });
  }
  return out;
}

/**
 * Listado por /search/ sin filtro, todas las páginas. No se usa el filtro de país (optionsFacetsDD_country): cuando el
 * país no tiene vacantes o el filtro no existe, el portal devuelve en silencio las 10 vacantes más recientes.
 * Completo si se vieron tantas vacantes distintas como el total que anuncia la página.
 */
async function listarBusquedaSF(f: FuenteSuccessFactors, limite: number): Promise<Listado> {
  const vistos = new Set<string>();
  const items = new Map<string, ItemListado>();
  let total: number | null = null;
  let startrow = 0;
  for (let pagina = 0; pagina < SF_MAX_PAGINAS; pagina++) {
    // Reloj del cron: si se acabó, la lectura queda parcial (no cierra nada) y el resto va mañana.
    if (pagina > 0 && Date.now() > limite) return { items: [...items.values()], completo: false };
    const html = await getTextoSF(`${f.base}${SF_RUTA_BUSQUEDA}${startrow}`);
    if (pagina === 0) {
      total = totalBusquedaSF(html);
      // Sin el contador de resultados la página no es la plantilla de tabla conocida: error, no se cierra nada.
      if (total === null) throw new Error('búsqueda sin contador de resultados (plantilla desconocida)');
      if (total === 0) break;
    }
    const filas = filasBusquedaSF(html);
    if (!filas.length) {
      if (pagina === 0) throw new Error('búsqueda sin filas de vacantes (plantilla desconocida)');
      break;
    }
    let nuevas = 0;
    for (const x of filas) {
      if (vistos.has(x.num)) continue;
      vistos.add(x.num);
      nuevas++;
      if (!x.titulo || RX_PRUEBA.test(x.titulo)) continue;
      if (!paisesUbicacionSF(x.ubicacion).length) continue;
      items.set(`${f.id}:${x.num}`, {
        id: `${f.id}:${x.num}`, titulo: x.titulo, llave: 'req',
        ref: { ruta: x.ruta, titulo: x.titulo, ubicacion: x.ubicacion, fecha: x.fecha } satisfies JobSF,
      });
    }
    startrow += filas.length;
    // Fin: se vio el total, o la página solo repite vacantes ya vistas (más allá del final el portal repite resultados).
    if (vistos.size >= (total ?? 0) || nuevas === 0) break;
  }
  // Un total de 0 no basta para cerrar: puede ser una falla pasajera del portal. Se lista vacío pero parcial.
  return { items: [...items.values()], completo: (total ?? 0) > 0 && vistos.size >= (total ?? 0) };
}

/** ¿La URL de una vacante del sitemap nombra un país objetivo? Ciudad del slug ("Ciudad-de-Mexico") o país truncado al final ("-Méxi"). */
export function paisesSlugSF(ruta: string): PaisObjetivo[] {
  let slug = ruta.replace(/^\/job\//, '').replace(/\/\d+\/?$/, '');
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* slug con % suelto: se usa tal cual */
  }
  const palabras = slug.split('-').filter(Boolean);
  const porPrefijo = paisPorPrefijo(palabras.at(-1));
  return [...new Set<PaisObjetivo>([...(porPrefijo ? [porPrefijo] : []), ...paisesEnTexto(palabras.join(' '))])];
}

/**
 * Listado por /sitemap.xml (Boehringer): una petición trae todas las vacantes de todos los idiomas. Solo entran las que
 * nombran un país objetivo en la URL; la ficha lo confirma. Si es un índice de sitemaps, se leen sus hijos del mismo origen.
 */
async function listarSitemapSF(f: FuenteSuccessFactors): Promise<Listado> {
  const origen = new URL(f.base).origin;
  let xml = await getTextoSF(`${f.base}/sitemap.xml`);
  if (/<sitemapindex/i.test(xml)) {
    const hijos = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decodificarEntidades(m[1]));
    // Solo hijos del mismo portal (robots.txt revisado) y un número razonable; si no, el formato cambió: error.
    if (!hijos.length || hijos.length > 20 || hijos.some((u) => !u.startsWith(origen + '/'))) throw new Error(`índice de sitemaps no reconocido (${hijos.length} hijos)`);
    const partes: string[] = [];
    for (const u of hijos) partes.push(await getTextoSF(u));
    xml = partes.join('\n');
  }
  const items = new Map<string, ItemListado>();
  let vacantes = 0;
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    const r = rutaJobSF(m[1]);
    if (!r) continue;
    vacantes++;
    if (!paisesSlugSF(r.ruta).length || RX_PRUEBA.test(r.ruta.replace(/-/g, ' '))) continue;
    // Sin título en el listado: el título de la ficha manda (un título armado con el slug parecería un cambio cada día).
    items.set(`${f.id}:${r.num}`, { id: `${f.id}:${r.num}`, titulo: '', llave: 'req', ref: { ruta: r.ruta, titulo: '', ubicacion: '', fecha: null } satisfies JobSF });
  }
  // Un sitemap sin vacantes es un cambio de formato o una página de error: no se cierra nada.
  if (!vacantes) throw new Error('sitemap.xml sin vacantes');
  return { items: [...items.values()], completo: true };
}

function listarSF(f: FuenteSuccessFactors, limite: number): Promise<Listado> {
  // Cada lectura de la fuente empieza sin el 429 de una ejecución anterior del mismo isolate (carga manual y cron).
  limitados.delete(new URL(f.base).origin);
  return f.listado === 'sitemap' ? listarSitemapSF(f) : listarBusquedaSF(f, limite);
}

/** Contenido de la etiqueta que abre en `i` (balanceando etiquetas del mismo nombre). */
function contenidoEtiqueta(html: string, i: number): string | null {
  const tag = html.slice(i).match(/^<([a-z0-9]+)/i)?.[1]?.toLowerCase();
  if (!tag) return null;
  const inicio = html.indexOf('>', i) + 1;
  if (inicio <= 0) return null;
  const rx = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  rx.lastIndex = inicio;
  let prof = 1;
  for (let m = rx.exec(html); m; m = rx.exec(html)) {
    if (m[0].endsWith('/>')) continue;
    prof += m[1] ? -1 : 1;
    if (prof === 0) return html.slice(inicio, m.index);
  }
  return null;
}

/** Texto de los campos data-careersite-propertyid="<campo>" de la ficha (puede haber varios: escritorio y móvil). */
function campoSF(html: string, campo: string): string | null {
  for (const m of html.matchAll(new RegExp(`<[a-z]+[^>]*data-careersite-propertyid="${campo}"[^>]*>`, 'gi'))) {
    const c = contenidoEtiqueta(html, m.index!);
    // Algunos portales meten un <script> que rellena el campo, o un <style> (Novo Nordisk en "location"): no son el valor.
    const t = c ? decodificarEntidades(textoPlano(c.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ''))).replace(/\s+/g, ' ').trim() : '';
    if (t) return t;
  }
  return null;
}

function metaSF(html: string, prop: string): string | null {
  const m = html.match(new RegExp(`<meta[^>]*itemprop="${prop}"[^>]*content="([^"]*)"`, 'i')) ?? html.match(new RegExp(`<meta[^>]*content="([^"]*)"[^>]*itemprop="${prop}"`, 'i'));
  return m ? decodificarEntidades(m[1]).trim() || null : null;
}

/**
 * País de la sede en la ficha, en este orden: campo "country"; campos propios de la fuente (camposPais); ubicación
 * (streetAddress, campo "location", jobGeoLocation, la ubicación del listado); addressRegion truncado (Boehringer:
 * "Méxi"); nombre completo en addressCountry. addressCountry de dos letras no se usa: Boehringer pone ahí
 * basura ("Ca", "Di") y "CA" sería Canadá.
 */
export function paisFichaSF(html: string, f: FuenteSuccessFactors, ubicacionListado = ''): { principalIso: string | null; paises: PaisObjetivo[]; ubicacion: string } {
  const pais = campoSF(html, 'country');
  const propios = (f.camposPais ?? []).map((c) => campoSF(html, c)).filter((x): x is string => Boolean(x));
  const geo = html.match(/<span class="jobGeoLocation">([\s\S]*?)<\/span>/)?.[1];
  const ubicaciones = [
    metaSF(html, 'streetAddress'),
    campoSF(html, 'location'),
    geo ? textoPlano(geo).replace(/\s+/g, ' ').trim() : null,
    ubicacionListado,
  ].filter((x): x is string => Boolean(x));
  const localidad = metaSF(html, 'addressLocality');
  const region = metaSF(html, 'addressRegion');
  const paisMeta = metaSF(html, 'addressCountry');
  const ciudad = campoSF(html, 'city');
  let principalIso: string | null = null;
  if (pais) principalIso = /^[A-Z]{2}$/.test(pais) ? pais.toLowerCase() : isoDe(pais) ?? paisesEnTexto(pais)[0] ?? null;
  for (const p of propios) principalIso ??= isoDe(p) ?? paisesEnTexto(p)[0] ?? null;
  for (const u of ubicaciones) principalIso ??= isoUbicacionSF(u);
  principalIso ??= paisPorPrefijo(region) ?? isoDe(region);
  if (paisMeta && paisMeta.length > 2) principalIso ??= isoDe(paisMeta);
  const textos = [...ubicaciones, ...propios, pais, localidad, ciudad].filter((x): x is string => Boolean(x));
  const paises = [...new Set<PaisObjetivo>([
    ...(principalIso && (PAISES_OBJETIVO as readonly string[]).includes(principalIso) ? [principalIso as PaisObjetivo] : []),
    ...textos.flatMap((t) => paisesEnTexto(t)),
  ])];
  // Sin ubicación completa (Boehringer, Grünenthal): ciudad y país; el país truncado ("Méxi") se muestra con su nombre.
  const nombrePais = principalIso && (PAISES_OBJETIVO as readonly string[]).includes(principalIso) ? PAIS_NOMBRE[principalIso as PaisObjetivo] : region;
  const ubicacion = ubicaciones[0] ?? [ciudad ?? localidad, pais ?? propios[0] ?? nombrePais].filter(Boolean).join(', ');
  return { principalIso, paises, ubicacion };
}

async function detalleSF(f: FuenteSuccessFactors, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobSF;
  const url = `${new URL(f.base).origin}${j.ruta}`;
  const html = await getTextoSF(url);
  // Una ficha sin título ni descripción no es una vacante (página de error o vacante retirada que redirige).
  const titulo = campoSF(html, 'title') ?? j.titulo;
  const descHtml = (() => {
    const m = html.match(/<[a-z]+[^>]*data-careersite-propertyid="description"[^>]*>/i);
    return m ? contenidoEtiqueta(html, m.index!) : null;
  })();
  if (!titulo && !descHtml) throw new Error(`ficha sin datos ${url}`);
  const { principalIso, paises, ubicacion } = paisFichaSF(html, f, j.ubicacion);
  return {
    titulo,
    url,
    principalIso,
    paises,
    ubicacion: ubicacion.slice(0, 300),
    nUbicaciones: 1,
    modalidad: ubicacion || null,
    fecha: fechaSF(metaSF(html, 'datePosted')) ?? j.fecha ?? fechaSF(campoSF(html, 'date')),
    descripcion: descHtml ? decodificarEntidades(textoPlano(descHtml.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ''))) || null : null,
  };
}

// ──────────────────────────────── TalentBrew de Radancy (AstraZeneca, Sanofi, ICON; 14 dic 2026)

/**
 * GeoNames del país (el número que TalentBrew usa en sus páginas de localidad) y el nombre en la URL. Son los mismos en
 * los tres portales (los publican en su sitemap.xml: /location/mexico-jobs/<org>/3996063/2).
 */
const TB_GEO: Record<PaisObjetivo, [string, string]> = {
  mx: ['mexico', '3996063'], br: ['brazil', '3469034'], ar: ['argentina', '3865483'], co: ['colombia', '3686110'],
  cl: ['chile', '3895114'], pe: ['peru', '3932488'], es: ['spain', '2510769'],
};
/** Tope de páginas por país (ICON España: 5 de 15 filas el 14 dic 2026). */
const TB_MAX_PAGINAS = 40;

/** Página de localidad de un país: la 1 es .../2 y la n es .../2/n (el "2" es el nivel país de TalentBrew). */
export function urlLocalidadTB(f: FuenteTalentBrew, p: PaisObjetivo, pagina: number): string {
  const [nombre, geo] = TB_GEO[p];
  return `${f.base}/location/${nombre}-jobs/${f.org}/${geo}/2${pagina > 1 ? `/${pagina}` : ''}`;
}

interface JobTB {
  ruta: string;          // /en/job/<ciudad>/<título>/<org>/<id>
  titulo: string;
  ubicacion: string;
  paises: PaisObjetivo[]; // países cuya página de localidad la lista
}

/**
 * Lee una página de localidad: total de resultados y filas del bloque de resultados (de id="search-results-list" a la
 * paginación de abajo). Las tres plantillas vistas el 14 dic 2026 (AstraZeneca, Sanofi, ICON) ponen el enlace a la ficha
 * con data-job-id, el título en un <h2> y la ubicación en un elemento con clase job-location.
 */
export function paginaTB(html: string): { total: number | null; filas: Array<{ alias: string; ruta: string; titulo: string; ubicacion: string }> } {
  const total = html.match(/data-total-results="(\d+)"/)?.[1];
  const ini = html.indexOf('id="search-results-list"');
  if (ini < 0) return { total: total === undefined ? null : Number(total), filas: [] };
  const finPag = html.indexOf('id="pagination-bottom"', ini);
  const bloque = html.slice(ini, finPag > ini ? finPag : undefined);
  const rx = new RegExp(`<a\\b[^>]*href="([^"]*/job/[^"]*/\\d+/(\\d+))"[^>]*>`, 'g');
  const primeras: Array<{ alias: string; ruta: string; pos: number }> = [];
  const vistos = new Set<string>();
  for (const m of bloque.matchAll(rx)) {
    if (vistos.has(m[2])) continue;
    vistos.add(m[2]);
    let ruta = decodificarEntidades(m[1]);
    if (/^https?:/i.test(ruta)) ruta = new URL(ruta).pathname;
    // El bloque de la fila empieza en el último <li> antes de su primer enlace.
    primeras.push({ alias: m[2], ruta, pos: Math.max(0, bloque.lastIndexOf('<li', m.index!)) });
  }
  const limpio = (t: string) => decodificarEntidades(textoPlano(t)).replace(/\s+/g, ' ').trim();
  const filas = primeras.map((x, i) => {
    const fila = bloque.slice(x.pos, i + 1 < primeras.length ? primeras[i + 1].pos : undefined);
    const h2 = fila.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1];
    const ancla = fila.match(new RegExp(`<a\\b[^>]*data-job-id="${x.alias}"[^>]*>([\\s\\S]*?)<\\/a>`))?.[1];
    const loc = fila.match(/class="[^"]*\bjob-location\b[^"]*"[^>]*>([\s\S]*?)<\/(?:span|li|div)>/)?.[1];
    return {
      alias: x.alias,
      ruta: x.ruta,
      titulo: limpio(h2 ?? ancla ?? ''),
      ubicacion: limpio(loc ?? '').replace(/^(location|ubicaci[oó]n)\s*:\s*/i, ''),
    };
  });
  return { total: total === undefined ? null : Number(total), filas };
}

/**
 * Listado de TalentBrew: las páginas de localidad de los 7 países. El id del listado es provisional (fuente:<id de
 * TalentBrew>); el definitivo sale de la ficha (requisición del JSON-LD). Completo si en cada país se vieron tantas
 * vacantes distintas como el total que anuncia su página. Un país con total 0 es un país sin vacantes; si los 7 dan 0, la
 * lectura queda parcial (un cero del portal no cierra nada).
 */
async function listarTB(f: FuenteTalentBrew, limite: number): Promise<Listado> {
  const origen = new URL(f.base).origin;
  limitados.delete(origen);
  const items = new Map<string, ItemListado>();
  const totalesPais: Partial<Record<PaisObjetivo, number>> = {};
  let completo = true;
  let totalGlobal = 0;
  for (const p of PAISES_OBJETIVO) {
    let total: number | null = null;
    const delPais = new Set<string>();
    for (let pagina = 1; pagina <= TB_MAX_PAGINAS; pagina++) {
      if (Date.now() > limite) return { items: [...items.values()], completo: false };
      const pg = paginaTB(await getTextoLento(urlLocalidadTB(f, p, pagina)));
      if (pagina === 1) {
        total = pg.total;
        // Sin contador, la página no es la plantilla conocida: error, no se cierra nada.
        if (total === null) throw new Error(`página de localidad sin total de resultados (${p}, plantilla desconocida)`);
        if (total === 0) break;
        if (!pg.filas.length) throw new Error(`página de localidad sin filas (${p}, plantilla desconocida)`);
      }
      let nuevas = 0;
      for (const x of pg.filas) {
        if (delPais.has(x.alias)) continue;
        delPais.add(x.alias);
        nuevas++;
        if (!x.titulo || RX_PRUEBA.test(x.titulo)) continue;
        const previo = items.get(`${f.id}:${x.alias}`);
        if (previo) {
          const ref = previo.ref as JobTB;
          if (!ref.paises.includes(p)) ref.paises.push(p);
          continue;
        }
        items.set(`${f.id}:${x.alias}`, {
          id: `${f.id}:${x.alias}`, titulo: x.titulo, llave: 'req', alias: x.alias, porFicha: true, url: `${origen}${x.ruta}`,
          ref: { ruta: x.ruta, titulo: x.titulo, ubicacion: x.ubicacion, paises: [p] } satisfies JobTB,
        });
      }
      if (delPais.size >= (total ?? 0) || nuevas === 0) break;
    }
    totalGlobal += total ?? 0;
    totalesPais[p] = total ?? 0;
    if (delPais.size < (total ?? 0)) completo = false;
  }
  return { items: [...items.values()], completo: completo && totalGlobal > 0, totalesPais };
}

/** ISO-2 de un addressCountry de JSON-LD: código ("MX"), nombre ("Spain") u objeto con name. */
function isoPaisLd(v: unknown): string | null {
  const t = typeof v === 'string' ? v : typeof (v as { name?: unknown })?.name === 'string' ? (v as { name: string }).name : '';
  const s = t.trim();
  if (/^[A-Z]{2}$/.test(s)) return s.toLowerCase();
  return isoDe(s) ?? paisesEnTexto(s)[0] ?? null;
}

/** Requisición del JSON-LD: identifier como texto o como PropertyValue ({ value }). */
function requisicionLd(jp: any): string | null {
  const v = typeof jp?.identifier === 'string' ? jp.identifier : jp?.identifier?.value;
  const t = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  return /^[A-Za-z0-9][A-Za-z0-9_-]{2,40}$/.test(t) ? t : null;
}

/** Sedes de un JSON-LD JobPosting: [{ iso, texto }] de cada jobLocation. */
function sedesLd(jp: any): Array<{ iso: string | null; texto: string }> {
  const lugares: any[] = Array.isArray(jp?.jobLocation) ? jp.jobLocation : jp?.jobLocation ? [jp.jobLocation] : [];
  return lugares.map((l) => {
    const a = l?.address ?? {};
    const pais = typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name ?? '';
    return {
      iso: isoPaisLd(a.addressCountry),
      texto: [a.addressLocality, pais].filter((x) => typeof x === 'string' && x.trim()).join(', '),
    };
  });
}

async function detalleTB(f: FuenteTalentBrew, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobTB;
  const url = `${new URL(f.base).origin}${j.ruta}`;
  const jp = jobPostingLd(await getTextoLento(url));
  // Sin JSON-LD no hay requisición: no se puede saber si es una vacante ya guardada. Error (la fuente queda parcial).
  if (!jp) throw new Error(`ficha sin JobPosting ${url}`);
  const sedes = sedesLd(jp);
  const principalIso = sedes[0]?.iso ?? null;
  const objetivo = (x: string | null): x is PaisObjetivo => Boolean(x) && (PAISES_OBJETIVO as readonly string[]).includes(x!);
  // Países: las sedes del JSON-LD, las páginas de país que la listan y lo que se reconozca en la ubicación del listado.
  const paises = [...new Set<PaisObjetivo>([
    ...sedes.map((x) => x.iso).filter(objetivo),
    ...j.paises,
    ...paisesEnTexto(j.ubicacion),
  ])];
  const ubicacion = j.ubicacion || sedes[0]?.texto || '';
  return {
    // El título del listado manda (el de la ficha a veces viene en minúsculas): así no parece un cambio de título cada día.
    titulo: j.titulo || (typeof jp.title === 'string' ? decodificarEntidades(jp.title) : ''),
    url,
    principalIso,
    paises,
    ubicacion: ubicacion.slice(0, 300),
    nUbicaciones: Math.max(1, sedes.length),
    modalidad: [typeof jp.jobLocationType === 'string' ? jp.jobLocationType : '', ubicacion].join(' ').trim() || null,
    fecha: typeof jp.datePosted === 'string' ? jp.datePosted.slice(0, 10) : null,
    descripcion: typeof jp.description === 'string' ? textoPlano(decodificarEntidades(jp.description)) : null,
    llave: requisicionLd(jp),
  };
}

// ──────────────────────────────── Novartis (portal propio; 14 dic 2026)

/** Lista filtrada por un país; se le agrega el código del país y &page=N (desde 0). */
export const NV_RUTA_LISTA = '/careers/career-search?country%5B0%5D=';
/**
 * Orden explícito por título. Sin orden, la paginación repite y omite filas entre páginas (14 dic 2026: México con 11
 * vacantes repetía una en la página 2; los 7 países dieron 53 de 62). Con orden por título, 62 de 62.
 */
const NV_ORDEN = '&sort=asc&order=Title';
/**
 * Orden inverso, solo si la primera pasada no llega al total: el portal a veces repite una fila en el corte entre dos
 * páginas y omite otra (14 dic 2026: España, 44 anunciadas y 43 distintas; en orden inverso salió la que faltaba).
 */
const NV_ORDEN_INVERSO = '&sort=desc&order=Title';
const NV_PAIS: Record<PaisObjetivo, string> = { mx: 'LOC_MX', br: 'LOC_BR', ar: 'LOC_AR', co: 'LOC_CO', cl: 'LOC_CL', pe: 'LOC_PE', es: 'LOC_ES' };
const NV_MAX_PAGINAS = 40;

interface JobNV {
  ruta: string;          // /careers/career-search/job/details/req-10068634-medical-information-agent
  titulo: string;
  ubicacion: string;     // "INSURGENTES, Mexico"
  fecha: string | null;
  paises: PaisObjetivo[]; // países cuyo filtro la lista (incluye ubicaciones alternativas)
}

/** Tabla del buscador de Novartis: total ("Showing 62 results") y filas. */
export function paginaNV(html: string): { total: number | null; filas: Array<{ req: string; ruta: string; titulo: string; pais: string; sitio: string; fecha: string | null }> } {
  const t = html.match(/Showing\s+([\d.,]+)\s+results?/i)?.[1];
  const limpio = (x: string) => decodificarEntidades(textoPlano(x)).replace(/\s+/g, ' ').trim();
  const filas = [];
  for (const tr of html.split(/<tr\b/).slice(1)) {
    const cuerpo = tr.split(/<\/tr>/)[0];
    const a = cuerpo.match(/<a[^>]*href="([^"]*\/careers\/career-search\/job\/details\/(req-(\d+)[^"?#]*))"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const celda = (campo: string) => cuerpo.match(new RegExp(`views-field-field-job-${campo}"[^>]*>([\\s\\S]*?)<\\/td>`))?.[1] ?? '';
    const ruta = /^https?:/i.test(a[1]) ? new URL(a[1]).pathname : a[1];
    filas.push({
      req: `REQ-${a[3]}`,
      ruta,
      titulo: limpio(a[4]),
      pais: limpio(celda('country').replace(/<span class="alternative-locations">[\s\S]*?<\/span>/, '')),
      sitio: limpio(celda('work-location')),
      fecha: fechaSF(limpio(celda('posted-date'))),
    });
  }
  return { total: t === undefined ? null : Number(t.replace(/[.,]/g, '')), filas };
}

/**
 * Listado de Novartis: una búsqueda por país (así una vacante con ubicación alternativa en uno de los 7 sabe de cuál es;
 * la ficha solo trae la sede). Id: novartis:REQ-<número>, el mismo que daba Workday. Completo si en cada país se vieron
 * tantas filas distintas como el total; si faltan, se repite en orden inverso y se juntan las dos pasadas. Sin vacantes en un país, la página dice "Showing 0 results" o no trae filas.
 */
async function listarNV(f: FuenteNovartis, limite: number): Promise<Listado> {
  const origen = new URL(f.base).origin;
  limitados.delete(origen);
  const items = new Map<string, ItemListado>();
  const totalesPais: Partial<Record<PaisObjetivo, number>> = {};
  let completo = true;
  let totalGlobal = 0;
  for (const p of PAISES_OBJETIVO) {
    let total: number | null = null;
    const delPais = new Set<string>();
    for (const orden of [NV_ORDEN, NV_ORDEN_INVERSO]) {
      const pasada = new Set<string>();
      for (let pagina = 0; pagina < NV_MAX_PAGINAS; pagina++) {
        if (Date.now() > limite) return { items: [...items.values()], completo: false };
        const html = await getTextoLento(`${f.base}${NV_RUTA_LISTA}${NV_PAIS[p]}${orden}&page=${pagina}`);
        const pg = paginaNV(html);
        if (pagina === 0 && orden === NV_ORDEN) {
          total = pg.total ?? (pg.filas.length === 0 && /career-search/.test(html) && /views-view-table|view-empty|No results/i.test(html) ? 0 : null);
          if (total === null) throw new Error(`búsqueda de Novartis sin total (${p}, plantilla desconocida)`);
          if (total === 0) break;
          if (!pg.filas.length) throw new Error(`búsqueda de Novartis sin filas (${p}, plantilla desconocida)`);
        }
        let nuevas = 0; // filas no vistas en esta pasada: la inversa empieza por vacantes ya conocidas y debe seguir
        for (const x of pg.filas) {
          if (pasada.has(x.req)) continue;
          pasada.add(x.req);
          nuevas++;
          if (delPais.has(x.req)) continue;
          delPais.add(x.req);
          if (!x.titulo || RX_PRUEBA.test(x.titulo)) continue;
          const id = `${f.id}:${x.req}`;
          const previo = items.get(id);
          if (previo) {
            const ref = previo.ref as JobNV;
            if (!ref.paises.includes(p)) ref.paises.push(p);
            continue;
          }
          items.set(id, {
            id, titulo: x.titulo, llave: 'req', url: `${origen}${x.ruta}`,
            ref: { ruta: x.ruta, titulo: x.titulo, ubicacion: [x.sitio, x.pais].filter(Boolean).join(', '), fecha: x.fecha, paises: [p] } satisfies JobNV,
          });
        }
        if (delPais.size >= (total ?? 0) || nuevas === 0) break;
      }
      if (delPais.size >= (total ?? 0)) break;
    }
    totalGlobal += total ?? 0;
    totalesPais[p] = total ?? 0;
    if (delPais.size < (total ?? 0)) completo = false;
  }
  return { items: [...items.values()], completo: completo && totalGlobal > 0, totalesPais };
}

async function detalleNV(f: FuenteNovartis, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobNV;
  const url = `${new URL(f.base).origin}${j.ruta}`;
  const jp = jobPostingLd(await getTextoLento(url));
  if (!jp) throw new Error(`ficha sin JobPosting ${url}`);
  const sedes = sedesLd(jp);
  const principalIso = sedes[0]?.iso ?? isoDe(j.ubicacion.split(',').at(-1));
  const objetivo = (x: string | null): x is PaisObjetivo => Boolean(x) && (PAISES_OBJETIVO as readonly string[]).includes(x!);
  const paises = [...new Set<PaisObjetivo>([...(objetivo(principalIso) ? [principalIso] : []), ...j.paises])];
  return {
    titulo: j.titulo || (typeof jp.title === 'string' ? decodificarEntidades(jp.title) : ''),
    url,
    principalIso,
    paises,
    ubicacion: (j.ubicacion || sedes[0]?.texto || '').slice(0, 300),
    nUbicaciones: Math.max(1, new Set([principalIso, ...j.paises].filter(Boolean)).size),
    modalidad: j.ubicacion || null,
    fecha: (typeof jp.datePosted === 'string' ? jp.datePosted.slice(0, 10) : null) ?? j.fecha,
    descripcion: typeof jp.description === 'string' ? textoPlano(decodificarEntidades(jp.description)) : null,
    llave: requisicionLd(jp),
  };
}

// ──────────────────────────────── IQVIA (portal propio; 15 dic 2026)

/** Fila del listado embebido: una por sede. `instance_id` = <requisición>-<n>; la 0 es la sede principal. */
interface FilaIQ {
  instance_id?: string;
  job_title?: string;
  job_req_id?: string;
  job_location?: { address?: { city?: string; region?: string; country?: string } };
  employment_type?: string | null;   // "Full time; Home-based"
  date_posted?: string | null;       // YYYY-MM-DD
}

interface JobIQ {
  instancia: string;                 // R1579687-0
  titulo: string;
  sedes: Array<{ ciudad: string; pais: string }>; // la primera es la principal
  empleo: string;
  fecha: string | null;
}

/**
 * Filas embebidas en /jobs. Next.js manda los datos en trozos: self.__next_f.push([1,"…"]), cada uno una cadena JSON que
 * puede cortarse a la mitad de un registro. Se decodifican, se unen y se lee el arreglo que sigue a "jobs".
 * null si la página no trae el arreglo (plantilla distinta).
 */
export function filasIQ(html: string): FilaIQ[] | null {
  let datos = '';
  const abre = 'self.__next_f.push([1,"';
  for (let i = html.indexOf(abre); i >= 0; i = html.indexOf(abre, i)) {
    const ini = i + abre.length - 1; // en la comilla
    let k = ini + 1;
    while (k < html.length && html[k] !== '"') k += html[k] === '\\' ? 2 : 1;
    try {
      datos += JSON.parse(html.slice(ini, k + 1)) as string;
    } catch {
      return null; // página cortada a la mitad de un trozo
    }
    i = k;
  }
  const clave = datos.search(/"jobs":\[(\{"instance_id"|\])/);
  if (clave < 0) return null;
  const ini = clave + '"jobs":'.length;
  let prof = 0;
  let enCadena = false;
  for (let k = ini; k < datos.length; k++) {
    const c = datos[k];
    if (enCadena) {
      if (c === '\\') k++;
      else if (c === '"') enCadena = false;
    } else if (c === '"') enCadena = true;
    else if (c === '[' || c === '{') prof++;
    else if ((c === ']' || c === '}') && --prof === 0) {
      try {
        return JSON.parse(datos.slice(ini, k + 1)) as FilaIQ[];
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Fichas del sitemap (R1579687-0…). */
export function instanciasSitemapIQ(xml: string): Set<string> {
  return new Set([...xml.matchAll(/<loc>[^<]*\/jobs\/([A-Za-z]+\d+-\d+)<\/loc>/g)].map((m) => m[1]));
}

/**
 * Parte del sitemap que puede faltar en el listado sin que la lectura deje de ser completa. El 15 dic 2026 coincidían las
 * 3,671 fichas; el margen cubre que una de las dos páginas se actualice antes que la otra. Las que falten no se cierran
 * (`publicadas`): el margen es mundial y podrían ser todas de los 7 países.
 */
const IQ_FALTAN_MAX = 0.02;

/**
 * Listado de IQVIA: dos peticiones (todas las vacantes del mundo y el sitemap). Una vacante por requisición, con todas sus
 * sedes. Completo solo si el sitemap confirma que no falta más de IQ_FALTAN_MAX; si el portal pasa a paginar la página o
 * el sitemap no responde, la lectura queda parcial y no cierra nada.
 */
async function listarIQ(f: FuenteIqvia): Promise<Listado> {
  limitados.delete(new URL(f.base).origin);
  const filas = filasIQ(await getTextoLento(`${f.base}/jobs`));
  if (!filas) throw new Error('listado de IQVIA sin datos embebidos (plantilla desconocida)');
  if (!filas.length) throw new Error('listado de IQVIA vacío');
  const porReq = new Map<string, Array<{ n: number; fila: FilaIQ }>>();
  const instancias = new Set<string>();
  let ilegibles = 0;
  for (const x of filas) {
    const n = x?.instance_id?.match(/^[A-Za-z]+\d+-(\d+)$/)?.[1];
    if (n === undefined || !x.job_title || !/^[A-Za-z]+\d+$/.test(x.job_req_id ?? '') || !x.job_location?.address?.country) {
      ilegibles++;
      continue;
    }
    instancias.add(x.instance_id!);
    const lista = porReq.get(x.job_req_id!) ?? [];
    lista.push({ n: Number(n), fila: x });
    porReq.set(x.job_req_id!, lista);
  }
  if (ilegibles > filas.length * IQ_FALTAN_MAX) throw new Error(`listado de IQVIA con ${ilegibles} de ${filas.length} filas ilegibles (plantilla desconocida)`);

  const items: ItemListado[] = [];
  const totalesPais = Object.fromEntries(PAISES_OBJETIVO.map((p) => [p, 0])) as Record<PaisObjetivo, number>;
  for (const [req, lista] of porReq) {
    lista.sort((a, b) => a.n - b.n);
    const primera = lista[0].fila;
    const sedes = lista.map(({ fila }) => ({ ciudad: (fila.job_location!.address!.city ?? '').trim(), pais: fila.job_location!.address!.country!.trim() }));
    const paises = paisesIQ(sedes);
    const titulo = primera.job_title!.trim();
    if (!paises.length || RX_PRUEBA.test(titulo)) continue;
    for (const p of paises) totalesPais[p]++;
    items.push({
      id: `${f.id}:${req}`, titulo, llave: 'req', url: `${f.base}/jobs/${primera.instance_id}`,
      ref: { instancia: primera.instance_id!, titulo, sedes, empleo: primera.employment_type ?? '', fecha: primera.date_posted?.slice(0, 10) || null } satisfies JobIQ,
    });
  }

  let completo = false;
  let motivo: string | undefined;
  const publicadas = new Set<string>();
  try {
    const mapa = instanciasSitemapIQ(await getTextoLento(`${f.base}/sitemap.xml`));
    const faltan = [...mapa].filter((x) => !instancias.has(x));
    for (const x of faltan) publicadas.add(`${f.id}:${x.replace(/-\d+$/, '')}`);
    completo = mapa.size > 0 && faltan.length <= mapa.size * IQ_FALTAN_MAX;
    if (!completo) motivo = mapa.size ? `al listado (${instancias.size} fichas) le faltan ${faltan.length} de las ${mapa.size} del sitemap` : 'sitemap sin fichas';
  } catch (err) {
    motivo = `sitemap no disponible (${String(err).slice(0, 120)})`;
  }
  return { items, completo, totalesPais, motivo, publicadas };
}

/** Países objetivo de las sedes, en el orden en que aparecen. El portal da el nombre del país en inglés. */
function paisesIQ(sedes: JobIQ['sedes']): PaisObjetivo[] {
  return [...new Set(sedes.map((s) => isoDe(s.pais) ?? paisesEnTexto(s.pais)[0] ?? null).filter((x): x is PaisObjetivo => Boolean(x) && (PAISES_OBJETIVO as readonly string[]).includes(x!)))];
}

async function detalleIQ(f: FuenteIqvia, ref: unknown): Promise<Detalle | null> {
  const j = ref as JobIQ;
  const url = `${f.base}/jobs/${j.instancia}`;
  const jp = jobPostingLd(await getTextoLento(url));
  if (!jp) throw new Error(`ficha sin JobPosting ${url}`);
  const principal = j.sedes[0];
  return {
    titulo: j.titulo,
    url,
    principalIso: isoDe(principal.pais) ?? paisesEnTexto(principal.pais)[0] ?? null,
    paises: paisesIQ(j.sedes),
    ubicacion: [principal.ciudad, principal.pais].filter(Boolean).join(', ').slice(0, 300),
    nUbicaciones: j.sedes.length,
    // "Home-based" es trabajo desde casa: se nombra como remoto para clasificarModalidad. "Field-based" no dice modalidad.
    modalidad: j.empleo.replace(/home[- ]based/i, 'Remote') || null,
    fecha: j.fecha ?? (typeof jp.datePosted === 'string' ? jp.datePosted.slice(0, 10) : null),
    descripcion: typeof jp.description === 'string' ? textoPlano(decodificarEntidades(jp.description)) : null,
    llave: requisicionLd(jp),
  };
}

// ──────────────────────────────── despacho

/**
 * Id del portal guardado en la URL de una vacante (plataformas con porFicha). Sirve para reconocer, sin pedir la ficha,
 * una vacante ya guardada cuya URL es la ficha del portal. Una URL de Workday (historia anterior al cambio) da null.
 */
export function aliasDe(f: Fuente, url: string | null | undefined): string | null {
  if (f.plataforma !== 'talentbrew' || !url) return null;
  try {
    const u = new URL(url);
    if (u.origin !== new URL(f.base).origin) return null;
    return u.pathname.match(new RegExp(`/job/.+/\\d+/(\\d+)/?$`))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** `limite`: Date.now() a partir del cual un listado largo se corta (parcial) o Workday deja de reintentar. */
export function listar(f: Fuente, limite = Number.POSITIVE_INFINITY): Promise<Listado> {
  switch (f.plataforma) {
    case 'phenom': return listarPhenom(f);
    case 'jibe': return listarJibe(f);
    case 'jobvite': return listarJobvite(f);
    case 'successfactors': return listarSF(f, limite);
    case 'talentbrew': return listarTB(f, limite);
    case 'novartis': return listarNV(f, limite);
    case 'iqvia': return listarIQ(f);
    default: return listarWorkday(f, limite);
  }
}

export function detalle(f: Fuente, ref: unknown, limite = Number.POSITIVE_INFINITY): Promise<Detalle | null> {
  switch (f.plataforma) {
    case 'phenom': return detallePhenom(f, ref);
    case 'jibe': return detalleJibe(f, ref);
    case 'jobvite': return detalleJobvite(f, ref);
    case 'successfactors': return detalleSF(f, ref);
    case 'talentbrew': return detalleTB(f, ref);
    case 'novartis': return detalleNV(f, ref);
    case 'iqvia': return detalleIQ(f, ref);
    default: return detalleWorkday(f, ref, limite);
  }
}
