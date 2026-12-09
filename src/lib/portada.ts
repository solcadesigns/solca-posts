/**
 * Portada (dic 2026). Versión del diseño que viaja en los eventos `portada_uso` (tag), para comparar antes y después.
 * Súbela cuando cambie el diseño de forma visible y anótalo en ../diseno/mediciones.csv.
 */
export const PORTADA_VERSION = 'portada-v2';

/**
 * Lugar reservado para la herramienta "tu CV contra las vacantes" (ingeniería inversa), en la sección de vacantes.
 * Mientras `lista` sea false no se pinta en producción; la vista previa (PUBLIC_PORTADA_VISTA=1) la muestra con ?ii=1.
 * Al lanzarla: lista = true y href = ruta real.
 */
export const INGENIERIA_INVERSA: { lista: boolean; href: string | null } = { lista: false, href: null };

/**
 * CV a la medida ($119) como paso 3 de la cadena. Abierto por Oscar el 9 dic 2026; false lo quita de la portada sin tocar la página.
 */
export const CV_MEDIDA_EN_PORTADA = true;

/** Vista previa de diseño: barra de letras y paso reservado. Nunca en el build de producción. */
export const VISTA_PREVIA = import.meta.env.PUBLIC_PORTADA_VISTA === '1';
