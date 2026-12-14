/**
 * Endpoint · Informe semanal de métricas Solca Ciencia (30 jul 2026).
 *
 * Agrega datos de las 4 fuentes propias (KV EMAILS, KV QUIZ_METRICS, KV
 * CV_LIMITS, D1 SIMULATOR_METRICS_DB) en un solo JSON para consumo por el
 * artifact HTML del dashboard interno.
 *
 * Ventana temporal: última semana calendario (7 días desde hoy) vs semana
 * anterior. Todos los deltas se calculan sobre esas dos ventanas.
 *
 * Métricas incluidas:
 *   - top_metric: nuevos suscriptores KV EMAILS última semana + delta
 *   - subscripciones: totales, por fuente (cv/quiz), top países
 *   - quiz_match: completions, distribución rol, agreement, drop-off gate→complete
 *   - cv_review: análisis, únicos vs recurrentes, rate limit hits
 *   - simulator: sesiones, feedback promedios y count textos libres
 *
 * Auth: query param ?key= debe coincidir con env.STATS_KEY (mismo patrón
 * que simulator-stats, quiz-stats, simulator-feedback-texts).
 *
 * NO expone PII (emails, nombres, IPs). Solo agregados.
 */

import type { APIRoute } from 'astro';
import { DRIP_STEPS } from '../../lib/drip';
import { CLASIFICACION_VERSION } from '../../lib/vacantes-clasificar';
import { DESCRIPTORES_VERSION } from '../../lib/vacantes-descriptores';
import { FUENTES, LECTURA_SEMANAL_DESDE, esSemanal } from '../../lib/vacantes-fuentes';
import { SQL_REGLAS_PENDIENTES } from '../../lib/vacantes-candado';
import { LeadAttribution, type AtribucionReport } from '../../lib/report-atribucion';
import { medioHotmart, origenHotmart } from '../../lib/hotmart-origen';
import { contarSesionesPrueba, filtroSesionesReales } from '../../lib/simulator-test-sessions';
import { CAMPANAS_IDS } from '../../lib/campanas-correo';
import {
  decideMarketing,
  legacyPolicy,
  type ConsentSignal,
  type LegacyPolicy,
} from '../../lib/consent';

export const prerender = false;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

interface WindowStats {
  n: number;
}

interface DeltaStats {
  current: number;
  previous: number;
  delta_abs: number;
  delta_pct: number | null;   // null si previous = 0 (evita división por cero)
}

interface WeeklyReport {
  generated_at: string;
  window: {
    week_current: { start: string; end: string };
    week_previous: { start: string; end: string };
  };
  top_metric: {
    label: string;
    current: number;
    previous: number;
    delta_abs: number;
    delta_pct: number | null;
  };
  subscripciones: {
    total_acumulado: number;
    esta_semana: WindowStats & { por_fuente: Record<string, number> };
    semana_anterior: WindowStats & { por_fuente: Record<string, number> };
    top_paises_acumulado: Array<{ pais: string; n: number }>;
  };
  quiz_match: {
    completions_acumuladas: number;
    esta_semana: number;
    semana_anterior: number;
    distribucion_rol_acumulado: Record<string, number>;
    agreement_rate: number | null;
    // Funnel gate→complete con definiciones estrictas:
    // gates_unique_actual = emails únicos que actualmente existen en KV EMAILS
    //   con prefix `quiz:`. NO es histórico real — si se limpian leads de
    //   prueba o se rota KV, este número baja. Para el acumulado histórico
    //   verdadero, ver la hoja `semanal` de metrics.xlsx (append-only).
    //   Renombrado 2026-08-18 (antes: gates_unique_acumulado, engañoso).
    // drop_off_pct = 1 - (completions / gates_unique_actual)
    // repeat_gates = emails que enviaron gate 2+ veces (intentos con abandono)
    gates_unique_actual: number;
    drop_off_gate_to_complete_pct: number | null;
    repeat_gates: number;
  };
  cv_review: {
    // NOTA · monotonicidad: estas dos métricas leen CV_LIMITS que tiene TTL
    // de 30 días (rate-limit.ts:7). NO son acumulados históricos; representan
    // los análisis y emails únicos de los últimos 30 días. Pueden BAJAR
    // semana a semana cuando entradas viejas expiran. Ver los campos
    // `_ultimos_30d` y `emails_unicos_true_acumulado` abajo para números
    // que sí son monotónicos (fuente: KV EMAILS, sin TTL).
    analisis_acumulados: number;              // = analisis_ultimos_30d (nombre legacy)
    esta_semana: number;
    semana_anterior: number;
    emails_unicos_acumulado: number;          // = emails_unicos_ultimos_30d (nombre legacy)
    analisis_ultimos_30d: number;             // alias explícito (CV_LIMITS, ventana 30d)
    emails_unicos_ultimos_30d: number;        // alias explícito (CV_LIMITS, ventana 30d)
    emails_unicos_true_acumulado: number;     // KV EMAILS `email:` prefix, sin TTL → monotónico
  };
  // Atribución por campaña UTM (P1 sprint 2026-08-18). Solo cuenta records
  // que llegaron con utm_campaign definido — los que aterrizaron sin campaña
  // no aparecen aquí (ver `subscripciones.total_acumulado` para el gran total).
  utm_attribution: {
    disponible: boolean;
    por_campaign: Array<{
      utm_campaign: string;
      utm_source: string | null;
      total_leads: number;      // suma de records con este campaign (dedup por email en semana)
      quiz_gates: number;       // gate del quiz
      quiz_completes: number;   // quiz completado (rol asignado)
      cv_reviews: number;       // CV Review submissions
      esta_semana: number;      // leads en la ventana actual
      semana_anterior: number;  // leads en la ventana previa
    }>;
    // % de leads TOTALES que llegaron con UTM (barómetro de qué tan bien
    // se está poniendo UTM en los enlaces de LinkedIn/newsletter).
    pct_leads_con_utm: number | null;
  };
  // Survey opcional de /revisar-cv. Proporciones se calculan sobre
  // por_pregunta[qid].exposiciones (no sobre submissions_totales) porque el
  // formulario muestra un subconjunto aleatorio de preguntas.
  cv_survey: CvSurveyStats;
  // Encuesta de mercado unificada (catálogo v1, 20 oct 2026) · D1 mercado_respuestas.
  // Ver _docs/CATALOGO_ENCUESTA_MERCADO.md.
  market_survey: MarketSurveyStats | null;
  // Buscador de vacantes (22 oct 2026) · D1 vacantes, vacantes_corridas, vacantes_eventos.
  vacantes: VacantesStats | null;
  // Ventas de Hotmart por webhook (28 oct 2026) · D1 hotmart_eventos. Sin datos antes de activar el webhook.
  hotmart: HotmartStats | null;
  // 6 nov 2026: CV a la medida · embudo cvmedida_* (D1 eventos, sin internos) y ventas con producto 'cv-medida'.
  cv_medida: CvMedidaStats | null;
  // 30 oct 2026 (P2/P1/P3/P6): leads únicos con fuente, ventas Stripe+Hotmart unidas a lead, cohortes de valor.
  // Ver src/lib/report-atribucion.ts para las definiciones.
  atribucion: AtribucionReport | null;
  // 30 oct 2026 (P6): tráfico excluido de todas las cuentas de este reporte.
  trafico_excluido: {
    eventos_internos_7d: number;     // eventos con interno=1 (?interno=1), guardados pero no contados
    leads_internos_registros: number; // registros de EMAILS con interno=1, fuera de subscripciones/utm
    eventos_bot_7d: number;          // eventos rechazados por user-agent de bot (contador evt-bot:)
  };
  // 2 nov 2026: casilla separada para correos comerciales (src/lib/consent.ts). Ver buildConsentimiento.
  consentimiento_comercial: ConsentimientoComercial | null;
  // 11 dic 2026: correos de campaña (/api/campana-correo). Suma de las corridas KV campana-report:<campaña>:<ISO>
  // por campaña (sin caducidad; varias si hubo ?resume=1). Aperturas y clics: email_health.por_tag[<campaña>].
  campanas_correo: Record<string, CampanaEnvio>;
  simulator: {
    sesiones_acumuladas: number;
    esta_semana: number;
    completitud_pct: number;
    duracion_promedio_min: number | null;
    feedback_total: number;
    feedback_con_texto_util: number;
    avg_realismo: number | null;
    avg_utilidad: number | null;
    avg_facilidad: number | null;
    // 2 nov 2026: sesiones con es_prueba <> 0 (1 = prueba confirmada, 2 = dudosa), fuera de todas las
    // cifras de arriba y de su feedback. null si la migración 0012 no está aplicada (entonces se cuenta todo).
    sesiones_prueba_excluidas: {
      acumuladas: number;
      esta_semana: number;
      confirmadas: number;
      dudosas: number;
    } | null;
  };
  // Funnel de la landing del simulador · fire-and-forget desde el cliente vía
  // /api/simulator-events → SIMULATOR_METRICS KV prefix `evt:`. Añadido
  // 28-sept-2026 en respuesta al reporte semanal que documentó 2 semanas con
  // pico de tráfico a la landing (51 views) y 0 sesiones iniciadas.
  //
  // Interpretación:
  //   paywall_viewed = usuario cargó la landing (dedup por sessionStorage)
  //   code_submitted = usuario ya tiene código y va a /sesion (freemium/pago)
  //   checkout_started = usuario básico/premium abrió Stripe Checkout
  //   checkout_abandoned = Stripe rechazó o el usuario no completó
  //
  // Bounce rate landing→acción = 1 − (code_submitted + checkout_started) / paywall_viewed
  simulator_funnel: {
    disponible: boolean;
    ventana_dias: number;
    paywall_viewed: number;
    code_submitted: number;
    checkout_started: number;
    checkout_abandoned: number;
    // 5 oct 2026: clics en "probar gratis" (hero o tarjeta) y registros
    // freemium completados. No entran en action_rate_pct para no romper la
    // serie histórica.
    freemium_cta_clicked: number;
    freemium_signup: number;
    // % de vistas que hicieron alguna acción (código o checkout).
    action_rate_pct: number | null;
    // Breakdown por utm_source (top 5) para ver qué canal convierte mejor.
    top_sources: Array<{ source: string; paywall_viewed: number; actions: number }>;
    // 11 oct 2026: desglose por utm_campaign para saber qué post trae cada
    // visita. Ventana 30 días (los evt: tienen TTL 90 días) para ver campañas
    // de semanas anteriores. Sin utm_campaign no entra.
    por_campaign_30d: Array<{
      utm_campaign: string;
      utm_source: string | null;
      utm_medium: string | null;
      paywall_viewed: number;
      freemium_cta_clicked: number;
      freemium_signup: number;
      code_or_checkout: number;
      // 14 oct 2026: visitas (page_viewed) a Quiz, revisor de CV y blog.
      quiz_viewed: number;
      cv_viewed: number;
      blog_viewed: number;
      book_clicked: number;
      ultimo_evento: string;
    }>;
    // 14 oct 2026: clics a libros en Hotmart en la semana, por id de producto.
    book_clicks_7d: Record<string, number>;
    outbound_clicks_7d: Record<string, number>;
    next_step_clicks_7d: Record<string, number>;
    // 8 dic 2026: por artículo del blog, vistas y clics a una herramienta (next_step_clicked con product blog-*). Salen
    // también los artículos con vistas y sin clics. Las vistas cuentan una por sesión; los clics, todos.
    blog_a_herramienta_7d: Array<{ articulo: string; vistas: number; clics: number; por_enlace: Record<string, number> }>;
    cv_steps_7d: Record<string, number>;
    // 6 nov 2026: clics en compartir herramienta (share_clicked), por <herramienta>:<red>.
    share_clicks_7d: Record<string, number>;
    // 8 dic 2026: oferta del curso (REPORTE25) en la página del reporte. Ventas: src simreportepagina, simreportepdf o simreportecorreo (el HotLink quita los guiones).
    oferta_reporte_7d: { vistas: number; clics: number };
    // 14 oct 2026: visitas registradas por page_viewed en la semana (7 días),
    // con y sin UTM. Desde antes de esa fecha no hay datos.
    // 25 nov 2026: + encuesta-curso (vistas de las encuestas del curso V2.0).
    // 9 dic 2026: + portada (antes "/" no registraba page_viewed).
    page_views_7d: { 'quiz-rol': number; 'revisar-cv': number; blog: number; vacantes: number; libro: number; 'encuesta-curso': number; 'comparar-cv': number; 'cv-a-la-medida': number; portada: number; con_utm: number };
    // 9 dic 2026: uso de la portada (portada_uso), por product: cta:<caso>, libro:<rol>, verbos:<modo>.
    portada_uso_7d: Record<string, number>;
    // 10 dic 2026: uso de las piezas de las páginas de herramientas (pieza_uso), por product.
    pieza_uso_7d: Record<string, number>;
  };
  // Postmark Analytics — se llena si POSTMARK_SERVER_TOKEN está presente.
  // Datos de últimos 30 días por tag. Requiere Open + Link tracking activo
  // en Server Settings (activado el 30 jul 2026); data acumula desde esa fecha.
  email_health: {
    ventana_dias: number;
    por_tag: Record<string, EmailTagStats>;
    disponible: boolean;
    nota?: string;
  };
  // Cloudflare Web Analytics · trafficos del edge del dominio.
  // Requiere CLOUDFLARE_ANALYTICS_TOKEN (secret) + SOLCACIENCIA_ZONE_ID (var pública).
  traffic: {
    disponible: boolean;
    ventana_dias: number;
    page_views_esta_semana: number;
    page_views_semana_anterior: number;
    unique_visitors_esta_semana: number;
    unique_visitors_semana_anterior: number;
    top_paginas: Array<{ path: string; views: number }>;
    top_referrers: Array<{ referrer: string; views: number }>;
    top_paises: Array<{ pais: string; views: number }>;
    nota?: string;
    // Visitas con referer de un asistente de IA (ChatGPT, Perplexity, Copilot, Gemini, Claude...), desde el 29 oct 2026.
    desde_asistentes_ia: (AiReferralStats & { nota?: string }) | null;
  };
  // Google Search Console · Search Analytics API (agregado 10 ago 2026).
  // Requiere secrets GSC_CLIENT_EMAIL + GSC_PRIVATE_KEY (service account con
  // acceso de lectura a la propiedad) y var GSC_SITE_URL.
  // GSC publica data con ~3 días de lag: la ventana termina hace 3 días.
  gsc: {
    disponible: boolean;
    ventana: { start: string; end: string };
    ventana_anterior: { start: string; end: string };
    totales: GscTotals;
    totales_anterior: GscTotals;
    top_queries: GscDimRow[];
    top_paginas: GscDimRow[];
    nota?: string;
  };
}

interface GscTotals {
  clicks: number;
  impresiones: number;
  ctr_pct: number | null;
  posicion_media: number | null;
}

interface GscDimRow {
  key: string;
  clicks: number;
  impresiones: number;
  ctr_pct: number;
  posicion: number;
}

interface EmailTagStats {
  sent: number;
  bounced: number;
  bounce_rate_pct: number;
  spam_complaints: number;
  opens_unique: number;
  open_rate_pct: number | null;    // null si tracking está OFF o sent=0
  clicks_unique: number;
  click_rate_pct: number | null;   // idem
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function computeDelta(current: number, previous: number): DeltaStats {
  const delta_abs = current - previous;
  const delta_pct = previous === 0 ? null : +((delta_abs / previous) * 100).toFixed(1);
  return { current, previous, delta_abs, delta_pct };
}

// ── Consentimiento comercial (2 nov 2026) ────────────────────────────
// Leads por formulario y semana con casilla comercial marcada (D1 eventos `lead_captured`, sin internos),
// estado de la lista según la regla de consentimiento (KV EMAILS) y exclusiones del último drip y broadcast.
interface VentanaOptin { leads: number; optin: number; pct_optin: number | null }
interface ConsentimientoComercial {
  politica_legado: LegacyPolicy;
  // simulador | simulador-pago | quiz | cv. Historia desde el despliegue de la casilla (2 nov 2026).
  por_formulario: Record<string, { esta_semana: VentanaOptin; semana_anterior: VentanaOptin }>;
  total: { esta_semana: VentanaOptin; semana_anterior: VentanaOptin };
  // Correos únicos en KV EMAILS (email:/quiz:/sim:, sin internos), antes de bajas y supresiones.
  lista: {
    optin_activos: number;        // algún registro con la casilla comercial marcada
    legado_activos: number;       // solo registros legado que la política deja pasar
    legado_excluidos_es: number;  // solo legado, país España
    legado_bloqueados: number;    // solo legado, política bloquear/reconfirmar
    sin_optin: number;            // solo registros nuevos sin casilla comercial
  };
  ultimo_broadcast: {
    started_at: string;
    eligible: number;
    no_marketing_optin: number;
    legacy_es: number;
    legacy_bloqueado: number;
    legacy_unread: number;
  } | null;
  ultimo_drip: {
    ts: string;
    sent: number;
    skip_no_optin: number;
    skip_legacy_es: number;
    skip_legacy_bloqueado: number;
  } | null;
  // Correo único aviso-privacidad-2026-11 (2 nov 2026). Aperturas y clics: email_health.por_tag['aviso-privacidad-2026-11'].
  aviso_privacidad_2026_11: {
    envio: AvisoEnvio | null; // suma de todas las corridas KV aviso-report:* (sin caducidad; varias si hubo ?resume=1)
    confirmaciones_es: { total: number; esta_semana: number; semana_anterior: number } | null; // D1 consentimientos, form reconfirmacion-es, sin internos
    pct_confirmacion_es: number | null; // confirmaciones_es.total / envio.sent_es
  };
}

interface CampanaEnvio {
  corridas: number;
  started_at: string; // primera corrida
  finished_at: string; // última corrida
  eligible: number; // de la primera corrida
  excluded_alumno: number; // de la primera corrida
  sent: number;
  failed: number; // de la última corrida (los fallidos se reintentan con ?resume=1)
  failed_inactive: number;
}

interface AvisoEnvio {
  corridas: number;
  started_at: string; // primera corrida
  finished_at: string; // última corrida
  eligible: number; // de la primera corrida
  eligible_es: number;
  sent: number;
  sent_es: number;
  failed: number;
  failed_inactive: number;
}

function ventanaOptin(leads: number, optin: number): VentanaOptin {
  return { leads, optin, pct_optin: leads > 0 ? +((optin / leads) * 100).toFixed(1) : null };
}

async function buildConsentimiento(
  db: D1Database | undefined,
  weekAgoIso: string,
  twoWeeksAgoIso: string,
  nowIso: string,
  signals: Map<string, ConsentSignal[]>,
  policy: LegacyPolicy,
  ultimoBroadcast: ConsentimientoComercial['ultimo_broadcast'],
  ultimoAviso: AvisoEnvio | null = null,
): Promise<ConsentimientoComercial> {
  const por_formulario: ConsentimientoComercial['por_formulario'] = {};
  let curL = 0, curO = 0, prevL = 0, prevO = 0;
  let ultimo_drip: ConsentimientoComercial['ultimo_drip'] = null;
  if (db) {
    try {
      const rows = await db
        .prepare(
          // Un lead = un correo por formulario y ventana (id = lead:<ts ISO>:<hash12>:<form>); opt-in si alguna vez marcó.
          `SELECT form, win, COUNT(*) AS leads, SUM(mk) AS optin FROM (
             SELECT json_extract(extra,'$.form') AS form,
                    CASE WHEN ts >= ? THEN 'cur' ELSE 'prev' END AS win,
                    substr(id, 31, 12) AS h,
                    MAX(COALESCE(json_extract(extra,'$.marketing'), 0)) AS mk
               FROM eventos
              WHERE evento = 'lead_captured' AND interno = 0 AND ts >= ? AND ts <= ?
                AND COALESCE(json_extract(extra,'$.form'), '') NOT IN ('reconfirmacion-es', 'cotejo')
              GROUP BY form, win, h)
            GROUP BY form, win`,
        )
        .bind(weekAgoIso, twoWeeksAgoIso, nowIso)
        .all<{ form: string | null; win: 'cur' | 'prev'; leads: number; optin: number | null }>();
      const acc = new Map<string, { cur: [number, number]; prev: [number, number] }>();
      for (const r of rows.results ?? []) {
        const f = r.form ?? 'desconocido';
        const a = acc.get(f) ?? { cur: [0, 0], prev: [0, 0] };
        const leads = Number(r.leads) || 0;
        const optin = Number(r.optin) || 0;
        if (r.win === 'cur') { a.cur = [leads, optin]; curL += leads; curO += optin; }
        else { a.prev = [leads, optin]; prevL += leads; prevO += optin; }
        acc.set(f, a);
      }
      for (const [f, a] of acc) {
        por_formulario[f] = { esta_semana: ventanaOptin(...a.cur), semana_anterior: ventanaOptin(...a.prev) };
      }
    } catch (err) {
      console.warn('weekly-report: lead_captured query failed', err);
    }
    try {
      const d = await db
        .prepare(
          `SELECT ts, extra FROM eventos
            WHERE evento = 'drip_tick_resumen' AND json_extract(extra,'$.dry') = 0
            ORDER BY ts DESC LIMIT 1`,
        )
        .first<{ ts: string; extra: string | null }>();
      if (d) {
        const x = JSON.parse(d.extra ?? '{}') as Record<string, number>;
        ultimo_drip = {
          ts: d.ts,
          sent: x.sent ?? 0,
          skip_no_optin: x.skip_no_optin ?? 0,
          skip_legacy_es: x.skip_legacy_es ?? 0,
          skip_legacy_bloqueado: x.skip_legacy_bloqueado ?? 0,
        };
      }
    } catch (err) {
      console.warn('weekly-report: drip_tick_resumen query failed', err);
    }
  }
  // Reconfirmaciones de España (no son leads nuevos: van aparte del conteo por formulario).
  let confirmaciones_es: ConsentimientoComercial['aviso_privacidad_2026_11']['confirmaciones_es'] = null;
  if (db) {
    try {
      const r = await db
        .prepare(
          `SELECT COUNT(DISTINCT email_hash) AS total,
                  COUNT(DISTINCT CASE WHEN ts >= ? THEN email_hash END) AS cur,
                  COUNT(DISTINCT CASE WHEN ts >= ? AND ts < ? THEN email_hash END) AS prev
             FROM consentimientos
            WHERE form = 'reconfirmacion-es' AND interno = 0 AND ts <= ?`,
        )
        .bind(weekAgoIso, twoWeeksAgoIso, weekAgoIso, nowIso)
        .first<{ total: number; cur: number; prev: number }>();
      confirmaciones_es = { total: Number(r?.total) || 0, esta_semana: Number(r?.cur) || 0, semana_anterior: Number(r?.prev) || 0 };
    } catch (err) {
      console.warn('weekly-report: reconfirmacion-es query failed', err);
    }
  }
  const lista = { optin_activos: 0, legado_activos: 0, legado_excluidos_es: 0, legado_bloqueados: 0, sin_optin: 0 };
  for (const sigs of signals.values()) {
    const dec = decideMarketing(sigs, policy);
    if (dec === 'optin') lista.optin_activos++;
    else if (dec === 'legacy') lista.legado_activos++;
    else if (dec === 'legacy_es') lista.legado_excluidos_es++;
    else if (dec === 'legacy_bloqueado') lista.legado_bloqueados++;
    else lista.sin_optin++;
  }
  return {
    politica_legado: policy,
    por_formulario,
    total: { esta_semana: ventanaOptin(curL, curO), semana_anterior: ventanaOptin(prevL, prevO) },
    lista,
    ultimo_broadcast: ultimoBroadcast,
    ultimo_drip,
    aviso_privacidad_2026_11: {
      envio: ultimoAviso,
      confirmaciones_es,
      pct_confirmacion_es:
        confirmaciones_es && ultimoAviso && ultimoAviso.sent_es > 0
          ? +((confirmaciones_es.total / ultimoAviso.sent_es) * 100).toFixed(1)
          : null,
    },
  };
}

interface EmailRec {
  email?: string;
  ts?: string;
  country?: string;
  // 2 nov 2026 (src/lib/consent.ts). Sin consent_version = registro legado.
  consent_version?: string;
  marketing_optin?: boolean;
  stage?: 'gate' | 'complete';
  // UTMs opcionales (P1 sprint 2026-08-18) — solo llegan si el visitante
  // aterrizó con parámetros de campaña y luego hizo gate/CV.
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  // 30 oct 2026 (P2)
  referrer?: string;
  interno?: boolean;
  aid?: string;
  ft?: { utm_source?: string; utm_campaign?: string; ref_host?: string };
}

interface QuizRec {
  ts: string;
  // Roles del quiz. Ampliado 2026-09-28: añadidos FV (Farmacovigilancia) y
  // Consulting (Life Sciences / Strategy Consulting) al quiz-rol. Los records
  // históricos con solo PM/MSL/CR siguen siendo válidos (distribucion_rol
  // usa Record<string, number> genérico).
  role?: 'PM' | 'MSL' | 'CR' | 'FV' | 'Consulting';
  selfMatch?: 'PM' | 'MSL' | 'CR' | 'FV' | 'Consulting' | 'NS';
}

// KV CV_METRICS · schema escrito por src/pages/api/cv-survey.ts
//   key:   `s:{iso_ts}:{rand6}`
//   value: { ts, exposed: string[], answers: Record<qid, string | string[]> }
// El formulario expone SURVEY_CORE (`stage`, siempre) + 2 preguntas al azar de
// un pool de 9. Por eso las proporciones se calculan sobre EXPOSICIONES, no
// sobre submissions totales. Ver AUDITORIA_CIFRAS_BLOG_2026_08.md caso 21.
interface SurveyRec {
  ts?: string;
  exposed?: string[];
  answers?: Record<string, string | string[]>;
}

interface QuestionStats {
  exposiciones: number;                    // veces que la pregunta se mostró al usuario
  respondidas: number;                     // veces que el usuario efectivamente respondió (skip = expuesta sin respuesta)
  respuestas: Record<string, number>;      // opción → count. Multi-select cuenta cada valor por separado.
}

interface CvSurveyStats {
  submissions_totales: number;
  esta_semana: number;
  semana_anterior: number;
  por_pregunta: Record<string, QuestionStats>;
  nota?: string;
}

/**
 * Consulta Postmark Analytics para un tag específico en los últimos N días.
 * Retorna null si la llamada falla o si el token no está.
 *
 * Postmark endpoints:
 *   - GET /stats/outbound?tag=X&fromdate=&todate=
 *     → Sent, Bounced, SpamComplaints, BounceRate
 *   - GET /stats/outbound/opens?tag=X&fromdate=&todate=
 *     → Opens, Unique
 *   - GET /stats/outbound/clicks?tag=X&fromdate=&todate=
 *     → Clicks, Unique
 */
async function fetchPostmarkStats(
  token: string,
  tag: string,
  daysBack: number,
): Promise<EmailTagStats | null> {
  const toDate = new Date();
  const fromDate = new Date(toDate.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  const qs = `tag=${encodeURIComponent(tag)}&fromdate=${fmt(fromDate)}&todate=${fmt(toDate)}`;
  const headers = {
    'X-Postmark-Server-Token': token,
    Accept: 'application/json',
  };

  try {
    // Primero el resumen; opens/clicks solo si el tag envió algo (ahorra
    // subrequests: con ~15 tags el Worker se acerca al límite de 50).
    const statsRes = await fetch(`https://api.postmarkapp.com/stats/outbound?${qs}`, { headers });
    if (!statsRes.ok) return null;

    const stats = (await statsRes.json()) as {
      Sent?: number;
      Bounced?: number;
      SpamComplaints?: number;
      BounceRate?: number;
    };
    if (!stats.Sent) return null;

    const [opensRes, clicksRes] = await Promise.all([
      fetch(`https://api.postmarkapp.com/stats/outbound/opens?${qs}`, { headers }),
      fetch(`https://api.postmarkapp.com/stats/outbound/clicks?${qs}`, { headers }),
    ]);
    const opens = opensRes.ok
      ? ((await opensRes.json()) as { Opens?: number; Unique?: number })
      : { Opens: 0, Unique: 0 };
    const clicks = clicksRes.ok
      ? ((await clicksRes.json()) as { Clicks?: number; Unique?: number })
      : { Clicks: 0, Unique: 0 };

    const sent = stats.Sent ?? 0;
    const bounced = stats.Bounced ?? 0;
    const opens_unique = opens.Unique ?? 0;
    const clicks_unique = clicks.Unique ?? 0;

    return {
      sent,
      bounced,
      bounce_rate_pct: sent > 0 ? +((bounced / sent) * 100).toFixed(1) : 0,
      spam_complaints: stats.SpamComplaints ?? 0,
      opens_unique,
      open_rate_pct: sent > 0 ? +((opens_unique / sent) * 100).toFixed(1) : null,
      clicks_unique,
      click_rate_pct: sent > 0 ? +((clicks_unique / sent) * 100).toFixed(1) : null,
    };
  } catch (err) {
    console.warn('postmark-stats fetch failed', tag, err);
    return null;
  }
}

/**
 * Consulta Cloudflare GraphQL Analytics API para el zone dado.
 * Retorna traffic stats de últimos 14 días (esta semana + anterior).
 * Ver: https://developers.cloudflare.com/analytics/graphql-api/
 */
interface CloudflareTrafficStats {
  pv_current: number;
  pv_previous: number;
  uv_current: number;
  uv_previous: number;
  top_pages: Array<{ path: string; views: number }>;
  top_referrers: Array<{ referrer: string; views: number }>;
  top_countries: Array<{ pais: string; views: number }>;
}

// Visitas que llegan desde asistentes de IA (29 oct 2026). Consulta aparte para que un error aquí no tumbe `traffic`.
// Solo cuenta visitas con referer del asistente: ChatGPT agrega además utm_source=chatgpt.com, que se ve en las campañas.
const AI_REFERRERS = [
  'chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'www.perplexity.ai', 'copilot.microsoft.com',
  'gemini.google.com', 'claude.ai', 'chat.deepseek.com', 'grok.com', 'www.meta.ai', 'chat.mistral.ai',
];

interface AiReferralStats {
  visitas_esta_semana: number;
  visitas_semana_anterior: number;
  por_asistente: Array<{ referrer: string; visitas: number }>;
  por_pagina: Array<{ referrer: string; path: string; visitas: number }>;
}

async function fetchAiReferrals(
  token: string,
  accountTag: string,
  siteTag: string,
): Promise<AiReferralStats | { error: string }> {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  const query = `
    query($accountTag: String!, $siteTag: String!, $hosts: [String!], $curFrom: Time!, $curTo: Time!, $prevFrom: Time!, $prevTo: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          cur: rumPageloadEventsAdaptiveGroups(
            limit: 50,
            filter: { siteTag: $siteTag, datetime_geq: $curFrom, datetime_leq: $curTo, bot: 0, refererHost_in: $hosts },
            orderBy: [count_DESC]
          ) {
            count
            dimensions { refererHost requestPath }
          }
          prev: rumPageloadEventsAdaptiveGroups(
            limit: 1,
            filter: { siteTag: $siteTag, datetime_geq: $prevFrom, datetime_leq: $prevTo, bot: 0, refererHost_in: $hosts }
          ) {
            count
          }
        }
      }
    }
  `;
  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        variables: {
          accountTag,
          siteTag,
          hosts: AI_REFERRERS,
          curFrom: weekAgo.toISOString(),
          curTo: now.toISOString(),
          prevFrom: twoWeeksAgo.toISOString(),
          prevTo: weekAgo.toISOString(),
        },
      }),
    });
    if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 120)}` };
    const body = (await res.json()) as {
      data?: { viewer?: { accounts?: Array<{
        cur?: Array<{ count?: number; dimensions?: { refererHost?: string; requestPath?: string } }>;
        prev?: Array<{ count?: number }>;
      }> } };
      errors?: Array<{ message?: string }>;
    };
    if (body.errors?.length) return { error: `GraphQL: ${body.errors.map((e) => e.message).join('; ').slice(0, 200)}` };
    const acc = body.data?.viewer?.accounts?.[0];
    if (!acc) return { error: 'No accounts returned' };
    const filas = (acc.cur ?? []).map((r) => ({
      referrer: r.dimensions?.refererHost ?? '',
      path: r.dimensions?.requestPath ?? '',
      visitas: r.count ?? 0,
    }));
    const porAsistente = new Map<string, number>();
    for (const f of filas) porAsistente.set(f.referrer, (porAsistente.get(f.referrer) ?? 0) + f.visitas);
    return {
      visitas_esta_semana: filas.reduce((n, f) => n + f.visitas, 0),
      visitas_semana_anterior: acc.prev?.[0]?.count ?? 0,
      por_asistente: [...porAsistente.entries()].map(([referrer, visitas]) => ({ referrer, visitas })).sort((a, b) => b.visitas - a.visitas),
      por_pagina: filas.slice(0, 20),
    };
  } catch (err) {
    return { error: `Exception: ${(err as Error)?.message}` };
  }
}

async function fetchCloudflareTraffic(
  token: string,
  accountTag: string,
  siteTag: string,
): Promise<CloudflareTrafficStats | { error: string }> {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) => d.toISOString();

  // Dataset RUM (Real User Monitoring): usa el beacon JS de Web Analytics.
  // Solo cuenta humanos con JS habilitado. Bots filtrados con bot: 0.
  // Disponible en plan Free e incluye top pages/refs/países.
  //
  // Exclusiones: requestPath_notlike "/tdah-%" — las páginas /tdah-gratis/ y
  // /tdah-muestra.pdf pertenecen a otro proyecto y viven en el dominio por
  // conveniencia. No cuentan para métricas de Solca Ciencia (30 jul 2026).
  const query = `
    query($accountTag: String!, $siteTag: String!, $curFrom: Time!, $curTo: Time!, $prevFrom: Time!, $prevTo: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          cur: rumPageloadEventsAdaptiveGroups(
            limit: 1,
            filter: { siteTag: $siteTag, datetime_geq: $curFrom, datetime_leq: $curTo, bot: 0, requestPath_notlike: "/tdah-%" }
          ) {
            count
            sum { visits }
          }
          prev: rumPageloadEventsAdaptiveGroups(
            limit: 1,
            filter: { siteTag: $siteTag, datetime_geq: $prevFrom, datetime_leq: $prevTo, bot: 0, requestPath_notlike: "/tdah-%" }
          ) {
            count
            sum { visits }
          }
          topPages: rumPageloadEventsAdaptiveGroups(
            limit: 10,
            filter: { siteTag: $siteTag, datetime_geq: $curFrom, datetime_leq: $curTo, bot: 0, requestPath_notlike: "/tdah-%" },
            orderBy: [count_DESC]
          ) {
            count
            dimensions { requestPath }
          }
          topRefs: rumPageloadEventsAdaptiveGroups(
            limit: 10,
            filter: { siteTag: $siteTag, datetime_geq: $curFrom, datetime_leq: $curTo, bot: 0, refererHost_neq: "", requestPath_notlike: "/tdah-%" },
            orderBy: [count_DESC]
          ) {
            count
            dimensions { refererHost }
          }
          topCountries: rumPageloadEventsAdaptiveGroups(
            limit: 10,
            filter: { siteTag: $siteTag, datetime_geq: $curFrom, datetime_leq: $curTo, bot: 0, requestPath_notlike: "/tdah-%" },
            orderBy: [count_DESC]
          ) {
            count
            dimensions { countryName }
          }
        }
      }
    }
  `;

  try {
    const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        variables: {
          accountTag,
          siteTag,
          curFrom: fmt(weekAgo),
          curTo: fmt(now),
          prevFrom: fmt(twoWeeksAgo),
          prevTo: fmt(weekAgo),
        },
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      console.warn('cloudflare-rum HTTP', res.status, txt.slice(0, 200));
      return { error: `HTTP ${res.status}: ${txt.slice(0, 120)}` };
    }
    const body = (await res.json()) as {
      data?: {
        viewer?: {
          accounts?: Array<{
            cur?: Array<{ count?: number; sum?: { visits?: number } }>;
            prev?: Array<{ count?: number; sum?: { visits?: number } }>;
            topPages?: Array<{ count?: number; dimensions?: { requestPath?: string } }>;
            topRefs?: Array<{ count?: number; dimensions?: { refererHost?: string } }>;
            topCountries?: Array<{ count?: number; dimensions?: { countryName?: string } }>;
          }>;
        };
      };
      errors?: Array<{ message?: string }>;
    };
    if (body.errors?.length) {
      const msg = body.errors.map((e) => e.message).join('; ');
      console.warn('cloudflare-rum GraphQL', msg);
      return { error: `GraphQL: ${msg.slice(0, 200)}` };
    }
    const acc = body.data?.viewer?.accounts?.[0];
    if (!acc) return { error: 'No accounts returned (accountTag incorrecto o sin permisos)' };

    // Post-filter defensivo: aunque el filtro GraphQL requestPath_notlike
    // debería excluir /tdah-*, revalidamos aquí por seguridad.
    const isNotTdah = (path: string) => !path.startsWith('/tdah-');

    return {
      pv_current: acc.cur?.[0]?.count ?? 0,          // count = pageloads (page views)
      pv_previous: acc.prev?.[0]?.count ?? 0,
      uv_current: acc.cur?.[0]?.sum?.visits ?? 0,    // sum.visits = sessions únicas
      uv_previous: acc.prev?.[0]?.sum?.visits ?? 0,
      top_pages: (acc.topPages ?? [])
        .map((r) => ({ path: r.dimensions?.requestPath ?? '', views: r.count ?? 0 }))
        .filter((r) => r.path && isNotTdah(r.path)),
      top_referrers: (acc.topRefs ?? [])
        .map((r) => ({ referrer: r.dimensions?.refererHost ?? '', views: r.count ?? 0 }))
        .filter((r) => r.referrer),
      top_countries: (acc.topCountries ?? [])
        .map((r) => ({ pais: r.dimensions?.countryName ?? '', views: r.count ?? 0 }))
        .filter((r) => r.pais),
    };
  } catch (err) {
    console.warn('cloudflare-rum fetch failed', err);
    return { error: `Exception: ${(err as Error)?.message}` };
  }
}

// ── Google Search Console ────────────────────────────────────────
// Auth por service account: JWT RS256 firmado con WebCrypto → access token.
// Sin dependencias externas (googleapis no corre en Workers).

interface GscApiRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

/** PEM (PKCS8) → ArrayBuffer para crypto.subtle.importKey. */
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function base64url(data: ArrayBuffer | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Intercambia un JWT de service account por un access token de Google.
 * privateKeyPem acepta tanto saltos de línea reales como "\n" escapados
 * (wrangler secret put suele guardar el segundo formato).
 */
async function getGoogleAccessToken(clientEmail: string, privateKeyPem: string): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/webmasters.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKeyPem.replace(/\\n/g, '\n')),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  const jwt = `${header}.${claims}.${base64url(signature)}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
  });
  if (!res.ok) {
    throw new Error(`google token ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Error('google token: respuesta sin access_token');
  return data.access_token;
}

/** POST a Search Analytics API. Devuelve rows ([] si no hay data). */
async function gscQuery(
  token: string,
  siteUrl: string,
  body: Record<string, unknown>,
): Promise<GscApiRow[]> {
  const res = await fetch(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) {
    throw new Error(`gsc query ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as { rows?: GscApiRow[] };
  return data.rows ?? [];
}

function gscTotalsFromRow(row: GscApiRow | undefined): GscTotals {
  const clicks = row?.clicks ?? 0;
  const impresiones = row?.impressions ?? 0;
  return {
    clicks,
    impresiones,
    ctr_pct: impresiones > 0 ? +(((row?.ctr ?? 0) * 100).toFixed(1)) : null,
    posicion_media: impresiones > 0 ? +((row?.position ?? 0).toFixed(1)) : null,
  };
}

function gscDimRows(rows: GscApiRow[], stripOrigin: boolean): GscDimRow[] {
  return rows
    .filter((r) => r.keys?.[0])
    .map((r) => ({
      key: stripOrigin ? r.keys![0].replace(/^https?:\/\/[^/]+/, '') : r.keys![0],
      clicks: r.clicks ?? 0,
      impresiones: r.impressions ?? 0,
      ctr_pct: +(((r.ctr ?? 0) * 100).toFixed(1)),
      posicion: +((r.position ?? 0).toFixed(1)),
    }));
}

/**
 * Recorre KV con prefix, parsea, aplica callback por registro válido.
 * Silencia registros corruptos con warn a console.
 */
interface HotmartFila {
  transaccion: string;
  evento: string;
  estado: string | null;
  creado_ms: number;
  aprobado_ms: number | null;
  producto: string | null;
  moneda: string | null;
  sck: string | null;
  src: string | null;
  afiliado: string | null;
  comision_afiliado: number | null;
  moneda_c_afiliado: string | null;
  comision_productor: number | null;
  moneda_c: string | null;
}

// ── CV a la medida (6 nov 2026) ────────────────────────────────────────────────────────────────
// 11 nov 2026: la comparación gratis (cvm_cotejo_*) va al inicio de este embudo y no a los leads con casilla comercial
// (no tiene casilla comercial y bajaría la tasa de opt-in).
const CVM_EVENTOS = [
  'cvm_cotejo_inicio',
  'cvm_cotejo_visto',
  'cvm_cotejo_error',
  'cvmedida_inicio',
  'cvmedida_checkout',
  'cvmedida_pagado',
  'cvmedida_generado',
  'cvmedida_entregado',
  'cvmedida_descarga',
  'cvmedida_falla',
  'cvmedida_reembolso',
  // 11 nov 2026: encuesta de resultado a 14 días (envíos y respuestas).
  'encuesta_enviada',
  'encuesta_envio_fallido',
  'encuesta_resultado',
] as const;

interface CvMedidaStats {
  embudo_7d: Record<string, number>;
  embudo_semana_anterior: Record<string, number>;
  ventas_7d: number;              // ventas live, sin internas ni de monto 0 (cupón al 100%), pagadas o reembolsadas
  ingreso_bruto_7d: number;       // suma de monto (MXN, después de cupones)
  ingreso_neto_7d: number | null; // suma de neto si Stripe ya lo tenía
  reembolsos_7d: number;          // ventas de la semana ya marcadas como reembolsadas
  cotejo_por_ref_7d: Record<string, number>; // comparaciones vistas según la puerta: cv, vacantes, linkedin, correo, directo
  por_idioma_7d: Record<string, number>; // de cvmedida_generado
  por_rol_7d: Record<string, number>;    // de cvmedida_generado
  fallas_por_motivo_7d: Record<string, number>;
  modelo_7d: Record<string, number>;     // modelo que generó (respaldo visible aquí)
}

async function buildCvMedida(db: D1Database, desde: string, hasta: string, desdePrev: string): Promise<CvMedidaStats> {
  const lista = CVM_EVENTOS.map((e) => `'${e}'`).join(',');
  const [cur, prev, gen, fallas, ventas, refs] = await db.batch([
    db.prepare(`SELECT evento, COUNT(*) AS n FROM eventos WHERE evento IN (${lista}) AND interno = 0 AND ts >= ?1 AND ts < ?2 GROUP BY evento`).bind(desde, hasta),
    db.prepare(`SELECT evento, COUNT(*) AS n FROM eventos WHERE evento IN (${lista}) AND interno = 0 AND ts >= ?1 AND ts < ?2 GROUP BY evento`).bind(desdePrev, desde),
    db
      .prepare(
        `SELECT json_extract(extra, '$.idioma') AS idioma, json_extract(extra, '$.rol') AS rol, json_extract(extra, '$.modelo') AS modelo, COUNT(*) AS n
         FROM eventos WHERE evento = 'cvmedida_generado' AND interno = 0 AND ts >= ?1 AND ts < ?2 GROUP BY 1, 2, 3`,
      )
      .bind(desde, hasta),
    db
      .prepare(`SELECT json_extract(extra, '$.motivo') AS motivo, COUNT(*) AS n FROM eventos WHERE evento = 'cvmedida_falla' AND interno = 0 AND ts >= ?1 AND ts < ?2 GROUP BY 1`)
      .bind(desde, hasta),
    db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(monto), 0) AS bruto, SUM(neto) AS neto, SUM(CASE WHEN estado != 'pagada' THEN 1 ELSE 0 END) AS reemb
         FROM ventas WHERE producto = 'cv-medida' AND interno = 0 AND livemode = 1 AND COALESCE(monto, 0) > 0 AND creado >= ?1 AND creado < ?2`,
      )
      .bind(desde, hasta),
    db
      .prepare(`SELECT json_extract(extra, '$.ref') AS ref, COUNT(*) AS n FROM eventos WHERE evento = 'cvm_cotejo_visto' AND interno = 0 AND ts >= ?1 AND ts < ?2 GROUP BY 1`)
      .bind(desde, hasta),
  ]);
  const aMapa = (rows: unknown[] | undefined) => {
    const out: Record<string, number> = Object.fromEntries(CVM_EVENTOS.map((e) => [e, 0]));
    for (const r of (rows ?? []) as Array<{ evento: string; n: number }>) out[r.evento] = r.n;
    return out;
  };
  const sumar = (m: Record<string, number>, k: unknown, n: number) => {
    const key = typeof k === 'string' && k ? k : 'sin_dato';
    m[key] = (m[key] ?? 0) + n;
  };
  const por_idioma_7d: Record<string, number> = {};
  const por_rol_7d: Record<string, number> = {};
  const modelo_7d: Record<string, number> = {};
  for (const r of (gen.results ?? []) as Array<{ idioma: unknown; rol: unknown; modelo: unknown; n: number }>) {
    sumar(por_idioma_7d, r.idioma, r.n);
    sumar(por_rol_7d, r.rol, r.n);
    sumar(modelo_7d, r.modelo, r.n);
  }
  const cotejo_por_ref_7d: Record<string, number> = {};
  for (const r of (refs.results ?? []) as Array<{ ref: unknown; n: number }>) sumar(cotejo_por_ref_7d, r.ref, r.n);
  const fallas_por_motivo_7d: Record<string, number> = {};
  for (const r of (fallas.results ?? []) as Array<{ motivo: unknown; n: number }>) sumar(fallas_por_motivo_7d, r.motivo, r.n);
  const v = ((ventas.results ?? [])[0] ?? {}) as { n?: number; bruto?: number; neto?: number | null; reemb?: number };
  return {
    embudo_7d: aMapa(cur.results),
    embudo_semana_anterior: aMapa(prev.results),
    ventas_7d: v.n ?? 0,
    ingreso_bruto_7d: +(v.bruto ?? 0).toFixed(2),
    ingreso_neto_7d: typeof v.neto === 'number' ? +v.neto.toFixed(2) : null,
    reembolsos_7d: v.reemb ?? 0,
    cotejo_por_ref_7d,
    por_idioma_7d,
    por_rol_7d,
    fallas_por_motivo_7d,
    modelo_7d,
  };
}

interface HotmartStats {
  datos_desde: string | null;                 // primer evento recibido por el webhook
  // Ventas aprobadas en la ventana con su estado de hoy: una venta reembolsada después deja de contar,
  // incluso en la semana anterior (la cifra de esa semana puede bajar de un reporte a otro).
  ventas_7d: number;
  ventas_semana_anterior: number;
  reembolsos_7d: number;                      // reembolsos y contracargos registrados en la semana
  otros_estados_7d: Record<string, number>;   // ventas aprobadas que en la semana pasaron a otro estado (cancelada, disputa...)
  ingreso_productor_7d: Record<string, number>; // comisión del productor por moneda
  por_libro_7d: Record<string, number>;
  por_origen_7d: Record<string, number>;      // sck viejo: antes de "|"; sck nuevo: medium (antes del primer "-")
  por_sck_7d: Record<string, number>;         // 30 oct 2026: sck completo (p. ej. drip-cv-d12, post-qa-embudo)
  por_etiqueta_7d: Record<string, number>;    // 7 dic 2026: origen completo; en la landing del curso usa src (campaña)
  con_afiliado_7d: number;
  sin_afiliado_7d: number;
  por_afiliado_7d: Array<{ afiliado: string; ventas: number; comision: number; moneda: string | null }>;
}

// El estado sale del nombre del evento; purchase.status solo como respaldo (Hotmart documenta COMPLETE y CANCELLED).
function claseHotmart(evento: string, estado: string | null): 'venta' | 'devuelta' | string {
  if (evento === 'PURCHASE_APPROVED' || evento === 'PURCHASE_COMPLETE') return 'venta';
  if (evento === 'PURCHASE_REFUNDED' || evento === 'PURCHASE_CHARGEBACK') return 'devuelta';
  const st = (estado ?? '').toUpperCase();
  if (st === 'APPROVED' || st === 'COMPLETE' || st === 'COMPLETED') return 'venta';
  if (st === 'REFUNDED' || st === 'PARTIALLY_REFUNDED' || st === 'CHARGEBACK') return 'devuelta';
  return st || evento;
}

async function buildHotmart(db: D1Database, weekAgo: number, twoWeeksAgo: number): Promise<HotmartStats> {
  const [desde, filas] = await db.batch([
    db.prepare('SELECT MIN(recibido) AS d FROM hotmart_eventos'),
    db
      .prepare(
        `SELECT transaccion, evento, estado, creado_ms, aprobado_ms, producto, moneda, sck, src, afiliado,
                comision_afiliado, moneda_comision_afiliado AS moneda_c_afiliado, comision_productor, moneda_comision AS moneda_c
         FROM hotmart_eventos
         WHERE transaccion IN (SELECT transaccion FROM hotmart_eventos WHERE creado_ms >= ?1 OR aprobado_ms >= ?1)
         ORDER BY creado_ms, recibido, id`,
      )
      .bind(twoWeeksAgo),
  ]);
  // Clase vigente = la del evento más reciente; los datos de la venta salen del primer evento que los traiga.
  // Si ningún evento trae approved_date, se usa la fecha del primer evento de venta.
  type Tx = HotmartFila & { clase: string; ultimo_ms: number; devuelta_ms: number | null };
  const tx = new Map<string, Tx>();
  for (const f of (filas.results ?? []) as HotmartFila[]) {
    const clase = claseHotmart(f.evento, f.estado);
    let t = tx.get(f.transaccion);
    if (!t) {
      t = { ...f, clase, ultimo_ms: f.creado_ms, devuelta_ms: null };
      tx.set(f.transaccion, t);
    } else {
      t.clase = clase;
      t.ultimo_ms = f.creado_ms;
      for (const k of ['aprobado_ms', 'producto', 'moneda', 'sck', 'src', 'afiliado', 'comision_afiliado', 'moneda_c_afiliado', 'comision_productor', 'moneda_c'] as const) {
        if (t[k] === null && f[k] !== null) (t as unknown as Record<string, unknown>)[k] = f[k];
      }
    }
    if (clase === 'venta' && t.aprobado_ms === null) t.aprobado_ms = f.aprobado_ms ?? f.creado_ms;
    if (clase === 'devuelta' && t.devuelta_ms === null) t.devuelta_ms = f.creado_ms;
  }
  const out: HotmartStats = {
    datos_desde: (desde.results?.[0] as { d: string | null } | undefined)?.d ?? null,
    ventas_7d: 0,
    ventas_semana_anterior: 0,
    reembolsos_7d: 0,
    otros_estados_7d: {},
    ingreso_productor_7d: {},
    por_libro_7d: {},
    por_origen_7d: {},
    por_sck_7d: {},
    por_etiqueta_7d: {},
    con_afiliado_7d: 0,
    sin_afiliado_7d: 0,
    por_afiliado_7d: [],
  };
  const afiliados = new Map<string, { afiliado: string; ventas: number; comision: number; moneda: string | null }>();
  for (const t of tx.values()) {
    if (t.devuelta_ms !== null && t.devuelta_ms >= weekAgo) out.reembolsos_7d++;
    if (t.aprobado_ms === null) continue;
    if (t.clase !== 'venta') {
      if (t.clase !== 'devuelta' && t.ultimo_ms >= weekAgo) out.otros_estados_7d[t.clase] = (out.otros_estados_7d[t.clase] ?? 0) + 1;
      continue;
    }
    if (t.aprobado_ms >= twoWeeksAgo && t.aprobado_ms < weekAgo) out.ventas_semana_anterior++;
    if (t.aprobado_ms < weekAgo) continue;
    out.ventas_7d++;
    const libro = t.producto ?? 'sin_dato';
    out.por_libro_7d[libro] = (out.por_libro_7d[libro] ?? 0) + 1;
    if (t.comision_productor !== null) {
      const m = t.moneda_c ?? t.moneda ?? 'sin_moneda';
      out.ingreso_productor_7d[m] = +((out.ingreso_productor_7d[m] ?? 0) + t.comision_productor).toFixed(2);
    }
    // sck viejo "<fuente>|<campaña>" → fuente; nuevo (30 oct 2026) "<medium>-<campaña>-<content>" → medium.
    // Ventas por la landing del curso: la campaña viene en src (ver origenHotmart); por_sck_7d conserva el botón.
    const etiqueta = origenHotmart(t.sck, t.src);
    const origen = t.afiliado ? 'afiliado' : etiqueta ? medioHotmart(etiqueta) : 'sin_sck';
    const etiquetaCompleta = t.afiliado ? 'afiliado' : etiqueta ?? 'sin_sck';
    out.por_etiqueta_7d[etiquetaCompleta] = (out.por_etiqueta_7d[etiquetaCompleta] ?? 0) + 1;
    out.por_origen_7d[origen] = (out.por_origen_7d[origen] ?? 0) + 1;
    const sckCompleto = t.afiliado ? 'afiliado' : t.sck ?? 'sin_sck';
    out.por_sck_7d[sckCompleto] = (out.por_sck_7d[sckCompleto] ?? 0) + 1;
    if (t.afiliado) {
      out.con_afiliado_7d++;
      const moneda = t.moneda_c_afiliado ?? t.moneda;
      const clave = `${t.afiliado}|${moneda ?? ''}`;
      const a = afiliados.get(clave) ?? { afiliado: t.afiliado, ventas: 0, comision: 0, moneda };
      a.ventas++;
      a.comision = +(a.comision + (t.comision_afiliado ?? 0)).toFixed(2);
      afiliados.set(clave, a);
    } else {
      out.sin_afiliado_7d++;
    }
  }
  out.por_afiliado_7d = [...afiliados.values()].sort((x, y) => y.ventas - x.ventas);
  return out;
}

interface VacantesStats {
  activas: number;
  nuevas_7d: number;
  cerradas_7d: number;
  activas_por_pais: Record<string, number>;
  activas_por_rol: Record<string, number>;
  fuentes_con_problemas_7d: Array<{ fuente: string; errores: number; parciales: number; ultimo_error: string | null }>;
  ultima_corrida: string | null;
  eventos_7d: Record<string, number>;
  personas_unicas_7d: number;
  clics_por_rol_7d: Record<string, number>;
  clics_por_pais_7d: Record<string, number>;
  herramientas_7d: Record<string, number>;
  por_campaign_7d: Array<{ utm_campaign: string; vistas: number; clics: number }>;
  // Fuentes Workday: pausa hasta `desde` y después lectura los lunes (7 dic 2026).
  lectura_semanal: {
    desde: string;
    fuentes: number;
    ultima_corrida_por_estado: Record<string, number>;
    sin_lectura_buena_7d: Array<{ fuente: string; ultima_ok: string | null; ultimo_estado: string | null }>;
  };
  // Fuentes diarias sin lectura buena en más de 2 días (14 dic 2026): una fuente parcial todos los días no cierra nada.
  diarias_sin_lectura_buena_2d: Array<{ fuente: string; ultima_ok: string | null; ultimo_estado: string | null }>;
  // Calidad de datos (auditoría 22 oct 2026). Revisar antes de citar cualquier cifra.
  calidad: Record<string, number>;
}

/**
 * Inicio de la medición del lanzamiento de /vacantes y las landings de libros: jue 29 oct 2026, 00:00 CDMX.
 * Antes de esa fecha casi todo el tráfico fue de pruebas internas (decisión de Oscar, 26 oct 2026).
 */
const MEDICION_LANZAMIENTO_DESDE = '2026-10-29T06:00:00.000Z';

async function buildVacantes(db: D1Database, sinceIso: string): Promise<VacantesStats> {
  // Eventos de uso (vistas, filtros, clics): solo desde el lanzamiento.
  const sinceEventos = sinceIso > MEDICION_LANZAMIENTO_DESDE ? sinceIso : MEDICION_LANZAMIENTO_DESDE;
  const toMap = (rows: Array<{ k: string | null; n: number }> | undefined) =>
    Object.fromEntries((rows ?? []).map((r) => [r.k ?? 'sin_dato', r.n]));
  const [tot, nuevas, cerradas, porPais, porRol, errores, ultima, evs, personas, clRol, clPais, tools, camp] = await db.batch([
    db.prepare('SELECT COUNT(*) AS n FROM vacantes WHERE activa = 1'),
    // Nuevas sin la cohorte inicial (lo que ya estaba publicado en la primera lectura de cada fuente).
    db.prepare('SELECT COUNT(*) AS n FROM vacantes WHERE primera_vez >= ? AND cohorte_inicial = 0').bind(sinceIso),
    // Por fecha de detección: con lectura semanal, fecha_cierre (último día vista) puede caer antes de la ventana.
    db.prepare('SELECT COUNT(*) AS n FROM vacantes WHERE activa = 0 AND cerrada_en >= ?').bind(sinceIso),
    // Por país con todas las ubicaciones (una vacante multi-país cuenta en cada país), igual que el filtro de la página.
    db.prepare(
      `SELECT p.k AS k, COUNT(*) AS n FROM vacantes v
         JOIN (SELECT value AS k FROM json_each('["mx","br","ar","co","cl","pe","es"]')) p
           ON (',' || v.paises || ',') LIKE '%,' || p.k || ',%'
       WHERE v.activa = 1 GROUP BY p.k`,
    ),
    db.prepare('SELECT rol AS k, COUNT(*) AS n FROM vacantes WHERE activa = 1 GROUP BY rol'),
    db.prepare(
      `SELECT fuente,
              SUM(CASE WHEN estado = 'error' THEN 1 ELSE 0 END) AS errores,
              SUM(CASE WHEN estado = 'parcial' THEN 1 ELSE 0 END) AS parciales,
              (SELECT error FROM vacantes_corridas c2 WHERE c2.fuente = c.fuente AND c2.estado = 'error' ORDER BY c2.ts DESC LIMIT 1) AS ultimo_error
       FROM vacantes_corridas c WHERE ts >= ? AND estado != 'ok' GROUP BY fuente`,
    ).bind(sinceIso),
    db.prepare('SELECT MAX(ts) AS ts FROM vacantes_corridas'),
    db.prepare('SELECT evento AS k, COUNT(*) AS n FROM vacantes_eventos WHERE ts >= ? GROUP BY evento').bind(sinceEventos),
    db.prepare('SELECT COUNT(DISTINCT aid) AS n FROM vacantes_eventos WHERE ts >= ? AND aid IS NOT NULL').bind(sinceEventos),
    db.prepare("SELECT rol AS k, COUNT(*) AS n FROM vacantes_eventos WHERE ts >= ? AND evento = 'vacancy_clicked' GROUP BY rol").bind(sinceEventos),
    db.prepare("SELECT pais AS k, COUNT(*) AS n FROM vacantes_eventos WHERE ts >= ? AND evento = 'vacancy_clicked' GROUP BY pais").bind(sinceEventos),
    db.prepare("SELECT herramienta AS k, COUNT(*) AS n FROM vacantes_eventos WHERE ts >= ? AND evento = 'tool_clicked' GROUP BY herramienta").bind(sinceEventos),
    db.prepare(
      `SELECT COALESCE(utm_campaign, '(sin utm)') AS utm_campaign,
              SUM(CASE WHEN evento IN ('vacantes_viewed', 'vacantes_filtered') THEN 1 ELSE 0 END) AS vistas,
              SUM(CASE WHEN evento = 'vacancy_clicked' THEN 1 ELSE 0 END) AS clics
       FROM vacantes_eventos WHERE ts >= ? GROUP BY 1 ORDER BY vistas DESC LIMIT 10`,
    ).bind(sinceEventos),
  ]);
  const n = (r: D1Result) => ((r.results?.[0] as { n?: number })?.n) ?? 0;
  const hace365 = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const cal = await db
    .prepare(
      `SELECT
         SUM(rol = 'otro') AS rol_otro,
         SUM(nivel = 'no_especificado') AS nivel_no_especificado,
         SUM(modalidad IS NULL) AS modalidad_sin_dato,
         SUM(es_principal = 0) AS ubicacion_principal_fuera,
         SUM(fecha_publicacion < ?) AS perpetuas_mas_365_dias,
         SUM(tipo_publicacion = 'banco_talento') AS bancos_talento,
         SUM(id_llave = 'ruta') AS ids_por_ruta,
         -- Pendientes de reprocesar con las reglas vigentes (también las de versión anterior, no solo las vacías).
         SUM(${SQL_REGLAS_PENDIENTES}) AS reglas_pendientes,
         COUNT(*) - COUNT(DISTINCT grupo_dup) AS plazas_repetidas,
         COUNT(*) AS activas
       FROM vacantes WHERE activa = 1`,
    )
    .bind(hace365, CLASIFICACION_VERSION, DESCRIPTORES_VERSION)
    .first<Record<string, number>>();
  const sosp = await db
    .prepare("SELECT COUNT(*) AS n FROM vacantes_corridas WHERE ts >= ? AND estado = 'sospechosa'")
    .bind(sinceIso)
    .first<{ n: number }>();
  // Estado de la última corrida de cada fuente semanal y cuáles llevan más de una semana sin lectura buena.
  const corridas = await db
    .prepare(
      `SELECT c.fuente, c.estado, (SELECT MAX(ts) FROM vacantes_corridas o WHERE o.fuente = c.fuente AND o.estado = 'ok') AS ultima_ok
       FROM vacantes_corridas c JOIN (SELECT fuente, MAX(ts) AS ts FROM vacantes_corridas GROUP BY fuente) u
         ON u.fuente = c.fuente AND u.ts = c.ts`,
    )
    .all<{ fuente: string; estado: string; ultima_ok: string | null }>();
  const porFuente = new Map(((corridas.results ?? []) as Array<{ fuente: string; estado: string; ultima_ok: string | null }>).map((r) => [r.fuente, r]));
  const lectura = (f: (typeof FUENTES)[number]) => ({
    fuente: f.id,
    ultima_ok: porFuente.get(f.id)?.ultima_ok ?? null,
    ultimo_estado: porFuente.get(f.id)?.estado ?? null,
  });
  const semanales = FUENTES.filter(esSemanal).map(lectura);
  const hace2d = new Date(Date.now() - 2 * 86400000).toISOString();
  const porEstado: Record<string, number> = {};
  for (const s of semanales) porEstado[s.ultimo_estado ?? 'sin_corrida'] = (porEstado[s.ultimo_estado ?? 'sin_corrida'] ?? 0) + 1;
  type KN = Array<{ k: string | null; n: number }>;
  return {
    lectura_semanal: {
      desde: LECTURA_SEMANAL_DESDE,
      fuentes: semanales.length,
      ultima_corrida_por_estado: porEstado,
      sin_lectura_buena_7d: semanales.filter((s) => !s.ultima_ok || s.ultima_ok < sinceIso),
    },
    diarias_sin_lectura_buena_2d: FUENTES.filter((f) => !esSemanal(f)).map(lectura).filter((s) => !s.ultima_ok || s.ultima_ok < hace2d),
    activas: n(tot),
    nuevas_7d: n(nuevas),
    cerradas_7d: n(cerradas),
    activas_por_pais: toMap(porPais.results as KN),
    activas_por_rol: toMap(porRol.results as KN),
    fuentes_con_problemas_7d: (errores.results ?? []) as VacantesStats['fuentes_con_problemas_7d'],
    ultima_corrida: ((ultima.results?.[0] as { ts?: string })?.ts) ?? null,
    eventos_7d: toMap(evs.results as KN),
    personas_unicas_7d: n(personas),
    clics_por_rol_7d: toMap(clRol.results as KN),
    clics_por_pais_7d: toMap(clPais.results as KN),
    herramientas_7d: toMap(tools.results as KN),
    por_campaign_7d: (camp.results ?? []) as VacantesStats['por_campaign_7d'],
    calidad: { ...(cal ?? {}), corridas_sospechosas_7d: sosp?.n ?? 0 },
  };
}

interface MarketSurveyStats {
  nota: string;
  encuestas_por_origen: Array<{ origen: string; total: number; ultimos_7d: number }>;
  usos_con_datos_derivados_por_origen: Array<{ origen: string; total: number; ultimos_7d: number }>;
  personas_unicas: { total: number; ultimos_7d: number };
  por_pregunta: Record<string, { respuestas: number; faltan_para_50: number; distribucion: Record<string, number> }>;
}

/**
 * Resumen de la encuesta de mercado. Cuenta v1 (en vivo) + v1_hist (carga histórica).
 * Una "encuesta" = un envío (mismo aid + ts); un "uso" = un arranque con datos derivados.
 */
async function buildMarketSurvey(db: D1Database, sinceIso: string): Promise<MarketSurveyStats> {
  const porOrigen = async (tipo: 'encuesta' | 'derivado') => {
    const r = await db
      .prepare(
        `SELECT origen, COUNT(*) AS total, SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS ultimos_7d
         FROM (SELECT DISTINCT origen, COALESCE(aid, '-') || '|' || ts AS k, ts
               FROM mercado_respuestas
               WHERE tipo = ? AND catalogo_version IN ('v1', 'v1_hist'))
         GROUP BY origen`,
      )
      .bind(sinceIso, tipo)
      .all<{ origen: string; total: number; ultimos_7d: number }>();
    return (r.results ?? []).map((x: { origen: string; total: number; ultimos_7d: number }) => ({ origen: x.origen, total: x.total, ultimos_7d: x.ultimos_7d ?? 0 }));
  };

  const personas = await db
    .prepare(
      `SELECT COUNT(DISTINCT aid) AS total,
              COUNT(DISTINCT CASE WHEN ts >= ? THEN aid END) AS ultimos_7d
       FROM mercado_respuestas WHERE aid IS NOT NULL`,
    )
    .bind(sinceIso)
    .first<{ total: number; ultimos_7d: number }>();

  const dist = await db
    .prepare(
      `SELECT pregunta, valor, COUNT(*) AS n FROM mercado_respuestas
       WHERE catalogo_version IN ('v1', 'v1_hist') GROUP BY pregunta, valor`,
    )
    .all<{ pregunta: string; valor: string; n: number }>();

  const por_pregunta: MarketSurveyStats['por_pregunta'] = {};
  for (const r of (dist.results ?? []) as Array<{ pregunta: string; valor: string; n: number }>) {
    const q = (por_pregunta[r.pregunta] ??= { respuestas: 0, faltan_para_50: 50, distribucion: {} });
    q.respuestas += r.n;
    q.distribucion[r.valor] = r.n;
  }
  for (const q of Object.values(por_pregunta)) q.faltan_para_50 = Math.max(0, 50 - q.respuestas);

  return {
    nota:
      'Respuestas = filas, no personas: quien usa una herramienta varias veces cuenta varias veces en los datos derivados. ' +
      'Los usos del analizador solo traen dato derivado si la persona eligió país. Tasa de respuesta = encuestas / usos de cada herramienta ' +
      '(cv_review.esta_semana, quiz_match.esta_semana, simulator.esta_semana). No publicar proporciones de preguntas con menos de 50 respuestas.',
    encuestas_por_origen: await porOrigen('encuesta'),
    usos_con_datos_derivados_por_origen: await porOrigen('derivado'),
    personas_unicas: { total: personas?.total ?? 0, ultimos_7d: personas?.ultimos_7d ?? 0 },
    por_pregunta,
  };
}

async function walkKv<T>(kv: KVNamespace, prefix: string, onRec: (r: T, key: string) => void): Promise<void> {
  let cursor: string | undefined;
  do {
    const res = await kv.list({ prefix, cursor, limit: 1000 });
    for (const key of res.keys) {
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try {
        onRec(JSON.parse(raw) as T, key.name);
      } catch (err) {
        console.warn('weekly-report: parse fail', key.name, err);
      }
    }
    cursor = res.list_complete ? undefined : res.cursor;
  } while (cursor);
}

export const GET: APIRoute = async ({ url, locals }) => {
  const runtime = (locals as { runtime?: { env?: Record<string, unknown> } }).runtime;
  const env = runtime?.env ?? {};

  const expectedKey = env.STATS_KEY as string | undefined;
  if (!expectedKey) return jsonResponse({ error: 'stats_disabled' }, 503);
  if (url.searchParams.get('key') !== expectedKey) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  const emailsKv = env.EMAILS as KVNamespace | undefined;
  const quizKv = env.QUIZ_METRICS as KVNamespace | undefined;
  const limitsKv = env.CV_LIMITS as KVNamespace | undefined;
  const surveyKv = env.CV_METRICS as KVNamespace | undefined;
  const simDb = env.SIMULATOR_METRICS_DB as D1Database | undefined;

  const now = Date.now();
  const weekAgo = now - WEEK_MS;
  const twoWeeksAgo = now - 2 * WEEK_MS;

  const nowIso = new Date(now).toISOString();
  const weekAgoIso = new Date(weekAgo).toISOString();
  const twoWeeksAgoIso = new Date(twoWeeksAgo).toISOString();

  try {
    // ── 1. Suscripciones (KV EMAILS) ─────────────────────────────
    // Los records vienen de dos endpoints:
    //   - cv-review.ts        → key `email:{iso}:{email}`
    //   - quiz-subscribe.ts   → key `quiz:{iso}:{email}` (gate + complete)
    // Deduplicamos por email para totales, pero contamos por fuente para deltas.
    const subs = {
      total_acumulado: 0,
      cur: { n: 0, por_fuente: {} as Record<string, number> },
      prev: { n: 0, por_fuente: {} as Record<string, number> },
      paises: new Map<string, number>(),
      seen_emails: new Set<string>(),
      // Métricas específicas del quiz funnel — separadas de CV Review
      quiz_gate_emails_unique: new Set<string>(),   // gates únicos (dedupe por email)
      quiz_gate_records_total: 0,                    // total records `quiz:` en EMAILS (con dupes por reintento)
      cv_review_emails_unique: new Set<string>(),   // suscripciones CV Review únicas
      // UTM attribution (P1 sprint 2026-08-18) — un bucket por utm_campaign.
      utm_buckets: new Map<string, {
        utm_campaign: string;
        utm_source: string | null;
        emails_unicos: Set<string>;
        quiz_gates: number;
        quiz_completes: number;
        cv_reviews: number;
        cur: number;
        prev: number;
      }>(),
      total_records_con_utm: 0,
      total_records: 0,
    };

    // 30 oct 2026: atribución por lead único (incluye sim:) y exclusión de tráfico interno.
    const atrib = new LeadAttribution();
    let leadsInternosRegistros = 0;
    // 2 nov 2026: señales de consentimiento por correo y último reporte de broadcast (sección consentimiento_comercial).
    const consentSignals = new Map<string, ConsentSignal[]>();
    let ultimoBroadcastKey = '';
    let ultimoBroadcast: ConsentimientoComercial['ultimo_broadcast'] = null;
    let ultimoAviso: AvisoEnvio | null = null; // acumulado de todas las corridas
    const campanasCorreo: Record<string, CampanaEnvio> = {}; // 11 dic 2026: por campaña, acumulado de corridas

    if (emailsKv) {
      await walkKv<EmailRec>(emailsKv, '', (rec, key) => {
        if (key.startsWith('campana-report:')) {
          // Correos de campaña: una llave por corrida; se suman por campaña con la misma regla que el aviso.
          const a = rec as unknown as { campaign?: string; started_at?: string; finished_at?: string; eligible?: number; sent?: number; failed?: number; failed_inactive?: number; excluded?: { alumno?: number } };
          const camp = a.campaign ?? key.split(':')[1] ?? 'sin_dato';
          const st = a.started_at ?? key.split(':').slice(2).join(':');
          const prev: CampanaEnvio = campanasCorreo[camp] ?? {
            corridas: 0, started_at: st, finished_at: '', eligible: a.eligible ?? 0, excluded_alumno: a.excluded?.alumno ?? 0,
            sent: 0, failed: 0, failed_inactive: 0,
          };
          const esPrimera = st <= prev.started_at;
          const esUltima = (a.finished_at ?? st) >= prev.finished_at;
          campanasCorreo[camp] = {
            corridas: prev.corridas + 1,
            started_at: esPrimera ? st : prev.started_at,
            finished_at: esUltima ? a.finished_at ?? st : prev.finished_at,
            eligible: esPrimera ? a.eligible ?? 0 : prev.eligible,
            excluded_alumno: esPrimera ? a.excluded?.alumno ?? 0 : prev.excluded_alumno,
            sent: prev.sent + (a.sent ?? 0),
            failed: esUltima ? a.failed ?? 0 : prev.failed,
            failed_inactive: prev.failed_inactive + (a.failed_inactive ?? 0),
          };
          return;
        }
        if (key.startsWith('aviso-report:')) {
          // Correo único aviso-privacidad-2026-11: una llave por corrida (varias si se retomó con ?resume=1). Se suman.
          // `failed` de una corrida puede reintentarse en la siguiente: el total de fallidos es el de la última.
          const a = rec as unknown as Partial<AvisoEnvio> & { finished_at?: string };
          const st = a.started_at ?? key.split(':').slice(2).join(':');
          const prev: AvisoEnvio = ultimoAviso ?? {
            corridas: 0, started_at: st, finished_at: '', eligible: a.eligible ?? 0, eligible_es: a.eligible_es ?? 0,
            sent: 0, sent_es: 0, failed: 0, failed_inactive: 0,
          };
          const esPrimera = st <= prev.started_at;
          const esUltima = (a.finished_at ?? st) >= prev.finished_at;
          ultimoAviso = {
            corridas: prev.corridas + 1,
            started_at: esPrimera ? st : prev.started_at,
            finished_at: esUltima ? a.finished_at ?? st : prev.finished_at,
            eligible: esPrimera ? a.eligible ?? 0 : prev.eligible,
            eligible_es: esPrimera ? a.eligible_es ?? 0 : prev.eligible_es,
            sent: prev.sent + (a.sent ?? 0),
            sent_es: prev.sent_es + (a.sent_es ?? 0),
            failed: esUltima ? a.failed ?? 0 : prev.failed,
            failed_inactive: prev.failed_inactive + (a.failed_inactive ?? 0),
          };
          return;
        }
        if (key.startsWith('broadcast-report:')) {
          if (key > ultimoBroadcastKey) {
            const b = rec as unknown as {
              started_at?: string;
              eligible?: number;
              excluded?: Record<string, number>;
            };
            ultimoBroadcastKey = key;
            ultimoBroadcast = {
              started_at: b.started_at ?? key.slice('broadcast-report:'.length),
              eligible: b.eligible ?? 0,
              no_marketing_optin: b.excluded?.no_marketing_optin ?? 0,
              legacy_es: b.excluded?.legacy_es ?? 0,
              legacy_bloqueado: b.excluded?.legacy_bloqueado ?? 0,
              legacy_unread: b.excluded?.legacy_unread ?? 0,
            };
          }
          return;
        }
        if (key.startsWith('email:') || key.startsWith('quiz:') || key.startsWith('sim:')) {
          atrib.add({ ...rec, key });
          if (rec.interno === true) {
            leadsInternosRegistros++;
            return; // tráfico propio de Oscar: fuera de todas las cuentas de abajo
          }
          const em = (rec.email ?? '').toLowerCase().trim();
          if (em) {
            const arr = consentSignals.get(em) ?? [];
            arr.push({ consent_version: rec.consent_version, marketing_optin: rec.marketing_optin === true, country: rec.country });
            consentSignals.set(em, arr);
          }
        }
        // Filtrar solo registros de suscripción
        const isEmail = key.startsWith('email:');   // CV Review lead
        const isQuiz = key.startsWith('quiz:');     // Quiz gate/complete
        if (!isEmail && !isQuiz) return;

        const email = (rec.email ?? '').toLowerCase().trim();
        const tsMs = rec.ts ? Date.parse(rec.ts) : NaN;
        if (!email || isNaN(tsMs)) return;

        // Trackeo separado para métricas del quiz funnel
        if (isQuiz) {
          subs.quiz_gate_records_total++;
          subs.quiz_gate_emails_unique.add(email);
        } else if (isEmail) {
          subs.cv_review_emails_unique.add(email);
        }

        // Dedup por email (una vez cada uno para totales/países)
        if (!subs.seen_emails.has(email)) {
          subs.seen_emails.add(email);
          subs.total_acumulado++;
          if (rec.country) {
            subs.paises.set(rec.country, (subs.paises.get(rec.country) ?? 0) + 1);
          }
        }

        // UTM attribution: si el record tiene utm_campaign, agrégalo al bucket.
        subs.total_records++;
        if (rec.utm_campaign) {
          subs.total_records_con_utm++;
          const campaign = rec.utm_campaign;
          let bucket = subs.utm_buckets.get(campaign);
          if (!bucket) {
            bucket = {
              utm_campaign: campaign,
              utm_source: rec.utm_source ?? null,
              emails_unicos: new Set<string>(),
              quiz_gates: 0,
              quiz_completes: 0,
              cv_reviews: 0,
              cur: 0,
              prev: 0,
            };
            subs.utm_buckets.set(campaign, bucket);
          }
          bucket.emails_unicos.add(email);
          if (isQuiz && rec.stage === 'gate') bucket.quiz_gates++;
          if (isQuiz && rec.stage === 'complete') bucket.quiz_completes++;
          if (isEmail) bucket.cv_reviews++;
          if (tsMs >= weekAgo && tsMs <= now) bucket.cur++;
          else if (tsMs >= twoWeeksAgo && tsMs < weekAgo) bucket.prev++;
        }

        // Deltas por semana + fuente (cuenta cada registro, no email único)
        const fuente = isEmail ? 'cv_review' : 'quiz';
        if (tsMs >= weekAgo && tsMs <= now) {
          subs.cur.n++;
          subs.cur.por_fuente[fuente] = (subs.cur.por_fuente[fuente] ?? 0) + 1;
        } else if (tsMs >= twoWeeksAgo && tsMs < weekAgo) {
          subs.prev.n++;
          subs.prev.por_fuente[fuente] = (subs.prev.por_fuente[fuente] ?? 0) + 1;
        }
      });
    }

    const topPaises = Array.from(subs.paises.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([pais, n]) => ({ pais, n }));

    // ── 2. Quiz Match (KV QUIZ_METRICS, prefix "m:") ────────────
    const quiz = {
      total: 0,
      cur: 0,
      prev: 0,
      rol: { PM: 0, MSL: 0, CR: 0, FV: 0, Consulting: 0 } as Record<string, number>,
      agree_hits: 0,
      agree_total: 0,
    };

    if (quizKv) {
      await walkKv<QuizRec>(quizKv, 'm:', (rec) => {
        quiz.total++;
        if (rec.role) quiz.rol[rec.role] = (quiz.rol[rec.role] ?? 0) + 1;
        const tsMs = rec.ts ? Date.parse(rec.ts) : NaN;
        if (!isNaN(tsMs)) {
          if (tsMs >= weekAgo && tsMs <= now) quiz.cur++;
          else if (tsMs >= twoWeeksAgo && tsMs < weekAgo) quiz.prev++;
        }
        if (rec.selfMatch && rec.role && rec.selfMatch !== 'NS') {
          quiz.agree_total++;
          if (rec.selfMatch === rec.role) quiz.agree_hits++;
        }
      });
    }

    // Drop-off gate→complete usando definiciones estrictas:
    //   - "empezar" = envió gate (record `quiz:` en EMAILS, deduplicado por email)
    //   - "terminar" = vio resultado (record en QUIZ_METRICS)
    // drop_off_pct = 1 - (completions / gates_únicos)
    //
    // Nota: quiz.total puede exceder gates_únicos si un email completó 2 veces
    // (edge case raro). Se cap a min(1, ratio) para evitar drop_off negativo.
    const gates_unique = subs.quiz_gate_emails_unique.size;
    const drop_off_pct = gates_unique > 0
      ? +((1 - Math.min(1, quiz.total / gates_unique)) * 100).toFixed(1)
      : null;

    // Repeat gates: emails que enviaron gate 2+ veces (intentaron abandonar y regresar)
    const repeat_gates = subs.quiz_gate_records_total - gates_unique;

    // ── 3. CV Review (KV CV_LIMITS, un key por email con contador) ──
    // Estructura real (ver src/lib/rate-limit.ts:87-101):
    //   key: `cv-submit:${sha256(email).slice(0,24)}`
    //   value JSON: { count, firstAt, lastAt }    ← camelCase, no snake_case
    // Bug histórico (fix 3 ago 2026): se leía `last_ts`/`first_ts` (snake) y
    // como no existían esos campos, tsMs era NaN → cv.cur y cv.prev quedaban
    // siempre en 0. Ahora leemos `lastAt`/`firstAt` que sí existen.
    //
    // Limitación conocida: CV_LIMITS tiene TTL de 30 días (rate-limit.ts:7).
    // Records de análisis > 30 días desaparecen. Por eso emails_unicos y
    // total_analisis representan últimos 30 días, no histórico total.
    // Para acumulado histórico real usar KV EMAILS con prefix `email:`.
    const cv = { total_analisis: 0, emails_unicos: 0, cur: 0, prev: 0 };

    if (limitsKv) {
      const list = await limitsKv.list({ limit: 1000 });
      cv.emails_unicos = list.keys.length;
      for (const key of list.keys) {
        try {
          const raw = await limitsKv.get(key.name);
          if (!raw) continue;
          const rec = JSON.parse(raw) as { count?: number; lastAt?: string; firstAt?: string };
          cv.total_analisis += rec.count ?? 1;
          // Para deltas, usar lastAt como proxy del análisis más reciente del email
          const tsMs = rec.lastAt ? Date.parse(rec.lastAt) : NaN;
          if (!isNaN(tsMs)) {
            if (tsMs >= weekAgo && tsMs <= now) cv.cur++;
            else if (tsMs >= twoWeeksAgo && tsMs < weekAgo) cv.prev++;
          }
        } catch (err) {
          // record corrupto
        }
      }
    }

    // ── 4b. CV Survey (KV CV_METRICS, prefix "s:") ──────────────
    // Formulario en /revisar-cv envía { exposed, answers } donde `exposed` es
    // la lista de qids mostrados al usuario (SURVEY_CORE `stage` + 2 al azar
    // del pool de 9) y `answers` es lo que respondió (posiblemente vacío para
    // preguntas que expuso pero skipped).
    //
    // Reportamos por pregunta: cuántas veces se expuso y de esas cuántas
    // recibieron respuesta. Las proporciones útiles se calculan sobre
    // `exposiciones`, no sobre `submissions_totales`. Con pool aleatorio de 2
    // sobre 9, cada pregunta del pool aparece en ~22% de submissions;
    // interpretar por encima de esa base sesga.
    //
    // Multi-select (ver MULTI_SELECT en cv-survey.ts): las opciones marcadas
    // se cuentan por separado. Sum de counts en `respuestas` puede exceder
    // `respondidas`; interpretar como "de X que respondieron, Y marcaron esta opción".
    const surveyStats = {
      submissions: 0,
      cur: 0,
      prev: 0,
      porPregunta: new Map<string, QuestionStats>(),
    };

    if (surveyKv) {
      await walkKv<SurveyRec>(surveyKv, 's:', (rec) => {
        surveyStats.submissions++;
        const tsMs = rec.ts ? Date.parse(rec.ts) : NaN;
        if (!isNaN(tsMs)) {
          if (tsMs >= weekAgo && tsMs <= now) surveyStats.cur++;
          else if (tsMs >= twoWeeksAgo && tsMs < weekAgo) surveyStats.prev++;
        }

        const exposed = Array.isArray(rec.exposed) ? rec.exposed : [];
        const answers = rec.answers && typeof rec.answers === 'object' ? rec.answers : {};

        for (const qid of exposed) {
          if (typeof qid !== 'string') continue;
          let bucket = surveyStats.porPregunta.get(qid);
          if (!bucket) {
            bucket = { exposiciones: 0, respondidas: 0, respuestas: {} };
            surveyStats.porPregunta.set(qid, bucket);
          }
          bucket.exposiciones++;

          const ans = answers[qid];
          if (ans === undefined || ans === null) continue;

          if (Array.isArray(ans)) {
            // Multi-select · una respuesta pero múltiples valores
            if (ans.length === 0) continue;
            bucket.respondidas++;
            for (const v of ans) {
              if (typeof v !== 'string') continue;
              bucket.respuestas[v] = (bucket.respuestas[v] ?? 0) + 1;
            }
          } else if (typeof ans === 'string' && ans.length > 0) {
            bucket.respondidas++;
            bucket.respuestas[ans] = (bucket.respuestas[ans] ?? 0) + 1;
          }
        }
      });
    }

    const cv_survey: CvSurveyStats = {
      submissions_totales: surveyStats.submissions,
      esta_semana: surveyStats.cur,
      semana_anterior: surveyStats.prev,
      por_pregunta: Object.fromEntries(surveyStats.porPregunta),
      nota: !surveyKv
        ? 'CV_METRICS binding no disponible en env.'
        : surveyStats.submissions < 50
          ? `Muestra pequeña (n=${surveyStats.submissions}). Interpretar proporciones por pregunta solo cuando exposiciones >= 20.`
          : undefined,
    };

    // ── 4c. Simulator funnel events (KV SIMULATOR_METRICS, prefix `evt:`)
    // Added 2026-09-28. Fuente client-side vía /api/simulator-events.
    // Records tienen TTL 90 días; contamos solo los de la ventana actual (7 días).
    const funnel = {
      disponible: false,
      paywall_viewed: 0,
      code_submitted: 0,
      checkout_started: 0,
      checkout_abandoned: 0,
      freemium_cta_clicked: 0,
      freemium_signup: 0,
      by_source: new Map<string, { paywall_viewed: number; actions: number }>(),
      by_campaign: new Map<string, {
        utm_campaign: string;
        utm_source: string | null;
        utm_medium: string | null;
        paywall_viewed: number;
        freemium_cta_clicked: number;
        freemium_signup: number;
        code_or_checkout: number;
        quiz_viewed: number;
        cv_viewed: number;
        blog_viewed: number;
        book_clicked: number;
        ultimo_evento: string;
      }>(),
      book_clicks_7d: {} as Record<string, number>,
      outbound_clicks_7d: {} as Record<string, number>,
      next_step_clicks_7d: {} as Record<string, number>,
      blog: new Map<string, { vistas: number; clics: number; por_enlace: Record<string, number> }>(),
      cv_steps_7d: {} as Record<string, number>,
      share_clicks_7d: {} as Record<string, number>,
      oferta_reporte_7d: { vistas: 0, clics: 0 },
      page_views_7d: { 'quiz-rol': 0, 'revisar-cv': 0, blog: 0, vacantes: 0, libro: 0, 'encuesta-curso': 0, 'comparar-cv': 0, 'cv-a-la-medida': 0, portada: 0, con_utm: 0 },
      portada_uso_7d: {} as Record<string, number>,
      pieza_uso_7d: {} as Record<string, number>,
      eventos_internos_7d: 0,
      eventos_bot_7d: 0,
    };
    const campaignWindowStart = now - 30 * 24 * 60 * 60 * 1000;
    const articuloBlog = (path: string | undefined) => {
      const slug = /^\/blog\/([^/]+)\/?$/.exec(path ?? '')?.[1];
      if (!slug) return null;
      const b = funnel.blog.get(slug) ?? { vistas: 0, clics: 0, por_enlace: {} };
      funnel.blog.set(slug, b);
      return b;
    };

    const simMetricsKv = env.SIMULATOR_METRICS as KVNamespace | undefined;
    if (simMetricsKv) {
      try {
        await walkKv<{
          event: string;
          ts?: string;
          utm_source?: string;
          utm_medium?: string;
          utm_campaign?: string;
          plan?: string;
          page?: 'quiz-rol' | 'revisar-cv' | 'blog' | 'vacantes' | 'libro' | 'encuesta-curso' | 'comparar-cv' | 'cv-a-la-medida';
          product?: string;
          tag?: string;
          path?: string;
          interno?: boolean;
        }>(simMetricsKv, 'evt:', (rec) => {
          const tsMs = rec.ts ? Date.parse(rec.ts) : NaN;
          if (isNaN(tsMs) || tsMs > now) return;
          // 30 oct 2026 (P6): eventos de navegadores marcados con ?interno=1 no cuentan.
          if (rec.interno === true) {
            if (tsMs >= weekAgo) funnel.eventos_internos_7d++;
            return;
          }
          // Vacantes y landings de libros: antes del lanzamiento el tráfico fue de pruebas internas.
          const esLanzamiento = (rec.event === 'page_viewed' && (rec.page === 'vacantes' || rec.page === 'libro'))
            || (rec.event === 'book_clicked' && /^\/(libros|vacantes)\b/.test(rec.path ?? ''));
          if (esLanzamiento && tsMs < Date.parse(MEDICION_LANZAMIENTO_DESDE)) return;

          // Desglose por campaña: ventana de 30 días, independiente de la semanal.
          if (rec.utm_campaign && tsMs >= campaignWindowStart && rec.event !== 'cv_step' && rec.event !== 'share_clicked' && rec.event !== 'offer_viewed' && rec.event !== 'portada_uso' && rec.event !== 'pieza_uso') {
            const c = funnel.by_campaign.get(rec.utm_campaign) ?? {
              utm_campaign: rec.utm_campaign,
              utm_source: rec.utm_source ?? null,
              utm_medium: rec.utm_medium ?? null,
              paywall_viewed: 0,
              freemium_cta_clicked: 0,
              freemium_signup: 0,
              code_or_checkout: 0,
              quiz_viewed: 0,
              cv_viewed: 0,
              blog_viewed: 0,
              book_clicked: 0,
              ultimo_evento: rec.ts!,
            };
            if (rec.event === 'paywall_viewed') c.paywall_viewed++;
            else if (rec.event === 'plan_cta_clicked' && rec.plan === 'gratis') c.freemium_cta_clicked++;
            else if (rec.event === 'freemium_signup') c.freemium_signup++;
            else if (rec.event === 'code_submitted' || rec.event === 'checkout_started') c.code_or_checkout++;
            else if (rec.event === 'page_viewed') {
              if (rec.page === 'quiz-rol') c.quiz_viewed++;
              else if (rec.page === 'revisar-cv') c.cv_viewed++;
              else if (rec.page === 'blog') c.blog_viewed++;
            } else if (rec.event === 'book_clicked') c.book_clicked++;
            if (rec.ts! > c.ultimo_evento) c.ultimo_evento = rec.ts!;
            funnel.by_campaign.set(rec.utm_campaign, c);
          }

          if (tsMs < weekAgo) return;

          // Visitas a Quiz / CV / blog: van aparte, no al funnel del simulador.
          if (rec.event === 'page_viewed') {
            if (rec.page && rec.page in funnel.page_views_7d) funnel.page_views_7d[rec.page]++;
            if (rec.utm_campaign) funnel.page_views_7d.con_utm++;
            if (rec.page === 'blog') {
              const b = articuloBlog(rec.path);
              if (b) b.vistas++;
            }
            return;
          }
          if (rec.event === 'book_clicked') {
            const prod = rec.product ?? 'desconocido';
            funnel.book_clicks_7d[prod] = (funnel.book_clicks_7d[prod] ?? 0) + 1;
            if (rec.tag === 'sim-reporte-pagina') funnel.oferta_reporte_7d.clics++;
            return;
          }
          // 30 oct 2026 (EMB-4): clics al siguiente paso gratuito (cv-simulador, quiz-simulador).
          if (rec.event === 'next_step_clicked') {
            const paso = rec.product ?? 'desconocido';
            funnel.next_step_clicks_7d[paso] = (funnel.next_step_clicks_7d[paso] ?? 0) + 1;
            if (paso.startsWith('blog-')) {
              const b = articuloBlog(rec.path);
              if (b) {
                b.clics++;
                b.por_enlace[paso.slice(5)] = (b.por_enlace[paso.slice(5)] ?? 0) + 1;
              }
            }
            return;
          }
          // 30 oct 2026: clics a LinkedIn o YouTube, por destino (host + ruta).
          if (rec.event === 'outbound_clicked') {
            const dest = rec.product ?? 'desconocido';
            funnel.outbound_clicks_7d[dest] = (funnel.outbound_clicks_7d[dest] ?? 0) + 1;
            return;
          }
          // 6 nov 2026: pasos del revisor de CV (pdf_ok, pdf_fail, result_viewed, report_downloaded, share:<red>).
          if (rec.event === 'cv_step') {
            const paso = rec.product ?? 'desconocido';
            funnel.cv_steps_7d[paso] = (funnel.cv_steps_7d[paso] ?? 0) + 1;
            return;
          }
          // 6 nov 2026: compartir herramienta (quiz-rol, simulador-entrevistas, vacantes, revisar-cv) por red.
          // Aparte, como cv_step: no entra al embudo del simulador ni al desglose por campaña.
          if (rec.event === 'share_clicked') {
            const k = rec.product ?? 'desconocido';
            funnel.share_clicks_7d[k] = (funnel.share_clicks_7d[k] ?? 0) + 1;
            return;
          }
          if (rec.event === 'offer_viewed') {
            funnel.oferta_reporte_7d.vistas++;
            return;
          }
          // 9 dic 2026: uso de la portada. Aparte, como cv_step: no entra al embudo del simulador ni al desglose por campaña.
          if (rec.event === 'portada_uso') {
            const k = rec.product ?? 'desconocido';
            funnel.portada_uso_7d[k] = (funnel.portada_uso_7d[k] ?? 0) + 1;
            return;
          }
          // 10 dic 2026: uso de las piezas de las páginas de herramientas (pieza_uso), por product. Igual que portada_uso.
          if (rec.event === 'pieza_uso') {
            const k = rec.product ?? 'desconocido';
            funnel.pieza_uso_7d[k] = (funnel.pieza_uso_7d[k] ?? 0) + 1;
            return;
          }
          funnel.disponible = true;
          if (rec.event === 'paywall_viewed') funnel.paywall_viewed++;
          else if (rec.event === 'code_submitted') funnel.code_submitted++;
          else if (rec.event === 'checkout_started') funnel.checkout_started++;
          else if (rec.event === 'checkout_abandoned') funnel.checkout_abandoned++;
          else if (rec.event === 'plan_cta_clicked' && rec.plan === 'gratis') funnel.freemium_cta_clicked++;
          else if (rec.event === 'freemium_signup') funnel.freemium_signup++;

          const src = rec.utm_source ?? 'sin_utm';
          const bucket = funnel.by_source.get(src) ?? { paywall_viewed: 0, actions: 0 };
          if (rec.event === 'paywall_viewed') bucket.paywall_viewed++;
          if (rec.event === 'code_submitted' || rec.event === 'checkout_started') {
            bucket.actions++;
          }
          funnel.by_source.set(src, bucket);
        });
      } catch (err) {
        console.warn('weekly-report: funnel walk failed', err);
      }
      // 30 oct 2026 (P6): eventos de bots rechazados, contador diario evt-bot:AAAA-MM-DD.
      for (let d = 0; d < 7; d++) {
        const dia = new Date(now - d * 86_400_000).toISOString().slice(0, 10);
        try {
          funnel.eventos_bot_7d += parseInt((await simMetricsKv.get(`evt-bot:${dia}`)) ?? '0', 10) || 0;
        } catch {
          /* best-effort */
        }
      }
    }

    // ── 4. Simulator (D1) ─────────────────────────────────────────
    const sim = {
      total: 0,
      cur: 0,
      completadas: 0,
      completitud_pct: 0,
      duracion_promedio_min: null as number | null,
      feedback_total: 0,
      feedback_util: 0,
      avg_realismo: null as number | null,
      avg_utilidad: null as number | null,
      avg_facilidad: null as number | null,
      prueba_excluidas: null as WeeklyReport['simulator']['sesiones_prueba_excluidas'],
    };

    if (simDb) {
      // 2 nov 2026: solo sesiones reales. Tolerante a la migración 0012 sin aplicar.
      const fSim = await filtroSesionesReales(simDb);
      const [pruebaTot, pruebaSem] = await Promise.all([
        contarSesionesPrueba(simDb, fSim),
        contarSesionesPrueba(simDb, fSim, weekAgo),
      ]);
      if (pruebaTot) {
        sim.prueba_excluidas = {
          acumuladas: pruebaTot.total,
          esta_semana: pruebaSem?.total ?? 0,
          confirmadas: pruebaTot.confirmadas,
          dudosas: pruebaTot.dudosas,
        };
      }

      const totalsRow = await simDb
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END) AS completadas,
                  AVG(sesion_duracion_total_seg) AS dur_avg,
                  SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS cur_week
           FROM sessions
           WHERE ${fSim.sesiones}`,
        )
        .bind(weekAgo)
        .first<{
          total: number;
          completadas: number;
          dur_avg: number | null;
          cur_week: number;
        }>();

      sim.total = totalsRow?.total ?? 0;
      sim.completadas = totalsRow?.completadas ?? 0;
      sim.completitud_pct = sim.total > 0 ? +((sim.completadas / sim.total) * 100).toFixed(1) : 0;
      sim.duracion_promedio_min = totalsRow?.dur_avg ? +(totalsRow.dur_avg / 60).toFixed(1) : null;
      sim.cur = totalsRow?.cur_week ?? 0;

      const fbRow = await simDb
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN (sorpresa IS NOT NULL AND length(trim(sorpresa)) > 6)
                             OR (mejora IS NOT NULL AND length(trim(mejora)) > 6)
                        THEN 1 ELSE 0 END) AS util,
                  AVG(realismo) AS r,
                  AVG(utilidad) AS u,
                  AVG(facilidad) AS f
           FROM beta_feedback
           WHERE ${fSim.ligadas}`,
        )
        .first<{ total: number; util: number; r: number | null; u: number | null; f: number | null }>();

      sim.feedback_total = fbRow?.total ?? 0;
      sim.feedback_util = fbRow?.util ?? 0;
      sim.avg_realismo = fbRow?.r ? +fbRow.r.toFixed(2) : null;
      sim.avg_utilidad = fbRow?.u ? +fbRow.u.toFixed(2) : null;
      sim.avg_facilidad = fbRow?.f ? +fbRow.f.toFixed(2) : null;
    }

    // ── 4b. Encuesta de mercado unificada (catálogo v1) ───────────
    const market_survey = simDb ? await buildMarketSurvey(simDb, new Date(weekAgo).toISOString()).catch((err) => {
      console.error('market_survey failed', err);
      return null;
    }) : null;

    // ── 4c. Buscador de vacantes ─────────────────────────────────
    const vacantes = simDb ? await buildVacantes(simDb, new Date(weekAgo).toISOString()).catch((err) => {
      console.error('vacantes stats failed', err);
      return null;
    }) : null;

    // ── 4d. Ventas de Hotmart (webhook) ──────────────────────────
    const hotmart = simDb ? await buildHotmart(simDb, weekAgo, twoWeeksAgo).catch((err) => {
      console.error('hotmart stats failed', err);
      return null;
    }) : null;

    // ── 4d-bis. CV a la medida (6 nov 2026) ──────────────────────
    const cv_medida = simDb ? await buildCvMedida(simDb, weekAgoIso, nowIso, twoWeeksAgoIso).catch((err) => {
      console.error('cv_medida stats failed', err);
      return null;
    }) : null;

    // ── 4e. Atribución de leads y ventas (30 oct 2026) ───────────
    const atribucion = await atrib.build(simDb, now).catch((err) => {
      console.error('atribucion failed', err);
      return null;
    });

    // ── 4f. Consentimiento comercial (2 nov 2026) ────────────────
    const consentimiento_comercial = await buildConsentimiento(
      simDb, weekAgoIso, twoWeeksAgoIso, nowIso, consentSignals, legacyPolicy(env), ultimoBroadcast, ultimoAviso,
    ).catch((err) => {
      console.error('consentimiento_comercial failed', err);
      return null;
    });

    // ── 5. Email health (Postmark Analytics API) ─────────────────
    // Consulta por tag los últimos 30 días. Data útil solo si Open+Link
    // tracking están ON en Server Settings (activados 30 jul 2026).
    const postmarkToken = env.POSTMARK_SERVER_TOKEN as string | undefined;
    const email_health = {
      ventana_dias: 30,
      por_tag: {} as Record<string, EmailTagStats>,
      disponible: !!postmarkToken,
      nota: undefined as string | undefined,
    };

    if (postmarkToken) {
      // 13 oct 2026: + correos del simulador, secuencia drip (drip-<track>-d<step>)
      // y el reenvío único blog-resend-clickers (endpoint borrado el 2 nov 2026; el tag queda solo como
      // histórico y deja de salir cuando no hay envíos en la ventana). Tags sin envíos en la ventana no salen.
      // 2 nov 2026: + aviso-privacidad-2026-11 (correo único) y el reporte del simulador con y sin oferta.
      const tags = [
        'welcome-cv',
        'welcome-quiz',
        'blog-broadcast',
        'blog-resend-clickers',
        'welcome-simulator-code',
        'simulator-purchase',
        'simulator-post-package',
        'simulator-report-ready-cta-a',
        'simulator-report-ready-cta-b',
        'simulator-report-ready-cta-c',
        'simulator-report-ready-sin-oferta',
        'aviso-privacidad-2026-11',
        // 11 dic 2026: correos de campaña (tag = id de la campaña, src/lib/campanas-correo.ts).
        ...CAMPANAS_IDS,
        ...(['cv', 'quiz'] as const).flatMap((track) =>
          DRIP_STEPS.map((step) => `drip-${track}-d${step}`),
        ),
      ];
      const results = await Promise.all(
        tags.map((t) => fetchPostmarkStats(postmarkToken, t, 30)),
      );
      tags.forEach((t, i) => {
        if (results[i]) {
          email_health.por_tag[t] = results[i]!;
        }
      });
      // Nota: si todos los open_rate_pct son 0 o null, es señal de que
      // tracking aún no acumuló data (< 24h desde activación o cero envíos post-activación).
      const totalOpens = Object.values(email_health.por_tag).reduce(
        (acc, s) => acc + (s.opens_unique ?? 0),
        0,
      );
      if (totalOpens === 0) {
        email_health.nota =
          'Open/Link tracking activados 30 jul 2026; los envíos previos no tienen data. Espera ~2 semanas para métricas confiables.';
      }
    } else {
      email_health.nota = 'POSTMARK_SERVER_TOKEN no configurado en env; email_health no disponible.';
    }

    // ── 6. Cloudflare Web Analytics (RUM · solo humanos) ─────────
    const cfToken = env.CLOUDFLARE_ANALYTICS_TOKEN as string | undefined;
    const accountTag = env.CLOUDFLARE_ACCOUNT_TAG as string | undefined;
    const siteTag = env.SOLCACIENCIA_RUM_SITE_TAG as string | undefined;
    const traffic = {
      disponible: false,
      ventana_dias: 7,
      page_views_esta_semana: 0,
      page_views_semana_anterior: 0,
      unique_visitors_esta_semana: 0,
      unique_visitors_semana_anterior: 0,
      top_paginas: [] as Array<{ path: string; views: number }>,
      top_referrers: [] as Array<{ referrer: string; views: number }>,
      top_paises: [] as Array<{ pais: string; views: number }>,
      nota: undefined as string | undefined,
      desde_asistentes_ia: null as (AiReferralStats & { nota?: string }) | null,
    };

    if (cfToken && accountTag && siteTag) {
      const cf = await fetchCloudflareTraffic(cfToken, accountTag, siteTag);
      if ('error' in cf) {
        traffic.nota = cf.error;
      } else {
        traffic.disponible = true;
        traffic.page_views_esta_semana = cf.pv_current;
        traffic.page_views_semana_anterior = cf.pv_previous;
        traffic.unique_visitors_esta_semana = cf.uv_current;
        traffic.unique_visitors_semana_anterior = cf.uv_previous;
        traffic.top_paginas = cf.top_pages;
        traffic.top_referrers = cf.top_referrers;
        traffic.top_paises = cf.top_countries;
      }
      const ia = await fetchAiReferrals(cfToken, accountTag, siteTag);
      traffic.desde_asistentes_ia = 'error' in ia
        ? { visitas_esta_semana: 0, visitas_semana_anterior: 0, por_asistente: [], por_pagina: [], nota: ia.error }
        : ia;
    } else {
      traffic.nota = !cfToken
        ? 'Falta CLOUDFLARE_ANALYTICS_TOKEN.'
        : !accountTag
          ? 'Falta CLOUDFLARE_ACCOUNT_TAG.'
          : 'Falta SOLCACIENCIA_RUM_SITE_TAG.';
    }

    // ── 7. Google Search Console (Search Analytics API) ──────────
    // GSC publica con ~3 días de lag: ventana actual = 7 días terminando
    // hace 3. Comparamos contra los 7 días previos a esa ventana.
    const gscEmail = env.GSC_CLIENT_EMAIL as string | undefined;
    const gscPrivateKey = env.GSC_PRIVATE_KEY as string | undefined;
    const gscSiteUrl = (env.GSC_SITE_URL as string | undefined) ?? 'sc-domain:solcaciencia.com';

    const fmtDay = (t: number) => new Date(t).toISOString().slice(0, 10);
    const DAY_MS = 24 * 60 * 60 * 1000;
    const gscEnd = now - 3 * DAY_MS;
    const gscStart = gscEnd - 6 * DAY_MS;
    const gscPrevEnd = gscStart - 1 * DAY_MS;
    const gscPrevStart = gscPrevEnd - 6 * DAY_MS;

    const gsc: WeeklyReport['gsc'] = {
      disponible: false,
      ventana: { start: fmtDay(gscStart), end: fmtDay(gscEnd) },
      ventana_anterior: { start: fmtDay(gscPrevStart), end: fmtDay(gscPrevEnd) },
      totales: gscTotalsFromRow(undefined),
      totales_anterior: gscTotalsFromRow(undefined),
      top_queries: [],
      top_paginas: [],
      nota: undefined,
    };

    if (gscEmail && gscPrivateKey) {
      try {
        const gToken = await getGoogleAccessToken(gscEmail, gscPrivateKey);
        const cur = { startDate: fmtDay(gscStart), endDate: fmtDay(gscEnd) };
        const prev = { startDate: fmtDay(gscPrevStart), endDate: fmtDay(gscPrevEnd) };
        const [totCur, totPrev, queries, pages] = await Promise.all([
          gscQuery(gToken, gscSiteUrl, { ...cur }),
          gscQuery(gToken, gscSiteUrl, { ...prev }),
          gscQuery(gToken, gscSiteUrl, { ...cur, dimensions: ['query'], rowLimit: 10 }),
          gscQuery(gToken, gscSiteUrl, { ...cur, dimensions: ['page'], rowLimit: 10 }),
        ]);
        gsc.disponible = true;
        gsc.totales = gscTotalsFromRow(totCur[0]);
        gsc.totales_anterior = gscTotalsFromRow(totPrev[0]);
        gsc.top_queries = gscDimRows(queries, false);
        gsc.top_paginas = gscDimRows(pages, true);
      } catch (err) {
        gsc.nota = `GSC falló: ${(err as Error)?.message}`;
        console.warn('gsc fetch failed', err);
      }
    } else {
      gsc.nota = 'Faltan GSC_CLIENT_EMAIL / GSC_PRIVATE_KEY (secrets); gsc no disponible.';
    }

    // ── Armar respuesta ──────────────────────────────────────────
    const topDelta = computeDelta(subs.cur.n, subs.prev.n);

    // UTM attribution: array ordenado por total_leads desc, top 20.
    const utmArray = Array.from(subs.utm_buckets.values())
      .map((b) => ({
        utm_campaign: b.utm_campaign,
        utm_source: b.utm_source,
        total_leads: b.emails_unicos.size,
        quiz_gates: b.quiz_gates,
        quiz_completes: b.quiz_completes,
        cv_reviews: b.cv_reviews,
        esta_semana: b.cur,
        semana_anterior: b.prev,
      }))
      .sort((a, b) => b.total_leads - a.total_leads)
      .slice(0, 20);
    const pctLeadsConUtm = subs.total_records > 0
      ? +((subs.total_records_con_utm / subs.total_records) * 100).toFixed(1)
      : null;

    const report: WeeklyReport = {
      generated_at: nowIso,
      window: {
        week_current: { start: weekAgoIso, end: nowIso },
        week_previous: { start: twoWeeksAgoIso, end: weekAgoIso },
      },
      top_metric: {
        label: 'Nuevos suscriptores última semana',
        ...topDelta,
      },
      subscripciones: {
        total_acumulado: subs.total_acumulado,
        esta_semana: { n: subs.cur.n, por_fuente: subs.cur.por_fuente },
        semana_anterior: { n: subs.prev.n, por_fuente: subs.prev.por_fuente },
        top_paises_acumulado: topPaises,
      },
      quiz_match: {
        completions_acumuladas: quiz.total,
        esta_semana: quiz.cur,
        semana_anterior: quiz.prev,
        distribucion_rol_acumulado: quiz.rol,
        agreement_rate: quiz.agree_total > 0 ? +(quiz.agree_hits / quiz.agree_total).toFixed(3) : null,
        gates_unique_actual: gates_unique,
        drop_off_gate_to_complete_pct: drop_off_pct,
        repeat_gates,
      },
      cv_review: {
        // Legacy names — sourcean CV_LIMITS con TTL 30 días. Ver comentario
        // del type CvReviewStats: no son monotónicos, son ventana 30d.
        analisis_acumulados: cv.total_analisis,
        esta_semana: cv.cur,
        semana_anterior: cv.prev,
        emails_unicos_acumulado: cv.emails_unicos,
        // Aliases explícitos — para que herramientas nuevas usen los nombres correctos.
        analisis_ultimos_30d: cv.total_analisis,
        emails_unicos_ultimos_30d: cv.emails_unicos,
        // Acumulado real desde KV EMAILS (sin TTL, monotónico).
        emails_unicos_true_acumulado: subs.cv_review_emails_unique.size,
      },
      utm_attribution: {
        disponible: subs.total_records_con_utm > 0,
        por_campaign: utmArray,
        pct_leads_con_utm: pctLeadsConUtm,
      },
      cv_survey,
      market_survey,
      vacantes,
      hotmart,
      cv_medida,
      atribucion,
      trafico_excluido: {
        eventos_internos_7d: funnel.eventos_internos_7d,
        leads_internos_registros: leadsInternosRegistros,
        eventos_bot_7d: funnel.eventos_bot_7d,
      },
      consentimiento_comercial,
      campanas_correo: campanasCorreo,
      simulator: {
        sesiones_acumuladas: sim.total,
        esta_semana: sim.cur,
        completitud_pct: sim.completitud_pct,
        duracion_promedio_min: sim.duracion_promedio_min,
        feedback_total: sim.feedback_total,
        feedback_con_texto_util: sim.feedback_util,
        avg_realismo: sim.avg_realismo,
        avg_utilidad: sim.avg_utilidad,
        avg_facilidad: sim.avg_facilidad,
        sesiones_prueba_excluidas: sim.prueba_excluidas,
      },
      simulator_funnel: {
        disponible: funnel.disponible,
        ventana_dias: 7,
        paywall_viewed: funnel.paywall_viewed,
        code_submitted: funnel.code_submitted,
        checkout_started: funnel.checkout_started,
        checkout_abandoned: funnel.checkout_abandoned,
        freemium_cta_clicked: funnel.freemium_cta_clicked,
        freemium_signup: funnel.freemium_signup,
        action_rate_pct:
          funnel.paywall_viewed > 0
            ? +(((funnel.code_submitted + funnel.checkout_started) / funnel.paywall_viewed) * 100).toFixed(1)
            : null,
        top_sources: Array.from(funnel.by_source.entries())
          .sort((a, b) => b[1].paywall_viewed - a[1].paywall_viewed)
          .slice(0, 5)
          .map(([source, v]) => ({ source, paywall_viewed: v.paywall_viewed, actions: v.actions })),
        page_views_7d: funnel.page_views_7d,
        book_clicks_7d: funnel.book_clicks_7d,
        outbound_clicks_7d: funnel.outbound_clicks_7d,
        next_step_clicks_7d: funnel.next_step_clicks_7d,
        blog_a_herramienta_7d: Array.from(funnel.blog, ([articulo, v]) => ({ articulo, ...v }))
          .sort((a, b) => b.clics - a.clics || b.vistas - a.vistas),
        cv_steps_7d: funnel.cv_steps_7d,
        share_clicks_7d: funnel.share_clicks_7d,
        oferta_reporte_7d: funnel.oferta_reporte_7d,
        portada_uso_7d: funnel.portada_uso_7d,
        pieza_uso_7d: funnel.pieza_uso_7d,
        por_campaign_30d: Array.from(funnel.by_campaign.values()).sort(
          (a, b) =>
            b.paywall_viewed + b.quiz_viewed + b.cv_viewed + b.blog_viewed -
            (a.paywall_viewed + a.quiz_viewed + a.cv_viewed + a.blog_viewed),
        ),
      },
      email_health,
      traffic,
      gsc,
    };

    // 30 oct 2026: historia permanente. Cada corrida guarda el JSON completo en D1 `reportes_semanales`
    // (migrations/0011), incluidas las métricas de Postmark que Postmark borra a los 45 días.
    // ?guardar=0 lo omite (pruebas). Best-effort: si falla, el reporte se devuelve igual.
    if (simDb && url.searchParams.get('guardar') !== '0') {
      try {
        const json = JSON.stringify(report);
        const jsonBytes = new TextEncoder().encode(json).length;
        if (jsonBytes < 1_900_000) {
          await simDb
            .prepare('INSERT INTO reportes_semanales (generado, semana_inicio, semana_fin, bytes, json) VALUES (?, ?, ?, ?, ?)')
            .bind(nowIso, weekAgoIso, nowIso, jsonBytes, json)
            .run();
        } else {
          console.warn('weekly-report: JSON demasiado grande para D1, no se guardó', jsonBytes);
        }
      } catch (err) {
        console.warn('weekly-report: no se guardó en reportes_semanales (¿falta migración 0011?)', err);
      }
    }

    return jsonResponse(report, 200);
  } catch (err) {
    console.error('weekly-report failed:', err);
    return jsonResponse({ error: 'internal', message: (err as Error)?.message }, 500);
  }
};
