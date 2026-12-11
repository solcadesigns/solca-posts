import type { APIRoute } from 'astro';
import { alertOscar, isBroadcastAuthorized } from '../../lib/broadcast-audience';
import { ejecutarCampana, type ResultadoCampana } from '../../lib/campana-envio';
import type { CampanaId } from '../../lib/campanas-correo';

export const prerender = false;

/**
 * Calendario automático de los correos de campaña · 11 dic 2026. Lo llama el cron de cada 5 min (`*\/5 * * * *`)
 * desde scripts/patch-cron-handler.mjs (v10), solo en el disparo de las 15:30 UTC (9:30 en Mérida) y antes de
 * cv-process-pending y cv-medida-process, con `?key=<STATS_KEY>`. Va en ese disparo y no en el diario para no
 * compartir el tope de operaciones KV por invocación con el drip y las encuestas. Según la fecha UTC del disparo:
 * - 2027-01-06: dry_run de `lanzamiento-ene-2027-comparar`, copia de prueba a hello@ y resumen a Oscar.
 * - 2027-01-07: envío real de `comparar`.
 * - 2027-01-13: lo mismo que el 6, para `lanzamiento-ene-2027-curso`.
 * - 2027-01-14: envío real de `curso`, aceptando hasta 1 compra del curso sin comprador_hash (Oscar confirmó que
 *   existe una y que no viene de este canal). Más de 1, o cualquier otro bloqueo: no se envía y se avisa.
 * - Otra fecha: no hace nada (200, skipped).
 * Lógica de envío y candado de una sola vez: src/lib/campana-envio.ts. Si el cron se repite, el candado responde
 * already_sent y no se reenvía (sin aviso).
 * `?fecha=AAAA-MM-DD` reemplaza la fecha solo si además viene el header x-broadcast-secret válido (pruebas).
 */

type Accion = 'revisar' | 'enviar';
export const CALENDARIO_CAMPANAS: Record<string, { campana: CampanaId; accion: Accion }> = {
  '2027-01-06': { campana: 'lanzamiento-ene-2027-comparar', accion: 'revisar' },
  '2027-01-07': { campana: 'lanzamiento-ene-2027-comparar', accion: 'enviar' },
  '2027-01-13': { campana: 'lanzamiento-ene-2027-curso', accion: 'revisar' },
  '2027-01-14': { campana: 'lanzamiento-ene-2027-curso', accion: 'enviar' },
};
const MAX_SIN_HASH_AUTOMATICO = 1;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** Resumen sin correos para el aviso a Oscar. */
function resumen(r: ResultadoCampana): string {
  const b = r.body;
  const pick = {
    status: r.status,
    reason: b.reason,
    error: b.error,
    blockers: b.blockers,
    eligible: b.eligible,
    sent: b.sent,
    failed: b.failed,
    failed_inactive: b.failed_inactive,
    aborted: b.aborted,
    excluded: b.excluded,
    consent: b.consent,
    alumno_check: b.alumno_check,
    suppression_check: b.suppression_check,
    test_result: b.result,
  };
  return JSON.stringify(pick, null, 2);
}

const handler: APIRoute = async ({ request, locals, url }) => {
  const env = (locals as { runtime?: { env?: Record<string, unknown> } }).runtime?.env ?? {};
  const statsKey = env.STATS_KEY as string | undefined;
  if (!statsKey || url.searchParams.get('key') !== statsKey) return json({ ok: false, error: 'unauthorized' }, 401);

  const fechaParam = url.searchParams.get('fecha');
  const fecha =
    fechaParam && /^\d{4}-\d{2}-\d{2}$/.test(fechaParam) && isBroadcastAuthorized(request, env)
      ? fechaParam
      : new Date().toISOString().slice(0, 10);
  const plan = CALENDARIO_CAMPANAS[fecha];
  if (!plan) return json({ ok: true, skipped: true, reason: 'sin_campana_hoy', fecha });

  const token = (env.POSTMARK_SERVER_TOKEN as string | undefined) ?? '';
  const { campana, accion } = plan;

  if (accion === 'revisar') {
    const dry = await ejecutarCampana(env, { campana, dryRun: true });
    const prueba = await ejecutarCampana(env, { campana, testTo: 'hello@solcaciencia.com' });
    const bloqueos = (dry.body.blockers as string[] | undefined) ?? [];
    if (token) {
      await alertOscar(
        token,
        `[campaña] Revisión de ${campana}: ${dry.body.eligible ?? '?'} elegibles${bloqueos.length ? `, ${bloqueos.length} bloqueo(s)` : ''}`,
        `Mañana a las 9:30 (Mérida) sale el envío real de ${campana} si no hay bloqueos.\n` +
          `Revisa la copia de prueba que llegó a hello@ (tag ${campana}-prueba): ${prueba.body.result ?? prueba.status}. ` +
          `No des clic en "Darte de baja" de la copia.\n\nConteo (dry_run):\n${resumen(dry)}`,
        'campana-alert',
      );
    }
    return json({ ok: true, fecha, campana, accion, dry_run: dry.body, prueba: prueba.body }, dry.status === 200 ? 200 : dry.status);
  }

  const r = await ejecutarCampana(env, {
    campana,
    aceptoSinHashMax: campana === 'lanzamiento-ene-2027-curso' ? MAX_SIN_HASH_AUTOMATICO : null,
  });
  const yaEnviado = r.body.skipped === true && r.body.reason === 'already_sent';
  if (!yaEnviado && token) {
    const ok = r.status === 200 && !r.body.skipped;
    await alertOscar(
      token,
      ok ? `[campaña] Enviado ${campana}: ${r.body.sent ?? 0} correos` : `[campaña] NO se envió ${campana} (${r.body.reason ?? r.status})`,
      `${ok ? 'Envío automático terminado.' : 'El envío automático no salió. Revisa los bloqueos; el respaldo manual está en _docs/CAMPANAS_CORREO.md.'}\n\n${resumen(r)}`,
      'campana-alert',
    );
  }
  return json({ ok: r.status === 200, fecha, campana, accion, resultado: r.body }, r.status);
};

export const GET = handler;
export const POST = handler;
