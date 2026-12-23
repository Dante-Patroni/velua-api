/**
 * Configuración de la API de Conversiones de Meta, Etapa 1: compras desde el
 * servidor (claude/diseno-capi-meta-etapa1.md, aprobado por el mentor el 21/12).
 *
 * Hay dos ambientes, como el Correo:
 * - `apagado` (o la variable vacía): no se encola ni se manda nada. Es el valor por
 *   defecto, en cualquier entorno (C7).
 * - `produccion`: se encolan las compras de la tienda y el enviador las manda a
 *   Meta. Solo se acepta con NODE_ENV=production, así una máquina de desarrollo
 *   nunca manda eventos al dataset real, aunque alguien cargue el token por error.
 *
 * Falla cerrado: si algo falta o no es válido, la integración queda apagada y la
 * tienda sigue vendiendo. El motivo nombra la variable, nunca su valor.
 *
 * Se enciende recién cuando la política de privacidad publicada informa el envío
 * (C10): el orden es parte del control.
 */

/** Ambientes que se aceptan en META_CAPI_AMBIENTE. */
const AMBIENTES = Object.freeze(["apagado", "produccion"]);

/** Host fijo, solo HTTPS: nada de la configuración ni de un pedido lo cambia. */
const HOST_GRAPH = "https://graph.facebook.com";

/** Versión de la Graph API por defecto (revisión del mentor: es configuración, no va en el código). */
const VERSION_POR_DEFECTO = "v25.0";

/** Forma de una versión de la Graph API: «v25.0». */
const FORMA_VERSION = /^v\d{2,3}\.\d$/;

/** El id del dataset (el mismo número que el del píxel): solo dígitos. */
const FORMA_DATASET = /^\d{10,20}$/;

/**
 * Forma del token: caracteres de un token de Meta, sin espacios ni saltos. No se
 * recorta: un espacio de más es otro token, y es mejor que Meta lo rechace.
 */
const FORMA_TOKEN = /^[A-Za-z0-9_-]{20,512}$/;

/** Código de «Probar eventos» del Administrador de eventos (por ejemplo TEST12345). */
const FORMA_CODIGO_PRUEBA = /^[A-Za-z0-9]{4,32}$/;

/**
 * @description Lee y valida la configuración de la API de Conversiones.
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {Readonly<{habilitado: boolean, motivo: string|null, urlEventos: string|null,
 *   token: string|null, codigoPrueba: string|null}>} La configuración congelada.
 */
function leerConfigMeta(env = process.env) {
  /**
   * @description Configuración con la integración apagada.
   * @param {string|null} motivo - Por qué, sin el valor; null si se apagó a propósito.
   * @returns {Readonly<Object>} La configuración deshabilitada.
   */
  const deshabilitado = (motivo) =>
    Object.freeze({ habilitado: false, motivo, urlEventos: null, token: null, codigoPrueba: null });

  const ambiente = String(env.META_CAPI_AMBIENTE ?? "").trim() || "apagado";
  if (!AMBIENTES.includes(ambiente)) {
    return deshabilitado("META_CAPI_AMBIENTE no es válido: tiene que ser apagado o produccion");
  }
  if (ambiente === "apagado") return deshabilitado(null);

  if (env.NODE_ENV !== "production") {
    return deshabilitado("META_CAPI_AMBIENTE=produccion solo se acepta con NODE_ENV=production");
  }

  const dataset = String(env.META_DATASET_ID ?? "").trim();
  const token = typeof env.META_CAPI_TOKEN === "string" ? env.META_CAPI_TOKEN : "";
  const version = String(env.META_GRAPH_VERSION ?? "").trim() || VERSION_POR_DEFECTO;
  const codigoPrueba = String(env.META_TEST_EVENT_CODE ?? "").trim();

  if (!FORMA_DATASET.test(dataset)) return deshabilitado("META_DATASET_ID no es válido");
  if (!token) return deshabilitado("Falta META_CAPI_TOKEN");
  if (!FORMA_TOKEN.test(token)) return deshabilitado("META_CAPI_TOKEN no es válido");
  if (!FORMA_VERSION.test(version)) return deshabilitado("META_GRAPH_VERSION no es válido");
  if (codigoPrueba !== "" && !FORMA_CODIGO_PRUEBA.test(codigoPrueba)) {
    return deshabilitado("META_TEST_EVENT_CODE no es válido");
  }

  return Object.freeze({
    habilitado: true,
    motivo: null,
    urlEventos: `${HOST_GRAPH}/${version}/${dataset}/events`,
    token,
    codigoPrueba: codigoPrueba || null,
  });
}

/**
 * Versiones publicadas del texto de privacidad cuyo consentimiento cubre la compra
 * que se le informa a Meta desde el servidor (claude/diseno-capi-meta-etapa1.md,
 * condición 2 del mentor: el alcance va por versión). Una versión nueva entra acá
 * solo si su texto también describe este envío. Una que no está en la lista se toma
 * como «no consintió» (condición 1): nunca rompe la compra.
 *
 * Cada versión de la lista tiene en docs/privacidad/versiones.md el texto exacto de
 * sus dos capas (el aviso y «Más información») y la fecha en que se publicó: es la
 * evidencia de qué aceptó la clienta cuyo pedido guarda esa versión.
 * - "1": aviso con el detalle técnico (21/12/2026).
 * - "2": aviso en lenguaje simple; el mail en clave se explica en «Más información».
 *   Sigue valiendo el "1": quien lo aceptó aceptó un texto que describía este mismo
 *   envío. Se saca una versión solo si cambia lo que se manda (por ejemplo, con el píxel).
 */
const VERSIONES_PRIVACIDAD = Object.freeze(["1", "2"]);

/** La configuración del proceso, leída una vez al cargar. */
const configMeta = leerConfigMeta();

module.exports = {
  leerConfigMeta,
  configMeta,
  AMBIENTES,
  VERSION_POR_DEFECTO,
  HOST_GRAPH,
  VERSIONES_PRIVACIDAD,
};
