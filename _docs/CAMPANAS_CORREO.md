# Correos de campaña a la lista propia

Envío de correos de campaña a KV `EMAILS` por el stream `broadcast` de Postmark, solo a contactos con permiso comercial. Textos y configuración: `src/lib/campanas-correo.ts` (copiados de `estrategia-linkedin/lanzamiento-ene-2027/correos.md`). Lógica de envío: `src/lib/campana-envio.ts`.

Campañas: `lanzamiento-ene-2027-comparar` y `lanzamiento-ene-2027-curso` (no va a quien ya compró el curso).

## Flujo automático (no hay que correr nada)

Después del deploy, el cron de cada 5 min (`*/5 * * * *`) llama a `/api/campana-tick` solo en el disparo de las 15:30 UTC (9:30 en Mérida), antes de `cv-process-pending` y `cv-medida-process` (patch del cron v10). Según la fecha UTC:

| Fecha | Qué hace |
|---|---|
| mié 6 ene 2027 | dry_run de `comparar`, copia de prueba a hello@ y correo a Oscar con conteos, exclusiones y bloqueos |
| jue 7 ene 2027 | envío real de `comparar` y aviso a Oscar con el resultado |
| mié 13 ene 2027 | lo mismo que el 6, para `curso` |
| jue 14 ene 2027 | envío real de `curso`; acepta hasta 1 compra del curso sin hash (confirmada por Oscar). Más de 1 o cualquier otro bloqueo: no sale y se avisa |
| otra fecha | nada |

Qué revisar el 6 y el 13: la copia en hello@ (enlaces, baja, cómo se ve) y el correo de resumen. Si algo está mal, hay que corregir y desplegar antes de las 9:30 del día siguiente. Si el cron se repite, el candado evita el reenvío. Los avisos llevan el tag `campana-alert`.

`?fecha=AAAA-MM-DD` en `/api/campana-tick` solo sirve con el header `x-broadcast-secret` (pruebas); sin él se usa la fecha real.

## Respaldo manual

Solo si el flujo automático falló (el aviso lo dice).

### Comandos

Antes: `export BROADCAST_SECRET='...'` en la terminal (no se escribe en ningún archivo). Cambia `CAMPANA` por la que toque.

```bash
CAMPANA=lanzamiento-ene-2027-comparar

# 1. Conteo sin enviar ni escribir nada. Revisa eligible, excluded y blockers.
#    En la del curso revisa además alumno_check (productos que cuentan como curso y compras_sin_hash).
curl -s -X POST -H "x-broadcast-secret: $BROADCAST_SECRET" \
  "https://solcaciencia.com/api/campana-correo?campana=$CAMPANA&dry_run=1"

# 2. Una copia de prueba a hello@solcaciencia.com (tag <campaña>-prueba). No toca candado ni reporte.
#    No des clic en "Darte de baja" de la copia: suprimiría a hello@ en el stream broadcast.
curl -s -X POST -H "x-broadcast-secret: $BROADCAST_SECRET" \
  "https://solcaciencia.com/api/campana-correo?campana=$CAMPANA&test_to=hello@solcaciencia.com"

# 3. Envío real (una sola vez por campaña).
curl -s -X POST -H "x-broadcast-secret: $BROADCAST_SECRET" \
  "https://solcaciencia.com/api/campana-correo?campana=$CAMPANA"

# 3b. Solo campaña del curso, si el dry_run pide aceptar compras sin hash: n = alumno_check.compras_sin_hash exacto.
# curl -s -X POST -H "x-broadcast-secret: $BROADCAST_SECRET" \
#   "https://solcaciencia.com/api/campana-correo?campana=$CAMPANA&acepto_sin_hash=<n>"

# 4. Solo si el envío se cortó o abortó (espera 5 min desde la última actualización) o quedaron fallidos.
curl -s -X POST -H "x-broadcast-secret: $BROADCAST_SECRET" \
  "https://solcaciencia.com/api/campana-correo?campana=$CAMPANA&resume=1"
```

## Una sola vez

El candado `campana-lock:<campaña>` se reclama antes de leer la audiencia. Con el candado en `done`, una segunda corrida responde `already_sent` y no envía. Si quedó en `sending` o `done_with_failures`, solo `?resume=1` sigue: manda lo que falta (orden por hash del correo) y reintenta los fallidos. Diez fallos seguidos (que no sean 406) abortan la corrida y avisan a hello@.

## Quién lo recibe

La misma audiencia del newsletter (`blog-broadcast`) con el mismo filtro comercial (`filterMarketingAudience` en `src/lib/broadcast-audience.ts`): opt-in de menos de 730 días, sin baja `newsletter`, `comercial` o `all`, sin supresión en Postmark, con casilla comercial (o legado permitido por `MARKETING_LEGACY_POLICY`, fuera España). `legacy_unread` no se envía.

Campaña del curso: fuera quien tenga una compra aprobada del curso en D1 `hotmart_eventos` (unión por `comprador_hash`). El curso se reconoce por nombre de producto ("ciencia a la industria", el nombre anterior "CV para Ciencias Biológicas y de la Salud…" o "curso"); la variable opcional `CURSO_HOTMART_PRODUCT_ID` (ids separados por coma) agrega ids. Las compras anteriores al 30 oct 2026 no tienen hash y no se pueden excluir: el dry_run las cuenta en `compras_sin_hash`. El envío real responde 409 y no sale nada si: la consulta a D1 falla; no hay ningún hash de alumno aunque la tabla tenga compras (nombre de producto mal reconocido); o hay compras sin hash y no viene `?acepto_sin_hash=<n>` con n igual a ese conteo. Las dos campañas tampoco salen si falla la descarga de supresiones de Postmark. Todos esos bloqueos aparecen en `blockers` del dry_run.

## Qué mide

- Postmark: tag = id de la campaña (aperturas y clics). El reporte semanal lo muestra en `email_health.por_tag`.
- Sitio: enlaces con `utm_source=email&utm_medium=broadcast&utm_campaign=<campaña>&utm_content=<comparar|cvm|privacidad>`; las visitas y conversiones quedan en D1 `eventos` con esos UTM.
- Hotmart: `sck` y `src` = `broadcast-lanzamiento-ene-2027-curso-boton` (Hotmart no guarda utm; el HotLink puede quitar los guiones de src). La venta aparece en `hotmart.por_sck_7d` y `por_etiqueta_7d` del reporte semanal. **Pendiente: verificar la atribución con un clic de prueba** en el enlace de la copia de `test_to` (que llegue al checkout del curso con sck/src) antes del 14 de enero.
- Envío: reporte sin caducidad `campana-report:<campaña>:<ISO>` en KV `EMAILS` (solo conteos) y evento D1 `campana_correo_enviado`. El reporte semanal suma las corridas en `campanas_correo`.

## Baja

El pie lleva `{{{ pm:unsubscribe }}}` en HTML y texto; Postmark lo reemplaza también en envíos sin plantilla ([Postmark](https://postmarkapp.com/support/article/1208-how-to-add-an-unsubscribe-link)). La baja queda en las supresiones del stream `broadcast`, que todo envío masivo excluye.

## Riesgos aceptados

- El candado vive en KV, que es de consistencia eventual: dos corridas casi simultáneas podrían pasar las dos. El cron dispara una vez al día; en el respaldo manual, un solo curl a la vez y nunca el mismo día y hora que el cron.
- Operaciones KV: Cloudflare limita a 1,000 por invocación, y la audiencia de la campaña usa casi todo (tope interno de 980 menos la reserva del candado). Por eso el tick no va en el cron diario (drip y encuestas) sino en el de cada 5 min, y en esa ventana corre primero. Estimado leyendo el código (no medido en producción), con la cola vacía `cv-process-pending` y `cv-medida-process` gastan unas 4 operaciones en total (un `get` de `anthropic_paused` y un `list` cada uno); con la cola llena, hasta unas 60 y 100 respectivamente (leen hasta 20 y 50 entradas, uno o dos `get` por entrada) más unas pocas escrituras. Si la campaña agota el tope, esos dos fallan en ese disparo y reintentan en el siguiente (5 min). Si la audiencia se queda sin operaciones, el envío falla cerrado (`audience_failed` o `legacy_unread`) y avisa; entonces se usa el respaldo manual.
- La exclusión de alumnos une por correo: quien compró el curso con otro correo distinto al de la lista puede recibir la oferta.
