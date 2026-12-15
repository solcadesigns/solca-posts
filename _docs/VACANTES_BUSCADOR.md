# Buscador de vacantes · solcaciencia.com/vacantes

Arranque: 22 oct 2026. Lanzamiento parcial: vie 30 oct 2026 (newsletter de vacantes). Lanzamiento completo: vie 27 nov 2026.

## Qué es

Un buscador de vacantes de industria farmacéutica, CROs y medtech en México, Brasil, Argentina, Colombia, Chile, Perú y España. Se actualiza desde los portales oficiales de empleo de cada empresa: las fuentes Workday, los lunes; las demás, a diario (ver "Ritmo de lectura").

Cada vacante enlaza a la oferta original. Según el rol, también lleva al Simulador de Entrevistas, con el módulo del rol ya elegido, y al analizador de CV.

Reemplaza la captura mensual manual de vacantes ([[vacantes-workflow-v2]] en la memoria de Claude). La tabla diaria acumula el historial que antes se capturaba a mano para el análisis semestral.

Inspiración: https://bertamunoz02.github.io/busqueda_empleo/. Su repositorio no tiene licencia, así que se tomó la idea y el código es propio.

## Piezas

| Pieza | Archivo |
|---|---|
| Fuentes (15 en la v1, todas Workday; plataformas en "Fuentes evaluadas" y "Portales propios en lugar de Workday") | `src/lib/vacantes-fuentes.ts` |

**Decisión de Oscar (14 dic 2026):** Sanofi e ICON se leen por sus páginas de localidad (`/location/...`), que su robots.txt permite y que publican en su sitemap; `/search-jobs/` sigue sin leerse. El criterio es el robots.txt tal como está escrito, por ruta. Pendiente: reevaluar Parexel y Takeda (excluidas el 23 oct) con este mismo criterio.
| Clasificación por rol y nivel (reglas sobre el título, sin IA) | `src/lib/vacantes-clasificar.ts` |
| Lector (worker `solca-vacantes`; cron diario 11:00 UTC y cron de Workday los lunes cada hora de 11:20 a 23:20 UTC) | `workers/vacantes/index.ts`, `workers/vacantes/plataformas.ts`, `workers/vacantes/wrangler.jsonc` |
| Pruebas offline | `scripts/test-vacantes-*.mjs` (fixtures recortadas de respuestas reales en `scripts/fixtures/`) |
| Prueba real de solo lectura de una fuente (sin D1) | `node scripts/probar-vacantes-fuente.mjs <id> [n\|todas]` |
| Tablas D1 `vacantes`, `vacantes_corridas`, `vacantes_eventos` | `migrations/0004_vacantes.sql` |
| Página | `src/pages/vacantes.astro` |
| Medición | `src/pages/api/vacantes-evento.ts`, `page_viewed` con `page='vacantes'`, sección `vacantes` de `/api/weekly-report` |

## Fuentes evaluadas (23 oct 2026)

Lista tomada de la herramienta de referencia. Para cada empresa se revisó si su portal oficial se puede leer (`robots.txt`) y si tiene vacantes en los 7 países.

| Empresa | Plataforma | Estado | Vacantes en los 7 países (23 oct) |
|---|---|---|---|
| IQVIA, ICON, Fortrea, Pfizer, MSD, Novartis, AstraZeneca, Sanofi, Roche, GSK, Amgen, Viatris, BMS, Almirall, Medtronic | Workday (ICON, Novartis, AstraZeneca, Sanofi y Roche, en su portal propio desde el 14 dic; IQVIA, Fortrea y GSK, desde el 15 dic) | Activas desde el 22 oct | Ver `vacantes_diario` |
| Eli Lilly | Workday (detrás de su portal Phenom) | Agregada | 19 |
| Merck KGaA (EMD) | Phenom | Agregada | 54 |
| Thermo Fisher (PPD) | Phenom | Agregada. Su sitio Workday prohíbe la lectura en `robots.txt`; su portal público la permite. | ~360 en el listado |
| Gilead, Rovi, Regeneron, Ipsen, Lonza, Sartorius | Workday | Agregadas | 2, 25, 10, 13, 6, 5 |
| Evotec, Ferring | Workday | Sin vacantes en los 7 países; se pueden sumar si abren | 0 |
| Labcorp | Phenom | Sin vacantes en los 7 países | 0 |
| Parexel, Takeda | Radancy | **Excluidas:** su `robots.txt` prohíbe `/search-jobs/`. Parexel se reincluye el 2 dic 2026 por su Workday (ver "Fuentes evaluadas y excluidas") | — |
| Medpace | Jibe (`careers.medpace.com/api/jobs`) | **Agregada 24 oct 2026.** Filtro `?country=`, descripción en el listado; robots pide 5 s entre peticiones | 35 (MX, BR, AR, ES) |
| BioMarin | Jobvite (`jobs.jobvite.com/biomarin`) | **Agregada 24 oct 2026.** Lista en una página, ficha con JSON-LD | 1 (BR) |
| Trinity Life Sciences | Workday | **Agregada 24 oct 2026** (primera consultora) | 1 (MX) |
| ZS, Accenture | iCIMS / propio | **Excluidas:** robots.txt prohíbe la lectura (ZS publica en careers-zs.icims.com) | — |

**Regla:** el lector revisa el `robots.txt` de cada fuente en cada corrida. Si una fuente lo prohíbe, se salta y queda registrada con error en `vacantes_corridas`.

**Fichas de Phenom:** se piden de una en una, con pausa de 400 ms y un reintento, porque el portal responde 410 si se le pide rápido.

## Fuentes evaluadas y excluidas (registro vivo)

Para responder preguntas repetidas ("¿por qué no está X?"). Una fila por empresa. El detalle de la evaluación del 2 dic 2026 (conteos por país, plataformas, laboratorios locales) está en [`FUENTES-NUEVAS-BUSCADOR-2026-12.txt`](FUENTES-NUEVAS-BUSCADOR-2026-12.txt).

**Regla general antes de agregar una fuente:**
1. Lee el `robots.txt` del host exacto que se va a consultar (no el del sitio corporativo) y prueba contra él las rutas exactas que pide el lector (`rutasDe` en `workers/vacantes/plataformas.ts`). Si una ruta queda bloqueada, la fuente no entra.
2. Revisa los términos de uso del portal. Si prohíben la lectura automática, la fuente no entra aunque el `robots.txt` lo permita.
3. Si el `robots.txt` no se puede leer (5xx, 429 o una página de desafío de Cloudflare), no hay permiso confirmado: la fuente no entra hasta leerlo. Desde el 2 dic 2026 el lector trata un 429 persistente como prohibido.
4. Nunca LinkedIn, agregadores ni bolsas (Computrabajo, OCC, Bumeran, vagas.com.br).

| Empresa | Fecha | Plataforma (host) | Decisión | Razón exacta | Cómo se verificó |
|---|---|---|---|---|---|
| Eli Lilly | 23 oct 2026 | Workday detrás de su portal Phenom (`lilly.wd115.myworkdayjobs.com`, sitio `LLY`) | Agregada | Su portal visible es Phenom, pero la API y la postulación son Workday, y ese `robots.txt` permite `/LLY/` (solo prohíbe `/refreshFacet/`). Es el precedente de leer el Workday cuando el portal de marca es otro. | `robots.txt` del host Workday, releído el 2 dic 2026: `Allow: /CMP/`, `/LLY/`, `/MAA/`; `Disallow: /refreshFacet/`. |
| Thermo Fisher (PPD) | 23 oct 2026 | Phenom (`jobs.thermofisher.com`) | Agregada por Phenom | Su sitio Workday prohíbe `/ThermoFisherCareers/` en `robots.txt`; el portal Phenom permite la lectura. Caso inverso al de Lilly. | `robots.txt` de ambos hosts. |
| Parexel | 23 oct 2026 | Radancy (`jobs.parexel.com`) | Excluida | El `robots.txt` de Radancy prohíbe `/search-jobs/`, la ruta de búsqueda. | `robots.txt` de `jobs.parexel.com` (commit 605af5e). |
| Parexel | 2 dic 2026 | Workday (`parexel.wd1.myworkdayjobs.com`, sitios `Parexel_External_Careers` y `Parexel_University_Career_Site`) | **Reincluida en configuración; pendiente de activar** (Workday responde 429 desde el 2 dic, ver "Lote 1") | La exclusión del 23 oct aplica al host de Radancy, no al Workday. El Workday es el sistema oficial de Parexel (su FAQ usa parexel@myworkday.com) y su `robots.txt` permite los dos sitios. Mismo caso que Lilly. El motivo del 23 oct sigue vigente para Radancy: no se lee `jobs.parexel.com`. | `robots.txt` leído el 2 dic 2026 (200): `Allow: /Parexel_External_Careers/`, `/Parexel_University_Career_Site/`; `Disallow: /refreshFacet/`. `robotsPermite` sobre las rutas `/wday/cxs/parexel/<sitio>/jobs` y `/job/x`: permitido. FAQ: https://jobs.parexel.com/faqs |
| Bayer | 2 dic 2026 | Workday (`bayer.wd103.myworkdayjobs.com`, sitio `Bayer_External_Career_Site`) | **Excluida por decisión de Oscar** | En la evaluación, el `robots.txt` respondió 429 con una página de desafío de Cloudflare, así que no se pudo confirmar el permiso. El lector anterior habría tomado ese 429 como "permitido". | Consulta del 2 dic 2026, 12:53. En una relectura de la misma tarde respondió 200 con `Allow: /Bayer_External_Career_Site/`: se puede reconsiderar si Oscar lo decide. |
| Takeda | 23 oct y 2 dic 2026 | Radancy (`jobs.takeda.com`) y Avature (`takeda.avature.net`) | Excluida | Radancy prohíbe `/search-jobs/`; el `robots.txt` de Avature dice `Disallow: /`. Su Workday no se encontró (404, 422 o sin respuesta). | `robots.txt` de ambos hosts. |
| AbbVie | 2 dic 2026 | Attrax, portal propio (`careers.abbvie.com`) | Excluida | `robots.txt`: `Disallow: /jobs?*`; la búsqueda va con parámetros. | `robots.txt` del portal. |
| PSI CRO | 2 dic 2026 | SmartRecruiters (`api.smartrecruiters.com`) | Excluida | El `robots.txt` de la API solo permite a LinkedInBot; para `*` dice `Disallow: /`. Se contó una vez para dimensionar (36 vacantes en los 7 países) y no se debe leer a diario. Solo entraría con permiso escrito de PSI o de SmartRecruiters. | `robots.txt` de `api.smartrecruiters.com`. |
| Ergomed (PrimeVigilance) | 2 dic 2026 | SmartRecruiters | Excluida | Misma regla que PSI: solo LinkedInBot. | Igual que PSI. |
| Syneos Health | 2 dic 2026 | Portal propio (Drupal) | Excluida | El listado responde 403 a lectores automáticos; no se encontró un Workday público. | Petición al listado de `syneoshealth.com/clinical-corporate-careers`. |
| Boston Scientific | 2 dic 2026 | Eightfold PCSX (`bostonscientific.eightfold.ai`) | Excluida | La API responde 403 "Not authorized for PCSX": está cerrada. Su SuccessFactors antiguo no se evaluó. | Petición a la API. |
| Sandoz | 2 dic 2026 | No identificada | Excluida por ahora | La página carga las vacantes con JavaScript y no se encontró la plataforma (probablemente Workday desde 2025; el tenant no apareció). | Revisión de `sandoz.com/careers/job-search` y pruebas de tenant. |
| Silanes, Sanfer, Liomont, PiSA (y Senosiain, Maypo) | 2 dic 2026 | Sin portal identificado | Excluidas | No tienen portal de empleo identificable desde su sitio: las rutas de bolsa de trabajo dieron 404 o 500, o el sitio no respondió. Probablemente publican solo en LinkedIn o bolsas, que no se leen por regla. | Rutas probadas desde el sitio de cada empresa. |
| Menarini | 2 dic 2026 | LinkedIn | Excluida | Publica en LinkedIn; regla: nunca LinkedIn. | `menarini.com/careers`. |
| ZS, Accenture | 24 oct 2026 | iCIMS / propio | Excluidas | `robots.txt` prohíbe la búsqueda. | `robots.txt` de `careers-zs.icims.com` y de accenture.com. |
| Labcorp | 23 oct 2026 | Phenom | Sin agregar | 0 vacantes en los 7 países. | Conteo del 23 oct. |
| Grifols | 3 dic 2026 | SuccessFactors CSB (`jobsearch.grifols.com`), listado por `/search/` | **Agregada** (farma de hemoderivados) | `robots.txt` permite `/search/` y `/job/`. Sus términos (los de grifols.com; el portal de empleo no enlaza otros) no prohíben la lectura automática, pero dicen que los enlaces de terceros solo pueden ir a la página de inicio salvo autorización escrita y prohíben reproducir el contenido. El buscador enlaza a cada vacante. **Decisión de Oscar (3 dic 2026): se usa, porque Solca no cobra por ver las vacantes.** | `robots.txt` (200) el 3 dic; términos: https://www.grifols.com/en/terms-of-use, apartado 7.2. |
| Boehringer Ingelheim | 3 dic 2026 | SuccessFactors CSB (`jobs.boehringer-ingelheim.com`), listado por `/sitemap.xml` | **Agregada** | `robots.txt` permite `/sitemap.xml` y `/job/`. Su búsqueda solo muestra las vacantes del idioma activo (en_US: 640 de 875), por eso se lee el sitemap. Términos de uso: el sitio corporativo respondió 403 al lector; no se pudieron leer y no se insistió. | `robots.txt` (200) el 3 dic; `jobRecordsFound` por idioma: en_US 640, de_DE 74, es_ES 62, pt_BR 24; sitemap 875. |
| Grünenthal (y Andrómaco) | 3 dic 2026 | SuccessFactors CSB (`careers.grunenthal.com`), listado por `/search/` | **Agregada** | `robots.txt` permite las rutas. Según la evaluación del 2 dic, Andrómaco (su filial en Chile) publica en este mismo portal: sus vacantes son las de Santiago. Las 8 fichas de Chile revisadas no nombran "Andrómaco", así que la empresa se muestra como Grünenthal y no hay una fuente aparte. Sus términos prohíben la reproducción no autorizada (cláusula general de derechos de autor), no la lectura automática. | `robots.txt` (200); términos: https://careers.grunenthal.com/content/TermsofUse/?locale=en_GB |
| Novo Nordisk | 3 dic 2026 | SuccessFactors CSB (`careers.novonordisk.com`), listado por `/search/` | **Agregada** | `robots.txt` permite las rutas. Su aviso legal (el que enlaza el portal) permite descargar el contenido "solo para uso personal y no comercial" y prohíbe reproducirlo. No prohíbe la lectura automática; el buscador muestra título, ubicación y enlace, pero la descripción se usa también en el cotejo de CV. **Decisión de Oscar (3 dic 2026): se usa, porque Solca no cobra por ver las vacantes.** | `robots.txt` (200); aviso: https://www.novonordisk.com/utils/disclaimer.html |
| Chiesi | 3 dic 2026 | SuccessFactors CSB (`careers.chiesi.com`), listado por `/search/` | **Agregada** | `robots.txt` permite las rutas. Sus términos autorizan usar el contenido para información interna y no prohíben la lectura automática. | `robots.txt` (200); términos: https://www.chiesi.com/en/website-terms-of-use.html |
| Servier | 3 dic 2026 | SuccessFactors CSB (`jobs.servier.com`) | **Excluida** | Su `robots.txt` permite las rutas, pero sus términos de uso piden usar el sitio sin "un robot u otro medio automatizado" para acceder a su contenido. Regla 2: los términos mandan aunque el `robots.txt` lo permita. Tenía 21 vacantes en los 7 países el 2 dic. | Términos: https://jobs.servier.com/content/Terms-of-Use-Servier/?locale=en_US |
| Normon, Esteve, Boston Scientific | 3 dic 2026 | SuccessFactors en su versión antigua (`career2/career5.successfactors.eu`) | Sin evaluar | No es el Career Site Builder: no tiene `/search/` ni sitemap con el mismo formato. Habría que evaluarla aparte. | Evaluación del 2 dic. |

## Lote 1 (2 dic 2026)

Aprobadas por Oscar: J&J, Abbott, BD, Worldwide Clinical Trials, Parexel, Siemens Healthineers, Stryker, Organon y Ferring. Bayer quedó fuera (ver tabla de arriba).

**Activas desde el lote 1 (en `FUENTES`):** Siemens Healthineers y Organon, por Phenom. Probadas en local el 2 dic hacia las 14:30 (hora del centro) con las funciones reales del worker (`robotsPermite`, `listar`, `detalle`), sin escribir en D1. Primera prueba (la tabla); una segunda, 2 min después, para medir CPU, listó 35 en Siemens. La evaluación de las 13:16 daba ES 15 en Siemens: los conteos cambian en el día. Su `alta` dice 2026-12-02: si se despliegan otro día, cámbiala a la fecha del despliegue.


| Fuente | Tipo | Listadas | MX | BR | AR | CO | CL | PE | ES | Sede en los 7 | Peticiones (listado / total) | Tiempo (listado / fichas) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Siemens Healthineers | medtech | 34 | 5 | 7 | 1 | 4 | 2 | 1 | 14 | 28 (ES 8: 6 vacantes de España son ubicación adicional) | 10 / 44 | 5.4 s / 30 s |
| Organon | farma | 10 | 5 | 2 | 0 | 0 | 0 | 0 | 3 | 8 | 9 / 19 | 10.9 s / 18.2 s |

- Las 45 tienen país objetivo y ficha con JSON-LD; ninguna falló. Las URL de la oferta original responden 200 (muestra de 4 por fuente).
- Duplicados: 34 grupos en 34 vacantes de Siemens y 10 en 10 de Organon; ningún título repetido.
- Clasificación (muestra de 10 por fuente): Organon 10/10 razonables (MSL, Medical Affairs, calidad, operaciones, fiscal, marketing; "Serialization and e-Labeling Specialist" queda en `otro`). Siemens: 11 de 34 en `otro` (radiofarmacia, Active Directory, puestos de servicio técnico), y dos errores de reglas existentes: "Active Directory Administrator" sale con nivel `gerencia` porque la regla de nivel busca "director" sin límite de palabra, y "Account Executive Diagnostic (Laboratorio…)" sale como `laboratorio_rd` en lugar de ventas. No se cambiaron reglas en este lote (pediría r10 y reprocesar todo); quedan como pendiente.
- CPU local: 0.9 s (Siemens) y 0.4 s (Organon) por corrida completa, incluido el arranque de Node.

**Configuradas pero pendientes (en `FUENTES_PENDIENTES`, fuera del cron y de los textos del sitio):** J&J, Abbott, BD, Worldwide, Parexel, Stryker y Ferring, todas Workday.

- **Motivo: Workday bloquea hoy a lectores automáticos.** El 2 dic 2026 a las 11:00 UTC, 22 de las 23 fuentes Workday activas fallaron en producción con `HTTP 429` en el listado (solo GSK respondió). Hasta el 1 dic las 27 corrían `ok`. La respuesta 429 es una página "Security Check" de Cloudflare (desafío con JavaScript). Desde local pasó lo mismo con las 7 del lote: sin listado ni fichas. No se intentó esquivar el desafío (cambiar cliente, cabeceras o reintentar hasta pasar).
- Lo que sí se confirmó desde local: los `robots.txt` de los 7 hosts permiten las rutas exactas (`/wday/cxs/<tenant>/<sitio>/jobs` y `/job/…`; solo prohíben `/refreshFacet/`, y Abbott además `/nonpublic/`), y Abbott tiene faceta `Location_Country` con los 7 países (BR 28, CL 24, MX 19, CO 14, PE 14, AR 10, ES 9 en la consulta de hacia las 14:15; la evaluación de las 12:53 daba MX 18 y CL 23).
- Sin probar: la faceta por ubicación de J&J (no tiene faceta de país), los 7 sitios de BD y las reglas de tipo por división de J&J y Abbott (`tipoPorTexto`, solo sobre el título, con el formato que J&J usa: "– Johnson & Johnson Innovative Medicine"). Se calibran con la primera lectura real; si cambian después de activar, sube `CLASIFICACION_VERSION`.
- Las pendientes tienen `alta: 'POR-DEFINIR'` a propósito: al activarlas va la fecha del despliegue.
- **Cómo activar una:** `/run?key=<RUN_KEY>&fuente=<id>&modo=probar` (robots, listado completo y 5 fichas; no escribe en D1). Si lista bien, mover su línea a `FUENTES` con `alta` = fecha del despliegue, desplegar y cargar con `/run?key=<RUN_KEY>&fuente=<id>`. Al activar se actualiza solo el número de empresas del sitio (`FUENTES.length`).
- Abbott tiene un segundo sitio, `abbottcareers2`, que no se revisó.

**Código nuevo del lote:**
- `sitiosExtra` en fuentes Workday (BD: un sitio por país; Parexel: sitio de egresados). El listado recorre todos los sitios y une por id (`fuente:requisición`), así una vacante regional de BD publicada en varios sitios es una sola fila. Si un sitio falla, falla la fuente entera y no se cierra nada; un sitio extra sin vacantes (JSON válido con total 0) no es error. Riesgo aceptado: si un sitio extra respondiera vacío por un error del portal, sus vacantes se cerrarían a las 30 h; un 429 o un sitio renombrado sí dan error.
- `sitiosDePais` (BD): esos sitios se listan sin filtro de faceta y el país sale de la ficha; las vacantes de otros países se descartan. BD no tiene faceta de país, y filtrar por la faceta de ubicaciones dependía de reconocer ciudades ("Santiago" y "Lima" se excluyen a propósito por homónimos).
- `tipoPorTexto`: tipo por división con el título (J&J y Abbott: `farma` por omisión, `medtech` si el título nombra MedTech, sus marcas, diagnóstico o dispositivos). No usa la descripción: el texto fijo con que abren sus fichas nombra todas las divisiones. Usa los tipos que ya existen.
- `robots.txt` con 429: antes contaba como "permitido" (solo 5xx bloqueaba). Ahora se reintenta una vez y, si sigue, la fuente se salta con el error "robots.txt sin confirmar" (distinto de "lo prohíbe").
- `modo=probar` en `/run`. `/run` rechaza con 400 un `modo` desconocido y una `fuente` que no esté activa (antes caían en la carga real).
- En el cron, si ya pasaron los 12 min de fichas, las fuentes que faltan no empiezan su listado: quedan `parcial` con "sin tiempo en el cron" y no cierran nada.
- Pruebas: `node scripts/test-vacantes-plataformas.mjs` (fetch simulado: varios sitios, robots, tipo por división, duplicados entre países).

**Duplicados entre países:** la misma requisición en varios sitios de BD queda una vez (se une por id). Si J&J o BD publican la misma oferta con otra requisición por país, `agruparSimilares` la une en un `grupo_dup` (mismo título y descripción casi igual) y "ofertas distintas" (`COUNT(DISTINCT grupo_dup)`) la cuenta una vez. Probado con casos simulados; falta confirmarlo con datos reales al activar.

**Costo estimado de la corrida diaria** (plan Workers Paid; límites en `/Users/oscar/proyectos/_herramientas/cloudflare-plan-y-limites.md`):
- Hoy (27 fuentes; corrida del 1 dic: 1,453 vacantes vistas, 39 nuevas): unas 180 peticiones de listado (robots, páginas de 20 en Workday y de 10 en Phenom, 7 consultas de Jibe) más las fichas nuevas, unas 220 al día. Estimado a partir de `vacantes_corridas`, no medido en el worker.
- Lote 1 completo: unas 70 peticiones de listado más (Siemens 10 y Organon 9 medidas; las Workday estimadas, BD con 7 sitios) y unas 25 fichas nuevas al día; la primera carga, unas 530 fichas. Total diario estimado: unas 320, contra 10,000 subrequests por invocación. Solo con Siemens y Organon: unas 240.
- Tiempo: los listados de Workday tardan menos de 1 s por página y las fichas van de 5 en 5; Siemens y Organon suman unos 16 s de listado y su primera carga unos 50 s. En un día normal entra en los 12 min del cron. El día que Workday vuelva habrá varios días de vacantes nuevas acumuladas (hasta 400 fichas por fuente): las fuentes del final (Phenom) pueden quedar sin tiempo y saltarse ese día sin cerrar nada. La primera carga de cada fuente conviene hacerla a mano (`/run?fuente=`), sin límite de reloj. La recuperación de Workday la hace el cron del lunes 14 dic (ver "Ritmo de lectura").
- CPU: menos de 1 s por fuente Phenom en local; la corrida completa queda muy por debajo del tope de 300,000 ms (`limits.cpu_ms`) y de los 30 millones de ms incluidos al mes.
- D1: la primera carga del lote completo escribe unas 5,000 filas (vacante, ciclo, descriptores y etiquetas); el plan incluye 50 millones al mes.
- No hace falta repartir la corrida en lotes. Si el lote Workday se activa y el cron pasa de 10 min, la salida es un segundo cron (por ejemplo 11:30 UTC) que lea la mitad de las fuentes.


## Lector de SuccessFactors (3 dic 2026)

SAP SuccessFactors Career Site Builder (CSB) es el portal de empleo de Grifols, Boehringer Ingelheim, Grünenthal, Novo Nordisk y Chiesi. Código: `listarSF` y `detalleSF` en `workers/vacantes/plataformas.ts`; configuración `FuenteSuccessFactors` en `src/lib/vacantes-fuentes.ts`. Pruebas offline: `node scripts/test-vacantes-successfactors.mjs` (respuestas de ejemplo en `scripts/fixtures/successfactors/`).

**Qué expone un portal CSB (revisado en los 6 portales el 3 dic 2026):**
- `robots.txt` igual en los 6: prohíbe `/services/`, `/talentcommunity/`, `/applybutton/`, `/preapply/` y similares; permite `/search/`, `/job/` y `/sitemap.xml`. No pide crawl-delay. Los endpoints JSON del portal y el RSS viven en `/services/`: **no se usan**.
- `/sitemap.xml`: todas las vacantes del portal, de todos los idiomas, en una petición. Cada URL es `/job/<ciudad>-<título>[-<país truncado>]/<número>/`. No trae el país (salvo el sufijo de Boehringer) y su `lastmod` es una fecha fija, no la de publicación.
- `/search/?q=&startrow=N`: páginas HTML de 25 filas (100 en Novo Nordisk) con título, ubicación y fecha. **Trampa 1:** si el filtro de país (`optionsFacetsDD_country`) no existe o el país no tiene vacantes, devuelve en silencio las 10 más recientes; por eso el lector no lo usa. **Trampa 2:** la búsqueda muestra solo las vacantes del idioma activo (`locale`). En 4 portales eso es todo (el total de la búsqueda es igual al sitemap); en Boehringer no (640 de 875).
- Ficha `/job/<slug>/<número>/`: sin JSON-LD. Trae microdatos schema.org (`itemprop="title"`, `description`, `datePosted`, y una dirección) y campos `data-careersite-propertyid`. Cada portal llena la ubicación distinto: Grifols `streetAddress` "Sant Cugat del Valles, ES"; Novo Nordisk `jobGeoLocation` "Mexico City, Mexico City, MX"; Chiesi "São Paulo, BR"; Boehringer `addressLocality` "Ciudad de Mexico" y el país truncado en `addressRegion` ("Méxi", "Bras", "Spai"), con basura en `addressCountry` ("Ca", "Di"); Grünenthal solo la ciudad ("Santiago") y el país en `customfield1` ("Chile").
- Dos plantillas de búsqueda: tabla (`tr.data-row`, contador "Results 1 – 25 of 895") en Grifols, Grünenthal, Novo Nordisk y Chiesi; mosaico (`job-tile`, `jobRecordsFound`) en Boehringer y Servier. El lector solo lee la tabla; Boehringer va por sitemap.

**Cómo lee el lector:**
- `listado: 'busqueda'`: recorre `/search/` sin filtro, ordenado por fecha, avanzando `startrow` por el número de filas de cada página, hasta ver tantas vacantes distintas como el total del contador. Se queda solo con las filas cuya ubicación es de los 7 países y pide su ficha. Lectura completa = vio el total; si una página viene vacía o solo repite vacantes, corta y queda `parcial` (no cierra nada). Un total de 0 también queda `parcial`: un cero pasajero del portal no cierra nada. Tope: 80 páginas. El listado mira el reloj del cron (corte de fichas + 90 s): si se acaba, devuelve lo leído como `parcial`.
- `listado: 'sitemap'` (Boehringer): una petición. Entran las URL que nombran un país objetivo: ciudad reconocida por `paisesEnTexto` o última palabra que sea el inicio de un nombre de país de 4 letras o más ("Méxi", "Bras", "Espa", "Perú"). La ficha confirma el país; si no es de los 7, el worker la descarta y no la vuelve a pedir. Sitemap sin vacantes, o índice de sitemaps con hijos de otro origen, es error. El 3 dic, de 875 URL solo una tenía un sufijo no reconocible ("…-U_S_", Puerto Rico).
- País de la sede, en orden: campo `country`; campos propios de la fuente (`camposPais`); ubicación (último segmento de dos mayúsculas = código ISO, así "Recife, PE, BR" es Brasil y "Denver, CO, US" no es Colombia; si no hay código, un nombre de país); país truncado de `addressRegion`. `addressCountry` de dos letras no se usa. Los países de la vacante suman además lo que reconozca `paisesEnTexto` en la ubicación. Mismas reglas de 7 países y sede que las demás plataformas (`es_principal` = sede en los 7).
- Id: `fuente:número`, el número de la URL de la publicación. Es estable mientras la vacante siga publicada. No es el número de requisición del ATS: si una empresa publica la misma requisición en dos idiomas (Boehringer), son dos ids; `agruparSimilares` solo las une si título y descripción coinciden.
- Título, descripción (texto del campo `description`, sin `<script>` ni `<style>`), fecha (`datePosted`; si falta, la del listado) y URL original (la ficha). En el listado por sitemap el título va vacío: el de la ficha manda, así el worker no lo toma por un cambio de título cada día.
- **Ritmo:** una petición a la vez por fuente, pausa de 1 s antes de cada una (listado y fichas), tiempo máximo de 25 s por petición. Un reintento solo ante 5xx o falla de red (3 s después). **Un 429 no se reintenta:** la fuente falla (si fue en el listado) o, si fue en una ficha, las fichas siguientes de ese portal fallan sin salir a la red y el worker corta la fuente a las 5 fallas seguidas. Nada de esto se comparte con Workday ni con otra fuente: el bloqueo es por origen, se olvida al empezar la siguiente lectura de esa fuente, y una fuente que falla no toca a las demás (cada una corre en su propio `try`). Ojo: `robotsPermite` (código común, anterior a este lector) sí reintenta una vez un 429 del `robots.txt`. En el cron, como Phenom, máximo 120 fichas nuevas por fuente.

**Prueba local del 3 dic 2026** (11:14 a 11:18, hora del centro; funciones reales del worker: `robotsPermite`, `listar`, `detalle`, clasificación y duplicados; sin D1). Todas las fichas respondieron 200 y tienen país objetivo; las URL originales son las fichas leídas, así que abren.

| Fuente | Listado | Listadas | MX | BR | AR | CO | CL | PE | ES | 2 dic (7p) | Peticiones (robots + listado / fichas) | Tiempo (listado / total) | Grupos de duplicados |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Grifols | búsqueda, 36 páginas | 107 | 0 | 3 | 0 | 0 | 0 | 0 | 104 | 110 (BR 2, ES 108) | 37 / 107 | 55 s / 213 s | 86 (plazas repetidas de operario) |
| Boehringer Ingelheim | sitemap | 100 | 33 | 25 | 11 | 5 | 1 | 2 | 23 | 88 (27, 18, 12, 5, 1, 2, 23) | 2 / 100 | 3 s / 147 s | 100 |
| Grünenthal | búsqueda, 3 páginas | 10 | 1 | 1 | 0 | 0 | 8 | 0 | 0 | 9 (MX 1, CL 8) | 4 / 10 | 6 s / 21 s | 10 |
| Novo Nordisk | búsqueda, 5 páginas | 7 | 3 | 2 | 0 | 0 | 0 | 1 | 1 | 8 (CO 1 más) | 6 / 7 | 9 s / 20 s | 7 |
| Chiesi | búsqueda, 6 páginas | 8 | 0 | 4 | 0 | 0 | 0 | 0 | 4 | 8 | 7 / 8 | 8 s / 18 s | 8 |
| **Total** | | **232** | 37 | 35 | 11 | 5 | 9 | 3 | 132 | 223 sin Servier | 56 / 232 | | |

- Diferencias con el 2 dic: Boehringer sube de 88 a 100 porque el conteo del 2 dic dependía de reconocer la ciudad en la URL; el sufijo de país la reconoce mejor. Novo Nordisk ya no tiene la de Colombia. Grünenthal suma una de Brasil ("Others, Brasil").
- Las 232 tienen sede en los 7 países (ninguna es solo ubicación adicional). Todas traen fecha; una trae menos de 200 caracteres de descripción.
- CPU local (Node, incluido el análisis del HTML): 1.7 s Grifols, 1.1 s Boehringer, menos de 0.4 s las demás, por corrida completa con primera carga.

**Clasificación** (r9, sin cambios). De 232: operaciones 68, otro 58 (25 %), TI 20, calidad 18, ventas 16, corporativo 14, laboratorio 9, MSL 9. Nivel sin especificar 130. Muestra de 10 (2 por fuente):

| Fuente | Título | Rol | Nivel | ¿Bien? |
|---|---|---|---|---|
| Grifols | AUXILIAR Control Físico-Químico | otro | entrada | Rol mal: es laboratorio de control de calidad |
| Grifols | Operario/a Fraccionamiento | operaciones | sin especificar | Bien |
| Boehringer | Animal Health Asesor(a) de Negocios Ventas - Veracruz | ventas | sin especificar | Bien (salud animal: no es farma humana, no hay tipo para eso) |
| Boehringer | Analista Sistemas de Automação Senior | otro | senior | Rol mal: automatización industrial (operaciones o ingeniería) |
| Grünenthal | Director Quality Transformation & Site Excellence | calidad | gerencia | Bien |
| Grünenthal | QC Excellence Manager | calidad | gerencia | Bien |
| Novo Nordisk | Analista de Procurement (Contratos) - Afirmativa … - 2 anos | operaciones | entrada | Rol bien; nivel dudoso: "2 anos" es la duración del programa, no la experiencia |
| Novo Nordisk | Especialista Legal & Compliance | corporativo | sin especificar | Bien |
| Chiesi | Técnico de Segurança do Trabalho Pleno | otro | sin especificar | Rol mal (seguridad industrial, operaciones); nivel: "Pleno" es intermedio en Brasil y no se reconoce |
| Chiesi | Medical Sales Representative Segovia/Avila - Temporal | ventas | sin especificar | Bien |

Fuera de la muestra: "Ingeniero/a de Procesos (Temporal)" de Boehringer sale en `datos_ti` (debería ser operaciones) y "MSL … I Recife" sale `entrada` por el "I" del nivel de la escalera.

**Notas para una r10** (no se cambiaron reglas):
- `otro` → laboratorio o calidad: "Auxiliar de control (físico-químico, analítico, en proceso)", "Lab Assistant", "Complaints Specialist".
- `otro` → operaciones: "Material Planning", "Integrated Business Planning", "Comércio Exterior", "Automation Specialist / Sistemas de Automação", "Segurança do Trabalho" (EHS), "Water Utilities", "Spare Parts … Supervisor", "CAPEX".
- `otro` → corporativo: "HRBP", "Trainee HRBP", "Real Estate Manager", "Organizational Development".
- `datos_ti` no debe tomar "Ingeniero/a de Procesos".
- Nivel: reconocer "Pleno" (intermedio, BR); no leer "N anos/años" del título como experiencia cuando es duración de contrato; "MSL I" no es de entrada.
- Tipo de empresa: Boehringer publica Salud Animal ("Animal Health", "Livestock"); hoy queda `farma`. Si se quiere separar, un `tipoPorTexto` sobre el título.
- "Estágio em Farmácia" queda en `otro`.

**Costo de la corrida diaria con las 5 fuentes** (plan Workers Paid; límites en `/Users/oscar/proyectos/_herramientas/cloudflare-plan-y-limites.md`):
- Peticiones: 5 `robots.txt` + 51 de listado (Grifols 36, Novo Nordisk 5, Chiesi 6, Grünenthal 3, Boehringer 1) + las fichas nuevas de los 7 países. Con unas 230 activas, se esperan menos de 15 fichas nuevas al día (no medido: depende de la rotación). Unas 70 peticiones al día, contra 10,000 subrequests por invocación. Sumado a las ~240 de hoy (o ~320 con el lote Workday): unas 310 a 390.
- Tiempo: listado medido 55 + 3 + 6 + 9 + 8 = unos 81 s; cada ficha unos 1.5 a 2 s. Un día normal: menos de 2 min. Entra en el corte de 12 min del cron (las fuentes van al final de `FUENTES`; si no queda tiempo, se saltan ese día sin cerrar nada). Ojo: el corte de 12 min se revisa antes de empezar cada listado; un listado de Grifols que empiece al minuto 11:59 termina hacia el 13, dentro de los 15 del cron.
- Primera carga: 232 fichas, unos 7 min en total si se hace a mano fuente por fuente (Grifols unos 4 min, Boehringer unos 2.5). En el cron cabría solo en parte (120 por fuente), por eso se hace a mano con `/run?fuente=`.
- CPU: menos de 2 s por fuente en local con la primera carga; un día normal, menos de 1 s en total. Muy por debajo del tope de 300,000 ms y de los 30 millones de ms incluidos al mes.
- D1: la primera carga escribe unas 2,500 filas (vacante, ciclo, descriptores y etiquetas); después, decenas al día. El plan incluye 50 millones al mes.

**Revisión independiente (3 dic 2026)** sobre el diff, sin conclusiones previas. Sin hallazgos críticos. Se corrigió:
- El listado no miraba el reloj: Grifols (36 páginas) podía empezar al minuto 11:59 y pasar de los 15 min del cron si el portal iba lento. Ahora `listar(f, límite)` corta al corte de fichas + 90 s y queda `parcial`.
- Un total de 0 en la búsqueda contaba como lectura completa; ahora es `parcial`.
- El registro de 429 (`sfLimitados`) no caducaba dentro del isolate; ahora se limpia al empezar la lectura de cada fuente.
- Una fuente con listado incompleto quedaba `parcial` sin motivo; ahora `vacantes_corridas.error` dice "listado incompleto: no se cierra nada" (vale para todas las plataformas).
Quedó como riesgo aceptado: los hijos de un índice de sitemaps no se revisan contra `robots.txt` (hoy ningún portal usa índice; solo se aceptan hijos del mismo origen); "Denver, CO" sin país al final se leería como Colombia (no se vio en estos portales: escriben "CO-Pueblo, US" o "Boulder, CO, US"); Boehringer siempre cuenta como lectura completa si el sitemap trae vacantes, así que depende de que el sitemap esté al día (el 3 dic incluía la vacante publicada ese día en Grifols).
Textos públicos: con las 5 nuevas, `FUENTES.length` = 34 empresas distintas (farma 25, CRO 5, medtech 3, consultoría 1) y la frase "farmacéuticas, CROs, empresas de tecnología médica y consultoras" sigue siendo cierta. Dos salvedades: "cada mañana leemos los portales de 34" no se cumple mientras Workday responda 429 (viene del 2 dic), y las 5 nuevas aparecen en el selector con 0 vacantes hasta su primera carga: conviene desplegar el worker y cargarlas antes de desplegar el sitio.

**Cómo agregar una empresa nueva de SuccessFactors:**
1. Confirma que es Career Site Builder: la ficha es `/job/<slug>/<número>/` y existe `/sitemap.xml` con esas URL. (La versión antigua, `career*.successfactors.eu`, no sirve con este lector.)
2. Lee `https://<host>/robots.txt` y prueba las rutas de `rutasDe` (`/search/?q=…&startrow=0` o `/sitemap.xml`, y `/job/x/1/`). Lee los términos de uso que enlaza el portal: si prohíben robots o medios automatizados, no entra (caso Servier).
3. Elige el listado: compara el total de `/search/?q=` (contador "Results … of N" o `jobRecordsFound`) con el número de URL `/job/` del sitemap. Si coinciden y la búsqueda es de tabla (`tr.data-row`), `listado: 'busqueda'`. Si la búsqueda tiene menos (filtra por idioma) o es de mosaico, `listado: 'sitemap'`, pero solo si las URL nombran el país (sufijo truncado o ciudades reconocibles); si no, no hay forma ligera de leerla.
4. Abre 3 fichas de los 7 países y busca dónde viene el país (`streetAddress`, `jobGeoLocation`, campo `country`, `addressRegion`). Si solo viene en un campo propio, agrégalo en `camposPais` (Grünenthal: `customfield1`).
5. Agrega la línea en `FUENTES` con `plataforma: 'successfactors'`, `base` sin diagonal final, `listado`, `tipo` y `alta` = fecha del despliegue.
6. Prueba sin D1: en local con `node scripts/test-vacantes-successfactors.mjs` y, ya desplegado, `/run?key=<RUN_KEY>&fuente=<id>&modo=probar`. Primera carga a mano: `/run?key=<RUN_KEY>&fuente=<id>`.


## Reglas

- **Solo portales oficiales de las empresas.** Nunca LinkedIn ni agregadores: leerlos de forma automática viola sus condiciones.
- **Sin IA en la actualización diaria:** cero tokens. El costo es tiempo de Cloudflare dentro del plan Workers Paid; en el estimado de arranque, el consumo queda dentro de lo incluido. Se confirma con la primera semana de uso.
- **Una fuente que falla no cierra vacantes.** Las vacantes solo se marcan como cerradas cuando la lectura de esa fuente fue completa (`estado='ok'` en `vacantes_corridas`).
- **Ritmo:** una fuente a la vez y una consulta a la vez, con pausa entre consultas (desde el 14 dic 2026 también en Workday, que antes pedía 5 fichas en paralelo). El `robots.txt` de myworkdayjobs.com no bloquea la API `/wday/cxs/`. Reintentos de Workday en "Workday: reintentos y cron de los lunes".
- **Clasificación:** el rol y el nivel son una estimación a partir del título. La página lo dice. Al cambiar reglas, sube `CLASIFICACION_VERSION`.
- **Cobertura:** una vacante entra si al menos una de sus ubicaciones es de un país objetivo. `pais` es el principal y `paises` incluye todos.

## Operación

- **Despliegue del worker** (Oscar): `cd website/workers/vacantes && npx wrangler deploy`
- **Antes de cada despliegue del worker:**
  1. `for t in clasificar plataformas portales ritmo successfactors; do node scripts/test-vacantes-$t.mjs; done` (desde `website/`).
  2. `cd workers/vacantes && npx wrangler dev --local` debe llegar a `Ready on http://localhost:…`. Las pruebas corren en Node y no detectan un módulo que workerd rechaza (pasó el 14 dic 2026 con una constante exportada en `index.ts`). Usa la D1 local; no llames `/run` ni el cron: leerían los portales. Cierra con Ctrl+C.
- **Llave para la carga manual** (una vez): `npx wrangler secret put RUN_KEY`
- **Carga manual** (primera carga o pruebas): `https://solca-vacantes.<subdominio>.workers.dev/run?key=<RUN_KEY>[&fuente=iqvia]`
- **Tras el despliegue de IQVIA, Fortrea y GSK (15 dic 2026):** primera carga a mano de `iqvia`, `fortrea` y `gsk`, una a la vez. `gsk` sale `sospechosa` con unas 13 vistas; solo si es así, repítela enseguida con `&aceptar=1` (la primera corrida renueva las vigentes, para que no se cierren si la segunda respondiera a medias). Ver "IQVIA, Fortrea y GSK: portal propio y respaldo en Workday".
- **Tras el despliegue de los portales propios (14 dic 2026):** primera carga a mano de `icon`, `astrazeneca`, `sanofi`, `novartis` y `roche`, una a la vez y antes del siguiente cron diario (11:00 UTC, 5:00 CDMX): `/run?key=<RUN_KEY>&fuente=icon`, etc. Espera a que cada una responda antes de lanzar la siguiente.
- **Fallas:** `SELECT * FROM vacantes_corridas WHERE estado != 'ok' ORDER BY ts DESC`
- **Workday sin vacantes en los 7 países (23 nov 2026):** Workday solo lista en la faceta de país los países con vacantes. Si la faceta de país existe (3 o más valores, al menos uno legible en inglés, como "United States") y ninguno es objetivo, el listado sale vacío y completo, y se cierran las vacantes que quedaban. Antes lanzaba "sin facetas de país objetivo" y dejaba abiertas vacantes ya cerradas (BMS, 19 al 23 nov: 2 vacantes de BR y CO). Si falta la faceta de país o viene en otro idioma o formato, sigue siendo error (así no se cierra todo por un cambio del portal).
- **Agregar fuente Workday:** una línea en `vacantes-fuentes.ts`, con host, tenant y site tomados de la URL del portal. Si la empresa tiene un sitio por país, usa `sitiosExtra`.
- **Probar una fuente sin escribir en D1:** `/run?key=<RUN_KEY>&fuente=<id>&modo=probar` (también sirve para las de `FUENTES_PENDIENTES`).
- **Workday 429 (2 dic 2026):** ese día 22 de las 23 fuentes Workday fallaron con `HTTP 429` (desafío de Cloudflare). El lector no cierra nada cuando una fuente falla, así que sus vacantes siguen activas con `ultima_vez` del 1 dic. Al 7 dic, 16 seguían sin lectura buena desde el 1 dic y 6 eran intermitentes.

### Ritmo de lectura (decisión de Oscar, 7 dic 2026; ajustado el 14 dic 2026)

- **Workday (23 fuentes; 18 desde el 14 dic 2026 y 15 desde el 15 dic, ver "Portales propios en lugar de Workday"):** en pausa hasta el lunes 14 dic 2026; desde entonces, una lectura por semana, los lunes. Sin reintento entre semana. No está comprobado que la frecuencia cause el 429; es una prueba. Desde el 14 dic 2026 los lunes se leen en un cron propio, cada hora (ver abajo).
- **Las demás (11 fuentes; 16 desde el 14 dic 2026 y 19 desde el 15 dic):** a diario, en el cron de las 11:00 UTC (5:00 CDMX).
- Reglas en `src/lib/vacantes-fuentes.ts` (`LECTURA_SEMANAL_DESDE`, `esSemanal`, `tocaLeer`, `topeCierre`). Prueba: `node scripts/test-vacantes-ritmo.mjs`.
- La carga manual sin `&fuente` respeta el calendario (un lunes incluye las Workday). Con `&fuente=<id>` lee esa fuente aunque no le toque.
- Si la lectura del 14 dic falla, el hueco llega a 20 días y alguna fuente chica (Viatris, Regeneron) puede pasar el tope de 60 % y quedar `sospechosa` cada lunes: revisa su portal y usa `&aceptar=1`.
- La pausa empieza al desplegar el worker `solca-vacantes`, no al subir el código.
- En el sitio solo se dice que las vacantes se actualizan constantemente; no se explica el calendario.

## Descriptores para análisis de contenido (desde 22 oct 2026)

Se extraen de la descripción con reglas, sin IA (`src/lib/vacantes-descriptores.ts`, versión en `DESCRIPTORES_VERSION`). La descripción completa se guarda, así que todo se puede volver a extraer: al cambiar reglas, sube la versión y corre `/run?key=…&modo=reprocesar` (el cron también reprocesa un lote cada día).

- **Columnas en `vacantes`:**
  - `idioma_anuncio` (es, en, pt);
  - `ingles` (no_mencionado, mencionado, basico, intermedio, avanzado, nativo);
  - `grado_min` (el grado más bajo que acepta la vacante);
  - `anios_min` (años mínimos de experiencia mencionados);
  - `contrato` (temporal, freelance, practicas; vacío si no lo dice);
  - `sponsor_dedicado` (CRO dedicada a un solo cliente o modelo FSP);
  - `inclusion` (convocatoria para personas con discapacidad o de diversidad).
- **Tabla `vacantes_etiquetas`** (`tipo`, `valor`): idiomas, grados aceptados, áreas terapéuticas y herramientas o normas (GCP/ICH, GMP, SAS, Python, SQL, Power BI, Excel, Veeva, Medidata, CTMS, EDC…).
- **Lo que no se extrae:** salario. Casi nunca viene en las vacantes de la región, y las coincidencias de texto salen de párrafos genéricos de beneficios.

**Prueba sobre 1,066 vacantes (22 oct 2026):**
- 53 % menciona inglés; de las que lo mencionan, la mayoría pide nivel avanzado.
- 50 % menciona años de experiencia mínimos.
- 20 % menciona GCP o ICH.
- 86 % de los anuncios está en inglés.

Son resultados de reglas: antes de publicar una cifra, valida una muestra a mano.

### Reglas para que el dato sea defendible

- **Qué es el dato.** Es un censo de lo que publican estas empresas en sus portales, no del mercado laboral completo. El contenido tiene que decirlo así.
- **Panel fijo para tendencias.** Cada fuente tiene fecha de `alta` en `vacantes-fuentes.ts`. Al comparar periodos, usa solo las fuentes con alta anterior al primer periodo; sumar fuentes infla las cifras sin que el mercado cambie.
- **Métricas por periodo (mes, trimestre, año), cortadas por país, rol, nivel, empresa y tipo de empresa:**
  - vacantes abiertas en el último corte semanal del periodo;
  - nuevas y cerradas, por semana;
  - tiempo publicada, como intervalo (las tres, con las reglas de "Análisis de largo plazo con dos ritmos de lectura");
  - porcentaje de puestos de entrada, de remotos, de los que piden inglés avanzado y de los que piden doctorado;
  - herramientas y áreas terapéuticas más pedidas;
  - cambio contra el periodo anterior y contra el mismo periodo del año previo.

## Auditoría independiente de datos (22 oct 2026) y controles

**Resultado de la auditoría** (copia del 22 oct, reglas r5/d1):
- **Guardado:** fiel. 244 de 244 vacantes coinciden con el portal en título, fecha y descripción.
- **Rol:** alrededor de 85 % de acierto, ponderado.
- **Nivel:** casi siempre correcto cuando se asigna, pero 40 % queda sin nivel.
- **Descriptores:** cerca de 95 % de acierto en "menciona inglés" y cerca de 90 % en herramientas. Los puntos débiles eran "inglés nativo", grado mínimo, años de experiencia y áreas terapéuticas.

Las correcciones están en las reglas r7/d3 y en la migración 0007.

**Validación del 23 oct 2026 (foto congelada, reglas r7/d3; muestras de 30 + 30 en `vacantes/snapshots/2026-10-23/muestras/`):**
- Inglés mencionado: 30/30 y 30/30. País de sede (es_principal = 1): 30/30.
- Herramientas: 29/30 en etiquetas asignadas, 26/30 en etiquetas completas. "Excel" contaba "excelência" y "to excel"; faltaban "Clinical Trial Management System" y "boas práticas clínicas".
- Años de experiencia: 26/30 con valor y 22/30 sin valor. Faltaban "(comparable to 5+ years)", "0 - 2 years", "Experiência de 2 a 4 anos", y "management" como área se descartaba como requisito de gestión; tomaba el menor y no el principal.
- Sede sin país: 22/30. El portal da solo la ciudad ("INSURGENTES", "Recife") y la fila quedaba fuera de su país.
- Corregido en d4 (`vacantes-descriptores.ts`) y `principalPorUbicacion` (`vacantes-fuentes.ts`): sobre las mismas muestras, 30/30, 29/30 y 30/30. Antes de publicar se valida con una muestra nueva.

**Columnas de calidad** (migración 0007):
- `pais_principal_iso`, `es_principal` y `n_ubicaciones`: 13 % de las vacantes tenían su ubicación principal fuera de los 7 países (Londres, Varsovia, EE. UU.) y entraron porque España o México eran una opción más. **Para cifras por país, usa solo `es_principal = 1`** y reporta aparte las regionales o multipaís.
- `cohorte_inicial`: lo que ya estaba publicado en la primera lectura de cada fuente. **Exclúyelo de "nuevas" y de "días publicada".**
- `tipo_publicacion`: separa los bancos de talento (`banco_talento`). Las vacantes "perpetuas" (más de 365 días desde `fecha_publicacion`) se excluyen en la consulta, no en la columna.
- `grupo_dup`: plazas múltiples de la misma oferta (por ejemplo, 6 "CRA" de ICON en São Paulo). Cuenta plazas, pero no las leas como 6 empleadores.
- `id_llave`: identifica los ids armados con la ruta en vez del número de requisición.
- `cerrada_en`: el momento en que el lector la cerró.
- Tabla `vacantes_ciclo`: historial de alta, cierre, reapertura y cambio de título, para reconstruir periodos pasados.
- Tabla `vacantes_diario`: foto diaria agregada (fuente, país, rol, nivel; activas y activas con país principal), con la versión de reglas del día.

**Controles automáticos en el lector:**
- Si una fuente cae a la mitad o menos de la mediana de sus últimas 7 corridas, la corrida queda `sospechosa` y no cierra nada.
- Lo mismo si pretende cerrar más del 30 % de las activas de una fuente, o más del 60 % si pasaron más de 3 días desde su última lectura buena. Si el portal confirma la caída: `/run?key=<RUN_KEY>&fuente=<id>&aceptar=1`.
- Una vacante se cierra si la lectura es completa, no aparece y lleva más de 30 horas sin verse: dos lecturas en las fuentes diarias, una en las semanales.
- Las lecturas incompletas quedan `parcial`.
- El reporte semanal muestra `vacantes.calidad` y las corridas sospechosas.

**Límites conocidos:**
- El rol se clasifica solo con el título. Por ejemplo, IQVIA tiene un "MSL" que en la descripción es delegado comercial.
- La modalidad solo existe en 5 fuentes: **no publiques "% remotos"** salvo con las fuentes que la reportan.
- BMS solo aporta 1 o 2 vacantes porque no tiene faceta de país; hay que configurarla.

### Workday: reintentos y cron de los lunes (14 dic 2026)

Diagnóstico y opciones en `_docs/VACANTES_WORKDAY_429_2026-12-14.md`. Código en `workers/vacantes/plataformas.ts` (`pedirWorkday`, `WD_RITMO`) y `workers/vacantes/crons.ts` (`CRON_WORKDAY`, `fuentesWorkdayPendientes`). Los crons van en su propio módulo: workerd no arranca si `index.ts` exporta algo que no sea un handler.

- **Una petición a la vez** a Workday (listado y fichas), con pausa de 1 s antes de cada una y 25 s de tiempo máximo por petición.
- **El `robots.txt` de Workday** sigue la misma política (pausa, esperas y corte por reloj). Si se agotan los reintentos, el permiso queda sin confirmar, la fuente termina en `error` y no cierra nada.
- **429 o 5xx:** si trae `Retry-After` (segundos o fecha HTTP), se espera eso; si no, 30 s, 90 s y 180 s, cada uno con ±20 % al azar. Una falla de red se reintenta igual. Otro 4xx no se reintenta.
- **Retry-After de más de 5 min:** no se espera; la fuente falla y queda para la siguiente corrida.
- **Reintentos agotados (4 intentos):** la fuente falla con `HTTP 429 … (tras 3 reintentos)` y ese host no se vuelve a pedir en esa lectura.
- **Reloj del cron:** si la siguiente espera pasaría el límite de la corrida (12 min para fichas desde el inicio; el listado tiene 90 s más), no se espera: error `sin tiempo para reintentar`. Si el corte llega en el listado, la fuente queda en `error`; si llega en las fichas, en `parcial`. En los dos casos no se cierra nada.
- **Cron de Workday:** `20 11-23 * * MON` (con letras: en Cloudflare `1` es domingo, y por eso no corrió el lunes 14 dic 2026; lunes, 13 corridas de 11:20 a 23:20 UTC, es decir de 5:20 a 17:20 CDMX). Cada corrida toma las fuentes Workday que ese lunes (día UTC) aún no tienen una corrida `ok` o `sospechosa`, primero las que llevan menos intentos ese día (una fila `sin tiempo en el cron` no cuenta como intento). Una fuente que falla a las 11:20 se reintenta a las 12:20 y así hasta las 23:20. Una `parcial` (fichas cortadas) también se repite: las fichas ya guardadas no se piden otra vez.
- **Por qué así:** el 429 es intermitente (minutos después el mismo portal responde 200, ver el diagnóstico). Repartir 18 fuentes en 13 corridas espaciadas da varias oportunidades a cada una sin insistir sobre el mismo portal, y deja el cron de las 11:00 solo para las diarias, que ya no compiten por los 12 min con las esperas de Workday. Se respeta el calendario semanal: el cron solo corre los lunes y solo con las fuentes a las que `tocaLeer` da lectura.
- **Costo:** 13 invocaciones más por semana; si no hay fuentes pendientes, sale tras consultar `vacantes_corridas`, sin foto diaria ni reprocesar. El plan Workers Paid permite 250 crons por cuenta según `_herramientas/cloudflare-plan-y-limites.md` (1,000 según la página de límites de Cloudflare, consultada el 14 dic 2026); el Worker usa 2.
- **Cómo se mide:** `SELECT fuente, estado, error, ts FROM vacantes_corridas WHERE ts >= '<lunes>' AND fuente IN (<Workday>) ORDER BY fuente, ts`. Indicador: fuentes Workday con lectura buena cada lunes y cuántas corridas les tomó.
- **Pruebas:** `node scripts/test-vacantes-plataformas.mjs` (429 con y sin `Retry-After`, 5xx, agotamiento, corte por reloj, `Retry-After` excesivo) y `node scripts/test-vacantes-ritmo.mjs` (qué fuentes lee cada cron y en qué orden).

### Portales propios en lugar de Workday (14 dic 2026)

Cinco empresas que Workday bloqueaba con 429 se leen desde el 14 dic 2026 en su portal de empleo propio. Conservan el id de fuente, la fecha de alta y el id de cada vacante (`fuente:<requisición>`), así que su historia sigue. Rol, nivel y descriptores salen de las mismas funciones.

| Empresa | Plataforma nueva | robots.txt (leído el 14 dic 2026) | Vacantes en los 7 países (prueba del 14 dic) | Activas en D1 (última lectura buena por Workday) | Ids en común | Continuidad del id |
|---|---|---|---|---|---|---|
| ICON | TalentBrew (`careers.iconplc.com`, org 3784): páginas de localidad | Prohíbe `/search-jobs/`; las páginas de localidad están permitidas y en el sitemap | 168 (MX 44, BR 36, AR 18, CO 9, CL 8, PE 6, ES 73; una vacante puede estar en varios países) | 173 (14 dic) | 166 | Requisición `JR…` en el JSON-LD de la ficha |
| Novartis | Portal propio (Drupal, `www.novartis.com/careers/career-search`) | Permite la búsqueda; `Crawl-delay: 2` solo para bots con nombre | 62 (MX 11, BR 7, CO 1, ES 44; AR, CL y PE sin vacantes) | 71 (1 dic) | 30 | `REQ-<número>` en la URL del listado |
| AstraZeneca | TalentBrew (`careers.astrazeneca.com`, org 7684; también publica con la org 43991) | Permite todo | 74 (MX 12, BR 13, AR 9, CL 1, PE 1, ES 39; CO sin vacantes) | 74 (1 dic) | 32 | `R-…` en el JSON-LD |
| Sanofi | TalentBrew (`jobs.sanofi.com/en`, org 2649) | Prohíbe `/search-jobs/`; localidades permitidas | 44 (MX 7, BR 1, CO 7, ES 29; AR, CL y PE sin vacantes) | 62 (1 dic) | 26 | `R…` en el JSON-LD |
| Roche | Phenom (`careers.roche.com/global/en`), el lector que ya usan Lilly y PPD | Solo prohíbe postulación, chatbot y similares | 143 (MX 11, BR 5, AR 3, CO 2, CL 2, ES 120) | 73 (3 dic) | 54 | El `jobId` de Phenom es la requisición de Workday (`202611-129131`) |

- **GSK siguió en Workday hasta el 15 dic 2026:** el 14 dic se descartó su Phenom por mostrar 15 vacantes contra 36 activas en D1. Al día siguiente Workday dio 12, las mismas del portal: lo desactualizado era D1. Ver la sección siguiente.
- **Cómo se contó:** `node scripts/probar-vacantes-fuente.mjs` con todas las fichas, el 14 dic 2026 entre 11:12 y 11:18 CDMX, sin D1. Las activas y los ids en común, con `scripts/d1-leer.sh` el mismo día. Salvo ICON, la última lectura buena en D1 es de hace 11 a 13 días: la diferencia de ids es sobre todo rotación de esas semanas, no pérdida del lector. ICON, leída por Workday el mismo día, coincide en 166 de 173.
- **Roche ve más en España** (120 contra 58): Phenom lista las vacantes con España entre varias sedes; en 31 de ellas la sede principal es otro país (Suiza 15, Polonia 10, Estados Unidos 1, Alemania 1 y 4 sin país legible). Quedan con `es_principal = 0`, como las multipaís de Workday. Cuenta con eso al comparar semanas.
- **TalentBrew no trae la requisición en el listado.** El listado da un id provisional (`fuente:<id de TalentBrew>`) y la requisición sale del JSON-LD de la ficha. El worker: (1) reconoce sin pedir la ficha las vacantes cuya URL guardada ya es la ficha de TalentBrew (`aliasDe`); (2) pide la ficha de las demás; si la requisición ya existe en D1 (guardada en la época de Workday), la marca como vista, cambia su URL a la del portal y la reabre si estaba cerrada; si no, la inserta. Dos publicaciones con la misma requisición son una sola vacante y la URL guardada no alterna entre ellas (la ficha de la segunda se pide en cada lectura). Una vacante guardada con llave de ruta que termina en la requisición (`icon:/job/…_JR158444`) también se reconoce.
- **Fichas sin resolver (TalentBrew):** sin JSON-LD, sin requisición o con error. Hasta 2 y menos del 5 % del listado se toleran: la lectura queda `ok`, cierra, y lo anota en `error`; una guardada con el mismo título que la ficha rota no se cierra ese día. Con más, la lectura queda `parcial` y no cierra nada. Una ficha rota de forma estable (sin JSON-LD, sin requisición, 404 o 410) en 3 días seguidos de lectura se descarta en `vacantes_descartadas` (motivo `ficha_sin_jsonld`, `ficha_sin_requisicion` o `ficha_no_existe`) y se vuelve a probar a los 14 días. El contador vive en la misma tabla con id `fallo:<id>`; no requiere migración. Los 429, 5xx y fallas de red no cuentan, ni una lectura cortada por 5 fallas seguidas (problema del portal).
- **País que pasa a 0 (TalentBrew, Novartis):** si quedan activas de ese país sin ver, la lectura queda `parcial` ese día (`pais_a_cero:<país>` en `error`). Si la siguiente lectura de otro día lo repite, o con `&aceptar=1`, se acepta y se cierran.
- **Días sin lectura buena:** toda corrida que no es `ok` termina su `error` con `N días sin lectura ok`. `/api/weekly-report` agrega `diarias_sin_lectura_buena_2d`.
- **Fecha de corte en `vacantes_ciclo`:** las altas, cierres y reaperturas causadas por el cambio llevan `valor = 'cambio_plataforma'`, y cada vacante que cambia de URL deja un evento `cambio_plataforma` con la URL anterior. Las altas llevan la marca mientras queden activas con URL de Workday en la fuente (hasta su primera lectura que cierra), así que puede incluir alguna alta real de esos días. Para medir mercado: `WHERE COALESCE(valor, '') <> 'cambio_plataforma'`; las consultas sobre `vacantes` deben excluir los `vacante_id` con esa marca en su alta o cierre.
- **Primera lectura tras el despliegue:** TalentBrew pide la ficha de todas sus vacantes una vez (ICON 168, unos 5.5 min; AstraZeneca 74, 1.6 min; Sanofi 44, 1.4 min). En el cron se leen como máximo 120 fichas por fuente y la lectura queda `parcial` hasta terminar, así que la primera carga se hace a mano, justo después del despliegue y antes del siguiente cron diario (11:00 UTC, 5:00 CDMX). Ver "Operación".
- **En la primera carga saldrán `parcial` por `pais_a_cero`** AstraZeneca (CO), Sanofi (AR) y Novartis (CL), según los conteos del 14 dic. Es lo esperado: no uses `&aceptar=1`; el cron del día siguiente lo confirma y cierra. ICON, leída por Workday el 14 dic, cierra hasta que pasen 30 h sin ver la vacante.
- **Cierres esperados en la primera lectura buena:** las vacantes de D1 que ya no están en el portal (rotación desde el 1 dic): AstraZeneca 42 de 74 (57 %), Sanofi 36 de 62 (58 %), Novartis 41 de 71 (58 %), Roche 19 de 73 (26 %), ICON 7 de 173. Las cuatro primeras quedan bajo el tope de 60 % (más de 3 días sin lectura buena); si la rotación sube y alguna pasa el tope, queda `sospechosa`: revisa el portal y usa `&aceptar=1`.
- **Ritmo:** una petición a la vez. TalentBrew y Novartis: pausa de 1 s antes de cada una (`SF_RITMO`; con la respuesta del portal, entre 1.3 y 2 s por ficha en la prueba) y 25 s de tiempo máximo; un 429 no se reintenta y corta ese portal en esa lectura. Roche (Phenom): pausa de 0.4 s antes de cada ficha y un reintento a los 2.5 s. Peticiones de listado al día: ICON 17, Novartis 13, AstraZeneca 10, Sanofi 9, Roche 22, más las fichas nuevas. Unos 70 s de listado en total (medido en la prueba local).
- **Novartis pagina mal sin orden:** con `&page=N` y sin orden, repetía unas filas y omitía otras entre páginas (México: 11 vacantes, 10 distintas; la lectura de los 7 países vio 53 de 62). Con `&sort=asc&order=Title`, España dio 44 de 44 y los 7 países, 62 de 62. El mismo 14 dic, en la primera carga, España dio 43 de 44 por una fila repetida en el corte entre páginas. Desde entonces, si un país no llega al total se lee otra vez en orden inverso (`&sort=desc`) y se juntan las dos pasadas. Si ni así cuadra, la lectura queda `parcial`.
- **TalentBrew pagina por ruta** (`/2/2`, `/2/3`); el parámetro `?p=` se ignora.
- **Pruebas:** `node scripts/test-vacantes-portales.mjs` (paginación, filas, fichas, `aliasDe`, y el worker completo contra una base SQLite en memoria con el esquema de `migrations/`: cambio de plataforma, fichas rotas, requisiciones repetidas, país a 0).
- **Criterio de `/search-jobs/`:** resuelto por Oscar el 14 dic 2026 (ver la decisión al inicio): Sanofi e ICON se leen por páginas de localidad.
- **Análisis de largo plazo:** estas cinco pasan de semanales a diarias desde el 14 dic. En el panel semanal no cambia nada (cuentan si tienen lectura `ok` el lunes); en duración y cierres, su intervalo pasa de unos 7 días a 1.

### IQVIA, Fortrea y GSK: portal propio y respaldo en Workday (15 dic 2026)

Decisión de Oscar (15 dic 2026): el portal propio es la fuente principal, con lectura diaria, y Workday queda como respaldo manual. MSD y Almirall siguen en Workday los lunes. IQVIA, Fortrea y GSK conservan id de fuente, fecha de alta e id de cada vacante.

| Empresa | Plataforma nueva | robots.txt (leído el 15 dic 2026) | Vacantes en los 7 países | Workday el mismo día | En común |
|---|---|---|---|---|---|
| IQVIA | Portal propio (`jobs.iqvia.com/es`, Next.js) | Prohíbe `/_next/` (salvo estáticos e imágenes), `/campaign/` y toda URL con parámetros (`/*?`); el lector no usa ninguna | 227 | 268 | 226 |
| Fortrea | Phenom (`careers.fortrea.com/us/en`), el lector que ya usan Roche y PPD | Permite el listado y las fichas | 46 | 47 | 46 |
| GSK | Phenom (`jobs.gsk.com/gb/en`) | Permite el listado y las fichas | 13 (MX 2, BR 3, PE 2, ES 6) | 12 | 12 |

- **Las 42 de IQVIA que solo están en Workday:** 41 ya no aparecen en el portal y la otra (R1579721) aparece con sede en Filipinas. Se abrieron siete fichas en el portal: seis responden 410 (retirada) y la de R1579721 responde 200. La mayoría tiene fecha de publicación de 2020 a 2025: Workday las seguía mostrando. Al cerrarse, las activas de IQVIA bajan cerca de 42 sin que haya cambiado el mercado; sus cierres llevan `valor = 'cambio_plataforma'`. Las cifras de IQVIA anteriores al 15 dic incluyen esas vacantes antiguas: tómalo en cuenta al comparar periodos.
- **GSK bajó de 34 vacantes (2 dic) a 12 o 13 (15 dic)** en las dos fuentes. En D1 quedaban 30 activas que hoy no aparecen en ninguna. Se abrieron seis al azar en el portal y las seis responden 410 (retirada). El control de caída (la mitad de la mediana) deja la lectura `sospechosa` todos los días hasta que se acepte a mano una vez: `/run?key=<RUN_KEY>&fuente=gsk&aceptar=1`.
- **Cómo lee el listado de IQVIA:** `/es/jobs` trae embebidas todas las vacantes del mundo (3,671 filas, una por sede; 1,651 requisiciones). El lector une las sedes por requisición y toma los 7 países. La sede 0 es la principal.
- **Control de que está completo:** el sitemap del idioma lista las mismas fichas (3,671 de 3,671 el 15 dic). Si al listado le falta más del 2 % del sitemap, o el sitemap no responde, la lectura queda `parcial`, con el motivo en `error`, y no cierra nada. Dentro de ese margen, una vacante que siga en el sitemap tampoco se cierra. Si la página cambia de formato, la lectura queda en `error`.
- **Si el portal falla:** no se cierra ninguna vacante y el motivo queda en `vacantes_corridas`. No hay cambio automático a Workday: dos fuentes que se alternan mostrarían las 42 como reabiertas y cerradas.
- **Cómo volver a Workday:** si `/api/weekly-report` muestra `iqvia`, `fortrea` o `gsk` varios días en `diarias_sin_lectura_buena_2d`, sustituye su línea en `src/lib/vacantes-fuentes.ts` por la de Workday (están en el comentario que las precede), corre las pruebas de `portales` y `ritmo` (fallarán donde esperan el portal propio: ajusta ahí la fuente), despliega el worker y el sitio (`weekly-report` usa la misma lista para saber qué fuentes son diarias) y haz una carga manual. La fuente vuelve a los lunes. Las URL guardadas del portal no se cambian solas. Las altas y reaperturas del regreso no llevan la marca `cambio_plataforma`: excluye ese día al medir mercado. Si Workday sigue en 429, el respaldo tampoco lee.
- **Modalidad:** el portal de IQVIA la da en 185 de 227 vacantes ("Home-based" se guarda como remoto, "Hybrid" como híbrido, "Office-based" como presencial; "Field-based" queda sin modalidad). Workday casi nunca la daba. Solo se llena en las altas nuevas; su aumento desde el 15 dic es de la fuente.
- **Países de una vacante ya guardada:** no se recalculan al cambiar de plataforma (igual que en las cinco anteriores). El 15 dic había 5 con países distintos entre Workday y el portal.
- **Primera carga:** a mano tras el despliegue. IQVIA pide 3 peticiones y las fichas nuevas (1 el 15 dic); Fortrea, 14 y las suyas; GSK, 10 y las suyas. Como Workday leyó bien IQVIA y Fortrea ese mismo día, no cierran nada hasta pasadas 30 h: los cierres salen en el cron del 17 dic.
- **Ritmo:** IQVIA, 1 s de pausa, 25 s de tiempo máximo y un 429 en el listado o las fichas corta la lectura sin reintento (el robots.txt se repite una vez). Cada página pesa unos 2 MB. Fortrea y GSK, el ritmo de Phenom: 0.4 s y un solo reintento por página a los 2.5 s, también ante 429; tras 5 fichas fallidas seguidas se corta.
- **Cómo se mide:** `SELECT substr(ts, 1, 10) AS dia, fuente, estado, vistas, nuevas, cerradas, error FROM vacantes_corridas WHERE fuente IN ('iqvia', 'fortrea', 'gsk') AND ts >= '2026-12-15' ORDER BY ts`. Indicador: días con lectura `ok` por semana (con Workday, del 3 al 14 dic ninguno de los tres).
- **Pruebas:** `node scripts/test-vacantes-portales.mjs` (trozos cortados, plantilla distinta, sitemap, 429, cambio de plataforma y portal caído con el worker completo).

### Análisis de largo plazo con dos ritmos de lectura (desde el 7 dic 2026)

La unidad común es la **semana**, para todas las fuentes, también las diarias y también hacia atrás. No compares días.

1. **Corte semanal:** la foto del lunes en `vacantes_diario`. `vacantes_diario` repite la última cifra conocida de una fuente aunque ese día no se haya leído, así que cada fuente entra solo si tiene una corrida `ok` ese lunes:
   ```sql
   SELECT c.fecha, c.fuente, d.pais, d.rol, d.nivel, COALESCE(d.activas, 0) AS activas,
          COALESCE(d.activas_principal, 0) AS activas_principal, d.reglas
   FROM (SELECT DISTINCT substr(ts, 1, 10) AS fecha, fuente FROM vacantes_corridas
         WHERE estado = 'ok' AND strftime('%w', substr(ts, 1, 10)) = '1') c
   LEFT JOIN vacantes_diario d ON d.fecha = c.fecha AND d.fuente = c.fuente;
   ```
   Una fuente leída sin vacantes sale con 0; una fuente sin lectura no sale.
2. **Panel fijo:** para comparar dos semanas, usa solo las fuentes con lectura buena en las dos. Di cuántas son.
3. **Hueco del 2 al 13 dic 2026:** las fuentes Workday sin lectura buena no tienen dato en esas semanas. No se interpola ni se cuenta como estabilidad. Si el 14 dic falla, el hueco se alarga hasta su primera lectura buena.
4. **Aperturas:** en todas las fuentes y en toda la historia, cuenta solo las vacantes que estuvieron visibles algún lunes, y asígnalas al primer lunes en que se vieron:
   ```sql
   SELECT date(substr(primera_vez, 1, 10), 'weekday 1') AS semana, fuente, COUNT(*) AS aperturas
   FROM vacantes
   WHERE cohorte_inicial = 0 AND date(substr(primera_vez, 1, 10), 'weekday 1') <= substr(ultima_vez, 1, 10)
   GROUP BY 1, 2;
   ```
   Sin ese filtro, el cambio de ritmo parecería una caída: 113 de 1,139 altas de Workday anteriores al 24 nov (10 %) nunca estuvieron visibles un lunes. El primer corte tras el hueco junta varias semanas: exclúyelo o repártelo con `fecha_publicacion`.
5. **Cierres:** el cierre real está entre `fecha_cierre` (último día vista) y `cerrada_en` (detección). En las semanales ese intervalo es de unos 7 días, y de 13 o más en el primer corte. Cuenta por semana de `cerrada_en`, siempre con `activa = 0` (al reabrir, `cerrada_en` no se borra), con el mismo filtro de "visible algún lunes", y excluye el primer corte tras el hueco.
6. **Días publicada:** da el intervalo (mínimo con `fecha_cierre`, máximo con `cerrada_en`) o compara en semanas. No compares la duración de fuentes diarias y semanales en días.

### Protocolo antes de publicar una cifra

1. Congela el periodo: fecha, versión de reglas (`vacantes_diario.reglas`) y panel de fuentes con `alta` anterior al periodo.
2. Excluye la cohorte inicial, los bancos de talento y las perpetuas. Por país, usa solo `es_principal = 1`.
3. Por cada cifra, revisa a mano una muestra aleatoria de 30 vacantes del numerador y 30 del denominador. Publica solo si la precisión es de 90 % o más; si no, corrige la regla, reprocesa y repite.
4. Da el número absoluto junto al porcentaje. No publiques cortes con menos de 30 vacantes.
5. Di siempre "lo que publican estas N empresas en sus portales" y cuánto aporta la fuente más grande. Al 23 oct 2026, contando ofertas distintas, IQVIA es 18 % (255 de 1,381).
6. En comparaciones entre periodos, que un revisor independiente vuelva a correr la consulta desde la foto congelada.

## Medición

**Inicio de la medición del lanzamiento:** jue 29 oct 2026, 00:00 CDMX (`MEDICION_LANZAMIENTO_DESDE` en `src/pages/api/weekly-report.ts`). Antes, el tráfico de `/vacantes` y de las landings de libros fue casi todo de pruebas internas; el reporte semanal lo ignora. Los teasers en LinkedIn (desde el lun 26) se miden con las analíticas de LinkedIn y los suscriptores del newsletter.


`vacantes_eventos` guarda cuatro eventos:
- `vacantes_viewed`
- `vacantes_filtered`
- `vacancy_clicked`, con rol, país, empresa y nivel tomados de la tabla, no del cliente
- `tool_clicked`, con la herramienta: simulador, cv o quiz

Cada evento lleva el identificador anónimo `aid`, los UTM y el dominio de origen. No guarda correo ni IP.

El reporte semanal lee la sección `vacantes`: vacantes activas, nuevas y cerradas, fuentes con error, eventos, personas únicas, clics por rol y país, paso a herramientas y campañas. Para el análisis semestral, cruza los clics por rol con `mercado_respuestas.rol_interes`.

## Reglas r9 (24 nov 2026): hallazgos de las pruebas del curso

Pruebas: `node scripts/test-vacantes-clasificar.mjs` (casos reales y adversarios).

- **Roles nuevos.** `datos_clinicos` ("Datos clínicos y bioestadística": gestión y revisión de datos clínicos, bioestadística, programación estadística, codificación médica) sale de `datos_ti`, que pasa a "TI, datos y analítica". `operaciones` ("Producción, mantenimiento y cadena de suministro") sale de `calidad_manufactura`, que conserva su id para no romper la serie ni los enlaces guardados, pero ahora es "Calidad y validación". Los puestos legales van a `corporativo` antes que a calidad.
- **Otros arreglos de rol:** errata "Clinial Research Associate", "SMA I/II" (no "Medical Advisor SMA", que es atrofia muscular espinal), SrCRA, CTC con FSP y Country Approval van a investigación clínica; "Business Developer" y "Proposal Developer" a comercial.
- **Datos clínicos con contexto.** Cede ante Project Manager clínico y Medical Affairs. "Data manager" y "statistic" solo cuentan con contexto clínico en el título o en una CRO; no cuentan master data, SPC ni estadística de ventas.
- **Nivel.** "All levels" queda sin nivel. Una vacante que el título marca como de entrada y que pide 5 años o más (`anios_min`) queda sin nivel.
- **Tipo de empresa por vacante.** Thermo Fisher publica PPD (CRO) junto con reactivos, equipos y manufactura. Sus vacantes son `cro` solo si el rol es clínico (no basta regulatorio ni HEOR, que también existen en reactivos IVD) o el texto nombra PPD, FSP, GCP, ensayos o estudios clínicos, o servicios clínicos (equipo, operaciones, suministros, traducciones); si no, `proveedor`. Las funciones corporativas sin señal clínica también quedan como `proveedor`.
- **Duplicados.** `grupo_dup` conserva la fórmula de r8 y, después de cada corrida, une las plazas de la misma fuente y el mismo título con descripción casi igual (Jaccard ≥ 0.9 sobre fragmentos de 3 palabras, en los primeros 1,500 caracteres y en el texto completo; `src/lib/vacantes-duplicados.ts`). ICON JR162256 y JR163401 comparten el inicio pero no el final, y quedan separadas. Antes los separaba un tabulador o un subtítulo distinto.
- **País.** Una vacante con sede en São Paulo y México como ubicación adicional sí es de México según el portal; no se quita del filtro. Al filtrar por un país que no es la sede, la tarjeta dice "Sede en Brasil · También en México".
- **Operación.** reprocesar toma primero las activas, la foto diaria se etiqueta con la versión de reglas más vieja entre las activas, y un candado en D1 (tabla `candados`, migración 0015, vence a los 30 min) impide que un reprocesar manual corra a la vez que el cron. `reglas_pendientes` del reporte semanal cuenta toda fila que no está en la versión vigente.
- **Efecto medido sobre las 1,567 activas del 25 nov:** 204 cambian de rol, 5 de nivel, 43 de tipo de empresa y 75 de grupo (ofertas distintas: de 1,460 a 1,429). Por país (rol / nivel / grupo / tipo): MX 72/0/26/17, BR 26/0/20/14, AR 29/1/10/1, CO 17/1/6/2, ES 76/3/7/8, CL 4/0/7/0, PE 3/0/2/1. Muestra manual de 20 cambios: sin falsos positivos nuevos. La serie de `vacantes_diario` de `calidad_manufactura` y `datos_ti` no es comparable antes y después del 24 nov (columna `reglas`).

## Pendiente para el 27 nov

- Sumar fuentes que no usan Workday: Parexel, Syneos, PPD (Thermo Fisher), Takeda, AbbVie, Novo Nordisk, Lilly y laboratorios locales (Liomont, Sanfer, Silanes, Eurofarma, EMS, Aché, Bagó, Tecnoquímicas, Procaps, Grifols, Esteve, Ferrer, Rovi). Estado al 3 dic 2026: ver "Fuentes evaluadas y excluidas" (Novo Nordisk y Grifols entraron por SuccessFactors; Thermo Fisher y Lilly ya estaban; Takeda, AbbVie y Syneos excluidas).
- Revisar con datos reales la tasa de `otro` en la clasificación y ajustar reglas.
- Enlazar `/vacantes` desde la página principal y la navegación global.
