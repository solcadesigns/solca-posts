/**
 * /api/cv-medida-checkout · CV a la medida (6 nov 2026): guarda el pedido y crea la Stripe Checkout Session.
 *
 * POST body: { cv, vacante, texto_libre?, email, consent: true, marketing?, origen?, paginas?, aid?, ft?, lt?, interno? }
 * Respuesta: { ok: true, url } → la página redirige al checkout de Stripe (tarjeta u OXXO).
 *
 * Orden: valida → guarda el pedido en KV CV_LIMITS (`cvmd:<id>`, caducidad absoluta de 4 días, estado
 * esperando_pago) → crea la sesión con metadata { producto: 'cv-medida', cvmd_job: <id> } → el webhook
 * (/api/simulator-stripe-webhook) encola la generación al confirmar el pago. Nada se genera antes de pagar.
 *
 * Si falta STRIPE_SECRET_KEY o STRIPE_PRICE_ID_CV_MEDIDA no se guarda nada ni se cobra: error claro.
 * Mismo checkout que el simulador (pago único). Cupones apagados por default ("nada gratis antes de pagar"); se
 * prenden solo con la variable CVM_PERMITIR_CUPONES = '1' (p. ej., para la prueba con cupón al 100%). Una venta
 * con total 0 se marca como interna en `ventas` y no cuenta en el reporte. El vale OXXO vence al día siguiente
 * para que el pago llegue dentro de los 4 días del pedido.
 */

import type { APIRoute } from 'astro';
import { extractAttribution, emailHashFull } from '../../lib/attribution';
import { readMarketing, CONSENT_VERSION, CONSENT_MSG } from '../../lib/consent';
import { esCorreoDePrueba } from '../../lib/simulator-test-sessions';
import { leerEntrada, detectarIdioma, lineaNivelIngles, CVM_OXXO_DIAS, CVM_CHECKOUT_EXPIRA_S } from '../../lib/cv-medida';
import { nuevoTrabajo, guardarTrabajo, jobKey, type KvLike } from '../../lib/cv-medida-queue';
import { registrarEventoCvm } from '../../lib/cv-medida-run';
import { leerRespuestas, respuestasATexto, textoVacanteBuscador, clasificacionGuardada, evaluacionGuardada, requisitosParaMedida, COTEJO_MAX_VACANTE_BUSCADOR } from '../../lib/cv-cotejo';

/** 11 nov 2026: texto libre + respuestas de las preguntas (cada respuesta ≤ ~500 caracteres, máximo 5). */
const MAX_TEXTO_CON_RESPUESTAS = 4_500;
const REFS = new Set(['cv', 'vacantes', 'linkedin', 'correo', 'home', 'directo']);

export const prerender = false;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Pedidos por IP al día: evita llenar KV con pedidos falsos. */
const MAX_POR_IP_DIA = 10;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

function flattenForStripe(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flattenForStripe(v as Record<string, unknown>, key));
    else if (Array.isArray(v))
      v.forEach((item, i) => {
        if (item && typeof item === 'object') Object.assign(out, flattenForStripe(item as Record<string, unknown>, `${key}[${i}]`));
        else out[`${key}[${i}]`] = String(item);
      });
    else if (v !== undefined) out[key] = String(v);
  }
  return out;
}

export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  const env = (locals as { runtime?: { env: Record<string, unknown> } }).runtime?.env ?? {};
  const stripeKey = env.STRIPE_SECRET_KEY as string | undefined;
  const priceId = env.STRIPE_PRICE_ID_CV_MEDIDA as string | undefined;
  const kv = env.CV_LIMITS as KVNamespace | undefined;
  const db = env.SIMULATOR_METRICS_DB as D1Database | undefined;

  if (!stripeKey || !priceId || !kv) {
    console.error('[cv-medida-checkout] Falta STRIPE_SECRET_KEY, STRIPE_PRICE_ID_CV_MEDIDA o CV_LIMITS');
    return json(503, {
      ok: false,
      error: 'config',
      message: 'El pago de CV a la medida todavía no está disponible. No se hizo ningún cargo. Escríbenos a hello@solcaciencia.com.',
    });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json(400, { ok: false, error: 'invalid_json', message: 'Solicitud inválida.' });
  }

  const email = (typeof body.email === 'string' ? body.email : '').trim().toLowerCase();
  if (body.consent !== true) return json(400, { ok: false, error: 'consent_required', message: CONSENT_MSG.privacidad_requerida });
  if (!EMAIL_RE.test(email) || email.length > 200) return json(400, { ok: false, error: 'invalid_email', message: 'Correo inválido.' });
  // 11 nov 2026: desde la comparación la vacante puede venir del buscador (por id; el texto sale de D1, nunca del cliente).
  const vacanteId = typeof body.vacanteId === 'string' ? body.vacanteId.slice(0, 120) : '';
  if (vacanteId) {
    let texto = '';
    try {
      const row = db
        ? await db.prepare('SELECT descripcion, titulo, empresa FROM vacantes WHERE id = ? AND activa = 1').bind(vacanteId).first<{ descripcion: string | null; titulo: string; empresa: string }>()
        : null;
      if (row?.descripcion) texto = textoVacanteBuscador({ titulo: row.titulo, empresa: row.empresa, descripcion: row.descripcion });
    } catch {
      /* abajo */
    }
    if (!texto) return json(404, { ok: false, error: 'vacante_no_encontrada', message: 'Esta vacante ya no está activa en el buscador. No se hizo ningún cargo.' });
    body.vacante = texto;
  }
  const entrada = leerEntrada(body, vacanteId ? { maxVacante: COTEJO_MAX_VACANTE_BUSCADOR } : {});
  if (!entrada.ok) return json(400, { ok: false, error: entrada.error, message: entrada.mensaje });
  // Texto escrito por la persona, antes de sumarle respuestas o el nivel de inglés (para la métrica texto_libre).
  const librePropio = entrada.v.textoLibre.length > 0;
  const respuestas = leerRespuestas(body.respuestas);
  const textoRespuestas = respuestasATexto(respuestas);
  // 9 dic 2026: nivel de inglés por pregunta directa (MCER). Va primero para que nunca se recorte.
  const nivelIngles = lineaNivelIngles(body.nivel_ingles, body.ingles_fuente);
  if (textoRespuestas || nivelIngles)
    entrada.v.textoLibre = [nivelIngles, textoRespuestas, entrada.v.textoLibre].filter(Boolean).join('\n\n').slice(0, MAX_TEXTO_CON_RESPUESTAS);
  const ref = REFS.has(String(body.ref)) ? String(body.ref) : undefined;
  // Pedido que viene de la comparación (/comparar-cv): al cancelar en Stripe vuelve ahí, no a /cv-a-la-medida.
  const flujoCotejo = body.flujo === 'cotejo';

  // Kill switch compartido: si la IA está en pausa no se vende.
  const simKV = env.SIMULATOR_SESSIONS as KVNamespace | undefined;
  if (simKV && (await simKV.get('anthropic_paused'))) {
    return json(503, { ok: false, error: 'paused', message: 'El servicio está en pausa por mantenimiento. No se hizo ningún cargo. Intenta más tarde.' });
  }

  // Tope por IP y día.
  // 11 nov 2026: la IP solo como hash (antes quedaba sin cifrar en la llave de KV por 26 h).
  const ipHash = (await emailHashFull(clientAddress ?? request.headers.get('cf-connecting-ip') ?? 'sin-ip')).slice(0, 24);
  const ipKey = `cvmd_ip:${new Date().toISOString().slice(0, 10)}:${ipHash}`;
  const nIp = Number.parseInt((await kv.get(ipKey)) ?? '0', 10) || 0;
  if (nIp >= MAX_POR_IP_DIA) return json(429, { ok: false, error: 'rate_limited', message: 'Demasiados pedidos desde esta conexión hoy. Intenta mañana.' });
  await kv.put(ipKey, String(nIp + 1), { expirationTtl: 60 * 60 * 26 });

  const attr = extractAttribution(body);
  const interno = attr.interno === true || esCorreoDePrueba(email);
  const idioma = detectarIdioma(entrada.v.vacante);
  const marketing = readMarketing(body);
  const now = Date.now();
  // Lista clasificada de la comparación (misma vacante → misma llave). Si no existe, el CV a la medida clasifica solo.
  const clasif = await clasificacionGuardada(kv, entrada.v.vacante);
  // 10 dic 2026: y la evaluación de ese CV, para que el resumen de coincidencia parta de los mismos estados.
  const evalCotejo = clasif ? await evaluacionGuardada(kv, entrada.v.vacante, entrada.v.cv, clasif) : null;
  const job = nuevoTrabajo(
    {
      id: crypto.randomUUID(),
      email,
      cv: entrada.v.cv,
      vacante: entrada.v.vacante,
      textoLibre: entrada.v.textoLibre,
      origen: entrada.v.origen,
      paginas: entrada.v.paginas,
      idioma,
      marketing,
      consentVersion: CONSENT_VERSION,
      consentTs: new Date(now).toISOString(),
      attr,
      interno,
      ...(clasif ? { requisitos: requisitosParaMedida(clasif, evalCotejo) } : {}),
      ...(ref ? { ref } : {}),
    },
    now,
  );
  await guardarTrabajo(kv as unknown as KvLike, job, now);

  const ev = { jobId: job.id, idioma, attr, interno, country: request.headers.get('cf-ipcountry') };
  await registrarEventoCvm(db, 'cvmedida_inicio', ev, {
    origen: job.origen,
    paginas: job.paginas ?? undefined,
    cv_length: job.cvLength,
    vacante_length: job.vacanteLength,
    texto_libre: librePropio,
    marketing,
    ref,
    respuestas: respuestas.length,
    respuestas_si: respuestas.filter((r) => r.tipo !== 'no_tengo').length,
    clasificada: clasif ? 1 : 0,
    con_evaluacion: evalCotejo ? 1 : 0,
    flujo: flujoCotejo ? 'cotejo' : undefined,
    nivel_ingles: nivelIngles ? String(body.nivel_ingles).trim().toUpperCase() : undefined,
    ingles_fuente: nivelIngles ? (body.ingles_fuente === 'examen' ? 'examen' : 'autoevaluado') : undefined,
  });

  // Fuente de la venta en metadata (mismo formato que el simulador; Stripe: 500 caracteres por valor).
  const fuente: Record<string, string> = {};
  const put = (k: string, v: string | undefined) => {
    if (v) fuente[k] = v.slice(0, 200);
  };
  put('aid', attr.aid);
  put('ft_source', attr.ft?.utm_source);
  put('ft_medium', attr.ft?.utm_medium);
  put('ft_campaign', attr.ft?.utm_campaign);
  put('ft_content', attr.ft?.utm_content);
  put('ft_ref_host', attr.ft?.ref_host);
  put('ft_landing', attr.ft?.landing_path);
  put('ft_ts', attr.ft?.ts);
  put('lt_source', attr.lt?.utm_source);
  put('lt_medium', attr.lt?.utm_medium);
  put('lt_campaign', attr.lt?.utm_campaign);
  put('lt_content', attr.lt?.utm_content);
  put('lt_ref_host', attr.lt?.ref_host);
  if (interno) fuente.interno = '1';

  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(
        flattenForStripe({
          mode: 'payment',
          customer_email: email,
          line_items: [{ price: priceId, quantity: 1 }],
          metadata: {
            producto: 'cv-medida',
            cvmd_job: job.id,
            email,
            idioma,
            source: 'cv_a_la_medida',
            consent_version: CONSENT_VERSION,
            marketing: marketing ? '1' : '0',
            ...(flujoCotejo ? { flujo: 'cotejo' } : {}),
            ...(ref ? { ref } : {}),
            ...fuente,
          },
          payment_method_options: { oxxo: { expires_after_days: CVM_OXXO_DIAS } },
          expires_at: Math.floor(now / 1000) + CVM_CHECKOUT_EXPIRA_S,
          success_url: 'https://solcaciencia.com/cv-a-la-medida?pago=ok&session_id={CHECKOUT_SESSION_ID}',
          cancel_url: flujoCotejo
            ? `https://solcaciencia.com/comparar-cv/?pago=cancelado${vacanteId ? `&vacante=${encodeURIComponent(vacanteId)}` : ''}${ref ? `&ref=${ref}` : ''}`
            : 'https://solcaciencia.com/cv-a-la-medida?pago=cancelado',
          ...(env.CVM_PERMITIR_CUPONES === '1' ? { allow_promotion_codes: 'true' } : {}),
          billing_address_collection: 'auto',
        }),
      ).toString(),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; url?: string; error?: { type?: string; code?: string } };
    if (!res.ok || !data.url) {
      // Solo tipo, código y status: el mensaje de Stripe puede repetir datos de la solicitud.
      console.error('[cv-medida-checkout] Stripe rechazó la sesión', JSON.stringify({ status: res.status, type: data.error?.type, code: data.error?.code }));
      throw new Error('stripe_rechazo');
    }
    await registrarEventoCvm(db, 'cvmedida_checkout', ev);
    return json(200, { ok: true, url: data.url });
  } catch (err) {
    if (!(err instanceof Error && err.message === 'stripe_rechazo')) console.error('[cv-medida-checkout] Stripe no respondió', err instanceof Error ? err.name : 'desconocido');
    // Sin sesión de pago no hay pedido: se borra lo que se guardó.
    await kv.delete(jobKey(job.id)).catch(() => {});
    return json(502, { ok: false, error: 'stripe', message: 'No pudimos abrir el pago. No se hizo ningún cargo. Reintenta en un momento.' });
  }
};
