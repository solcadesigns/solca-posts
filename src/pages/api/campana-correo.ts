import type { APIRoute } from 'astro';
import { isBroadcastAuthorized } from '../../lib/broadcast-audience';
import { ejecutarCampana } from '../../lib/campana-envio';

export const prerender = false;

/**
 * Envío manual (respaldo) de correos de campaña · 11 dic 2026. El flujo normal es automático: /api/campana-tick
 * desde el cron diario. Lógica y garantías: src/lib/campana-envio.ts. Comandos: _docs/CAMPANAS_CORREO.md.
 *
 * POST, header `x-broadcast-secret` (= BROADCAST_SECRET). Parámetros: `campana` (obligatorio), `dry_run=1`,
 * `test_to=hello@solcaciencia.com`, `resume=1`, `acepto_sin_hash=<n>`.
 */
export const POST: APIRoute = async ({ request, locals, url }) => {
  const env = (locals as { runtime?: { env?: Record<string, unknown> } }).runtime?.env ?? {};
  if (!isBroadcastAuthorized(request, env)) return json({ error: 'unauthorized' }, 401);
  const q = url.searchParams;
  const aceptoRaw = q.get('acepto_sin_hash');
  const r = await ejecutarCampana(env, {
    campana: q.get('campana'),
    testTo: q.get('test_to'),
    dryRun: q.get('dry_run') === '1',
    resume: q.get('resume') === '1',
    aceptoSinHash: aceptoRaw !== null && /^\d+$/.test(aceptoRaw) ? Number(aceptoRaw) : null,
  });
  return json(r.body, r.status);
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
