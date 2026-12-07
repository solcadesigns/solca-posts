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
  type PaisObjetivo,
} from '../../src/lib/vacantes-fuentes';

export const UA = 'Mozilla/5.0 (compatible; SolcaVacantes/1.0; +https://solcaciencia.com/vacantes)';
const PAGE = 20;
const MAX_PAGES = 60;
const DESC_MAX = 20000;

export interface ItemListado {
  id: string;            // fuente:llave
  titulo: string;
  llave: 'req' | 'ruta';
  ref: unknown;          // lo que necesita detalle() para leer la ficha
}

export interface Listado {
  items: ItemListado[];
  completo: boolean;     // false si no se pudieron leer todas las páginas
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
}

async function postJson(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': UA } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
export async function robotsPermite(origen: string, rutas: string[]): Promise<{ ok: boolean; regla?: string }> {
  let txt = '';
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
async function listarWorkday(f: FuenteWorkday): Promise<Listado> {
  const vistos = new Map<string, ItemListado>();
  let completo = true;
  for (const site of [f.site, ...(f.sitiosExtra ?? [])]) {
    const r = await listarSitioWorkday(f, site, site !== f.site);
    if (!r.completo) completo = false;
    for (const x of r.items) if (!vistos.has(x.id)) vistos.set(x.id, x);
  }
  return { items: [...vistos.values()], completo };
}

async function listarSitioWorkday(f: FuenteWorkday, site: string, extra: boolean): Promise<Listado> {
  const base = `https://${f.host}/wday/cxs/${f.tenant}/${site}`;
  const first = await postJson(`${base}/jobs`, { appliedFacets: {}, limit: 1, offset: 0, searchText: '' });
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
    const d = await postJson(`${base}/jobs`, { appliedFacets: filtro, limit: PAGE, offset: p * PAGE, searchText: '' });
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

async function detalleWorkday(f: FuenteWorkday, ref: unknown): Promise<Detalle | null> {
  const { externalPath, locationsText, site: sitioRef } = ref as { externalPath: string; locationsText: string; site?: string };
  const site = sitioRef ?? f.site;
  const det = await getJson(`https://${f.host}/wday/cxs/${f.tenant}/${site}${externalPath}`);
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
        vistos.set(`${f.id}:${j.jobId}`, { id: `${f.id}:${j.jobId}`, titulo: j.title, llave: 'req', ref: j });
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
 */
const sfLimitados = new Set<string>();

/** Para las pruebas: olvida los 429 vistos. */
export function sfReiniciarLimites(): void {
  sfLimitados.clear();
}

/** HTML de un portal SuccessFactors: pausa previa, tiempo máximo, un reintento solo ante 5xx o falla de red. 429 = alto. */
async function getTextoSF(url: string): Promise<string> {
  const origen = new URL(url).origin;
  if (sfLimitados.has(origen)) throw new Error(`HTTP 429 previo en ${origen}: no se piden más páginas hoy`);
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
      sfLimitados.add(origen);
      throw new Error(`HTTP 429 ${url}`);
    }
    if (intento === 0 && r.status >= 500) continue;
    throw new Error(`HTTP ${r.status} ${url}`);
  }
  throw new Error(`HTTP sin respuesta ${url}`);
}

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
  sfLimitados.delete(new URL(f.base).origin);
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

// ──────────────────────────────── despacho

/** `limite`: Date.now() a partir del cual un listado largo (SuccessFactors por búsqueda) se corta y queda parcial. */
export function listar(f: Fuente, limite = Number.POSITIVE_INFINITY): Promise<Listado> {
  switch (f.plataforma) {
    case 'phenom': return listarPhenom(f);
    case 'jibe': return listarJibe(f);
    case 'jobvite': return listarJobvite(f);
    case 'successfactors': return listarSF(f, limite);
    default: return listarWorkday(f);
  }
}

export function detalle(f: Fuente, ref: unknown): Promise<Detalle | null> {
  switch (f.plataforma) {
    case 'phenom': return detallePhenom(f, ref);
    case 'jibe': return detalleJibe(f, ref);
    case 'jobvite': return detalleJobvite(f, ref);
    case 'successfactors': return detalleSF(f, ref);
    default: return detalleWorkday(f, ref);
  }
}
