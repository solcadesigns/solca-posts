/**
 * Ventana semanal y semana ISO 8601 para el digest del Simulador (/api/simulator-weekly-cron).
 * Separado del endpoint el 14 dic 2026 para probarlo offline (scripts/test-cron-dias.mjs).
 */

/**
 * Ventana de la semana previa (lunes 00:00 UTC → domingo 23:59:59.999 UTC) desde `now`,
 * con su etiqueta ISO YYYY-WNN. Pensada para correr en lunes: en cualquier día de la
 * semana N devuelve la semana N-1 completa.
 */
export function previousWeekWindow(now: Date): { startMs: number; endMs: number; weekIso: string } {
  // Lunes 00:00 UTC de ESTA semana. getUTCDay: domingo=0, lunes=1, ... sábado=6.
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayOfWeek = (d.getUTCDay() + 6) % 7; // 0 = lunes, 6 = domingo
  d.setUTCDate(d.getUTCDate() - dayOfWeek);
  const startThis = d.getTime();
  const startPrev = startThis - 7 * 24 * 3600 * 1000;
  const endPrev = startThis - 1; // un milisegundo antes del lunes actual

  // El AÑO ISO puede no coincidir con el calendario cuando la semana cruza enero
  // (ej. 29 dic 2025 al 4 ene 2026 = 2026-W01).
  const { year, week } = getIsoYearWeek(new Date(startPrev));
  const weekIso = `${year}-W${String(week).padStart(2, '0')}`;
  return { startMs: startPrev, endMs: endPrev, weekIso };
}

/**
 * Año ISO + número de semana ISO (la semana 1 es la que contiene el primer jueves del año).
 */
export function getIsoYearWeek(date: Date): { year: number; week: number } {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  // Mover al jueves de la misma semana ISO (domingo cuenta como día 7)
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: isoYear, week };
}
