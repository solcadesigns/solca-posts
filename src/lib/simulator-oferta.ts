/**
 * Ofertas que acompañan al reporte del simulador · 8 dic 2026.
 * 1) Curso con cupón REPORTE25 (25%, creado en Hotmart el 8 dic 2026, sin vencimiento): página del reporte, PDF y,
 *    solo con consentimiento comercial (lib/consent.ts), el correo.
 * 2) Planes del simulador en el correo (variantes A/B/C).
 * Lo importan el navegador (sesion.astro) y los endpoints: aquí no va nada secreto.
 */

export const CURSO_HOTMART_ID = 'B104495115T';

export const OFERTA_CURSO = {
  cupon: 'REPORTE25',
  titulo: 'Sigue preparando tu candidatura',
  descripcion:
    'Tu reporte muestra qué puedes mejorar en la entrevista. En el curso «De la ciencia a la industria» trabajas también tu CV, tu perfil de LinkedIn y tu plan de búsqueda para farma y CRO, en video y con actividades prácticas.',
  // El texto rodea al cupón para poder resaltarlo en la página.
  cuponAntes: 'Usa el cupón ',
  cuponDespues: ' y obtén 25% de descuento: $749.94 MXN en lugar de $999.92.',
  boton: 'Ver el curso con 25% de descuento',
} as const;

/** El HotLink quita los guiones de src; "sim" al inicio agrupa la venta en el simulador (lib/hotmart-origen.ts). */
export function urlOfertaCurso(lugar: 'pagina' | 'pdf' | 'correo'): string {
  return `https://go.hotmart.com/${CURSO_HOTMART_ID}?src=sim-reporte-${lugar}`;
}

/**
 * Solo plan gratis. Básico puede recibir después FEEDBACK35 (35%), Premium ya tiene SIMULADOR40 (40%) y al alumno
 * del curso no se le ofrece.
 * Un plan desconocido o ausente no ve la oferta.
 */
export function muestraOfertaCurso(plan: string | undefined, esAlumno: boolean): boolean {
  return !esAlumno && plan === 'gratis';
}

/** Objeto para la sección {{#oferta_curso}} de la plantilla simulator-report-ready; null la oculta. */
export function ofertaCursoCorreo(
  permiteMarketing: boolean,
  plan: string | undefined,
  esAlumno: boolean,
): { cupon: string; url: string } | null {
  if (!permiteMarketing || !muestraOfertaCurso(plan, esAlumno)) return null;
  return { cupon: OFERTA_CURSO.cupon, url: urlOfertaCurso('correo') };
}

// ──────────────────────────────────────────────────────────────────
// CTA rotante A/B/C para email de reporte listo (v3 · 11 sept 2026)
// ──────────────────────────────────────────────────────────────────
// Random puro por sesión. Tag Postmark permite segmentar apertura/click.
// UTM en URL permite cerrar el loop con conversión Stripe checkout_iniciado.
// Variantes escritas 11 sept 2026 · voz honesta, sin hype, sin precios en
// el body del email (los precios se ven al hacer click en la landing).

type CtaVariant = 'a' | 'b' | 'c';

export interface CtaContent {
  variant: CtaVariant;
  bodyHtml: string;
  bodyText: string;
  buttonLabel: string;
  ctaUrl: string;
}

function pickCtaVariant(): CtaVariant {
  const r = Math.random();
  if (r < 1 / 3) return 'a';
  if (r < 2 / 3) return 'b';
  return 'c';
}

export function buildCtaContent(): CtaContent {
  const variant = pickCtaVariant();
  // 8 dic 2026: los UTM van antes de #planes; después del # el sitio no los lee.
  const ctaUrl = `https://solcaciencia.com/simulador-entrevistas/?utm_source=report_email&utm_medium=email&utm_campaign=freemium_upsell&utm_content=cta_${variant}#planes`;

  if (variant === 'a') {
    return {
      variant,
      buttonLabel: 'Ver planes',
      ctaUrl,
      bodyHtml:
        '¿Cómo te sentiste con tu desempeño? Sea cual sea tu respuesta, hay margen para mejorar — y ese margen se cierra con más práctica bajo condiciones parecidas a la entrevista real. Nuestros planes te dan más sesiones para llegar al día real sin sorpresas.',
      bodyText:
        '¿Cómo te sentiste con tu desempeño? Sea cual sea tu respuesta, hay margen para mejorar — y ese margen se cierra con más práctica bajo condiciones parecidas a la entrevista real. Nuestros planes te dan más sesiones para llegar al día real sin sorpresas.',
    };
  }

  if (variant === 'b') {
    return {
      variant,
      buttonLabel: 'Prepárate más · ver planes',
      ctaUrl,
      bodyHtml:
        'Una entrevista bien preparada es un multiplicador silencioso. Si sientes que necesitas más rondas antes de la real, con nuestros planes tienes de 3 a 5 sesiones adicionales para calibrar tu narrativa y respuestas.',
      bodyText:
        'Una entrevista bien preparada es un multiplicador silencioso. Si sientes que necesitas más rondas antes de la real, con nuestros planes tienes de 3 a 5 sesiones adicionales para calibrar tu narrativa y respuestas.',
    };
  }

  return {
    variant: 'c',
    buttonLabel: 'Toma lo que sí controlas · ver planes',
    ctaUrl,
    bodyHtml:
      'En una entrevista hay cosas que no vas a poder controlar. Tu preparación sí la controlas. Los planes te dan más sesiones bajo las mismas condiciones para que llegues sin sorpresas.',
    bodyText:
      'En una entrevista hay cosas que no vas a poder controlar. Tu preparación sí la controlas. Los planes te dan más sesiones bajo las mismas condiciones para que llegues sin sorpresas.',
  };
}
