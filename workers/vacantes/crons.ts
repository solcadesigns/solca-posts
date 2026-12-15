/**
 * Crons del worker solca-vacantes (14 dic 2026). Viven fuera de index.ts porque workerd solo acepta handlers como
 * exportaciones del módulo principal: exportar una constante desde index.ts impide que el worker arranque
 * ("Incorrect type for map entry 'CRON_DIARIO'", revisión independiente del 14 dic 2026).
 */
import { FUENTES, esSemanal, tocaLeer, type Fuente } from '../../src/lib/vacantes-fuentes';

/** Deben coincidir con el texto exacto de `triggers.crons` en wrangler.jsonc (lo revisa test-vacantes-ritmo.mjs). */
export const CRON_DIARIO = '0 11 * * *';
// MON y no 1: en Cloudflare los días van de 1 = domingo a 7 = sábado. Con `* * 1` el cron no corrió el lunes 14 dic 2026.
export const CRON_WORKDAY = '20 11-23 * * MON';

/**
 * Fuentes Workday que tocan hoy y aún no tienen una lectura buena hoy (ok o sospechosa: leída completa). Las que
 * fallaron (429) o quedaron parciales se vuelven a intentar en la siguiente corrida del CRON_WORKDAY, primero las que
 * llevan menos intentos hoy (un "sin tiempo en el cron" no cuenta como intento: no salió a la red).
 */
export async function fuentesWorkdayPendientes(db: D1Database, ahora: string): Promise<Fuente[]> {
  const hoy = FUENTES.filter((f) => esSemanal(f) && tocaLeer(f, ahora));
  if (!hoy.length) return [];
  const r = await db.prepare(
    `SELECT fuente, SUM(CASE WHEN estado IN ('ok', 'sospechosa') THEN 1 ELSE 0 END) AS buenas,
            SUM(CASE WHEN COALESCE(error, '') LIKE 'sin tiempo%' THEN 0 ELSE 1 END) AS intentos
     FROM vacantes_corridas WHERE ts >= ? GROUP BY fuente`,
  ).bind(ahora.slice(0, 10)).all<{ fuente: string; buenas: number; intentos: number }>();
  const por = new Map(((r.results ?? []) as Array<{ fuente: string; buenas: number; intentos: number }>).map((x) => [x.fuente, x]));
  const orden = new Map(hoy.map((f, i) => [f.id, i]));
  return hoy
    .filter((f) => !(por.get(f.id)?.buenas ?? 0))
    .sort((a, b) => (por.get(a.id)?.intentos ?? 0) - (por.get(b.id)?.intentos ?? 0) || orden.get(a.id)! - orden.get(b.id)!);
}
