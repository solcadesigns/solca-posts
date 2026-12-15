# Workday 429: diagnóstico y opciones (14 dic 2026)

## Qué pasa
- La API pública de Workday (/wday/cxs/) no usa cuenta ni llave: una cuenta nueva no cambia nada.
- Workday está detrás de la protección de bots de Cloudflare (cookies __cf_bm). Responde 429 de forma intermitente.
- Prueba desde la Mac de Oscar (no desde Cloudflare), 1 consulta por portal y 2 s entre portales, mismo agente que el worker: 8 de 23 dieron 429 a la primera (icon, novartis, astrazeneca, sanofi, roche, viatris, almirall, sartorius). Minutos después, Sanofi respondió 200. No es por IP de Cloudflare ni por leer a diario: la pausa del 7 al 14 dic no lo arregló.
- El worker no reintenta: postJson/getJson lanzan error al primer 429 y la fuente completa queda en error. Las fichas se piden 5 en paralelo.

## Página de referencia (bertamunoz02/busqueda_empleo)
- Sigue actualizando a diario (GitHub Actions, último commit 13 dic 2026).
- Su status.json: 14 de 15 fuentes Workday fallan con 429 (solo Evotec ok). Reintenta 3 veces con 2 a 4 s y no le alcanza.
- Lo que sí le funciona: leer los portales propios de las empresas en vez de Workday. Sitemap: Roche, GSK, Thermo Fisher, Fortrea, Merck KGaA, Lilly. Listado HTML: AstraZeneca, Sanofi, Parexel, Takeda, ICON, Novartis. Todas "ok".

## Opciones (recomendada primero)
1. Reintentos con espera larga y respeto de Retry-After en las consultas Workday (30 s, 90 s, 3 min), fichas de una en una con pausa de 1 s, y repartir las fuentes Workday en varias corridas del día en vez de todas a las 11:00 UTC. Costo: código del worker; mismo plan de Cloudflare. Mide: estado por fuente en vacantes_corridas.
2. Mover a su portal propio las empresas que tienen uno legible (y cuyo robots.txt lo permita): Roche, GSK, AstraZeneca, Sanofi, Novartis, ICON, Fortrea. Cubre 5 de las 8 que hoy fallan. Requiere lectores de sitemap y de listado TalentBrew; Phenom ya existe (Lilly, PPD).
3. Workday semanal sigue como red de seguridad para las demás.

## Lo que no se recomienda
- Cuenta nueva: no hay cuenta en juego.
- Rotar IPs, proxies o fingir un navegador para esquivar el 429: es evadir la protección del portal y rompe la regla de leer solo portales oficiales respetando sus límites.

## Resultado (14 dic 2026, rama `vacantes-workday-429`, sin desplegar)
Se aplicaron las opciones 1 y 2. Detalle, conteos y riesgos en `_docs/VACANTES_BUSCADOR.md`, secciones "Workday: reintentos y cron de los lunes" y "Portales propios en lugar de Workday".

- **Reintentos en Workday:** respeta `Retry-After`; sin él, 30 s, 90 s y 180 s con ±20 % al azar. Una petición a la vez con pausa de 1 s, también en las fichas. Si la espera no cabe en el reloj del cron, la fuente queda en `error` o `parcial` y no cierra nada.
- **Cron de Workday los lunes, cada hora de 11:20 a 23:20 UTC:** cada corrida lee las fuentes Workday que ese día aún no tienen lectura buena. El cron de las 11:00 queda para las diarias.
- **Portal propio:** ICON, AstraZeneca y Sanofi por TalentBrew (páginas de localidad; `/search-jobs/`, prohibido en el `robots.txt` de Sanofi e ICON, no se usa), Novartis por su portal y Roche por Phenom. Mismo id de vacante (`fuente:<requisición>`): la historia sigue. ICON, leída el mismo día por Workday y por su portal, coincide en 166 de 173 vacantes.
- **Siguen en Workday, con reintentos:** GSK (su Phenom mostró 15 vacantes en los 7 países contra 36 de su Workday) y las otras 17 fuentes Workday, entre ellas Viatris, Almirall, Sartorius y Fortrea (fuera del alcance de este cambio).
- **15 dic 2026:** IQVIA, Fortrea y GSK pasan a su portal propio con lectura diaria; Workday queda como respaldo manual. MSD y Almirall siguen en Workday. Ver `VACANTES_BUSCADOR.md`, "IQVIA, Fortrea y GSK: portal propio y respaldo en Workday".
- **Decisión de Oscar (14 dic 2026):** Sanofi e ICON se leen por páginas de localidad.
- **Revisión independiente (14 dic 2026):** corregidos el arranque en workerd, las fichas rotas que dejaban una fuente parcial para siempre, los reintentos del `robots.txt` de Workday y los casos menores. Detalle en `VACANTES_BUSCADOR.md`.
- **Cómo se mide:** estado por fuente en `vacantes_corridas`. Indicadores: fuentes Workday con lectura buena cada lunes y cuántas corridas les tomó; las cinco fuentes movidas con lectura `ok` diaria.
