import { sendEmail, PostmarkError } from './postmark';
import { legacyPolicy } from './consent';
import { guardarEventoD1 } from './eventos-d1';
import { emailHashFull } from './attribution';
import { siteOrigin } from './drip';
import {
  KV_OP_BUDGET,
  alertOscar,
  collectLeadBase,
  filterMarketingAudience,
} from './broadcast-audience';
import {
  CAMPANAS,
  CAMPANAS_IDS,
  CAMPANA_FROM,
  armarCorreo,
  compradoresCurso,
  cursoProductIds,
  esCampanaId,
  type AlumnosCurso,
  type CorreoArmado,
} from './campanas-correo';

/**
 * Envío de correos de campaña a la lista propia · 11 dic 2026 (antes dentro de src/pages/api/campana-correo.ts). Configuración y textos: src/lib/campanas-correo.ts.
 * Uso y comandos: _docs/CAMPANAS_CORREO.md. Modelo: /api/aviso-privacidad-2026-11 (mismas garantías).
 *
 * Opciones (en /api/campana-correo llegan como parámetros; `campana` obligatorio, cualquier otro valor → 400):
 * - `?dry_run=1`: arma la audiencia y cuenta, sin enviar ni escribir nada (ni candado, ni reporte, ni evento).
 * - `?test_to=hello@solcaciencia.com`: UNA copia de prueba a esa dirección (la única permitida), tag `<campaña>-prueba`.
 *   No lee la audiencia ni toca candado ni reporte.
 * - `?resume=1`: retoma una corrida interrumpida o abortada (candado `sending` sin actualizar en 5 min o más) o
 *   reintenta los fallidos de una corrida `done_with_failures`.
 *
 * Audiencia: la de blog-broadcast con el mismo filtro comercial (filterMarketingAudience en broadcast-audience.ts):
 * correos únicos `email:`/`quiz:`/`sim:`, menos opt-in de más de 730 días, bajas `unsub:<email>:newsletter|comercial|all`,
 * supresiones de Postmark (broadcast completo; outbound HardBounce/SpamComplaint) y consentimiento comercial
 * (decideMarketing con MARKETING_LEGACY_POLICY; `legacy_unread` no se envía). Mismos motivos en `excluded`.
 * Campaña del curso: además fuera quien ya compró el curso (D1 hotmart_eventos, compradoresCurso), motivo
 * `excluded.alumno`. Si esa consulta falla, el envío real no arranca (409); el dry_run lo reporta. También bloquean:
 * cero hashes de alumno con compras en la tabla, y compras del curso sin comprador_hash salvo `?acepto_sin_hash=<n>`
 * con n igual a ese conteo. Si falla la descarga de supresiones de Postmark, el envío real tampoco arranca.
 *
 * Una sola vez por campaña (candado `campana-lock:<campaña>`, sin correos en claro):
 * - Se reclama en estado `sending` con un `run_id` ANTES de leer la audiencia; una segunda corrida lo ve y se detiene.
 *   Si la audiencia bloquea el envío, el candado se libera (corrida nueva) o se restaura (resume).
 * - Orden de envío por sha256 del correo. Progreso cada 25 envíos: `last_hash`, `failed_hashes` (fallos que no son
 *   406, para reintento con `?resume=1`) y `sent` acumulado.
 * - 10 fallos seguidos que no sean 406 abortan: el candado queda en `sending` con `last_hash` = último envío exitoso
 *   y se avisa a hello@.
 * Reporte sin caducidad por corrida `campana-report:<campaña>:<ISO>` (solo conteos) y evento D1
 * `campana_correo_enviado`. Aperturas y clics: tag Postmark = id de la campaña.
 */

const TEST_ADDRESS = 'hello@solcaciencia.com';
const THROTTLE_MS = 100;
const MAX_SENDS_PER_RUN = 2500;
const PROGRESS_EVERY = 25;
const MAX_CONSECUTIVE_FAILS = 10;
const RESUME_MIN_IDLE_MS = 5 * 60 * 1000;
// Operaciones KV reservadas fuera de la lectura de legado (igual que el aviso): get + reclamo + relectura del
// candado, puts de progreso, cierre, liberación/restauración y reporte.
const KV_RESERVED = 8 + Math.ceil(MAX_SENDS_PER_RUN / PROGRESS_EVERY);

interface Recipient {
  email: string;
  hash: string; // sha256 completo: orden de envío, progreso del candado y cruce con compradores
}

type LockStatus = 'sending' | 'done' | 'done_with_failures';

interface CampanaLock {
  status: LockStatus;
  run_id: string;
  started_at: string; // primera corrida
  updated_at: string;
  eligible: number;
  sent: number; // acumulado de todas las corridas
  failed_inactive: number; // acumulado (406, no se reintentan)
  last_hash: string | null;
  failed_hashes: string[];
  runs: number;
}

export interface ResultadoCampana {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: Record<string, any>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function jsonResponse(data: Record<string, any>, status = 200): ResultadoCampana {
  return { status, body: data };
}

export interface OpcionesCampana {
  campana: string | null;
  testTo?: string | null;
  dryRun?: boolean;
  resume?: boolean;
  /** Envío real del curso: acepta compras sin comprador_hash si el conteo es exactamente este número. */
  aceptoSinHash?: number | null;
  /** Envío real del curso (cron, 11 dic 2026): acepta compras sin comprador_hash si el conteo es como máximo este. */
  aceptoSinHashMax?: number | null;
}

const maxHash = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type SendResult = 'ok' | 'inactive' | 'failed';

async function sendCampana(token: string, to: string, correo: CorreoArmado, tag: string, metadata: Record<string, string>): Promise<SendResult> {
  try {
    await sendEmail(token, {
      from: CAMPANA_FROM,
      to,
      subject: correo.subject,
      htmlBody: correo.htmlBody,
      textBody: correo.textBody,
      tag,
      messageStream: 'broadcast',
      metadata,
    });
    return 'ok';
  } catch (err) {
    if (err instanceof PostmarkError && (err.body as { ErrorCode?: number } | undefined)?.ErrorCode === 406) return 'inactive';
    console.error(`campana:send-failed status=${err instanceof PostmarkError ? err.status : 'n/a'}`);
    return 'failed';
  }
}

/**
 * Lógica completa de un envío de campaña (prueba, dry_run, envío real o resume). La usan /api/campana-correo
 * (manual, con secreto) y /api/campana-tick (cron diario). La autenticación la hace quien llama.
 */
export async function ejecutarCampana(env: Record<string, unknown>, o: OpcionesCampana): Promise<ResultadoCampana> {
  const campanaParam = o.campana;
  if (!esCampanaId(campanaParam)) return jsonResponse({ error: 'campana_invalida', permitidas: CAMPANAS_IDS }, 400);
  const campana = CAMPANAS[campanaParam];
  const id = campana.id;

  const token = env.POSTMARK_SERVER_TOKEN as string | undefined;
  if (!token) return jsonResponse({ error: 'no_postmark_token' }, 503);
  const kv = env.EMAILS as KVNamespace | undefined;
  if (!kv) return jsonResponse({ error: 'no_emails_kv' }, 503);
  const db = env.SIMULATOR_METRICS_DB as D1Database | undefined;
  const correo = armarCorreo(campana, siteOrigin(env));

  // ── Copia de prueba: una sola, a la única dirección permitida. Sin candado, sin reporte. ──
  const testTo = o.testTo ?? null;
  if (testTo !== null) {
    if (testTo.trim().toLowerCase() !== TEST_ADDRESS) return jsonResponse({ error: 'test_to_not_allowed', allowed: TEST_ADDRESS }, 400);
    const r = await sendCampana(token, TEST_ADDRESS, correo, `${id}-prueba`, { source: id, prueba: '1' });
    return jsonResponse({ test: true, campana: id, to: TEST_ADDRESS, subject: correo.subject, result: r }, r === 'ok' ? 200 : 502);
  }

  const dryRun = o.dryRun === true;
  const resume = o.resume === true;
  const aceptoSinHash = o.aceptoSinHash ?? null;
  const aceptoSinHashMax = o.aceptoSinHashMax ?? null;
  const started = Date.now();
  const startedIso = new Date(started).toISOString();
  const lockKey = `campana-lock:${id}`;

  // ── Candado: se verifica y se reclama antes de leer la audiencia. ──
  let prevLock: CampanaLock | null = null;
  try {
    const raw = await kv.get(lockKey);
    prevLock = raw ? (JSON.parse(raw) as CampanaLock) : null;
  } catch {
    prevLock = null;
  }
  const runId = crypto.randomUUID();
  if (!dryRun) {
    if (prevLock?.status === 'done') return jsonResponse({ skipped: true, reason: 'already_sent', lock: prevLock });
    if (prevLock && !resume) return jsonResponse({ skipped: true, reason: 'in_progress_or_interrupted', hint: 'usa ?resume=1', lock: prevLock }, 409);
    if (!prevLock && resume) return jsonResponse({ skipped: true, reason: 'nothing_to_resume' }, 409);
    if (prevLock && prevLock.status === 'sending') {
      const idle = started - Date.parse(prevLock.updated_at);
      if (!(idle >= RESUME_MIN_IDLE_MS)) {
        return jsonResponse({ skipped: true, reason: 'lock_recently_updated', hint: 'otra corrida puede seguir viva; espera 5 min', lock: prevLock }, 409);
      }
    }
  }

  const writeLock = async (l: CampanaLock): Promise<boolean> => {
    try {
      await kv.put(lockKey, JSON.stringify(l));
      return true;
    } catch (err) {
      console.error('campana:lock-put-failed', err);
      return false;
    }
  };
  const lockState: CampanaLock = {
    status: 'sending',
    run_id: runId,
    started_at: prevLock?.started_at ?? startedIso,
    updated_at: startedIso,
    eligible: prevLock?.eligible ?? 0,
    sent: prevLock?.sent ?? 0,
    failed_inactive: prevLock?.failed_inactive ?? 0,
    last_hash: prevLock?.last_hash ?? null,
    failed_hashes: prevLock?.failed_hashes ?? [],
    runs: (prevLock?.runs ?? 0) + 1,
  };
  /** Si la corrida no envía nada: libera el candado (corrida nueva) o deja el anterior (resume). */
  const releaseClaim = async () => {
    try {
      if (prevLock) await kv.put(lockKey, JSON.stringify(prevLock));
      else await kv.delete(lockKey);
    } catch (err) {
      console.error('campana:lock-release-failed', err);
    }
  };
  if (!dryRun) {
    if (!(await writeLock(lockState))) return jsonResponse({ skipped: true, reason: 'lock_put_failed' }, 503);
    // Relectura: si otra corrida reclamó a la vez y su escritura quedó, ésta se retira (KV es eventual: best-effort).
    try {
      const again = JSON.parse((await kv.get(lockKey)) ?? '{}') as Partial<CampanaLock>;
      if (again.run_id && again.run_id !== runId) return jsonResponse({ skipped: true, reason: 'lock_race', lock: again }, 409);
    } catch {
      // sin relectura legible: sigue con el reclamo propio
    }
  }

  // ── Audiencia: base + filtro comercial idéntico a blog-broadcast. Si falla, se libera el candado y se avisa. ──
  let base: Awaited<ReturnType<typeof collectLeadBase>>;
  let mk: Awaited<ReturnType<typeof filterMarketingAudience>>;
  try {
    base = await collectLeadBase(kv, token);
    mk = await filterMarketingAudience(kv, base, started, legacyPolicy(env), KV_OP_BUDGET - KV_RESERVED);
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).slice(0, 200);
    console.error('campana:audience-failed', msg);
    if (!dryRun) await releaseClaim();
    await alertOscar(token, `[campaña] No se pudo armar la audiencia de ${id}`, `Error: ${msg}\n\nNo se envió nada${dryRun ? ' (dry_run)' : '; el candado se liberó o restauró'}.`, 'campana-alert');
    return jsonResponse({ skipped: true, reason: 'audience_failed', error: msg }, 503);
  }
  const { counter } = base;

  // ── Alumnos del curso (solo campañas que los excluyen). ──
  let alumnos: AlumnosCurso | null = null;
  let alumnoCheck: 'ok' | 'failed' | 'no_aplica' = 'no_aplica';
  let alumnoError: string | null = null;
  if (campana.excluirAlumnos) {
    if (!db) {
      alumnoCheck = 'failed';
      alumnoError = 'sin binding SIMULATOR_METRICS_DB';
    } else {
      try {
        alumnos = await compradoresCurso(db, cursoProductIds(env));
        alumnoCheck = 'ok';
      } catch (err) {
        alumnoCheck = 'failed';
        alumnoError = String((err as Error)?.message ?? err).slice(0, 200);
        console.error('campana:alumnos-query-failed', alumnoError);
      }
    }
  }

  let alumnoExcl = 0;
  const recipients: Recipient[] = [];
  for (const lead of mk.eligible) {
    const hash = await emailHashFull(lead.email);
    if (alumnos?.hashes.has(hash)) {
      alumnoExcl++;
      continue;
    }
    recipients.push({ email: lead.email, hash });
  }
  recipients.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const excluded = {
    duplicate: base.duplicate,
    unparsable_key: base.unparsableKey,
    attempt_only: base.attemptOnly,
    ...mk.excluded,
    alumno: alumnoExcl, // ya compró el curso (solo campañas con excluirAlumnos)
  };
  const audienceSummary = {
    campaign: id,
    candidates: base.candidates,
    candidates_by_prefix: base.candidatesByPrefix,
    unique_emails: base.byEmail.size,
    eligible: recipients.length,
    excluded,
    consent: mk.consent,
    drip_unsub_still_sent: mk.dripUnsubStillSent,
    alumno_check: {
      status: alumnoCheck,
      error: alumnoError,
      compradores_con_hash: alumnos?.hashes.size ?? null,
      compras_sin_hash: alumnos?.compras_sin_hash ?? null, // anteriores al 30 oct 2026: no se pueden excluir
      productos: alumnos?.productos ?? null, // qué productos cuentan como curso (revisar en el dry_run)
    },
    suppression_check: base.suppressionErrors.length ? 'failed' : 'ok',
    suppression_errors: base.suppressionErrors,
    suppression_maybe_truncated: base.suppressionMaybeTruncated,
    kv_list_calls: counter.calls,
    kv_gets: counter.gets,
    kv_list_truncated: counter.truncated,
  };

  const blockers: string[] = [];
  if (alumnoCheck === 'failed') blockers.push(`No se pudo leer a los compradores del curso en D1 (${alumnoError}). La campaña del curso no sale sin excluirlos.`);
  if (alumnos) {
    // Hay compras del curso pero ningún hash: la exclusión no funcionaría (nombre de producto o columna rota).
    const comprasCurso = alumnos.productos.filter((p) => p.cuenta_como_curso).reduce((n, p) => n + p.compradores, 0);
    const comprasTotal = alumnos.productos.reduce((n, p) => n + p.compradores, 0);
    if (alumnos.hashes.size === 0 && comprasTotal > 0) {
      blockers.push(
        `alumnos=0 con ${comprasTotal} compradores en hotmart_eventos (${comprasCurso} del curso): revisa alumno_check.productos (nombre del producto o CURSO_HOTMART_PRODUCT_ID).`,
      );
    }
    // Compras del curso sin comprador_hash: se envía solo si Oscar acepta ese número exacto.
    const aceptadas =
      aceptoSinHash === alumnos.compras_sin_hash || (aceptoSinHashMax !== null && alumnos.compras_sin_hash <= aceptoSinHashMax);
    if (alumnos.compras_sin_hash > 0 && !aceptadas) {
      blockers.push(
        `compras_sin_hash=${alumnos.compras_sin_hash}: esas personas no se pueden excluir. Para enviar igual agrega ?acepto_sin_hash=${alumnos.compras_sin_hash}.`,
      );
    }
  }
  // Sin la lista de supresiones no sale esta campaña (blog-broadcast sí sigue; aquí se prefirió no arriesgar).
  if (base.suppressionErrors.length) blockers.push(`No se pudo descargar la lista de supresiones de Postmark (${base.suppressionErrors.join('; ')}).`);
  if (recipients.length > MAX_SENDS_PER_RUN) blockers.push(`eligible=${recipients.length} rebasa el tope de ${MAX_SENDS_PER_RUN} por corrida.`);
  if (counter.truncated) blockers.push('El listado de KV EMAILS llegó al tope de páginas.');

  if (dryRun) {
    return jsonResponse({
      dry_run: true,
      subject: correo.subject,
      already_sent: prevLock?.status === 'done',
      lock_status: prevLock?.status ?? null,
      lock_sent: prevLock?.sent ?? null,
      lock_failed_pending: prevLock?.failed_hashes.length ?? null,
      blockers,
      ...audienceSummary,
    });
  }
  if (blockers.length) {
    await releaseClaim();
    return jsonResponse({ skipped: true, reason: 'blocked', blockers, ...audienceSummary }, 409);
  }

  // ── Qué se envía: todo en la corrida nueva; al retomar, lo posterior a last_hash más los fallidos guardados. ──
  const resumeFrom = resume ? prevLock?.last_hash ?? null : null;
  const retrySet = new Set(resume ? prevLock?.failed_hashes ?? [] : []);
  const toSend = resume ? recipients.filter((r) => resumeFrom === null || r.hash > resumeFrom || retrySet.has(r.hash)) : recipients;
  const skippedAlreadySent = recipients.length - toSend.length;
  if (!resume) lockState.eligible = recipients.length;

  let sent = 0;
  let failed = 0;
  let failedInactive = 0;
  let consecutiveFails = 0;
  let aborted = false;
  let lastSuccessHash: string | null = null;
  const failedNow: string[] = [];
  let i = 0;
  for (const r of toSend) {
    i++;
    retrySet.delete(r.hash);
    const res = await sendCampana(token, r.email, correo, id, { source: id });
    if (res === 'ok') {
      sent++;
      consecutiveFails = 0;
      lastSuccessHash = r.hash;
    } else if (res === 'inactive') {
      failedInactive++;
      consecutiveFails = 0;
    } else {
      failed++;
      failedNow.push(r.hash);
      consecutiveFails++;
    }
    // last_hash nunca retrocede: los reintentos de fallidos previos van antes del punto de partida.
    lockState.last_hash = maxHash(lockState.last_hash, r.hash);
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      aborted = true;
      lockState.last_hash = maxHash(resumeFrom, lastSuccessHash);
      break;
    }
    if (i % PROGRESS_EVERY === 0) {
      lockState.sent = (prevLock?.sent ?? 0) + sent;
      lockState.failed_inactive = (prevLock?.failed_inactive ?? 0) + failedInactive;
      lockState.failed_hashes = [...failedNow, ...retrySet];
      lockState.updated_at = new Date().toISOString();
      await writeLock(lockState);
    }
    await sleep(THROTTLE_MS);
  }

  const finished = Date.now();
  const finishedIso = new Date(finished).toISOString();
  lockState.sent = (prevLock?.sent ?? 0) + sent;
  lockState.failed_inactive = (prevLock?.failed_inactive ?? 0) + failedInactive;
  lockState.failed_hashes = [...failedNow, ...retrySet];
  lockState.status = aborted ? 'sending' : lockState.failed_hashes.length ? 'done_with_failures' : 'done';
  lockState.updated_at = finishedIso;
  const finalLockOk = await writeLock(lockState);

  const report = {
    ...audienceSummary,
    // Sin la lista de productos ni hashes en el reporte guardado: solo conteos.
    alumno_check: { status: alumnoCheck, compradores_con_hash: alumnos?.hashes.size ?? null, compras_sin_hash: alumnos?.compras_sin_hash ?? null },
    run_id: runId,
    sent,
    failed,
    failed_inactive: failedInactive,
    aborted,
    lock_status: lockState.status,
    failed_pending: lockState.failed_hashes.length,
    total_sent: lockState.sent,
    resumed: resume,
    skipped_already_sent: skippedAlreadySent,
    duration_ms: finished - started,
    started_at: startedIso,
    finished_at: finishedIso,
  };
  try {
    // Sin TTL: conteos de esta corrida, sin correos. El reporte semanal suma todas las corridas por campaña.
    await kv.put(`campana-report:${id}:${startedIso}`, JSON.stringify(report));
  } catch (err) {
    console.error('campana:report-persist-failed', err);
  }
  await guardarEventoD1(db, `campana:${id}:${startedIso}`, {
    ts: finishedIso,
    event: 'campana_correo_enviado',
    tag: id,
    utm_source: 'email',
    utm_medium: 'broadcast',
    utm_campaign: id,
    extra: {
      campana: id,
      eligible: recipients.length,
      sent,
      failed,
      failed_inactive: failedInactive,
      excluded_alumno: alumnoExcl,
      excluded_no_marketing_optin: mk.excluded.no_marketing_optin,
      excluded_legacy_unread: mk.excluded.legacy_unread,
      aborted,
      resumed: resume,
      skipped_already_sent: skippedAlreadySent,
    },
  });

  const problems: string[] = [];
  if (aborted) problems.push(`Corrida abortada tras ${MAX_CONSECUTIVE_FAILS} fallos seguidos (no 406). Candado en sending; revisa Postmark y retoma con ?resume=1 después de 5 min.`);
  if (base.suppressionMaybeTruncated) problems.push('La lista de supresiones del stream broadcast trajo 500 o más registros: podría venir incompleta.');
  if (mk.excluded.legacy_unread > 0) problems.push(`${mk.excluded.legacy_unread} correos legado no se enviaron porque se agotó el tope de operaciones KV antes de verificar su país.`);
  if ((alumnos?.compras_sin_hash ?? 0) > 0) problems.push(`${alumnos?.compras_sin_hash} compras del curso no tienen comprador_hash (anteriores al 30 oct 2026): esas personas pudieron recibir el correo del curso.`);
  if (!finalLockOk) problems.push('No se pudo cerrar el candado: revisa campana-lock antes de volver a correr.');
  if (failed > 0 && !aborted) problems.push(`${failed} envíos fallaron (ver logs campana:send-failed). Quedan en el candado; se reintentan con ?resume=1.`);
  if (problems.length) {
    await alertOscar(token, `[campaña] Avisos del envío ${id}`, problems.join('\n\n') + `\n\nReporte: campana-report:${id}:${startedIso}`, 'campana-alert');
  }

  console.log('campana:done', JSON.stringify(report));
  return jsonResponse(report, aborted ? 502 : 200);
}
