/**
 * Origen de una venta de Hotmart · 7 dic 2026.
 * Los botones de la landing del curso llevan sck fijo (landing-curso-inicio, -precio, -cierre): dicen qué botón se
 * usó, no de dónde llegó la persona. La campaña viaja en src, que pone el HotLink (go.hotmart.com). Para esas ventas
 * el origen es src si llegó; si no, la propia etiqueta de la landing. En el resto (libros) sigue mandando sck; si una
 * venta no trae sck pero sí src, cuenta src.
 */
export const SCK_LANDING_CURSO = 'landing-curso-';

export function origenHotmart(sck: string | null, src: string | null): string | null {
  if (sck && !sck.startsWith(SCK_LANDING_CURSO)) return sck;
  return src || sck;
}

/**
 * Medio de una etiqueta: "<fuente>|<campaña>" (vieja) o "<medium>-<campaña>-<content>" (30 oct 2026).
 * El HotLink quita los guiones de src (sim-post-paquete → simpostpaquete, visto el 7 dic 2026), así que sin
 * separador se busca un medio conocido al inicio. Si no hay ninguno, devuelve la etiqueta completa.
 */
const MEDIOS = ['broadcast', 'welcome', 'email', 'curso', 'drip', 'post', 'sim', 'web', 'cv'];

export function medioHotmart(etiqueta: string): string {
  if (etiqueta.includes('|')) return etiqueta.split('|')[0];
  if (etiqueta.includes('-')) return etiqueta.split('-')[0];
  return MEDIOS.find((m) => etiqueta.startsWith(m)) ?? etiqueta;
}
