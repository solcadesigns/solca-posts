/**
 * Interruptor único de la comparación CV ↔ vacante (8 dic 2026). Con `cotejo_publico` = 1 en KV CV_LIMITS se abren a la
 * vez la API, el puente del revisor, el botón de /vacantes y la indexación de /comparar-cv. Sin la llave (o si KV falla)
 * todo queda solo para tráfico interno (?interno=1). Encender o apagar no requiere desplegar:
 *   npx wrangler kv key put --binding=CV_LIMITS cotejo_publico 1 --remote
 *   npx wrangler kv key delete --binding=CV_LIMITS cotejo_publico --remote
 */
export async function cotejoPublico(env: Record<string, unknown> | undefined): Promise<boolean> {
  try {
    const kv = env?.CV_LIMITS as KVNamespace | undefined;
    return kv ? (await kv.get('cotejo_publico')) === '1' : false;
  } catch {
    return false;
  }
}
