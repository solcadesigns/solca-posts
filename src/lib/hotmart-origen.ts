/**
 * Origen de una venta de Hotmart · 7 dic 2026.
 * Los botones de la landing del curso llevan sck fijo (landing-curso-inicio, -precio, -cierre): dicen qué botón se
 * usó, no de dónde llegó la persona. La campaña viaja en src, que pone el HotLink (go.hotmart.com). Para esas ventas
 * el origen es src si llegó; si no, la propia etiqueta de la landing. En el resto (libros) sigue mandando sck.
 */
export const SCK_LANDING_CURSO = 'landing-curso-';

export function origenHotmart(sck: string | null, src: string | null): string | null {
  if (sck && !sck.startsWith(SCK_LANDING_CURSO)) return sck;
  return src || sck;
}
