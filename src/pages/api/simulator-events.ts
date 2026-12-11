/**
 * Endpoint · Eventos del funnel del simulador · 28 sept 2026
 *
 * Registra eventos client-side del funnel simulator (paywall_viewed,
 * checkout_started, checkout_abandoned) para diagnosticar la caída
 * entre "vio la landing" y "sesión iniciada".
 *
 * Contexto: el reporte semanal 2026-09-28 documentó por segunda semana
 * consecutiva 51 page views a /simulador-entrevistas/ y 0 sesiones
 * iniciadas. Sin instrumentación entre "vio muro de precio" y
 * "abandonó checkout" no se puede diagnosticar si el bloqueo es
 * precio, fricción del form o tráfico no humano.
 *
 * Storage: SIMULATOR_METRICS KV, prefix `evt:` para separar de las
 * métricas de sesión existentes (que usan otros prefijos). Key format:
 *   evt:{iso_ts}:{event_name}:{rand}
 *
 * PII: cero. Se guarda event, plan (si aplica), utm_*, country
 * (Cloudflare header), y timestamp. Ni email ni IP. Desde el 30 oct 2026 también
 * aid (UUID anónimo del navegador), ft/lt (primer y último toque) e interno.
 *
 * Auth: público (POST, client-side). El endpoint tiene throttle simple
 * por IP para evitar flood (max 60 eventos/min por IP).
 */

import type { APIRoute } from 'astro';
import { extractAttribution, isBotUserAgent } from '../../lib/attribution';
import { guardarEventoD1 } from '../../lib/eventos-d1';

export const prerender = false;

interface EventBody {
  event:
    | 'paywall_viewed'
    | 'checkout_started'
    | 'checkout_abandoned'
    | 'code_submitted'
    | 'plan_cta_clicked'
    | 'freemium_signup'
    | 'page_viewed'
    | 'book_clicked'
    | 'outbound_clicked'
    | 'next_step_clicked'
    | 'cv_step'
    | 'share_clicked'
    | 'offer_viewed'
    | 'portada_uso'
    | 'pieza_uso';
  // page_viewed: qué página se vio. path = pathname (para blog, el slug).
  page?: 'quiz-rol' | 'revisar-cv' | 'blog' | 'vacantes' | 'libro' | 'encuesta-curso' | 'comparar-cv' | 'cv-a-la-medida' | 'portada';
  path?: string;
  // book_clicked: id del producto Hotmart (ej. E107847432I) y etiqueta sck/src enviada.
  product?: string;
  tag?: string;
  plan?: 'gratis' | 'basico' | 'premium';
  cta?: string; // plan_cta_clicked: 'hero' | 'card'
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  referrer?: string;
  // 30 oct 2026 (P2/P6): id anónimo del navegador, primer/último toque y bandera de tráfico interno.
  aid?: string;
  ft?: unknown;
  lt?: unknown;
  interno?: boolean;
}

const ALLOWED_EVENTS = new Set([
  'paywall_viewed',
  'checkout_started',
  'checkout_abandoned',
  'code_submitted',
  // 5 oct 2026: separar "clic en un plan" de "registro freemium completado".
  'plan_cta_clicked',
  'freemium_signup',
  // 14 oct 2026: visitas con UTM a Quiz, revisor de CV y artículos del blog
  // (sprint W42-W45: medir visitas por post también fuera del simulador).
  'page_viewed',
  // 14 oct 2026: clic a un libro en Hotmart (el enlace sale con sck/src del origen).
  'book_clicked',
  // 30 oct 2026: clic a LinkedIn o YouTube desde el sitio (product = host destino).
  'outbound_clicked',
  // 30 oct 2026 (EMB-4): clic al siguiente paso gratuito (product = origen-destino, p. ej. cv-simulador).
  // 8 dic 2026: + del blog a una herramienta (product = blog-<herramienta>-<texto|boton>[:<utm_content>]; path = artículo).
  'next_step_clicked',
  // 6 nov 2026: pasos del revisor de CV (product = pdf_ok | pdf_fail | result_viewed | report_downloaded | share:<red>).
  'cv_step',
  // 6 nov 2026: clic en compartir una herramienta (componente ToolShare; product = <herramienta>:<red>).
  'share_clicked',
  // 8 dic 2026: la oferta del curso entró en pantalla en el reporte (product = curso-reporte; plan = gratis | basico).
  // El clic llega como book_clicked con tag sim-reporte-pagina.
  'offer_viewed',
  // dic 2026: uso de la portada (product = libro:<modulo> | verbos:<academia|industria>).
  'portada_uso',
  // dic 2026: uso de la pieza propia de /vacantes y /simulador-entrevistas (product = vacantes:ficha:<n> | simulador:rol:<rol>).
  'pieza_uso',
]);

// 22 oct 2026: + buscador de vacantes.
// 24 nov 2026: + encuestas del curso V2.0 (path = /encuesta-curso/<tipo>; vista de la encuesta).
// 9 dic 2026: + portada (antes la portada no registraba visitas).
const ALLOWED_PAGES = new Set(['quiz-rol', 'revisar-cv', 'blog', 'vacantes', 'libro', 'encuesta-curso', 'comparar-cv', 'cv-a-la-medida', 'portada']);
// Uso de la portada: libro abierto, verbos, letra de la vista previa o clic a un CTA (cta:<caso>). tag = versión.
const PORTADA_USO_RE = /^(libro:(pm|msl|cr|fv|consulting)|verbos:(academia|industria)|cta:[a-z0-9-]{2,40})$/;
const PORTADA_VERSION_RE = /^portada-v[0-9]{1,2}$/;
// Pieza propia de las páginas de herramientas (rediseño dic 2026). tag = versión del diseño (herr-v1, …).
const PIEZA_USO_RE = /^(vacantes:(ficha|ver|sim):[1-3]|simulador:rol:(cra|msl|pm|heor|star)|(quiz|revisar|comparar|cvmedida|blog|libros):[a-z0-9-]{1,32})$/;
const PIEZA_VERSION_RE = /^herr-v[0-9]{1,2}$/;

const SHARE_PRODUCT_RE = /^(quiz-rol|simulador-entrevistas|vacantes|revisar-cv):(linkedin|whatsapp|copy)$/;

const MAX_STRING = 200; // recorta strings largas para no ensuciar KV
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function truncate(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const trimmed = s.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_STRING);
}

export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  let body: EventBody;
  try {
    body = (await request.json()) as EventBody;
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400);
  }

  const event = body.event;
  if (!event || !ALLOWED_EVENTS.has(event)) {
    return jsonResponse({ error: 'invalid_event' }, 400);
  }
  if (event === 'page_viewed' && !ALLOWED_PAGES.has(body.page ?? '')) {
    return jsonResponse({ error: 'invalid_page' }, 400);
  }
  // 6 nov 2026: share_clicked solo con herramienta y red conocidas (componente ToolShare).
  if (event === 'share_clicked' && !SHARE_PRODUCT_RE.test(typeof body.product === 'string' ? body.product : '')) {
    return jsonResponse({ error: 'invalid_product' }, 400);
  }

  if (event === 'portada_uso' && !PORTADA_USO_RE.test(typeof body.product === 'string' ? body.product : '')) {
    return jsonResponse({ error: 'invalid_product' }, 400);
  }
  if (event === 'pieza_uso' && !PIEZA_USO_RE.test(typeof body.product === 'string' ? body.product : '')) {
    return jsonResponse({ error: 'invalid_product' }, 400);
  }
  if (event === 'offer_viewed' && body.product !== 'curso-reporte') {
    return jsonResponse({ error: 'invalid_product' }, 400);
  }

  const runtime = (locals as { runtime?: { env?: Record<string, unknown> } }).runtime;
  const env = runtime?.env ?? {};
  const kv = env.SIMULATOR_METRICS as KVNamespace | undefined;
  if (!kv || typeof kv.put !== 'function') {
    // Sin KV, log y respondemos ok para no romper cliente
    console.log('simulator-events:no-kv', event);
    return jsonResponse({ ok: true, stored: false });
  }

  // Rate limit muy simple por IP (contador con TTL en la misma KV)
  const ip = clientAddress ?? request.headers.get('cf-connecting-ip') ?? 'unknown';
  const rlKey = `evt-rl:${ip}`;
  try {
    const rlRaw = await kv.get(rlKey);
    const count = rlRaw ? parseInt(rlRaw, 10) || 0 : 0;
    if (count >= RATE_LIMIT_MAX) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    await kv.put(rlKey, String(count + 1), {
      expirationTtl: Math.ceil(RATE_LIMIT_WINDOW_MS / 1000),
    });
  } catch {
    // rate limit soft-fail; seguimos
  }

  // 30 oct 2026 (P6): bots, previsualizadores y navegadores sin cabeza no se guardan como evento;
  // solo suben un contador diario (evt-bot:AAAA-MM-DD, sin TTL: es un número por día) que el reporte semanal suma.
  if (isBotUserAgent(request.headers.get('user-agent'))) {
    const botKey = `evt-bot:${new Date().toISOString().slice(0, 10)}`;
    try {
      const n = parseInt((await kv.get(botKey)) ?? '0', 10) || 0;
      await kv.put(botKey, String(n + 1));
    } catch {
      // contador best-effort
    }
    return jsonResponse({ ok: true, stored: false, reason: 'bot' });
  }

  const country = request.headers.get('cf-ipcountry') ?? undefined;
  const ts = new Date().toISOString();
  const rand = Math.random().toString(36).slice(2, 8);
  const key = `evt:${ts}:${event}:${rand}`;

  const record = {
    event,
    ts,
    plan: body.plan && ['gratis', 'basico', 'premium'].includes(body.plan) ? body.plan : undefined,
    cta: body.cta === 'hero' || body.cta === 'card' ? body.cta : undefined,
    page: event === 'page_viewed' ? body.page : undefined,
    path: event === 'page_viewed' || event === 'book_clicked' || event === 'outbound_clicked' || event === 'next_step_clicked' || event === 'share_clicked' || event === 'portada_uso' || event === 'pieza_uso' ? truncate(body.path) : undefined,
    product: event === 'book_clicked' || event === 'outbound_clicked' || event === 'next_step_clicked' || event === 'cv_step' || event === 'share_clicked' || event === 'offer_viewed' || event === 'portada_uso' || event === 'pieza_uso' ? truncate(body.product) : undefined,
    // portada_uso: tag = versión del diseño (p. ej. portada-v2), para comparar antes y después.
    tag: event === 'book_clicked' ? truncate(body.tag)
      : event === 'portada_uso' && PORTADA_VERSION_RE.test(String(body.tag ?? '')) ? body.tag
      : event === 'pieza_uso' && PIEZA_VERSION_RE.test(String(body.tag ?? '')) ? body.tag : undefined,
    utm_source: truncate(body.utm_source),
    utm_medium: truncate(body.utm_medium),
    utm_campaign: truncate(body.utm_campaign),
    utm_content: truncate(body.utm_content),
    utm_term: truncate(body.utm_term),
    referrer: truncate(body.referrer),
    country,
    // 30 oct 2026 (P2/P6): validados en lib/attribution (aid UUID, ft/lt con allow-list, interno booleano).
    ...extractAttribution(body),
  };

  try {
    // TTL 90 días para que weekly-report tenga historia suficiente sin bloat.
    await kv.put(key, JSON.stringify(record), { expirationTtl: 90 * 24 * 60 * 60 });
  } catch (err) {
    console.error('simulator-events:kv-put-failed', err);
    return jsonResponse({ error: 'store_failed' }, 500);
  }

  // 30 oct 2026: copia permanente en D1 `eventos` (misma llave que KV; best-effort, no cambia la respuesta).
  await guardarEventoD1(env.SIMULATOR_METRICS_DB as D1Database | undefined, key, record);

  return jsonResponse({ ok: true, stored: true });
};
