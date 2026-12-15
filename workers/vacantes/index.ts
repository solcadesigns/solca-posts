/**
 * Worker solca-vacantes · lector de vacantes LATAM/España (22 oct 2026).
 *
 * Una vez al día (cron) lee los portales oficiales de las fuentes que tocan ese día (Workday los lunes,
 * el resto a diario; ver tocaLeer en src/lib/vacantes-fuentes.ts), guarda en D1 (tabla `vacantes`) las vacantes de
 * MX, BR, AR, CO, CL, PE y ES, y marca como cerradas las que ya no aparecen.
 * Dos crons (14 dic 2026): CRON_DIARIO (11:00 UTC) lee las fuentes diarias; CRON_WORKDAY (lunes, cada hora de 11:20 a
 * 23:20 UTC) lee las fuentes Workday que ese lunes aún no tienen una lectura buena (ver fuentesWorkdayPendientes).
 * No usa IA: cero tokens. Diseño: _docs/VACANTES_BUSCADOR.md.
 *
 * Carga manual (primera carga o pruebas): GET /run?key=<RUN_KEY>[&fuente=iqvia]
 * Sin &fuente respeta el calendario; con &fuente lee esa fuente aunque no le toque.
 * Recalcular rol, nivel y descriptores tras cambiar reglas: GET /run?key=<RUN_KEY>&modo=reprocesar
 * Probar una fuente (activa o pendiente) sin escribir en D1: GET /run?key=<RUN_KEY>&fuente=<id>&modo=probar
 */
import { FUENTES, FUENTES_PENDIENTES, PAISES_OBJETIVO, esSemanal, principalPorUbicacion, tocaLeer, topeCierre, type Fuente } from '../../src/lib/vacantes-fuentes';
import {
  CLASIFICACION_VERSION,
  clasificarModalidad,
  clasificarNivel,
  clasificarRolEmpresa,
  tipoEmpresaVacante,
} from '../../src/lib/vacantes-clasificar';
import { DESCRIPTORES_VERSION, extraerDescriptores, type Descriptores } from '../../src/lib/vacantes-descriptores';
import { agruparSimilares, grupoBase, tituloDup } from '../../src/lib/vacantes-duplicados';
import { reglasMinimas, soltarCandado, tomarCandado } from '../../src/lib/vacantes-candado';
import { aliasDe, detalle, listar, robotsPermite, rutasDe, type ItemListado } from './plataformas';
// Los crons y la selección de Workday viven en crons.ts: workerd no acepta exportar constantes desde el módulo principal.
import { CRON_DIARIO, CRON_WORKDAY, fuentesWorkdayPendientes } from './crons';

interface Env {
  DB: D1Database;
  RUN_KEY?: string;
}

const MAX_NEW_DETAILS = 400; // detalles nuevos por fuente y corrida; el resto entra en la siguiente lectura de la fuente
// Desde el 14 dic 2026 todas las plataformas piden una ficha a la vez con pausa (1 s, 0.4 s en Phenom; unos 1 a 2 s por ficha con la respuesta):
// en el cron se limita para caber en 15 min. Jibe no pide fichas (la descripción viene en el listado).
const MAX_NEW_DETAILS_CRON = 120;
const FALLAS_SEGUIDAS_MAX = 5; // tras 5 fichas fallidas seguidas se corta la fuente (portal caído o bloqueando)
// Fichas con id provisional (TalentBrew) que no se pudieron resolver (14 dic 2026). Pocas se toleran: la lectura sigue
// 'ok' y cierra. Una ficha rota (sin JSON-LD, sin requisición, 404 o 410) en 3 días seguidos de lectura se descarta
// (vacantes_descartadas) para no dejar la fuente parcial para siempre, y se vuelve a probar a los 14 días. El contador
// vive en la misma tabla con id 'fallo:<id del listado>'. Un 429, un 5xx o una falla de red no cuentan: son pasajeros.
const SIN_RESOLVER_TOLERADAS = 2;
const SIN_RESOLVER_PROPORCION = 0.05;
const FICHA_FALLAS_DESCARTE = 3;
const FICHA_DESCARTE_DIAS = 14;

interface Opciones {
  limite: number; // Date.now() a partir del cual ya no se piden fichas (el cron tiene 15 min de reloj)
  enCron: boolean;
  aceptar?: boolean; // carga manual con ?aceptar=1: una persona revisó el portal y la caída es real
  cron?: 'diario' | 'workday'; // qué cron corre: decide qué fuentes se leen (ver correr)
}

/** Títulos iguales salvo mayúsculas, espacios o entidades (TalentBrew escribe "senior administrative assistant"). */
function mismoTitulo(a: string, b: string): boolean {
  const n = (t: string) => t.normalize('NFC').toLowerCase().replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

/** Host de una URL, o null si no se puede leer. */
function hostDe(url: string | null | undefined): string | null {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
}

const esUrlWorkday = (url: string | null | undefined) => hostDe(url)?.endsWith('.myworkdayjobs.com') ?? false;

/** Motivo de una ficha rota de forma estable, o null si la falla puede ser pasajera (429, 5xx, red). */
function motivoFicha(err: unknown): string | null {
  const m = String(err);
  if (/sin JobPosting/.test(m)) return 'ficha_sin_jsonld';
  if (/sin requisición/.test(m)) return 'ficha_sin_requisicion';
  return /HTTP (404|410)\b/.test(m) ? 'ficha_no_existe' : null;
}

/** Sentencias que guardan los descriptores de una vacante (columnas + etiquetas). */
function descriptoresStmts(db: D1Database, id: string, d: Descriptores): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE vacantes SET idioma_anuncio = ?, ingles = ?, grado_min = ?, anios_min = ?, contrato = ?,
         sponsor_dedicado = ?, inclusion = ?, descriptores_version = ? WHERE id = ?`,
    ).bind(d.idioma_anuncio, d.ingles, d.grado_min, d.anios_min, d.contrato, d.sponsor_dedicado ? 1 : 0, d.inclusion ? 1 : 0, DESCRIPTORES_VERSION, id),
    db.prepare('DELETE FROM vacantes_etiquetas WHERE vacante_id = ?').bind(id),
  ];
  const ins = db.prepare('INSERT OR IGNORE INTO vacantes_etiquetas (vacante_id, tipo, valor) VALUES (?, ?, ?)');
  for (const e of d.etiquetas) out.push(ins.bind(id, e.tipo, e.valor));
  return out;
}

/**
 * Recalcula rol, nivel y descriptores de las vacantes guardadas con una versión
 * anterior de las reglas. Corre en lotes; el cron lo llama cada día.
 */
async function reprocesar(env: Env, limite = 400): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT id, fuente, titulo, descripcion, tipo_empresa, ubicacion, paises, pais_principal_iso FROM vacantes
     WHERE clasificacion_version IS NOT ? OR descriptores_version IS NOT ?
     ORDER BY activa DESC LIMIT ?`, // primero las activas: son las que ven la página y la foto diaria
  )
    .bind(CLASIFICACION_VERSION, DESCRIPTORES_VERSION, limite)
    .all();
  type Fila = { id: string; fuente: string; titulo: string; descripcion: string | null; tipo_empresa: string; ubicacion: string | null; paises: string | null; pais_principal_iso: string | null };
  const lista = (rows.results ?? []) as Fila[];
  const upd = env.DB.prepare(
    'UPDATE vacantes SET rol = ?, nivel = ?, clasificacion_version = ?, tipo_publicacion = ?, grupo_dup = ?, tipo_empresa = ? WHERE id = ?',
  );
  // Filas sin país de sede (anteriores a la columna, o el portal solo daba la ciudad): se aproxima con la ubicación.
  const updPrincipal = env.DB.prepare('UPDATE vacantes SET pais_principal_iso = ?, es_principal = ? WHERE id = ?');
  let stmts: D1PreparedStatement[] = [];
  const fuentePorId = new Map(FUENTES.map((f) => [f.id, f]));
  for (const r of lista) {
    const desc = extraerDescriptores(r.descripcion, r.titulo);
    // r9: el tipo sale de la fuente (Thermo Fisher separa PPD de reactivos y equipos); fuente desconocida: el guardado.
    const f = fuentePorId.get(r.fuente);
    const tipo = f ? tipoEmpresaVacante(f, r.titulo, r.descripcion) : r.tipo_empresa;
    stmts.push(
      upd.bind(
        clasificarRolEmpresa(r.titulo, tipo), clasificarNivel(r.titulo, desc.anios_min), CLASIFICACION_VERSION,
        RX_BANCO_TALENTO.test(r.titulo) ? 'banco_talento' : 'vacante',
        grupoBase(r.fuente, r.titulo, r.descripcion), // agruparDuplicados une después las casi iguales
        tipo,
        r.id,
      ),
    );
    // d4: también las que quedaron sin sede porque el portal solo daba ciudad ("INSURGENTES", "Recife").
    if (r.pais_principal_iso === null) {
      const p = principalPorUbicacion(r.ubicacion, (r.paises ?? '').split(',').filter(Boolean));
      stmts.push(updPrincipal.bind(p, p ? 1 : 0, r.id));
    }
    stmts.push(...descriptoresStmts(env.DB, r.id, desc));
    if (stmts.length >= 80) {
      await env.DB.batch(stmts);
      stmts = [];
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return lista.length;
}

/**
 * Une en un grupo_dup las plazas de la misma fuente y el mismo título con descripción casi igual
 * (src/lib/vacantes-duplicados.ts). Lee id y título de todas las filas, y la descripción solo de los
 * títulos repetidos. Escribe solo las filas cuyo grupo cambia.
 */
async function agruparDuplicados(env: Env): Promise<number> {
  const todas = await env.DB.prepare('SELECT id, fuente, titulo FROM vacantes').all<{ id: string; fuente: string; titulo: string }>();
  const cuenta = new Map<string, number>();
  for (const r of (todas.results ?? []) as Array<{ fuente: string; titulo: string }>) {
    const k = `${r.fuente}|${tituloDup(r.titulo)}`;
    cuenta.set(k, (cuenta.get(k) ?? 0) + 1);
  }
  const ids = ((todas.results ?? []) as Array<{ id: string; fuente: string; titulo: string }>)
    .filter((r) => (cuenta.get(`${r.fuente}|${tituloDup(r.titulo)}`) ?? 0) > 1)
    .map((r) => r.id);
  type Fila = { id: string; fuente: string; titulo: string; descripcion: string | null; primera_vez: string; grupo_dup: string | null };
  const filas: Fila[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const lote = ids.slice(i, i + 50);
    const r = await env.DB.prepare(
      `SELECT id, fuente, titulo, descripcion, primera_vez, grupo_dup FROM vacantes
       WHERE id IN (${lote.map(() => '?').join(',')})`,
    ).bind(...lote).all<Fila>();
    filas.push(...((r.results ?? []) as Fila[]));
  }
  const grupos = agruparSimilares(filas);
  const upd = env.DB.prepare('UPDATE vacantes SET grupo_dup = ? WHERE id = ?');
  const stmts = filas.filter((f) => grupos.get(f.id) !== f.grupo_dup).map((f) => upd.bind(grupos.get(f.id)!, f.id));
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return stmts.length;
}

// "(Pipeline)": requisición permanente de Thermo Fisher para contratar de forma continua (23 oct 2026).
const RX_BANCO_TALENTO = /(banco de talent|talent ?(pool|community)|comunidad de talento|candidatura espont|cadastro reserva|\(pipeline\b)/i;

async function enParalelo<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const x = items[i++];
      await fn(x);
    }
  });
  await Promise.all(workers);
}

interface Resultado {
  fuente: string;
  estado: 'ok' | 'error' | 'parcial' | 'sospechosa';
  vistas: number;
  nuevas: number;
  cerradas: number;
  error?: string;
}

async function leerFuente(env: Env, f: Fuente, ahora: string, opt: Opciones): Promise<Resultado> {
  const res: Resultado = { fuente: f.id, estado: 'ok', vistas: 0, nuevas: 0, cerradas: 0 };
  let ultimaOk: string | null = null;
  try {
    // 0. robots.txt: si el portal prohíbe las rutas que usamos, la fuente se salta (y se registra).
    const { origen, rutas } = rutasDe(f);
    const robots = await robotsPermite(origen, rutas, opt.limite + 90 * 1000);
    if (!robots.ok) throw new Error(/^(sin confirmar|robots\.txt)/.test(robots.regla ?? '') ? robots.regla : `robots.txt lo prohíbe: ${robots.regla}`);

    // 1. Listado completo de los países objetivo. Una lectura incompleta no cierra nada.
    // El listado tiene 90 s más que las fichas: después ya no cabe en los 15 min del cron (SuccessFactors pagina 36 veces).
    const listado = await listar(f, opt.limite + 90 * 1000);
    if (!listado.completo) {
      res.estado = 'parcial';
      res.error = `listado incompleto: no se cierra nada${listado.motivo ? ` (${listado.motivo})` : ''}`;
    }
    const vistos = new Map<string, ItemListado>(listado.items.map((x) => [x.id, x]));
    res.vistas = vistos.size;

    // Controles de calidad: primera lectura de la fuente (cohorte inicial) y caídas bruscas.
    // La mediana se toma desde la última caída aceptada a mano, para que el nuevo nivel sea la referencia.
    const previas = await env.DB.prepare(
      `SELECT vistas, ts FROM vacantes_corridas WHERE fuente = ?1 AND estado = 'ok'
         AND ts >= COALESCE((SELECT MAX(ts) FROM vacantes_corridas WHERE fuente = ?1 AND estado = 'ok' AND error LIKE 'aceptada%'), '')
       ORDER BY ts DESC LIMIT 7`,
    ).bind(f.id).all<{ vistas: number; ts: string }>();
    ultimaOk = ((previas.results ?? []) as Array<{ ts: string }>)[0]?.ts ?? null;
    const historico = ((previas.results ?? []) as Array<{ vistas: number }>).map((r) => r.vistas).sort((a, b) => a - b);
    const primeraLectura = historico.length === 0;
    if (historico.length >= 3) {
      const mediana = historico[Math.floor(historico.length / 2)];
      // Si la fuente cae a la mitad o menos de su mediana, algo cambió en el portal: no se cierra nada.
      if (mediana >= 10 && res.vistas <= mediana * 0.5 && !opt.aceptar) {
        res.estado = 'sospechosa';
        res.error = `vistas ${res.vistas} contra mediana ${mediana}`;
      }
    }

    // 2. Cuáles ya conocemos (guardadas o descartadas antes).
    type Fila = { id: string; titulo: string; activa: number; url: string | null; paises: string | null };
    const conocidas = new Map<string, { titulo: string; activa: number; url: string | null }>();
    const porAlias = new Map<string, string>(); // id del portal (en la URL guardada) → id de la vacante
    // Vacantes guardadas con llave de ruta cuya ruta termina en la requisición (ICON por Workday:
    // icon:/job/Mexico-Mexico-City/Facilities---Admin-Coordinator_JR158444): fuente:<requisición> → id guardado.
    const porReqEnRuta = new Map<string, string>();
    const activasEnD1: Fila[] = [];
    const rows = await env.DB.prepare('SELECT id, titulo, activa, url, paises FROM vacantes WHERE fuente = ?').bind(f.id).all<Fila>();
    for (const r of (rows.results ?? []) as Fila[]) {
      conocidas.set(r.id, { titulo: r.titulo, activa: r.activa, url: r.url });
      const alias = aliasDe(f, r.url);
      if (alias) porAlias.set(alias, r.id);
      const req = r.id.slice(f.id.length + 1).match(/^\/.*_([A-Za-z]{0,4}-?\d{4,})$/)?.[1];
      if (req) porReqEnRuta.set(`${f.id}:${req}`, r.id);
      if (r.activa) activasEnD1.push(r);
    }
    // Cambio de plataforma en curso (14 dic 2026): la fuente ya no se lee por Workday y quedan activas con URL de Workday.
    // Las altas, reaperturas y cierres que salen de ese cambio llevan valor 'cambio_plataforma' en vacantes_ciclo, para no
    // contarlos como movimiento del mercado.
    const cambioEnCurso = !esSemanal(f) && activasEnD1.some((r) => esUrlWorkday(r.url));
    const valorCambio = (url: string | null | undefined) => (!esSemanal(f) && esUrlWorkday(url) ? 'cambio_plataforma' : null);
    // Plataformas cuyo listado no trae la requisición (TalentBrew, 14 dic 2026): si la URL guardada de una vacante es la
    // ficha de este portal, el id del portal ya dice cuál es. Las demás quedan con id provisional y se resuelven al leer su
    // ficha (paso 4). Así las vacantes guardadas en la época de Workday conservan su id (fuente:<requisición>).
    const resueltas = new Set<string>(); // ids definitivos ya vistos en esta lectura (por URL guardada o por su ficha)
    for (const x of listado.items) {
      if (!x.porFicha || !x.alias) continue;
      const id = porAlias.get(x.alias);
      if (!id) continue;
      vistos.delete(x.id);
      x.id = id;
      x.porFicha = false;
      vistos.set(id, x);
      // Otra publicación del portal con la misma requisición (AstraZeneca) se resuelve a este id: no le cambia la URL.
      resueltas.add(id);
    }
    const ciclo = env.DB.prepare('INSERT INTO vacantes_ciclo (vacante_id, ts, evento, valor) VALUES (?, ?, ?, ?)');
    const descartadas = new Set<string>();
    const fallos = new Map<string, { n: number; dia: string }>(); // id del listado → días seguidos con la ficha rota
    const caduca = new Date(Date.parse(ahora) - FICHA_DESCARTE_DIAS * 86400 * 1000).toISOString();
    const desc = await env.DB.prepare('SELECT id, motivo, ts FROM vacantes_descartadas WHERE fuente = ?').bind(f.id).all<{ id: string; motivo: string; ts: string }>();
    for (const r of (desc.results ?? []) as Array<{ id: string; motivo: string; ts: string }>) {
      if (r.id.startsWith('fallo:')) fallos.set(r.id.slice(6), { n: Number(r.motivo.match(/^fallo:(\d+)/)?.[1] ?? 0), dia: r.ts.slice(0, 10) });
      else if (!r.motivo.startsWith('ficha_') || r.ts >= caduca) descartadas.add(r.id);
    }

    // 3. Las conocidas que siguen publicadas: actualizar última vez (y reabrir si estaban cerradas).
    // Si la empresa cambió el título, se actualiza y se marca para reclasificar.
    const siguen = [...vistos.keys()].filter((id) => conocidas.has(id));
    const upd = env.DB.prepare('UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL WHERE id = ?');
    const updTitulo = env.DB.prepare(
      // clasificacion_version vacía (no NULL: la columna es NOT NULL) para que reprocesar la tome.
      "UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL, titulo = ?, clasificacion_version = '', descriptores_version = NULL WHERE id = ?",
    );
    const updUrl = env.DB.prepare('UPDATE vacantes SET url = ? WHERE id = ?');
    const stmtsSiguen: D1PreparedStatement[] = [];
    for (const id of siguen) {
      const previa = conocidas.get(id)!;
      const nuevoTitulo = vistos.get(id)!.titulo;
      if (nuevoTitulo && !mismoTitulo(nuevoTitulo, previa.titulo)) {
        stmtsSiguen.push(updTitulo.bind(ahora, nuevoTitulo, id), ciclo.bind(id, ahora, 'cambio_titulo', previa.titulo.slice(0, 300)));
      } else {
        stmtsSiguen.push(upd.bind(ahora, id));
      }
      if (previa.activa === 0) stmtsSiguen.push(ciclo.bind(id, ahora, 'reapertura', valorCambio(previa.url)));
      // Cambio de plataforma (14 dic 2026): la URL guardada es de otro sitio (Workday) y el listado conoce la del portal.
      const nuevaUrl = vistos.get(id)!.url;
      if (nuevaUrl && valorCambio(previa.url)) {
        stmtsSiguen.push(updUrl.bind(nuevaUrl, id), ciclo.bind(id, ahora, 'cambio_plataforma', previa.url)); // la URL anterior queda en el historial
      }
    }
    for (let i = 0; i < stmtsSiguen.length; i += 50) await env.DB.batch(stmtsSiguen.slice(i, i + 50));

    // 4. Las nuevas: leer el detalle, clasificar e insertar.
    const porLeer = [...vistos.entries()].filter(([id]) => !conocidas.has(id) && !descartadas.has(id));
    const tope = opt.enCron && f.plataforma !== 'jibe' ? MAX_NEW_DETAILS_CRON : MAX_NEW_DETAILS;
    const nuevas = porLeer.slice(0, tope);
    if (nuevas.length < porLeer.length) res.estado = 'parcial';
    const ins = env.DB.prepare(
      `INSERT INTO vacantes (id, fuente, empresa, tipo_empresa, titulo, url, pais, paises, ubicacion, modalidad,
         rol, nivel, fecha_publicacion, primera_vez, ultima_vez, activa, fecha_cierre, descripcion, clasificacion_version,
         pais_principal_iso, es_principal, n_ubicaciones, cohorte_inicial, tipo_publicacion, grupo_dup, id_llave)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET ultima_vez = excluded.ultima_vez, activa = 1, fecha_cierre = NULL`,
    );
    const pendientes: D1PreparedStatement[] = [];
    const insDesc = env.DB.prepare('INSERT OR IGNORE INTO vacantes_descartadas (id, fuente, ts, motivo) VALUES (?, ?, ?, ?)');
    let insertadas = 0;
    let cortado = false;
    let fallasSeguidas = 0;
    let fichasFallidas = 0; // con id definitivo: se vuelven a pedir en la siguiente lectura
    // Fichas con id provisional que no se pudieron resolver: no se sabe qué vacante son.
    const sinResolver: Array<{ id: string; titulo: string; motivo: string | null }> = [];
    const upsDesc = env.DB.prepare(
      'INSERT INTO vacantes_descartadas (id, fuente, ts, motivo) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET ts = excluded.ts, motivo = excluded.motivo',
    );
    const delFallo = env.DB.prepare('DELETE FROM vacantes_descartadas WHERE id = ?');
    const updVista = env.DB.prepare('UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL, url = ? WHERE id = ?');
    const updVistaTitulo = env.DB.prepare(
      "UPDATE vacantes SET ultima_vez = ?, activa = 1, fecha_cierre = NULL, url = ?, titulo = ?, clasificacion_version = '', descriptores_version = NULL WHERE id = ?",
    );
    // Se escribe en lotes de 50 mientras se avanza: si el Worker se corta, lo ya leído queda guardado.
    const vaciar = async () => {
      if (pendientes.length >= 50) await env.DB.batch(pendientes.splice(0, pendientes.length));
    };
    // Una ficha a la vez en todas las plataformas (Workday también desde el 14 dic 2026: pedía 5 en paralelo y respondía
    // 429); cada lector pone su pausa.
    await enParalelo(nuevas, 1, async ([idListado, x]) => {
      if (cortado || Date.now() > opt.limite) {
        cortado = true;
        return;
      }
      try {
        const d = await detalle(f, x.ref, opt.limite);
        fallasSeguidas = 0;
        if (!d) return;
        let id = idListado;
        if (x.porFicha) {
          // Id definitivo con la requisición de la ficha. Sin requisición no se sabe qué vacante es: cuenta como sin
          // resolver (no se guarda con el id del portal, que duplicaría la de Workday).
          if (!d.llave) throw new Error(`ficha sin requisición ${d.url}`);
          if (fallos.has(idListado)) pendientes.push(delFallo.bind(`fallo:${idListado}`));
          id = `${f.id}:${d.llave}`;
          if (!conocidas.has(id) && porReqEnRuta.has(id)) id = porReqEnRuta.get(id)!;
          if (resueltas.has(id)) return; // dos publicaciones del portal con la misma requisición: una sola vacante
          resueltas.add(id);
          const previa = conocidas.get(id);
          if (previa) {
            // Ya guardada (en la época de Workday o con otra URL): cuenta como vista y su URL pasa a la ficha del portal,
            // para reconocerla mañana sin pedir la ficha.
            if (x.titulo && !mismoTitulo(x.titulo, previa.titulo)) {
              pendientes.push(updVistaTitulo.bind(ahora, d.url, x.titulo, id), ciclo.bind(id, ahora, 'cambio_titulo', previa.titulo.slice(0, 300)));
            } else {
              pendientes.push(updVista.bind(ahora, d.url, id));
            }
            if (previa.activa === 0) pendientes.push(ciclo.bind(id, ahora, 'reapertura', valorCambio(previa.url)));
            if (valorCambio(previa.url)) pendientes.push(ciclo.bind(id, ahora, 'cambio_plataforma', previa.url));
            await vaciar();
            return;
          }
          if (descartadas.has(id)) return;
        }
        const titulo = d.titulo || x.titulo;
        const desc = extraerDescriptores(d.descripcion, titulo);
        const tipo = tipoEmpresaVacante(f, titulo, d.descripcion);
        if (!d.paises.length) {
          // El filtro coincidió pero ninguna ubicación es de un país objetivo: no volver a pedirla (con el id del listado,
          // que en TalentBrew es el del portal: el que se verá mañana).
          pendientes.push(insDesc.bind(idListado, f.id, ahora, 'sin_pais_objetivo'));
          return;
        }
        const principal = d.principalIso && (d.paises as string[]).includes(d.principalIso) ? d.principalIso : d.paises[0];
        const sede = d.principalIso ?? principalPorUbicacion(d.ubicacion, d.paises);
        insertadas++;
        pendientes.push(
          ins.bind(
            id, f.id, f.empresa, tipo, titulo, d.url,
            principal, d.paises.join(','), d.ubicacion,
            clasificarModalidad(`${d.modalidad ?? ''} ${titulo}`),
            clasificarRolEmpresa(titulo, tipo), clasificarNivel(titulo, desc.anios_min),
            d.fecha,
            ahora, ahora,
            d.descripcion,
            CLASIFICACION_VERSION,
            sede,
            sede && (PAISES_OBJETIVO as readonly string[]).includes(sede) ? 1 : 0,
            d.nUbicaciones,
            primeraLectura ? 1 : 0,
            RX_BANCO_TALENTO.test(titulo) ? 'banco_talento' : 'vacante',
            grupoBase(f.id, titulo, d.descripcion),
            x.llave,
          ),
          ciclo.bind(id, ahora, 'alta', cambioEnCurso ? 'cambio_plataforma' : null),
          ...descriptoresStmts(env.DB, id, desc),
        );
        await vaciar();
      } catch (err) {
        console.error('detalle falló', f.id, idListado, String(err));
        if (x.porFicha) sinResolver.push({ id: idListado, titulo: x.titulo, motivo: motivoFicha(err) });
        else fichasFallidas++;
        if (++fallasSeguidas >= FALLAS_SEGUIDAS_MAX) cortado = true;
      }
    });
    if (cortado) {
      res.estado = 'parcial';
      res.error = 'lectura de fichas cortada (tiempo o fallas seguidas); sigue en la próxima corrida';
    } else if (sinResolver.length) {
      // Solo se cuenta si la lectura no se cortó: con 5 fallas seguidas el problema es del portal, no de la ficha.
      const hoy = ahora.slice(0, 10);
      let masDias = 0;
      let descartadasHoy = 0;
      for (const x of sinResolver) {
        if (!x.motivo) continue;
        const previo = fallos.get(x.id);
        const n = previo?.dia === hoy ? previo.n : (previo?.n ?? 0) + 1; // dos lecturas el mismo día cuentan una vez
        masDias = Math.max(masDias, n);
        if (n >= FICHA_FALLAS_DESCARTE) {
          descartadasHoy++;
          pendientes.push(upsDesc.bind(x.id, f.id, ahora, x.motivo), delFallo.bind(`fallo:${x.id}`));
        } else pendientes.push(upsDesc.bind(`fallo:${x.id}`, f.id, ahora, `fallo:${n}:${x.motivo}`));
      }
      const quedan = sinResolver.length - descartadasHoy;
      const toleradas = quedan <= SIN_RESOLVER_TOLERADAS && quedan < listado.items.length * SIN_RESOLVER_PROPORCION;
      if (res.estado === 'ok') {
        if (!toleradas) res.estado = 'parcial';
        res.error = `${sinResolver.length} fichas sin resolver (${toleradas ? 'toleradas' : 'no se cierra nada'}; la más persistente, ${masDias} días; descartadas hoy: ${descartadasHoy})`;
      }
    }
    if (fichasFallidas && !res.error) res.error = `${fichasFallidas} fichas nuevas sin leer; se piden de nuevo en la siguiente lectura`;
    const retenidas = activasEnD1.filter((r) => !vistos.has(r.id) && listado.publicadas?.has(r.id)).length;
    if (retenidas && !res.error) res.error = `${retenidas} activas fuera del listado siguen en el sitemap: no se cierran`;
    // País con vacantes activas en D1 que hoy el portal muestra en 0 (TalentBrew, Novartis): puede ser un cambio del
    // portal, no un cierre real. Ese día la lectura queda parcial; si otro día se repite (o con &aceptar=1), se acepta.
    // Solo cuentan las que no se vieron hoy: una vacante de varios países puede seguir en la página de otro.
    if (listado.totalesPais && res.estado === 'ok' && !opt.aceptar) {
      const aCero = PAISES_OBJETIVO.filter((p) => listado.totalesPais![p] === 0)
        .map((p) => ({ p, n: activasEnD1.filter((r) => (r.paises ?? '').split(',').includes(p) && !vistos.has(r.id) && !resueltas.has(r.id) && !listado.publicadas?.has(r.id)).length }))
        .filter((x) => x.n > 0);
      if (aCero.length) {
        const previa = await env.DB.prepare('SELECT error FROM vacantes_corridas WHERE fuente = ? AND ts < ? ORDER BY ts DESC LIMIT 1')
          .bind(f.id, ahora.slice(0, 10)).first<{ error: string | null }>();
        if (!aCero.every((x) => (previa?.error ?? '').includes(`pais_a_cero:${x.p}`))) {
          res.estado = 'parcial';
          res.error = `${aCero.map((x) => `pais_a_cero:${x.p} (${x.n} activas)`).join(', ')}; no se cierra nada hasta confirmarlo otro día o con &aceptar=1`;
        }
      }
    }
    for (let i = 0; i < pendientes.length; i += 50) await env.DB.batch(pendientes.slice(i, i + 50));
    res.nuevas = insertadas;

    // 5. Cerrar las que ya no aparecen. Solo si la lectura fue completa (una falla no cierra nada) y si
    // no se ve desde hace más de 30 horas: dos lecturas en las fuentes diarias, una en las semanales.
    // fecha_cierre es el último día en que se vio y cerrada_en el momento en que se detectó: el cierre real está entre las dos.
    if (res.estado === 'ok') {
      const limite = new Date(Date.parse(ahora) - 30 * 3600 * 1000).toISOString();
      const activas = await env.DB.prepare('SELECT id, ultima_vez, titulo, url FROM vacantes WHERE fuente = ? AND activa = 1 AND ultima_vez < ?')
        .bind(f.id, limite)
        .all<{ id: string; ultima_vez: string; titulo: string; url: string | null }>();
      // Una ficha sin resolver puede ser una vacante guardada: la que tenga el mismo título no se cierra hoy.
      const cerrar = ((activas.results ?? []) as Array<{ id: string; ultima_vez: string; titulo: string; url: string | null }>)
        .filter((r) => !vistos.has(r.id) && !resueltas.has(r.id) && !listado.publicadas?.has(r.id) && !sinResolver.some((x) => mismoTitulo(x.titulo, r.titulo)));
      const totalActivas = await env.DB.prepare('SELECT COUNT(*) AS n FROM vacantes WHERE fuente = ? AND activa = 1').bind(f.id).first<{ n: number }>();
      if (cerrar.length > 5 && cerrar.length > (totalActivas?.n ?? 0) * topeCierre(ultimaOk, ahora) && !opt.aceptar) {
        // Cerrar más que el tope (30 % en un día, 60 % tras varios días) no es normal: se deja para revisión.
        res.estado = 'sospechosa';
        res.error = `pretendía cerrar ${cerrar.length} de ${totalActivas?.n}`;
      } else {
        const cls = env.DB.prepare('UPDATE vacantes SET activa = 0, fecha_cierre = ?, cerrada_en = ? WHERE id = ?');
        const stmts = cerrar.flatMap((r) => [cls.bind(r.ultima_vez.slice(0, 10), ahora, r.id), ciclo.bind(r.id, ahora, 'cierre', valorCambio(r.url))]);
        for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
        res.cerradas = cerrar.length;
        if (opt.aceptar) res.error = `aceptada a mano: ${res.vistas} vistas, ${cerrar.length} cerradas`;
      }
    }
  } catch (err) {
    res.estado = 'error';
    res.error = String(err).slice(0, 300);
  }
  // Días desde la última lectura buena, a la vista en vacantes_corridas (una fuente parcial todos los días no cierra nada).
  if (res.estado !== 'ok' && ultimaOk) {
    const dias = Math.floor((Date.parse(ahora) - Date.parse(ultimaOk)) / 86400000);
    if (dias >= 1) res.error = `${res.error ?? res.estado}; ${dias} días sin lectura ok`;
  }
  try {
    await env.DB.prepare(
      'INSERT INTO vacantes_corridas (ts, fuente, estado, vistas, nuevas, cerradas, error) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(ahora, res.fuente, res.estado, res.vistas, res.nuevas, res.cerradas, res.error ?? null)
      .run();
  } catch (err) {
    console.error('bitácora falló', f.id, String(err));
  }
  return res;
}

/**
 * Foto diaria agregada: activas por fuente, país, rol y nivel con la versión de reglas del día.
 * Excluye bancos de talento. Cada país cuenta las vacantes que lo incluyen entre sus ubicaciones
 * (activas) y, aparte, las que lo tienen como ubicación principal (activas_principal).
 */
async function fotoDiaria(env: Env, ahora: string): Promise<void> {
  const fecha = ahora.slice(0, 10);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM vacantes_diario WHERE fecha = ?').bind(fecha),
    env.DB.prepare(
      `INSERT INTO vacantes_diario (fecha, fuente, pais, rol, nivel, activas, activas_principal, reglas)
       SELECT ?, v.fuente, p.k, v.rol, v.nivel, COUNT(*),
              SUM(CASE WHEN v.pais_principal_iso = p.k THEN 1 ELSE 0 END), ?
       FROM vacantes v
       JOIN (SELECT value AS k FROM json_each('["mx","br","ar","co","cl","pe","es"]')) p
         ON (',' || v.paises || ',') LIKE '%,' || p.k || ',%'
       WHERE v.activa = 1 AND COALESCE(v.tipo_publicacion, 'vacante') = 'vacante'
       GROUP BY v.fuente, p.k, v.rol, v.nivel`,
    ).bind(fecha, await reglasDeActivas(env)),
  ]);
}

async function reglasDeActivas(env: Env): Promise<string> {
  const r = await env.DB.prepare(
    'SELECT DISTINCT clasificacion_version AS c, descriptores_version AS d FROM vacantes WHERE activa = 1',
  ).all<{ c: string | null; d: string | null }>();
  return reglasMinimas((r.results ?? []) as Array<{ c: string | null; d: string | null }>, `${CLASIFICACION_VERSION}/${DESCRIPTORES_VERSION}`);
}

/** Reagrupa duplicados sin tumbar la corrida si falla. */
async function agruparDuplicadosSeguro(env: Env): Promise<number> {
  try {
    return await agruparDuplicados(env);
  } catch (err) {
    console.error('agrupar duplicados falló', String(err));
    return -1;
  }
}

/**
 * Prueba de una fuente sin tocar D1 (2 dic 2026): robots.txt, listado completo y hasta 5 fichas.
 * Sirve para decidir si una fuente pendiente (FUENTES_PENDIENTES) ya se puede activar.
 */
async function probar(f: Fuente): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  const { origen, rutas } = rutasDe(f);
  const robots = await robotsPermite(origen, rutas);
  if (!robots.ok) return { fuente: f.id, robots, ms: Date.now() - t0 };
  try {
    const listado = await listar(f);
    const muestra: Array<Record<string, unknown>> = [];
    const porPais: Record<string, number> = {};
    for (const x of listado.items.slice(0, 5)) {
      try {
        const d = await detalle(f, x.ref);
        if (!d) continue;
        const desc = extraerDescriptores(d.descripcion, d.titulo || x.titulo);
        const tipo = tipoEmpresaVacante(f, d.titulo || x.titulo, d.descripcion);
        for (const p of d.paises) porPais[p] = (porPais[p] ?? 0) + 1;
        muestra.push({
          // TalentBrew: el id del listado es provisional; el que se guardaría sale de la requisición de la ficha.
          id: x.porFicha && d.llave ? `${f.id}:${d.llave}` : x.id, titulo: d.titulo, url: d.url, paises: d.paises, sede: d.principalIso, tipo,
          rol: clasificarRolEmpresa(d.titulo || x.titulo, tipo), nivel: clasificarNivel(d.titulo || x.titulo, desc.anios_min),
          descripcion: d.descripcion ? d.descripcion.length : 0,
        });
      } catch (err) {
        muestra.push({ id: x.id, error: String(err).slice(0, 200) });
      }
    }
    return { fuente: f.id, robots, completo: listado.completo, listadas: listado.items.length, paisesEnMuestra: porPais, muestra, ms: Date.now() - t0 };
  } catch (err) {
    return { fuente: f.id, robots, error: String(err).slice(0, 300), ms: Date.now() - t0 };
  }
}

async function correr(env: Env, soloFuente: string | undefined, opt: Opciones): Promise<Resultado[]> {
  const ahora = new Date().toISOString();
  // Cron diario: solo las fuentes diarias. Cron de Workday: las Workday pendientes del lunes. Carga manual: el calendario.
  const fuentes = soloFuente
    ? FUENTES.filter((f) => f.id === soloFuente)
    : opt.cron === 'workday'
      ? await fuentesWorkdayPendientes(env.DB, ahora)
      : FUENTES.filter((f) => tocaLeer(f, ahora) && (opt.cron !== 'diario' || !esSemanal(f)));
  // Cron de Workday sin fuentes pendientes (ya todas leídas hoy, o no es lunes): no hay nada que fotografiar.
  if (opt.cron === 'workday' && !fuentes.length) return [];
  const out: Resultado[] = [];
  for (const f of fuentes) {
    // En el cron, si ya se agotó el tiempo de fichas, las fuentes que faltan no empiezan su listado (el tope de 15 min
    // no perdona). Quedan parciales: no cierran nada y se leen en su siguiente turno.
    if (opt.enCron && Date.now() > opt.limite) {
      const r: Resultado = { fuente: f.id, estado: 'parcial', vistas: 0, nuevas: 0, cerradas: 0, error: 'sin tiempo en el cron; sigue en su próxima lectura' };
      try {
        await env.DB.prepare('INSERT INTO vacantes_corridas (ts, fuente, estado, vistas, nuevas, cerradas, error) VALUES (?, ?, ?, 0, 0, 0, ?)')
          .bind(ahora, f.id, r.estado, r.error).run();
      } catch (err) {
        console.error('bitácora falló', f.id, String(err));
      }
      out.push(r);
      continue;
    }
    out.push(await leerFuente(env, f, ahora, opt)); // una fuente a la vez: amable con los portales
  }
  try {
    await fotoDiaria(env, ahora);
  } catch (err) {
    console.error('foto diaria falló', String(err));
  }
  return out;
}

export default {
  async scheduled(event: { cron?: string } | undefined, env: Env): Promise<void> {
    const inicio = Date.now();
    // Un cron que no es de los dos de wrangler.jsonc no hace nada: mejor un aviso que leer las fuentes equivocadas.
    if (event?.cron !== undefined && event.cron !== CRON_DIARIO && event.cron !== CRON_WORKDAY) {
      console.error('cron desconocido, no se lee nada:', event.cron);
      return;
    }
    const cron = event?.cron === CRON_WORKDAY ? 'workday' : 'diario';
    // 12 min para leer fichas; el resto queda para cerrar, la foto diaria y reprocesar.
    const r = await correr(env, undefined, { limite: inicio + 12 * 60 * 1000, enCron: true, cron });
    if (cron === 'workday' && !r.length) {
      console.log('vacantes workday: sin fuentes pendientes');
      return;
    }
    let reproc = 0;
    let reagrupadas = 0;
    const dueno = await tomarCandado(env.DB, 'reprocesar');
    if (!dueno) console.log('reprocesar ocupado por una corrida manual; se salta hoy');
    else {
      try {
        reproc = Date.now() - inicio < 13.5 * 60 * 1000 ? await reprocesar(env) : 0;
        reagrupadas = await agruparDuplicadosSeguro(env);
        if (reproc > 0) await fotoDiaria(env, new Date().toISOString()); // la foto del día con las reglas vigentes
      } finally {
        await soltarCandado(env.DB, 'reprocesar', dueno);
      }
    }
    console.log('vacantes', cron, JSON.stringify(r), 'reprocesadas', reproc, 'reagrupadas', reagrupadas);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/run') return new Response('solca-vacantes', { status: 200 });
    if (!env.RUN_KEY || url.searchParams.get('key') !== env.RUN_KEY) return new Response('unauthorized', { status: 401 });
    if (url.searchParams.get('modo') === 'reprocesar') {
      const dueno = await tomarCandado(env.DB, 'reprocesar');
      if (!dueno) return new Response(JSON.stringify({ error: 'reprocesar ya está corriendo (cron u otra carga); intenta en 30 min' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      try {
        let total = 0;
        for (let n = await reprocesar(env); n > 0; n = await reprocesar(env)) total += n;
        const reagrupadas = await agruparDuplicadosSeguro(env);
        await fotoDiaria(env, new Date().toISOString());
        return new Response(JSON.stringify({ reprocesadas: total, reagrupadas }), { headers: { 'Content-Type': 'application/json' } });
      } finally {
        await soltarCandado(env.DB, 'reprocesar', dueno);
      }
    }
    const modo = url.searchParams.get('modo');
    if (modo !== null && modo !== 'reprocesar' && modo !== 'probar') {
      return new Response(JSON.stringify({ error: 'modo desconocido (usa reprocesar o probar)' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    if (modo === 'probar') {
      const id = url.searchParams.get('fuente');
      const f = [...FUENTES, ...FUENTES_PENDIENTES].find((x) => x.id === id);
      if (!f) return new Response(JSON.stringify({ error: 'fuente desconocida' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify(await probar(f), null, 2), { headers: { 'Content-Type': 'application/json' } });
    }
    // Carga manual por HTTP: sin límite de reloj (la primera carga de una fuente grande va por aquí).
    // ?aceptar=1 (solo con ?fuente=): acepta una caída que el control de calidad marcó como sospechosa.
    const fuente = url.searchParams.get('fuente') ?? undefined;
    if (fuente !== undefined && !FUENTES.some((f) => f.id === fuente)) {
      // Incluye las pendientes: solo se prueban con modo=probar, no se cargan.
      return new Response(JSON.stringify({ error: 'fuente no activa; para una pendiente usa modo=probar' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    const aceptar = url.searchParams.get('aceptar') === '1' && fuente !== undefined;
    const r = await correr(env, fuente, { limite: Number.POSITIVE_INFINITY, enCron: false, aceptar });
    await agruparDuplicadosSeguro(env);
    return new Response(JSON.stringify(r, null, 2), { headers: { 'Content-Type': 'application/json' } });
  },
};
