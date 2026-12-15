/**
 * Fuentes del buscador de vacantes (22 oct 2026; portales propios en lugar de Workday, 14 dic 2026).
 *
 * Solo portales oficiales de empleo de cada empresa. Nunca LinkedIn ni agregadores.
 * Plataformas: Workday (API pública /wday/cxs/, la misma que consume su página de carreras), Jibe, Jobvite
 * y Phenom (página de resultados con datos embebidos y ficha con JSON-LD JobPosting).
 * El lector revisa robots.txt de cada portal en cada corrida y salta la fuente si lo prohíbe.
 * Thermo Fisher / PPD se lee por su portal Phenom: su sitio Workday prohíbe /ThermoFisherCareers/ en robots.txt.
 * Excluidas por robots.txt: Takeda (prohíbe /search-jobs/), ZS (careers-zs.icims.com) y Accenture (/careers/jobsearch).
 * Parexel: su Radancy (jobs.parexel.com) prohíbe /search-jobs/; su Workday lo permite y está en FUENTES_PENDIENTES (2 dic 2026).
 * SuccessFactors (3 dic 2026): Grifols, Boehringer Ingelheim, Grünenthal (con Andrómaco), Novo Nordisk y Chiesi.
 * Servier queda fuera: sus términos de uso prohíben usar un robot u otro medio automatizado para acceder al sitio.
 *
 * Para agregar una fuente Workday: copia una línea y cambia host, tenant y site
 * (están en la URL de su portal: https://<host>/<site>).
 */

// 'proveedor': reactivos, equipos y manufactura por contrato (r9, 24 nov 2026; hoy solo la parte no clínica de Thermo Fisher).
export type TipoEmpresa = 'farma' | 'cro' | 'medtech' | 'consultoria' | 'proveedor';

export interface FuenteWorkday {
  plataforma?: 'workday'; // por omisión
  id: string;
  // Fecha en que la fuente entró al buscador. Para tendencias se compara un panel
  // fijo (fuentes con alta anterior al periodo), porque sumar fuentes infla las cifras.
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  host: string;
  tenant: string;
  site: string;
  // Sitios adicionales del mismo tenant (2 dic 2026). BD publica un sitio por país y Parexel uno para egresados.
  // El listado recorre todos y une por id (fuente:requisición): una vacante repetida entre sitios cuenta una vez.
  // Un sitio adicional sin vacantes (total 0) es un listado vacío, no un error.
  sitiosExtra?: string[];
  // Sitios que ya son de un país (BD): se listan sin filtro de faceta y el país sale de la ficha. Así no dependen
  // de reconocer ciudades en la faceta de ubicaciones (BD no tiene faceta de país; "Santiago" no se reconoce a propósito).
  sitiosDePais?: string[];
  // Empresa con negocios de distinto tipo (J&J, Abbott): ver tipoEmpresaVacante en vacantes-clasificar.ts.
  tipoPorTexto?: TipoPorTexto;
}

/**
 * Tipo por división (2 dic 2026). La vacante toma `tipo` si el TÍTULO coincide con `rx`; si no, el tipo de la fuente.
 * Solo el título: el texto fijo con que abren las fichas de J&J y Abbott nombra todas sus divisiones
 * ("Innovative Medicine and MedTech"; "diagnostics, medical devices, nutritionals…").
 */
export interface TipoPorTexto {
  rx: RegExp;
  tipo: TipoEmpresa;
}

/**
 * Portales Phenom (search-results + ficha con JSON-LD JobPosting, el estándar de schema.org).
 * `base` es la raíz del idioma del portal, sin diagonal final (ej. https://careers.emdgroup.com/us/en).
 */
export interface FuentePhenom {
  plataforma: 'phenom';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  // Fuente que mezcla negocios: sin señal clínica, la vacante toma este tipo (ver tipoEmpresaVacante).
  tipoNoClinico?: TipoEmpresa;
  base: string;
}

/**
 * Portales Jibe (careers.<empresa>.com/api/jobs): JSON público con filtro ?country= y la descripción completa
 * en el listado, así que no hace falta pedir la ficha. `base` es el origen (ej. https://careers.medpace.com).
 */
export interface FuenteJibe {
  plataforma: 'jibe';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
}

/** Portales Jobvite (jobs.jobvite.com/<empresa>): lista HTML en una página y ficha con JSON-LD JobPosting. */
export interface FuenteJobvite {
  plataforma: 'jobvite';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
}

/**
 * Portales SAP SuccessFactors Career Site Builder (3 dic 2026). `base` es el origen del portal, sin diagonal final
 * (ej. https://jobsearch.grifols.com). Detalle en _docs/VACANTES_BUSCADOR.md, "Lector de SuccessFactors".
 * - listado 'busqueda': páginas /search/ (tabla con título, ubicación y fecha) sin filtro; el país sale de la ubicación
 *   de cada fila y solo se pide la ficha de las vacantes de los 7 países. Sirve cuando la búsqueda muestra todas las
 *   vacantes del portal (el total de /search/ es igual al número de vacantes del sitemap.xml).
 * - listado 'sitemap': /sitemap.xml (una petición con todas las vacantes, de todos los idiomas). Para portales cuya
 *   búsqueda filtra por idioma (Boehringer). Se piden solo las fichas cuya URL nombra un país objetivo.
 * `camposPais`: campos de la ficha (data-careersite-propertyid) que traen el país cuando la ubicación no lo dice
 * (Grünenthal: customfield1 = "Chile").
 */
export interface FuenteSuccessFactors {
  plataforma: 'successfactors';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
  listado: 'busqueda' | 'sitemap';
  camposPais?: string[];
}

/**
 * Portales TalentBrew de Radancy (14 dic 2026): AstraZeneca, Sanofi, ICON. Se leen las páginas de localidad por país
 * (`<base>/location/<pais>-jobs/<org>/<geonameid>/2[/<página>]`), que el propio portal publica en su sitemap. No se usa
 * `/search-jobs/`: Sanofi e ICON lo prohíben en robots.txt (mismo motivo por el que Parexel quedó fuera el 23 oct).
 * El listado trae el id de TalentBrew, no la requisición; la requisición (`R-265993`, `R2879888`, `JR166249`) sale del
 * JSON-LD de la ficha (`identifier`), así que el id de la vacante sigue siendo `fuente:<requisición>` como en Workday.
 * `base`: origen y prefijo de idioma, sin diagonal final (https://jobs.sanofi.com/en). `org`: número de organización
 * que aparece en las URL de las fichas (/job/<ciudad>/<título>/<org>/<id>).
 */
export interface FuenteTalentBrew {
  plataforma: 'talentbrew';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
  org: string;
}

/**
 * Portal propio de Novartis (14 dic 2026): www.novartis.com/careers/career-search, una tabla filtrable por país
 * (country[]=LOC_MX) con 10 filas por página, y ficha con JSON-LD JobPosting. La URL de la ficha trae la requisición
 * (req-10068634-…), así que el id sigue siendo `novartis:REQ-…` como en Workday. `base` = https://www.novartis.com.
 */
export interface FuenteNovartis {
  plataforma: 'novartis';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
}

/**
 * Portal propio de IQVIA (15 dic 2026): jobs.iqvia.com, un sitio Next.js. La página /jobs trae embebidas todas las
 * vacantes del mundo (una fila por sede, con requisición, ciudad, país, modalidad y fecha) y el sitemap del idioma las
 * mismas fichas, que sirve para comprobar que el listado está completo. La ficha trae JSON-LD JobPosting. El id sigue
 * siendo `iqvia:R…` como en Workday. `base`: origen e idioma, sin diagonal final (https://jobs.iqvia.com/es).
 */
export interface FuenteIqvia {
  plataforma: 'iqvia';
  id: string;
  alta: string;
  empresa: string;
  tipo: TipoEmpresa;
  base: string;
}

export type Fuente = FuenteWorkday | FuentePhenom | FuenteJibe | FuenteJobvite | FuenteSuccessFactors | FuenteTalentBrew | FuenteNovartis | FuenteIqvia;

export const FUENTES: Fuente[] = [
  // 15 dic 2026: IQVIA, Fortrea y GSK pasan a su portal propio, con lectura diaria. Workday queda como respaldo manual: si el
  // portal deja de servir varios días, se sustituye la línea por la de Workday (misma id y alta) y se despliega:
  //   { id: 'iqvia', alta: '2026-10-22', empresa: 'IQVIA', tipo: 'cro', host: 'iqvia.wd1.myworkdayjobs.com', tenant: 'iqvia', site: 'IQVIA' },
  //   { id: 'fortrea', alta: '2026-10-22', empresa: 'Fortrea', tipo: 'cro', host: 'fortrea.wd1.myworkdayjobs.com', tenant: 'fortrea', site: 'Fortrea' },
  //   { id: 'gsk', alta: '2026-10-22', empresa: 'GSK', tipo: 'farma', host: 'gsk.wd5.myworkdayjobs.com', tenant: 'gsk', site: 'GSKCareers' },
  // Pasos en _docs/VACANTES_BUSCADOR.md, "IQVIA, Fortrea y GSK: portal propio y respaldo en Workday".
  { plataforma: 'iqvia', id: 'iqvia', alta: '2026-10-22', empresa: 'IQVIA', tipo: 'cro', base: 'https://jobs.iqvia.com/es' },
  // 14 dic 2026: ICON, Novartis, AstraZeneca, Sanofi y Roche pasan de Workday (429) a su portal propio. Mismo id
  // de fuente, misma fecha de alta y mismo id de vacante (fuente:<requisición>): la historia sigue. Detalle y conteos en
  // _docs/VACANTES_BUSCADOR.md, "Portales propios en lugar de Workday". Sus Workday eran (host, tenant, site):
  // icon.wd3 icon broadbean_external · novartis.wd3 novartis Novartis_Careers · astrazeneca.wd3 astrazeneca Careers ·
  // sanofi.wd3 sanofi SanofiCareers · roche.wd3 roche roche-ext (todos .myworkdayjobs.com).
  { plataforma: 'talentbrew', id: 'icon', alta: '2026-10-22', empresa: 'ICON', tipo: 'cro', base: 'https://careers.iconplc.com', org: '3784' },
  // Fortrea: Phenom; su jobId es la requisición de Workday (264439).
  { plataforma: 'phenom', id: 'fortrea', alta: '2026-10-22', empresa: 'Fortrea', tipo: 'cro', base: 'https://careers.fortrea.com/us/en' },
  { id: 'pfizer', alta: '2026-10-22', empresa: 'Pfizer', tipo: 'farma', host: 'pfizer.wd1.myworkdayjobs.com', tenant: 'pfizer', site: 'PfizerCareers' },
  { id: 'msd', alta: '2026-10-22', empresa: 'MSD', tipo: 'farma', host: 'msd.wd5.myworkdayjobs.com', tenant: 'msd', site: 'SearchJobs' },
  { plataforma: 'novartis', id: 'novartis', alta: '2026-10-22', empresa: 'Novartis', tipo: 'farma', base: 'https://www.novartis.com' },
  // AstraZeneca publica también con otra organización (43991, enlaces /job/…/43991/…) en el mismo portal; el lector
  // acepta cualquier número de organización en la ruta de la ficha.
  { plataforma: 'talentbrew', id: 'astrazeneca', alta: '2026-10-22', empresa: 'AstraZeneca', tipo: 'farma', base: 'https://careers.astrazeneca.com', org: '7684' },
  { plataforma: 'talentbrew', id: 'sanofi', alta: '2026-10-22', empresa: 'Sanofi', tipo: 'farma', base: 'https://jobs.sanofi.com/en', org: '2649' },
  // Roche: Phenom; su jobId es la requisición de Workday (202611-129131).
  { plataforma: 'phenom', id: 'roche', alta: '2026-10-22', empresa: 'Roche', tipo: 'farma', base: 'https://careers.roche.com/global/en' },
  // GSK: Phenom; su jobId es la requisición de Workday (452737). El 14 dic se descartó por mostrar menos que D1, pero el
  // 15 dic Workday dio 12 y el portal las mismas 12 y una más: lo desactualizado era D1.
  { plataforma: 'phenom', id: 'gsk', alta: '2026-10-22', empresa: 'GSK', tipo: 'farma', base: 'https://jobs.gsk.com/gb/en' },
  { id: 'amgen', alta: '2026-10-22', empresa: 'Amgen', tipo: 'farma', host: 'amgen.wd1.myworkdayjobs.com', tenant: 'amgen', site: 'Careers' },
  { id: 'viatris', alta: '2026-10-22', empresa: 'Viatris', tipo: 'farma', host: 'viatris.wd5.myworkdayjobs.com', tenant: 'viatris', site: 'External' },
  { id: 'bms', alta: '2026-10-22', empresa: 'Bristol Myers Squibb', tipo: 'farma', host: 'bristolmyerssquibb.wd5.myworkdayjobs.com', tenant: 'bristolmyerssquibb', site: 'BMS' },
  { id: 'almirall', alta: '2026-10-22', empresa: 'Almirall', tipo: 'farma', host: 'almirall.wd3.myworkdayjobs.com', tenant: 'almirall', site: 'External' },
  { id: 'medtronic', alta: '2026-10-22', empresa: 'Medtronic', tipo: 'medtech', host: 'medtronic.wd1.myworkdayjobs.com', tenant: 'medtronic', site: 'MedtronicCareers' },
  // 23 oct 2026: Lilly publica en Phenom, pero su postulación y su API son Workday.
  { id: 'lilly', alta: '2026-10-23', empresa: 'Eli Lilly', tipo: 'farma', host: 'lilly.wd115.myworkdayjobs.com', tenant: 'lilly', site: 'LLY' },
  // 23 oct 2026: evaluadas a partir del listado de la herramienta de referencia (ver _docs/VACANTES_BUSCADOR.md).
  { id: 'gilead', alta: '2026-10-23', empresa: 'Gilead', tipo: 'farma', host: 'gilead.wd1.myworkdayjobs.com', tenant: 'gilead', site: 'GileadCareers' },
  { id: 'rovi', alta: '2026-10-23', empresa: 'Rovi', tipo: 'farma', host: 'rovi.wd3.myworkdayjobs.com', tenant: 'rovi', site: 'Rovi_Careers' },
  { id: 'regeneron', alta: '2026-10-23', empresa: 'Regeneron', tipo: 'farma', host: 'regeneron.wd1.myworkdayjobs.com', tenant: 'regeneron', site: 'Careers' },
  { id: 'ipsen', alta: '2026-10-23', empresa: 'Ipsen', tipo: 'farma', host: 'ipsen.wd103.myworkdayjobs.com', tenant: 'ipsen', site: 'Ipsen_Careers' },
  { id: 'lonza', alta: '2026-10-23', empresa: 'Lonza', tipo: 'farma', host: 'lonza.wd3.myworkdayjobs.com', tenant: 'lonza', site: 'Lonza_Careers' },
  { id: 'sartorius', alta: '2026-10-23', empresa: 'Sartorius', tipo: 'medtech', host: 'sartorius.wd3.myworkdayjobs.com', tenant: 'sartorius', site: 'SartoriusCareers' },
  // 24 oct 2026: consultoría de life sciences. Trinity tiene oficina en Ciudad de México.
  // ZS y Accenture quedan fuera: su robots.txt prohíbe la búsqueda (ZS publica en careers-zs.icims.com).
  { id: 'trinity', alta: '2026-10-24', empresa: 'Trinity Life Sciences', tipo: 'consultoria', host: 'trinitylifesciences.wd108.myworkdayjobs.com', tenant: 'trinitylifesciences', site: 'Trinity' },
  // 24 oct 2026: Medpace (CRO, API Jibe; robots pide 5 s entre peticiones) y BioMarin (Jobvite).
  { plataforma: 'jibe', id: 'medpace', alta: '2026-10-24', empresa: 'Medpace', tipo: 'cro', base: 'https://careers.medpace.com' },
  { plataforma: 'jobvite', id: 'biomarin', alta: '2026-10-24', empresa: 'BioMarin', tipo: 'farma', base: 'https://jobs.jobvite.com/biomarin' },
  // Las fuentes Phenom van al final: son las más lentas (una ficha a la vez).
  { plataforma: 'phenom', id: 'merckkgaa', alta: '2026-10-23', empresa: 'Merck KGaA (EMD)', tipo: 'farma', base: 'https://careers.emdgroup.com/us/en' },
  // Thermo Fisher (incluye PPD): su sitio Workday prohíbe la lectura en robots.txt, pero su portal público (Phenom) la permite.
  { plataforma: 'phenom', id: 'thermofisher', alta: '2026-10-23', empresa: 'Thermo Fisher (PPD)', tipo: 'cro', tipoNoClinico: 'proveedor', base: 'https://jobs.thermofisher.com/global/en' },
  // 2 dic 2026, lote 1: probadas en local con listado y fichas (ver _docs/VACANTES_BUSCADOR.md, "Lote 1").
  { plataforma: 'phenom', id: 'siemenshealthineers', alta: '2026-12-02', empresa: 'Siemens Healthineers', tipo: 'medtech', base: 'https://careers.siemens-healthineers.com/global/en' },
  { plataforma: 'phenom', id: 'organon', alta: '2026-12-02', empresa: 'Organon', tipo: 'farma', base: 'https://jobs.organon.com/us/en' },
  // 3 dic 2026: SAP SuccessFactors (Career Site Builder), probadas en local (ver _docs/VACANTES_BUSCADOR.md, "Lector de SuccessFactors").
  // Al final: una ficha a la vez con pausa de 1 s. Grifols es farma de hemoderivados (plasma).
  { plataforma: 'successfactors', id: 'grifols', alta: '2026-12-03', empresa: 'Grifols', tipo: 'farma', base: 'https://jobsearch.grifols.com', listado: 'busqueda' },
  // Su búsqueda muestra solo las vacantes del idioma activo (en_US: 640 de 875): se lee el sitemap.
  { plataforma: 'successfactors', id: 'boehringer', alta: '2026-12-03', empresa: 'Boehringer Ingelheim', tipo: 'farma', base: 'https://jobs.boehringer-ingelheim.com', listado: 'sitemap' },
  // Andrómaco (Chile) publica en este portal (evaluación del 2 dic); sus fichas no la nombran. La ficha solo trae la ciudad; el país va en customfield1.
  { plataforma: 'successfactors', id: 'grunenthal', alta: '2026-12-03', empresa: 'Grünenthal', tipo: 'farma', base: 'https://careers.grunenthal.com', listado: 'busqueda', camposPais: ['customfield1'] },
  { plataforma: 'successfactors', id: 'novonordisk', alta: '2026-12-03', empresa: 'Novo Nordisk', tipo: 'farma', base: 'https://careers.novonordisk.com', listado: 'busqueda' },
  { plataforma: 'successfactors', id: 'chiesi', alta: '2026-12-03', empresa: 'Chiesi', tipo: 'farma', base: 'https://careers.chiesi.com', listado: 'busqueda' },
];

/**
 * Ritmo de lectura (7 dic 2026, decisión de Oscar). Workday responde 429 desde el 2 dic: sus fuentes descansan
 * hasta el lunes 14 dic y desde entonces se leen una vez por semana, los lunes. Las demás se leen a diario.
 * No hay reintento entre semana. El cron diario corre a las 11:00 UTC (5:00 en CDMX): el día UTC y el de CDMX coinciden.
 * Desde el 14 dic 2026 las Workday se leen en el cron de los lunes de cada hora (11:20 a 23:20 UTC): cada corrida toma
 * las que ese lunes aún no tienen una lectura buena (workers/vacantes/index.ts, fuentesWorkdayPendientes).
 */
export const LECTURA_SEMANAL_DESDE = '2026-12-14';

export function esSemanal(f: Fuente): boolean {
  return f.plataforma === undefined || f.plataforma === 'workday';
}

/** ¿Toca leer esta fuente en la corrida de `ahora` (ISO)? */
export function tocaLeer(f: Fuente, ahora: string): boolean {
  if (!esSemanal(f)) return true;
  return ahora.slice(0, 10) >= LECTURA_SEMANAL_DESDE && new Date(ahora).getUTCDay() === 1;
}

/**
 * Proporción máxima de vacantes activas que una lectura puede cerrar sin revisión. En un día, 30 %.
 * Si pasaron más de 3 días desde la última lectura buena, 60 %: del 23 al 29 nov 2026 Amgen y Pfizer
 * cerraron cerca de 45 % en una semana normal.
 */
export function topeCierre(ultimaOk: string | null, ahora: string): number {
  if (!ultimaOk) return 0.3;
  return Date.parse(ahora) - Date.parse(ultimaOk) > 3 * 86400000 ? 0.6 : 0.3;
}

/**
 * Lote 1 de Workday (2 dic 2026), configurado pero FUERA del cron y de los textos del sitio.
 * Motivo: desde el 2 dic 2026 Workday responde 429 con una página de desafío de Cloudflare ("Security Check")
 * a lectores automáticos. Ese día fallaron en producción 22 de las 23 fuentes Workday activas, y en local las 7 de
 * este lote no se pudieron leer. Hasta que Workday vuelva a responder, no hay listado ni fichas probadas.
 * No se intenta esquivar el desafío.
 *
 * Para activar una: pruébala con /run?key=<RUN_KEY>&fuente=<id>&modo=probar (no escribe en D1). Si lista y
 * lee fichas, mueve su línea a FUENTES, cambia `alta: 'POR-DEFINIR'` por la fecha del despliegue (YYYY-MM-DD), despliega y haz la primera carga
 * con /run?key=<RUN_KEY>&fuente=<id>. Bayer no está aquí: Oscar la dejó fuera (robots.txt sin confirmar).
 * Evaluación: _docs/FUENTES-NUEVAS-BUSCADOR-2026-12.txt.
 */
// Por calibrar con la primera lectura real (no hubo datos el 2 dic). J&J pone la división al final del título
// ("– Johnson & Johnson Innovative Medicine" / "MedTech"). Abbott casi nunca la nombra en el título: queda farma
// salvo que el título diga diagnóstico o dispositivos. Si cambian después de activar, sube CLASIFICACION_VERSION.
const TIPO_JNJ: TipoPorTexto = { rx: /(MedTech|DePuy|Synthes|Ethicon|Biosense Webster|Abiomed|Shockwave|Cerenovus|J&J Vision|Johnson & Johnson Vision)/i, tipo: 'medtech' };
const TIPO_ABBOTT: TipoPorTexto = { rx: /(diagnostic|diagn[oó]stic|medical devices?|dispositivos m[eé]dicos|vascular|neuromodulation|structural heart|electrophysiology|heart failure|diabetes care|FreeStyle Libre)/i, tipo: 'medtech' };

export const FUENTES_PENDIENTES: FuenteWorkday[] = [
  // J&J y Abbott mezclan farma y tecnología médica o diagnóstico: el tipo va por división (tipoPorTexto).
  { id: 'jnj', alta: 'POR-DEFINIR', empresa: 'Johnson & Johnson', tipo: 'farma', host: 'jj.wd5.myworkdayjobs.com', tenant: 'jj', site: 'JJ', tipoPorTexto: TIPO_JNJ },
  { id: 'abbott', alta: 'POR-DEFINIR', empresa: 'Abbott', tipo: 'farma', host: 'abbott.wd5.myworkdayjobs.com', tenant: 'abbott', site: 'abbottcareers', tipoPorTexto: TIPO_ABBOTT },
  // BD publica un sitio por país; el de EE. UU. no trae vacantes de la región. Se unen por requisición.
  {
    id: 'bd', alta: 'POR-DEFINIR', empresa: 'BD', tipo: 'medtech', host: 'bdx.wd1.myworkdayjobs.com', tenant: 'bdx', site: 'EXTERNAL_CAREER_SITE_MEXICO',
    sitiosExtra: ['EXTERNAL_CAREER_SITE_BRAZIL', 'EXTERNAL_CAREER_SITE_ARGENTINA', 'EXTERNAL_CAREER_SITE_COLOMBIA', 'EXTERNAL_CAREER_SITE_CHILE', 'EXTERNAL_CAREER_SITE_PERU', 'EXTERNAL_CAREER_SITE_SPAIN'],
    sitiosDePais: ['EXTERNAL_CAREER_SITE_MEXICO', 'EXTERNAL_CAREER_SITE_BRAZIL', 'EXTERNAL_CAREER_SITE_ARGENTINA', 'EXTERNAL_CAREER_SITE_COLOMBIA', 'EXTERNAL_CAREER_SITE_CHILE', 'EXTERNAL_CAREER_SITE_PERU', 'EXTERNAL_CAREER_SITE_SPAIN'],
  },
  { id: 'worldwide', alta: 'POR-DEFINIR', empresa: 'Worldwide Clinical Trials', tipo: 'cro', host: 'worldwide.wd1.myworkdayjobs.com', tenant: 'worldwide', site: 'External' },
  // Parexel se excluyó el 23 oct por el robots.txt de jobs.parexel.com (Radancy). Su Workday sí permite estos sitios.
  { id: 'parexel', alta: 'POR-DEFINIR', empresa: 'Parexel', tipo: 'cro', host: 'parexel.wd1.myworkdayjobs.com', tenant: 'parexel', site: 'Parexel_External_Careers', sitiosExtra: ['Parexel_University_Career_Site'] },
  { id: 'stryker', alta: 'POR-DEFINIR', empresa: 'Stryker', tipo: 'medtech', host: 'stryker.wd1.myworkdayjobs.com', tenant: 'stryker', site: 'StrykerCareers' },
  { id: 'ferring', alta: 'POR-DEFINIR', empresa: 'Ferring', tipo: 'farma', host: 'ferring.wd3.myworkdayjobs.com', tenant: 'ferring', site: 'Ferring' },
];

/** Nombre del país como lo filtran los portales Phenom (parámetro qcountry). */
export const PAIS_EN: Record<PaisObjetivo, string> = {
  mx: 'Mexico', br: 'Brazil', ar: 'Argentina', co: 'Colombia', cl: 'Chile', pe: 'Peru', es: 'Spain',
};

export const PAISES_OBJETIVO = ['mx', 'br', 'ar', 'co', 'cl', 'pe', 'es'] as const;
export type PaisObjetivo = (typeof PAISES_OBJETIVO)[number];

export const PAIS_NOMBRE: Record<PaisObjetivo, string> = {
  mx: 'México', br: 'Brasil', ar: 'Argentina', co: 'Colombia', cl: 'Chile', pe: 'Perú', es: 'España',
};

/**
 * Reconoce el país en textos de ubicación de Workday. Dos tipos de pista:
 * - códigos ISO3 en mayúsculas al inicio de un segmento ("MEX - Ciudad de México"), sensibles a mayúsculas
 *   para no confundir "Col." (colonia) con Colombia;
 * - nombres de país en inglés, español y portugués, y solo ciudades sin homónimos en otros países
 *   (se excluyen Lima, Valencia, Guadalajara, Santiago, Cali: existen en EE. UU., Venezuela o España).
 * El país principal sale del código ISO del detalle (alpha2Code); esto es para las ubicaciones adicionales.
 */
const PAIS_ISO3: Record<PaisObjetivo, RegExp> = {
  mx: /(^|[|,;]\s*)MEX\b/, br: /(^|[|,;]\s*)BRA\b/, ar: /(^|[|,;]\s*)ARG\b/, co: /(^|[|,;]\s*)COL\b/,
  cl: /(^|[|,;]\s*)CHL\b/, pe: /(^|[|,;]\s*)PER\b/, es: /(^|[|,;]\s*)ESP\b/,
};
const PAIS_NOMBRE_RX: Record<PaisObjetivo, RegExp> = {
  mx: /(?<!new )(?<![\p{L}])(mexico|méxico|ciudad de m[eé]xico|cdmx|monterrey|toluca)(?![\p{L}])/iu,
  br: /(?<![\p{L}])(brazil|brasil|s[aã]o paulo|rio de janeiro|curitiba|campinas)(?![\p{L}])/iu,
  ar: /(?<![\p{L}])(argentina|buenos aires)(?![\p{L}])/iu,
  co: /(?<![\p{L}])(colombia|bogot[aá]|medell[ií]n)(?![\p{L}])/iu,
  cl: /(?<![\p{L}])(chile)(?![\p{L}])/iu,
  pe: /(?<![\p{L}])(peru|perú)(?![\p{L}])/iu,
  es: /(?<![\p{L}])(spain|españa|espanha|madrid|barcelona)(?![\p{L}])/iu,
};

export function paisesEnTexto(texto: string | null | undefined): PaisObjetivo[] {
  if (!texto) return [];
  return PAISES_OBJETIVO.filter((p) => PAIS_ISO3[p].test(texto) || PAIS_NOMBRE_RX[p].test(texto));
}

/**
 * Ubicación que nombra un país fuera de los siete (Dublín, Londres, Varsovia, EE. UU.…).
 * Sirve cuando el portal no da el país de la sede: si la ubicación no nombra otro país y la vacante
 * solo tiene un país objetivo, la sede es ese país ("INSURGENTES" → México, "Recife" → Brasil).
 */
const RX_OTRO_PAIS = /(ireland|dublin|united kingdom|\buk\b|england|london|reading|leeds|maidenhead|watford|germany|frankfurt|berlin|bulgaria|sofia|poland|warsaw|italy|milan|france|paris|portugal|lisbon|lisboa|sweden|stockholm|gothenburg|serbia|belgrade|hungary|budapest|croatia|zagreb|czech|prague|brno|south africa|johannesburg|united states|\busa\b|new jersey|pennsylvania|belgium|brussels|netherlands|amsterdam|switzerland|india|hyderabad|china|canada|mississauga|burlington|romania|bucharest|bucuresti|greece|athens|turkey|israel|japan|australia|latvia|riga|estonia|tartu|kenya|nairobi|costa rica|\bNLD\b)/i;
const RX_US = /(^|[\s,(-])US([\s,)-]|$)/; // mayúsculas: no confundir con "us"
export function ubicacionFueraDeObjetivo(ubicacion: string | null | undefined): boolean {
  return RX_OTRO_PAIS.test(ubicacion ?? '') || RX_US.test(ubicacion ?? '');
}

/** País de la sede cuando el portal no lo da: por texto de la ubicación o, si hay un solo país objetivo, ese. */
export function principalPorUbicacion(ubicacion: string | null | undefined, paises: readonly string[]): PaisObjetivo | null {
  const porTexto = paisesEnTexto(ubicacion)[0];
  if (porTexto) return porTexto;
  if (paises.length === 1 && !ubicacionFueraDeObjetivo(ubicacion)) return paises[0] as PaisObjetivo;
  return null;
}
