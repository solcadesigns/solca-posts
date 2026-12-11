/**
 * Correos de campaña a la lista propia (KV EMAILS) por el stream `broadcast` de Postmark · 11 dic 2026.
 *
 * Textos aprobados por Oscar: estrategia-linkedin/lanzamiento-ene-2027/correos.md (fuera del repo del sitio).
 * Aquí solo se convierten a HTML y texto plano; no se reescriben. Si el archivo cambia, se actualiza aquí.
 * El endpoint que los envía es /api/campana-correo (ver _docs/CAMPANAS_CORREO.md).
 *
 * Medición:
 * - Tag de Postmark = id de la campaña (aperturas y clics por tag en el reporte semanal, email_health).
 * - Enlaces al sitio con utm_source=email&utm_medium=broadcast&utm_campaign=<campaña>&utm_content=<enlace>.
 * - Enlace a Hotmart con sck=broadcast-<campaña>-<enlace> y src con el mismo valor (Hotmart no guarda utm;
 *   lib/hotmart-origen.ts).
 *
 * Baja: `{{{ pm:unsubscribe }}}` en HTML y texto. Postmark lo reemplaza por su enlace de baja en mensajes del stream
 * broadcast también sin plantilla ("You can add an unsubscribe placeholder in the HTML and Plain Text copy of your
 * message", https://postmarkapp.com/support/article/1208-how-to-add-an-unsubscribe-link, leído 11 dic 2026); si
 * faltara, Postmark agrega uno al pie. La baja queda en las supresiones del stream y collectLeadBase la excluye.
 */

import { CURSO_HOTMART_ID } from './simulator-oferta';

export const CAMPANAS_IDS = ['lanzamiento-ene-2027-comparar', 'lanzamiento-ene-2027-curso'] as const;
export type CampanaId = (typeof CAMPANAS_IDS)[number];

export const CAMPANA_FROM = 'Oscar Solís <hola@solcaciencia.com>';

export function esCampanaId(v: string | null): v is CampanaId {
  return v !== null && (CAMPANAS_IDS as readonly string[]).includes(v);
}

type Bloque =
  | { t: 'p'; texto: string }
  | { t: 'h'; texto: string } // subtítulo de una sección (negritas)
  | { t: 'ul'; items: string[] }
  | { t: 'boton'; etiqueta: string; url: string }
  | { t: 'nota'; texto: string }; // aviso en letra menor (límites de la herramienta)

export interface CampanaCorreo {
  id: CampanaId;
  asunto: string;
  preencabezado: string;
  /** true: no se envía a quien ya compró el curso (D1 hotmart_eventos). */
  excluirAlumnos: boolean;
  bloques: (origin: string) => Bloque[];
}

/** Enlace al sitio con los UTM de la campaña. */
export function urlSitio(origin: string, path: string, campana: CampanaId, content: string): string {
  const q = new URLSearchParams({ utm_source: 'email', utm_medium: 'broadcast', utm_campaign: campana, utm_content: content });
  return `${origin}${path}?${q.toString()}`;
}

/**
 * HotLink del curso con sck y src (Hotmart no guarda utm). Va el mismo valor en los dos: el reporte semanal toma
 * sck primero y src si no llega (lib/hotmart-origen.ts); el HotLink puede quitar los guiones de src.
 */
export function urlCursoHotmart(campana: CampanaId, content: string): string {
  const v = `broadcast-${campana}-${content}`;
  return `https://go.hotmart.com/${CURSO_HOTMART_ID}?sck=${v}&src=${v}`;
}

export const CAMPANAS: Record<CampanaId, CampanaCorreo> = {
  'lanzamiento-ene-2027-comparar': {
    id: 'lanzamiento-ene-2027-comparar',
    asunto: '¿Tu CV muestra lo que pide la vacante?',
    preencabezado: 'Compáralo gratis antes de postularte.',
    excluirAlumnos: false,
    bloques: (origin) => [
      { t: 'p', texto: 'Hola:' },
      {
        t: 'p',
        texto:
          'Si este enero vas a postularte a vacantes en farma o en una CRO (organización de investigación por contrato), antes de enviar tu CV conviene responder una pregunta: ¿cuántos de los requisitos indispensables de esa vacante aparecen escritos en tu CV?',
      },
      {
        t: 'p',
        texto: 'A veces la experiencia sí está, pero el CV no la nombra como la vacante la pide. Para revisarlo tenemos dos herramientas.',
      },
      { t: 'h', texto: 'Comparar tu CV con una vacante (gratis)' },
      {
        t: 'p',
        texto:
          'Pegas la vacante y subes tu CV. Te mostramos qué requisitos indispensables aparecen en tu CV, cuáles aparecen en parte y cuáles no aparecen. Si un requisito no tiene una frase de tu CV que lo respalde, no cuenta como cumplido.',
      },
      { t: 'boton', etiqueta: 'Comparar mi CV', url: urlSitio(origin, '/comparar-cv/', 'lanzamiento-ene-2027-comparar', 'comparar') },
      { t: 'h', texto: 'CV a la medida ($119 MXN, IVA incluido, pago único)' },
      {
        t: 'p',
        texto:
          'Con una vacante que te interese, te enviamos por correo tu CV redactado para ella, en Word editable y en español o inglés según la vacante, con un resumen de qué requisitos cumples, cuáles en parte y cuáles no. No agrega experiencia que no diste: lo que falta queda marcado como "no cumple".',
      },
      { t: 'boton', etiqueta: 'Ver CV a la medida', url: urlSitio(origin, '/cv-a-la-medida/', 'lanzamiento-ene-2027-comparar', 'cvm') },
      {
        t: 'nota',
        texto: 'Las dos usan inteligencia artificial y pueden equivocarse, así que revisa el resultado antes de enviarlo. No garantizan entrevistas.',
      },
    ],
  },
  'lanzamiento-ene-2027-curso': {
    id: 'lanzamiento-ene-2027-curso',
    asunto: 'CV, LinkedIn y entrevistas para la industria, en un solo curso',
    preencabezado: '61 lecciones en video, con plantilla de CV y banco de preguntas.',
    excluirAlumnos: true,
    bloques: (origin) => [
      { t: 'p', texto: 'Hola:' },
      {
        t: 'p',
        texto:
          'Pasar de la academia a la industria pide varias piezas a la vez: un CV que se lea como de industria, un perfil de LinkedIn que lo respalde y entrevistas con preguntas distintas a las que solemos responder en la academia.',
      },
      {
        t: 'p',
        texto: 'El curso De la ciencia a la industria: CV, LinkedIn y entrevistas en farma y CRO las trabaja en orden, con ejercicios:',
      },
      {
        t: 'ul',
        items: [
          '61 lecciones en video: unas 2.5 horas de video y 9 horas de actividades si sigues los módulos principales y una ruta profesional.',
          'Rutas para investigación clínica, MSL, Project Management clínico, farmacovigilancia y consultoría.',
          'Cuaderno de trabajo, plantilla de CV, tablero para tus postulaciones y banco de preguntas de entrevista por área.',
          'Un plan de búsqueda de empleo de 12 semanas.',
        ],
      },
      { t: 'p', texto: '$999.92 MXN, IVA incluido. Tienes 30 días desde tu compra para solicitar el reembolso en Hotmart.' },
      { t: 'boton', etiqueta: 'Ver el curso', url: urlCursoHotmart('lanzamiento-ene-2027-curso', 'boton') },
      { t: 'p', texto: 'Si prefieres empezar por una vacante concreta, compara gratis tu CV con ella:' },
      { t: 'boton', etiqueta: 'Comparar mi CV', url: urlSitio(origin, '/comparar-cv/', 'lanzamiento-ene-2027-curso', 'comparar') },
      {
        t: 'nota',
        texto:
          'El curso ofrece herramientas y metodología para preparar tu candidatura; no garantiza entrevistas ni ofertas de empleo. Las lecciones usan narración generada con inteligencia artificial.',
      },
    ],
  },
};

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Paleta con contraste AA sobre blanco: texto #1f2937 (14.7:1), nota #4b5563 (7.6:1), botón blanco sobre #0b5d56 (7.6:1).
const FONT = "font-family:Arial,Helvetica,sans-serif;";
const P = `margin:0 0 16px 0;${FONT}font-size:16px;line-height:1.55;color:#1f2937;`;

function bloqueHtml(b: Bloque): string {
  switch (b.t) {
    case 'p':
      return `<p style="${P}">${esc(b.texto)}</p>`;
    case 'h':
      return `<p style="margin:24px 0 8px 0;${FONT}font-size:17px;line-height:1.4;font-weight:bold;color:#1f2937;">${esc(b.texto)}</p>`;
    case 'ul':
      return `<ul style="margin:0 0 16px 0;padding:0 0 0 22px;">${b.items
        .map((i) => `<li style="margin:0 0 8px 0;${FONT}font-size:16px;line-height:1.55;color:#1f2937;">${esc(i)}</li>`)
        .join('')}</ul>`;
    case 'boton':
      // Botón "a prueba de balas": tabla con fondo + enlace con padding (Outlook respeta el bgcolor de la celda).
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px 0;"><tr><td bgcolor="#0b5d56" style="border-radius:6px;background-color:#0b5d56;"><a href="${esc(
        b.url,
      )}" target="_blank" style="display:inline-block;padding:12px 22px;${FONT}font-size:16px;font-weight:bold;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:6px;">${esc(b.etiqueta)}</a></td></tr></table>`;
    case 'nota':
      return `<p style="margin:8px 0 16px 0;${FONT}font-size:14px;line-height:1.5;color:#4b5563;">${esc(b.texto)}</p>`;
  }
}

function bloqueTexto(b: Bloque): string {
  switch (b.t) {
    case 'p':
    case 'h':
    case 'nota':
      return b.texto;
    case 'ul':
      return b.items.map((i) => `- ${i}`).join('\n');
    case 'boton':
      return `${b.etiqueta}: ${b.url}`;
  }
}

export interface CorreoArmado {
  subject: string;
  htmlBody: string;
  textBody: string;
}

/** Arma asunto, HTML y texto plano de una campaña. `origin` = siteOrigin(env). */
export function armarCorreo(campana: CampanaCorreo, origin: string): CorreoArmado {
  const bloques = campana.bloques(origin);
  const privacidad = urlSitio(origin, '/privacidad', campana.id, 'privacidad');
  const porQue = 'Recibes este correo porque diste permiso para recibir novedades de Solca Ciencia en un formulario del sitio.';

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(campana.asunto)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f3f4f6;">${esc(campana.preencabezado)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f3f4f6;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border-radius:8px;">
<tr><td style="padding:28px 28px 8px 28px;">
${bloques.map(bloqueHtml).join('\n')}
<p style="margin:24px 0 0 0;${FONT}font-size:16px;line-height:1.5;color:#1f2937;">Oscar Solís, PhD<br>Solca Ciencia</p>
</td></tr>
<tr><td style="padding:20px 28px 28px 28px;border-top:1px solid #e5e7eb;">
<p style="margin:0 0 8px 0;${FONT}font-size:13px;line-height:1.5;color:#4b5563;">${esc(porQue)}</p>
<p style="margin:0;${FONT}font-size:13px;line-height:1.5;color:#4b5563;"><a href="${esc(privacidad)}" target="_blank" style="color:#0b5d56;text-decoration:underline;">Aviso de privacidad</a> &middot; <a href="{{{ pm:unsubscribe }}}" style="color:#0b5d56;text-decoration:underline;">Darte de baja de estos correos</a></p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const text = [
    ...bloques.map(bloqueTexto),
    'Oscar Solís, PhD\nSolca Ciencia',
    '---',
    porQue,
    `Aviso de privacidad: ${privacidad}`,
    'Darte de baja de estos correos: {{{ pm:unsubscribe }}}',
  ].join('\n\n');

  return { subject: campana.asunto, htmlBody: html, textBody: text };
}

// ──────────────────────────────────────────────────────────────────────────────
// Alumnos del curso (para no ofrecerles el curso)
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Qué fila de hotmart_eventos es una compra del curso. El código no guarda el id numérico del producto en Hotmart
 * (solo el HotLink B104495115T, que no es ese id), así que se reconoce por nombre: contiene "ciencia a la industria"
 * (curso V2.0) o "curso" (por si quedan ventas con el nombre anterior). Los títulos de los libros en
 * _docs/HOTMART_DESCRIPTIONS_2026_08.md y simulator-defaults.ts no llevan ninguna de las dos. El nombre real en
 * Hotmart no se verificó contra D1 de producción: el dry_run lo muestra en
 * `alumno_check.productos` (cuál cuenta como curso y cuál no) antes de enviar. Opcional: CURSO_HOTMART_PRODUCT_ID
 * (env, uno o varios ids separados por coma) también cuenta como curso.
 *
 * Compra = evento PURCHASE_APPROVED o PURCHASE_COMPLETE (misma regla que encuesta-curso.ts: compra aprobada).
 * Quien pidió reembolso después también queda fuera: ya conoció el curso.
 */
const CURSO_COND = `(lower(producto) LIKE '%ciencia a la industria%' OR lower(producto) LIKE '%curso%' OR producto_id IN (SELECT value FROM json_each(?1)))`;
const COMPRA_COND = `evento IN ('PURCHASE_APPROVED', 'PURCHASE_COMPLETE')`;

export interface AlumnosCurso {
  hashes: Set<string>; // sha256(lower(trim(email))) de compradores del curso
  compras_sin_hash: number; // compras del curso anteriores al 30 oct 2026 (sin comprador_hash): no se pueden excluir
  productos: Array<{ producto: string | null; producto_id: number | null; compradores: number; cuenta_como_curso: boolean }>;
}

export function cursoProductIds(env: Record<string, unknown>): number[] {
  return String(env.CURSO_HOTMART_PRODUCT_ID ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Lanza si D1 falla: quien llama decide (envío real del curso bloqueado; dry_run lo reporta). */
export async function compradoresCurso(db: D1Database, productIds: number[]): Promise<AlumnosCurso> {
  const ids = JSON.stringify(productIds);
  const [h, sinHash, prods] = await db.batch([
    db.prepare(`SELECT DISTINCT comprador_hash AS h FROM hotmart_eventos WHERE ${COMPRA_COND} AND comprador_hash IS NOT NULL AND ${CURSO_COND}`).bind(ids),
    db.prepare(`SELECT COUNT(DISTINCT transaccion) AS n FROM hotmart_eventos WHERE ${COMPRA_COND} AND comprador_hash IS NULL AND ${CURSO_COND}`).bind(ids),
    db
      .prepare(
        `SELECT producto, producto_id, COUNT(DISTINCT COALESCE(comprador_hash, transaccion)) AS compradores,
                MAX(CASE WHEN ${CURSO_COND} THEN 1 ELSE 0 END) AS curso
           FROM hotmart_eventos WHERE ${COMPRA_COND} GROUP BY producto, producto_id ORDER BY compradores DESC`,
      )
      .bind(ids),
  ]);
  const hashes = new Set<string>();
  for (const r of (h.results ?? []) as Array<{ h: string | null }>) if (r.h) hashes.add(r.h.toLowerCase());
  return {
    hashes,
    compras_sin_hash: Number((sinHash.results?.[0] as { n?: number } | undefined)?.n ?? 0),
    productos: ((prods.results ?? []) as Array<{ producto: string | null; producto_id: number | null; compradores: number; curso: number }>).map((r) => ({
      producto: r.producto,
      producto_id: r.producto_id,
      compradores: Number(r.compradores) || 0,
      cuenta_como_curso: Number(r.curso) === 1,
    })),
  };
}
