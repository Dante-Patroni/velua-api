/**
 * Una dirección de mail simple: sin espacios, sin saltos de línea y sin los
 * caracteres que arman listas o encabezados (`<`, `>`, `,`, `;`). Alcanza para
 * las direcciones que configura la tienda; no es un validador de RFC 5322.
 */
const EMAIL_SIMPLE = /^[^\s@<>,;"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;

/** Nombre visible del remitente: letras, números, espacios y algunos signos. */
const NOMBRE_REMITENTE = /^[\p{L}\p{N} .'-]{1,60}$/u;

/** Las claves de Resend empiezan así. Sirve para detectar un valor pegado de otro lado. */
const PREFIJO_CLAVE_RESEND = "re_";

/**
 * @description Indica si un texto es una dirección de mail simple y segura para
 * un encabezado (sin saltos de línea ni separadores).
 * @param {*} valor - Texto a verificar.
 * @returns {boolean} true si es una dirección simple.
 */
const esEmailSimple = (valor) => typeof valor === "string" && EMAIL_SIMPLE.test(valor);

/**
 * @description Lee y valida la configuración del enviador de mails (t11).
 *
 * Falla cerrado: si algo falta o no es válido, el enviador no arranca, los mails
 * siguen en la cola y la tienda funciona igual. El motivo nombra la variable,
 * nunca su valor.
 *
 * Fuera de producción, **todo** mail va a EMAIL_DESTINO_PRUEBA, y sin esa
 * variable el enviador no arranca: una prueba local con la clave real no puede
 * escribirle a una clienta por error. En producción, EMAIL_DESTINO_PRUEBA no
 * puede estar: si quedara cargada, las clientas no recibirían nada.
 *
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {Readonly<{habilitado: boolean, motivo: string|null, apiKey: string|null,
 *   remitente: string|null, responderA: string|null, destinoPrueba: string|null,
 *   urlWeb: string|null}>} La configuración congelada.
 */
function leerConfigMail(env = process.env) {
  /**
   * @description Configuración con el enviador apagado.
   * @param {string} motivo - Qué falta o qué no es válido, sin el valor.
   * @returns {Readonly<Object>} La configuración deshabilitada.
   */
  const deshabilitado = (motivo) =>
    Object.freeze({
      habilitado: false,
      motivo,
      apiKey: null,
      remitente: null,
      responderA: null,
      destinoPrueba: null,
      urlWeb: null,
    });

  const apiKey = String(env.RESEND_API_KEY ?? "").trim();
  const email = String(env.EMAIL_REMITENTE ?? "").trim();
  const nombre = String(env.EMAIL_REMITENTE_NOMBRE ?? "").trim();
  const responderA = String(env.EMAIL_RESPONDER_A ?? "").trim();
  const destinoPrueba = String(env.EMAIL_DESTINO_PRUEBA ?? "").trim();
  const urlWeb = String(env.URL_WEB ?? "")
    .trim()
    .replace(/\/+$/, "");
  const produccion = env.NODE_ENV === "production";

  if (!apiKey) return deshabilitado("Falta RESEND_API_KEY");
  if (!apiKey.startsWith(PREFIJO_CLAVE_RESEND) || /\s/.test(apiKey)) {
    return deshabilitado("RESEND_API_KEY no tiene el formato de una clave de Resend");
  }
  if (!esEmailSimple(email)) return deshabilitado("EMAIL_REMITENTE no es válido");
  if (nombre && !NOMBRE_REMITENTE.test(nombre)) {
    return deshabilitado("EMAIL_REMITENTE_NOMBRE no es válido");
  }
  if (responderA && !esEmailSimple(responderA)) {
    return deshabilitado("EMAIL_RESPONDER_A no es válido");
  }
  if (!/^https?:\/\/[^\s/?#]+$/.test(urlWeb)) {
    return deshabilitado("URL_WEB no es válida: tiene que ser solo el origen, sin ruta");
  }
  if (produccion && !urlWeb.startsWith("https://")) {
    return deshabilitado("URL_WEB tiene que ser https en producción");
  }

  if (produccion && destinoPrueba) {
    return deshabilitado("EMAIL_DESTINO_PRUEBA no puede estar cargada en producción");
  }
  if (!produccion && !esEmailSimple(destinoPrueba)) {
    return deshabilitado("Fuera de producción hace falta EMAIL_DESTINO_PRUEBA");
  }

  return Object.freeze({
    habilitado: true,
    motivo: null,
    apiKey,
    remitente: nombre ? `${nombre} <${email}>` : email,
    responderA: responderA || null,
    destinoPrueba: produccion ? null : destinoPrueba,
    urlWeb,
  });
}

module.exports = { leerConfigMail, esEmailSimple };
