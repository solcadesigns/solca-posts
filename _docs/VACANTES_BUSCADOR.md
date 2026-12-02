# Buscador de vacantes · solcaciencia.com/vacantes

Arranque: 22 oct 2026. Lanzamiento parcial: vie 30 oct 2026 (newsletter de vacantes). Lanzamiento completo: vie 27 nov 2026.

## Qué es

Un buscador de vacantes de industria farmacéutica, CROs y medtech en México, Brasil, Argentina, Colombia, Chile, Perú y España. Se actualiza cada día desde los portales oficiales de empleo de cada empresa.

Cada vacante enlaza a la oferta original. Según el rol, también lleva al Simulador de Entrevistas, con el módulo del rol ya elegido, y al analizador de CV.

Reemplaza la captura mensual manual de vacantes ([[vacantes-workflow-v2]] en la memoria de Claude). La tabla diaria acumula el historial que antes se capturaba a mano para el análisis semestral.

Inspiración: https://bertamunoz02.github.io/busqueda_empleo/. Su repositorio no tiene licencia, así que se tomó la idea y el código es propio.

## Piezas

| Pieza | Archivo |
|---|---|
| Fuentes (15 en la v1, todas Workday) | `src/lib/vacantes-fuentes.ts` |
| Clasificación por rol y nivel (reglas sobre el título, sin IA) | `src/lib/vacantes-clasificar.ts` |
| Lector diario (worker `solca-vacantes`, cron 11:00 UTC) | `workers/vacantes/index.ts`, `workers/vacantes/wrangler.jsonc` |
| Tablas D1 `vacantes`, `vacantes_corridas`, `vacantes_eventos` | `migrations/0004_vacantes.sql` |
| Página | `src/pages/vacantes.astro` |
| Medición | `src/pages/api/vacantes-evento.ts`, `page_viewed` con `page='vacantes'`, sección `vacantes` de `/api/weekly-report` |

## Fuentes evaluadas (23 oct 2026)

Lista tomada de la herramienta de referencia. Para cada empresa se revisó si su portal oficial se puede leer (`robots.txt`) y si tiene vacantes en los 7 países.

| Empresa | Plataforma | Estado | Vacantes en los 7 países (23 oct) |
|---|---|---|---|
| IQVIA, ICON, Fortrea, Pfizer, MSD, Novartis, AstraZeneca, Sanofi, Roche, GSK, Amgen, Viatris, BMS, Almirall, Medtronic | Workday | Activas desde el 22 oct | Ver `vacantes_diario` |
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
- Tiempo: los listados de Workday tardan menos de 1 s por página y las fichas van de 5 en 5; Siemens y Organon suman unos 16 s de listado y su primera carga unos 50 s. En un día normal entra en los 12 min del cron. El día que Workday vuelva habrá varios días de vacantes nuevas acumuladas (hasta 400 fichas por fuente): las fuentes del final (Phenom) pueden quedar sin tiempo y saltarse ese día sin cerrar nada. La primera carga de cada fuente, y esa recuperación, conviene hacerlas a mano (`/run?fuente=`), sin límite de reloj.
- CPU: menos de 1 s por fuente Phenom en local; la corrida completa queda muy por debajo del tope de 300,000 ms (`limits.cpu_ms`) y de los 30 millones de ms incluidos al mes.
- D1: la primera carga del lote completo escribe unas 5,000 filas (vacante, ciclo, descriptores y etiquetas); el plan incluye 50 millones al mes.
- No hace falta repartir la corrida en lotes. Si el lote Workday se activa y el cron pasa de 10 min, la salida es un segundo cron (por ejemplo 11:30 UTC) que lea la mitad de las fuentes.


## Reglas

- **Solo portales oficiales de las empresas.** Nunca LinkedIn ni agregadores: leerlos de forma automática viola sus condiciones.
- **Sin IA en la actualización diaria:** cero tokens. El costo es tiempo de Cloudflare dentro del plan Workers Paid; en el estimado de arranque, el consumo queda dentro de lo incluido. Se confirma con la primera semana de uso.
- **Una fuente que falla no cierra vacantes.** Las vacantes solo se marcan como cerradas cuando la lectura de esa fuente fue completa (`estado='ok'` en `vacantes_corridas`).
- **Ritmo:** una fuente a la vez y 5 consultas en paralelo como máximo, una vez al día. El `robots.txt` de myworkdayjobs.com no bloquea la API `/wday/cxs/`.
- **Clasificación:** el rol y el nivel son una estimación a partir del título. La página lo dice. Al cambiar reglas, sube `CLASIFICACION_VERSION`.
- **Cobertura:** una vacante entra si al menos una de sus ubicaciones es de un país objetivo. `pais` es el principal y `paises` incluye todos.

## Operación

- **Despliegue del worker** (Oscar): `cd website/workers/vacantes && npx wrangler deploy`
- **Llave para la carga manual** (una vez): `npx wrangler secret put RUN_KEY`
- **Carga manual** (primera carga o pruebas): `https://solca-vacantes.<subdominio>.workers.dev/run?key=<RUN_KEY>[&fuente=iqvia]`
- **Fallas:** `SELECT * FROM vacantes_corridas WHERE estado != 'ok' ORDER BY ts DESC`
- **Workday sin vacantes en los 7 países (23 nov 2026):** Workday solo lista en la faceta de país los países con vacantes. Si la faceta de país existe (3 o más valores, al menos uno legible en inglés, como "United States") y ninguno es objetivo, el listado sale vacío y completo, y se cierran las vacantes que quedaban. Antes lanzaba "sin facetas de país objetivo" y dejaba abiertas vacantes ya cerradas (BMS, 19 al 23 nov: 2 vacantes de BR y CO). Si falta la faceta de país o viene en otro idioma o formato, sigue siendo error (así no se cierra todo por un cambio del portal).
- **Agregar fuente Workday:** una línea en `vacantes-fuentes.ts`, con host, tenant y site tomados de la URL del portal. Si la empresa tiene un sitio por país, usa `sitiosExtra`.
- **Probar una fuente sin escribir en D1:** `/run?key=<RUN_KEY>&fuente=<id>&modo=probar` (también sirve para las de `FUENTES_PENDIENTES`).
- **Workday 429 (2 dic 2026):** ese día 22 de las 23 fuentes Workday fallaron con `HTTP 429` (desafío de Cloudflare). El lector no cierra nada cuando una fuente falla, así que sus vacantes siguen activas con `ultima_vez` del 1 dic. Si persiste, esas vacantes envejecen sin cerrarse: revisar `vacantes_corridas` a diario.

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
  - vacantes abiertas al cierre del periodo (de `primera_vez` y `fecha_cierre`);
  - nuevas y cerradas;
  - días publicada (mediana, de `fecha_cierre` menos `primera_vez`);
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
- Lo mismo si pretende cerrar más del 30 % de las activas de una fuente en un día.
- Las lecturas incompletas quedan `parcial`.
- El reporte semanal muestra `vacantes.calidad` y las corridas sospechosas.

**Límites conocidos:**
- El rol se clasifica solo con el título. Por ejemplo, IQVIA tiene un "MSL" que en la descripción es delegado comercial.
- La modalidad solo existe en 5 fuentes: **no publiques "% remotos"** salvo con las fuentes que la reportan.
- BMS solo aporta 1 o 2 vacantes porque no tiene faceta de país; hay que configurarla.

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

- Sumar fuentes que no usan Workday: Parexel, Syneos, PPD (Thermo Fisher), Takeda, AbbVie, Novo Nordisk, Lilly y laboratorios locales (Liomont, Sanfer, Silanes, Eurofarma, EMS, Aché, Bagó, Tecnoquímicas, Procaps, Grifols, Esteve, Ferrer, Rovi).
- Revisar con datos reales la tasa de `otro` en la clasificación y ajustar reglas.
- Enlazar `/vacantes` desde la página principal y la navegación global.
