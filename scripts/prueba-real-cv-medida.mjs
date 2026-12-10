#!/usr/bin/env node
/**
 * Prueba real de la comparación y de CV a la medida SIN Stripe, sin KV, sin D1 y sin correo (9 dic 2026).
 * Llama a Anthropic con las mismas funciones que producción: clasificar la vacante y evaluar el CV (Haiku), y redactar
 * el CV (Sonnet). Guarda en la carpeta de salida: comparacion.json, cv-modelo.json (salida sin filtrar),
 * cv-validado.json (con el reporte del filtro) y cv.docx.
 *
 * Uso: ANTHROPIC_API_KEY=... node scripts/prueba-real-cv-medida.mjs <cv.txt> <vacante.txt> <carpeta> [nivel MCER] [autoevaluado|examen]
 * Sin ANTHROPIC_API_KEY no llama a nada (no gasta): solo muestra lo que enviaría.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { clasificarVacante, evaluarCv, requisitosParaMedida } from '../src/lib/cv-cotejo.ts';
import { CVM_SYSTEM_PROMPT, CVM_PROMPT_VERSION, mensajeUsuario, parsearJson, validarCvMedida, detectarIdioma, lineaNivelIngles } from '../src/lib/cv-medida.ts';
import { chatCompletionStream, extractText } from '../src/lib/anthropic.ts';
import { construirDocx } from '../src/lib/cv-medida-docx.ts';

// Mismo modelo que producción, leído del archivo (cv-medida-run.ts no se importa sin compilar).
const CVM_MODEL = readFileSync(new URL('../src/lib/cv-medida-run.ts', import.meta.url), 'utf8').match(/export const CVM_MODEL = '([^']+)'/)[1];
const [cvPath, vacPath, out, nivel = '', fuente = 'autoevaluado'] = process.argv.slice(2);
if (!cvPath || !vacPath || !out) {
  console.error('Uso: ANTHROPIC_API_KEY=... node scripts/prueba-real-cv-medida.mjs <cv.txt> <vacante.txt> <carpeta> [nivel] [fuente]');
  process.exit(1);
}
const cv = readFileSync(cvPath, 'utf8');
const vacante = readFileSync(vacPath, 'utf8');
const textoLibre = lineaNivelIngles(nivel, fuente);
const idioma = detectarIdioma(vacante);
const apiKey = process.env.ANTHROPIC_API_KEY;
mkdirSync(out, { recursive: true });
console.log(`CV ${cv.length} caracteres · vacante ${vacante.length} · idioma ${idioma} · texto libre: ${textoLibre || '(vacío)'}`);
console.log(`Modelos: comparación con Haiku (2 llamadas), redacción con ${CVM_MODEL} (1 llamada), prompt ${CVM_PROMPT_VERSION}.`);
if (!apiKey) {
  console.log('Sin ANTHROPIC_API_KEY: no se llamó a nada.');
  process.exit(0);
}

// 1. Comparación
const c1 = await clasificarVacante(apiKey, vacante);
if (!c1.ok) throw new Error(`clasificar: ${c1.status}`);
const c2 = await evaluarCv(apiKey, cv, c1.valor);
// 10 dic 2026: como en producción, el pedido parte de los estados de la comparación.
const evalMap = c2.ok ? new Map(c2.valor.requisitos.map((q) => [q.requisito, { estado: q.estado, evidencia: q.evidencia }])) : null;
const reqMedida = requisitosParaMedida(c1.valor, evalMap);
if (!c2.ok) throw new Error(`evaluar: ${c2.status}`);
writeFileSync(`${out}/comparacion.json`, JSON.stringify({ vacante: c1.valor, resultado: c2.valor }, null, 2));
console.log('\nCOMPARACIÓN');
for (const q of c2.valor.requisitos ?? []) console.log(`- [${q.prioridad}] ${q.requisito}: ${q.estado}${q.evidencia ? ` · "${q.evidencia}"` : ''}`);

// 2. CV a la medida (como si viniera de la comparación, sin respuestas a preguntas)
const t0 = Date.now();
const resp = await chatCompletionStream({
  apiKey,
  model: CVM_MODEL,
  system: CVM_SYSTEM_PROMPT,
  messages: [{ role: 'user', content: mensajeUsuario({ cv, vacante, textoLibre, idioma, requisitos: reqMedida }) }],
  maxTokens: 16_000,
  timeoutMs: 300_000,
});
const crudo = parsearJson(extractText(resp));
writeFileSync(`${out}/cv-modelo.json`, JSON.stringify(crudo, null, 2));
const v = validarCvMedida(crudo, { cv, textoLibre, idioma, vacante, requisitos: reqMedida });
writeFileSync(`${out}/cv-validado.json`, JSON.stringify(v, null, 2));
console.log(`\nREDACCIÓN · ${Math.round((Date.now() - t0) / 1000)} s · tokens de salida ${resp.usage?.output_tokens} · modelo ${resp.model}`);
if (!v.ok) {
  console.log(`El filtro rechazó la salida: ${v.motivo}`);
  process.exit(2);
}
writeFileSync(`${out}/cv.docx`, await construirDocx(v.cv));
const rep = Object.fromEntries(Object.entries(v.reporte).filter(([, x]) => (Array.isArray(x) ? x.length : x)));
console.log('Filtro:', JSON.stringify(rep));
console.log(`Listo: ${out}/cv.docx`);
