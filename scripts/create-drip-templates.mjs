#!/usr/bin/env node
/**
 * scripts/create-drip-templates.mjs · 4 ago 2026
 *
 * Crea (o actualiza) los 8 templates del drip de bienvenida Postmark:
 *   drip-cv-d3, drip-cv-d7, drip-cv-d12, drip-cv-d20,
 *   drip-quiz-d3, drip-quiz-d7, drip-quiz-d12, drip-quiz-d20.
 *
 * Referencia de copy: _docs/DRIP_BIENVENIDA_POSTMARK.md
 * Referencia de mecánica: src/pages/api/drip-tick.ts
 *
 * Uso:
 *   POSTMARK_SERVER_TOKEN=<token> node scripts/create-drip-templates.mjs
 *
 * El token es el SERVER token (no account token). Se saca de:
 *   https://account.postmarkapp.com/servers/20030569/credentials
 *
 * Idempotente: si el alias ya existe, hace EDIT (PUT) en vez de POST.
 * --dry-run: no escribe; compara cada plantilla en Postmark con la del repo.
 * --only <alias>: sube (o compara, con --dry-run) solo esa plantilla.
 * --print <alias>: imprime Subject, TextBody y HtmlBody de esa plantilla sin token ni red.
 *
 * Merge tags que espera cada template (los envía drip-tick.ts):
 *   {{first_name}}   — primer nombre (puede venir vacío)
 *   {{role_label}}   — solo track quiz: "Medical Science Liaison", etc.
 *   {{role_slug}}    — solo track quiz: "msl", "cra", "pm"
 *   {{book_title}}   — solo track quiz: título del libro del rol (src/lib/libros.ts, 30 oct 2026)
 *   {{book_url}}     — solo track quiz: landing del libro del rol con UTM
 *   {{site_origin}}  — https://solcaciencia.com
 *   {{unsub_url}}    — URL absoluto al kill switch, firmado con HMAC
 */

const API = 'https://api.postmarkapp.com';
const TOKEN = process.env.POSTMARK_SERVER_TOKEN;
const DRY_RUN = process.argv.includes('--dry-run');
const PRINT_ALIAS = process.argv.includes('--print') ? process.argv[process.argv.indexOf('--print') + 1] : null;
const ONLY_ALIAS = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;

if (!TOKEN && !PRINT_ALIAS) {
  console.error('ERROR: POSTMARK_SERVER_TOKEN no está en env.');
  console.error('Uso: POSTMARK_SERVER_TOKEN=<token> node scripts/create-drip-templates.mjs');
  console.error('Sacar token de: https://account.postmarkapp.com/servers/20030569/credentials');
  process.exit(1);
}

// ── Copy · Track CV ──────────────────────────────────────────────────

const dripCvD3 = {
  alias: 'drip-cv-d3',
  name: 'Drip CV · día 3 · el error más común',
  subject: 'El error más común en CVs a pharma LATAM',
  textBody: `Hola {{first_name}},

Tres días después de mandar tu CV a Solca Ciencia. Va una observación breve.

El error que más veo en CVs que apuntan a industria pharma LATAM: la sección de experiencia describe lo que hiciste como investigador, académico o estudiante, pero no traduce el output a lo que la industria compra.

Ejemplo: "Publiqué 3 artículos indexados" es dato de academia. Lo que industria pharma busca es: "generé evidencia sobre X en Y personas y presenté los resultados en formato de decisión ejecutiva a Z audiencia".

Esta semana, si tienes 20 minutos, agarra tu CV y traduce tus experiencias al lenguaje pharma.

Con el CV traducido, la siguiente prueba llega rápido: "cuéntame de ti". Es la pregunta más sencilla de la entrevista y la que más se improvisa. En el simulador la puedes ensayar junto con otras 4 de una llamada inicial; la primera sesión no tiene costo → https://solcaciencia.com/simulador-entrevistas/?utm_source=email&utm_medium=drip-cv&utm_campaign=drip-cv-d3&utm_content=simulador

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}
Sigues suscrito al newsletter Solca Insight aparte.`,
};

const dripCvD7 = {
  alias: 'drip-cv-d7',
  name: 'Drip CV · día 7 · filtros ATS',
  subject: 'Tres ajustes de CV para pasar filtros ATS',
  textBody: `{{first_name}},

Una semana. Si estas aplicando activamente a vacantes, tu CV probablemente ya pasó por 1-2 filtros ATS. Estos filtros no son mágicos, pero sí son literales: hacen match entre palabras del posting y palabras del CV.

Tres ajustes que sí pueden impactar inmediatamente:

1. Poner el título exacto de la vacante en tu headline (a menos que no puedas defenderlo).
2. Incluir las habilidades solicitadas textualmente del posting.
3. Verificar que tu PDF sea seleccionable (no imagen escaneada). Los ATS cada vez son mejores, pero no te arriesgues a que no pueda leer imágenes.

Ajustar el CV para el ATS tiene una ventaja: puedes revisarlo tú. La entrevista no; es difícil notar tus propios puntos ciegos mientras hablas. Si ya tienes entrevista, el reporte del simulador te muestra cómo se lee tu respuesta desde el otro lado de la mesa. La primera sesión no tiene costo → https://solcaciencia.com/simulador-entrevistas/?utm_source=email&utm_medium=drip-cv&utm_campaign=drip-cv-d7&utm_content=simulador

Si aún no sabes a qué rol apuntar, el quiz de rol te lo dice en unos minutos → https://solcaciencia.com/quiz-rol/?utm_source=email&utm_medium=drip-cv&utm_campaign=drip-cv-d7&utm_content=quiz

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const dripCvD12 = {
  alias: 'drip-cv-d12',
  name: 'Drip CV · día 12 · pitch curso',
  subject: 'De la ciencia a la industria: CV, LinkedIn y entrevistas',
  textBody: `{{first_name}},

Si llevas meses enviando tu CV y no recibes respuesta, quizá necesitas revisar cómo presentas tu experiencia.

En el curso «De la ciencia a la industria» aprenderás a:

- Organizar tu trayectoria y presentar tus logros con claridad y evidencias.
- Preparar tu perfil de LinkedIn y contactar profesionales del sector.
- Practicar preguntas técnicas y conductuales de entrevista.
- Diseñar un plan de búsqueda de empleo de 12 semanas.

Son 61 lecciones en video, con cuaderno de trabajo y plantilla de CV.

Precio: $999.92 MXN, IVA incluido. Tienes 30 días para solicitar tu reembolso en Hotmart.

Ver el curso → https://go.hotmart.com/B104495115T?src=drip-cv-d12

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const dripCvD20 = {
  alias: 'drip-cv-d20',
  name: 'Drip CV · día 20 · cierre',
  subject: 'Por qué construí Solca Ciencia (y qué sigue si el CV no es el bloqueo)',
  textBody: `{{first_name}},

Veinte días. Este es el último email de mi secuencia de bienvenida.

Construí Solca Ciencia porque, después de años de ver el mismo patrón: gente talentosa que se quedaba fuera no por falta de fondo científico, sino por no saber traducir su perfil al lenguaje que la industria busca.

Los recursos existen, pero fragmentados, mal etiquetados, escritos para gente que ya está adentro. Solca Ciencia intenta cerrar esa brecha con contenido directo, herramientas gratis (revisar CV, quiz de rol, simulador entrevistas), así como herramientas premium, cursos y guías pagadas cuando quieres profundizar.

Si el CV no es tu bloqueo real, aquí lo que puede serlo y con qué recurso lo atacas:

- No sabes qué rol te queda: {{site_origin}}/quiz-rol
- Sabes el rol pero no tienes práctica de entrevista: {{site_origin}}/simulador-entrevistas
- El bloqueo es de red / contactos: revisa los posts de LinkedIn en el blog ({{site_origin}}/blog).

Si algo de todo esto te ha servido, contéstame este email y dime qué. Leo todas las respuestas.

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

// ── Copy · Track Quiz ────────────────────────────────────────────────

const dripQuizD3 = {
  alias: 'drip-quiz-d3',
  name: 'Drip Quiz · día 3 · profundizar en el rol',
  subject: 'Tu rol asignado por el quiz: {{role_label}}. Aquí más contexto.',
  textBody: `{{first_name}},

Tres días desde que hiciste el quiz. El rol que más se ajusta a tu perfil fue {{role_label}}.

Un rol no es un título. Es una decisión diaria sobre en qué invertir tu tiempo. {{role_label}} implica un tipo específico de trabajo que quizás no viste en la descripción corta del resultado del quiz.

Escribí guías introductorias para cinco roles comunes en la industria pharma con las que puedes iniciar tu camino. Cada guía incluye información para iniciar tu formación y prepararte para adaptar y transformar tus habilidades a lo que cada rol necesita.

La guía de tu rol, {{book_title}}: {{book_url}}

Las de los otros roles están en {{site_origin}}/#libros

Si después de leerla el rol no te queda tan bien como el quiz sugirió, es información valiosa. El quiz es una hipótesis; la guía es el reality check.

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const dripQuizD7 = {
  alias: 'drip-quiz-d7',
  name: 'Drip Quiz · día 7 · rutas de entrada',
  subject: 'Tres rutas realistas para entrar a pharma en LATAM',
  textBody: `{{first_name}},

Una semana. Te comparto tres posibles rutas de entrada realistas a pharma en LATAM:

1. Directa · aplicar a vacantes junior o entry-level en empresas que sí anuncian vacantes sin experiencia previa en industria.
2. Adyacente · entrar primero a un rol vecino (Regulatory, Medical Affairs Coordinator, In-house CRA según el caso) y transicionar en 12-18 meses.
3. Vía posgrado · si la ruta directa no está funcionando, un MBA con enfoque salud o una maestría o diplomado específico del rol puede desbloquear la ventana de entrada, pero es una inversión de tiempo y dinero que hay que justificar. Asegúrate de crecer tu red de contactos en estas etapas.

Qué ruta te queda depende de: tu formación, tu geografía, tu inglés, tu tolerancia a viajar, y tu urgencia financiera. Cada camino es diferente y no hay camino malo.

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const dripQuizD12 = {
  alias: 'drip-quiz-d12',
  name: 'Drip Quiz · día 12 · pitch libro del rol',
  subject: 'El libro de {{role_label}} está listo si sigue en tu radar',
  textBody: `{{first_name}},

Doce días. Si {{role_label}} sigue en tu radar como opción real, y estás juntando información para preparar aplicación o entrevista, tengo un recurso específico para ti.

Como te comenté hace unos días, hice un libro dedicado al rol {{role_label}} con:

- Radiografía del rol en LATAM.
- Fundamentos teóricos, lenguaje clave, el día a día operativo del rol.
- Preparación para aplicar a vacantes y para la entrevista.
- Las herramientas de IA que se utilizan en el rol.

Precio: MXN $599 con IVA incluido. En Hotmart, entrega inmediata, garantía 15 días.

{{book_title}}: {{book_url}}

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const dripQuizD20 = {
  alias: 'drip-quiz-d20',
  name: 'Drip Quiz · día 20 · cierre + cupón',
  subject: 'Último email · cupón BIENVENIDA50 para tu libro',
  textBody: `{{first_name}},

Veinte días. Este es el último email de la secuencia de bienvenida.

El quiz te asignó {{role_label}}. Ese resultado es una imagen del perfil que podrías disfrutar más; tu resultado no está basado en lo que te hará ganar más dinero, en lo que puede ser más fácil o el que más vacantes publica. Es decir, es el rol para el que posiblemente tengas mayor vocación.

Puedes encontrarlo en nuestra página. Te comparto un cupón de descuento para que puedas iniciar tu camino a tu siguiente éxito profesional (úsalo en el checkout).

Cupón: BIENVENIDA50

El libro de tu rol, {{book_title}}: {{book_url}}

Si algo de todo esto (quiz, blog, libros, contenido gratis) te ha servido, te agradecería recomendarlos.

Oscar

--
Solca Ciencia · {{site_origin}}
No quieres recibir más de estos: {{unsub_url}}`,
};

const TEMPLATES = [
  dripCvD3,
  dripCvD7,
  dripCvD12,
  dripCvD20,
  dripQuizD3,
  dripQuizD7,
  dripQuizD12,
  dripQuizD20,
];

// ── HTML wrap · el mismo para todos los templates ────────────────────
// Convierte TextBody a HTML mínimo con estilo Solca. Preserva merge tags.

function textToHtml(text) {
  // Escape HTML except merge tags {{...}} y luego reconstruir.
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  // Cada bloque de dos+ saltos = párrafo; los saltos internos se preservan con <br>.
  const paragraphs = escaped.split(/\n{2,}/).map((block) => {
    const withBreaks = block.trim().replace(/\n/g, '<br>\n');
    // Auto-link para líneas que sean URLs completas o merge tag unsub_url.
    const linked = withBreaks
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#0ea5e9;">$1</a>')
      .replace(/{{site_origin}}(\/[^\s<]*)?/g, (match) => `<a href="${match}" style="color:#0ea5e9;">${match}</a>`)
      .replace(/{{unsub_url}}/g, '<a href="{{unsub_url}}" style="color:#0ea5e9;">{{unsub_url}}</a>')
      .replace(/{{book_url}}/g, '<a href="{{book_url}}" style="color:#0ea5e9;">{{book_url}}</a>');
    return `<p style="margin:0 0 16px;">${linked}</p>`;
  });
  return paragraphs.join('\n');
}

function wrapHtml(bodyHtml, subject) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:32px 28px;max-width:560px;">
          <tr>
            <td style="font-size:15px;line-height:1.6;color:#334155;">
${bodyHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── HTTP helpers ─────────────────────────────────────────────────────

async function pmFetch(path, method, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'X-Postmark-Server-Token': TOKEN,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.Message ?? res.statusText;
    throw new Error(`Postmark ${method} ${path} → ${res.status}: ${msg}`);
  }
  return data;
}

async function findTemplateIdByAlias(alias) {
  // GET /templates?count=100&offset=0 devuelve lista; buscamos por Alias
  let offset = 0;
  const count = 100;
  while (true) {
    const data = await pmFetch(`/templates?count=${count}&offset=${offset}`, 'GET');
    const found = (data.Templates ?? []).find((t) => t.Alias === alias);
    if (found) return found.TemplateId;
    if ((data.Templates ?? []).length < count) return null;
    offset += count;
  }
}

async function upsertTemplate(tpl) {
  const html = wrapHtml(textToHtml(tpl.textBody), tpl.subject);
  const payload = {
    Name: tpl.name,
    Alias: tpl.alias,
    Subject: tpl.subject,
    HtmlBody: html,
    TextBody: tpl.textBody,
    TemplateType: 'Standard',
  };

  const existingId = await findTemplateIdByAlias(tpl.alias);
  if (DRY_RUN) {
    // Solo lectura: compara lo que está en Postmark con lo que se subiría, ignorando el
    // cambio go.hotmart.com → pay.hotmart.com (23 oct 2026). Si algo más difiere, alguien
    // editó la plantilla en Postmark y subirla borraría ese cambio.
    if (!existingId) return console.log(`  · nueva    ${tpl.alias} (no existe en Postmark)`);
    const live = await pmFetch(`/templates/${existingId}`, 'GET');
    const norm = (x) => String(x ?? '').replace(/https:\/\/(go|pay)\.hotmart\.com\/(R105710415P|Y105718405Y|U105724060O)(\?dp=1)?/g, 'HOTMART_$2').replace(/\s+/g, ' ').trim();
    const difs = ['Subject', 'TextBody', 'HtmlBody'].filter((k) => norm(live[k]) !== norm(payload[k]));
    const viejos = (String(live.TextBody ?? '') + String(live.HtmlBody ?? '')).match(/go\.hotmart\.com\/(R105710415P|Y105718405Y|U105724060O)/g)?.length ?? 0;
    console.log(`  ${difs.length ? '✗ DIFIERE ' : '✓ igual   '} ${tpl.alias}${difs.length ? ' en ' + difs.join(', ') : ''} · enlaces go a cambiar: ${viejos}`);
    return;
  }
  if (existingId) {
    await pmFetch(`/templates/${existingId}`, 'PUT', payload);
    console.log(`  ✓ updated  ${tpl.alias} (id ${existingId})`);
  } else {
    const created = await pmFetch('/templates', 'POST', payload);
    console.log(`  ✓ created  ${tpl.alias} (id ${created.TemplateId})`);
  }
}

// ── main ─────────────────────────────────────────────────────────────

async function main() {
  if (PRINT_ALIAS) {
    const tpl = TEMPLATES.find((t) => t.alias === PRINT_ALIAS);
    if (!tpl) throw new Error(`alias desconocido: ${PRINT_ALIAS}`);
    console.log(JSON.stringify({ Subject: tpl.subject, TextBody: tpl.textBody, HtmlBody: wrapHtml(textToHtml(tpl.textBody), tpl.subject) }));
    return;
  }
  const lista = ONLY_ALIAS ? TEMPLATES.filter((x) => x.alias === ONLY_ALIAS) : process.argv.includes('--only') ? [] : TEMPLATES;
  if (!lista.length) throw new Error(`--only: alias desconocido: ${ONLY_ALIAS}`);
  console.log(`Postmark server: querying...`);
  const server = await pmFetch('/server', 'GET');
  console.log(`Postmark server: ${server.Name} (id ${server.ID})`);
  console.log(`${DRY_RUN ? 'Comparando (solo lectura)' : 'Upserting'} ${lista.length} drip templates:`);
  for (const tpl of lista) {
    try {
      await upsertTemplate(tpl);
    } catch (err) {
      console.error(`  ✗ ${tpl.alias}: ${err.message}`);
    }
  }
  console.log('Done. Verifica en https://account.postmarkapp.com/servers/20030569/templates');
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
