/**
 * Configuración del cliente de MiCorreo (Correo Argentino), filas 13, 14 y 16 del
 * threat model de envíos (claude/threat-model-envios.md) y claude/correo-credencial-unica.md.
 *
 * La credencial es **única**: no hay una de prueba, y el ambiente `apitest` no se usa.
 * Por eso hay solo dos ambientes:
 * - `apagado` (o la variable vacía): el cliente no habla con nadie. Es el valor por
 *   defecto, en cualquier entorno.
 * - `produccion`: habla con la API real. Solo se acepta con NODE_ENV=production, así
 *   una máquina de desarrollo nunca puede llamar al Correo con la credencial real,
 *   aunque alguien la cargue en su `.env` por error.
 *
 * Falla cerrado: si algo falta o no es válido, el cliente queda deshabilitado y la
 * tienda sigue vendiendo con las zonas. El motivo nombra la variable, nunca su valor.
 */

/** Ambientes que se aceptan en CORREO_AMBIENTE. */
const AMBIENTES = Object.freeze(["apagado", "produccion"]);

/**
 * URL base de cada ambiente, fija en el código (fila 13): nada de la configuración
 * ni de una petición la puede cambiar. Solo HTTPS.
 */
const URL_BASE = Object.freeze({
  produccion: "https://api.correoargentino.com.ar/micorreo/v1",
});

/** customerId de MiCorreo: el manual muestra 10 dígitos («0000550137»). */
const CUSTOMER_ID = /^\d{6,12}$/;

/** CP de origen: 4 dígitos (Río Cuarto es 5800). */
const CP = /^\d{4}$/;

/**
 * @description Lee y valida la configuración del cliente de MiCorreo.
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {Readonly<{habilitado: boolean, motivo: string|null, urlBase: string|null,
 *   usuario: string|null, password: string|null, customerId: string|null,
 *   cpOrigen: string|null}>} La configuración congelada.
 */
function leerConfigCorreo(env = process.env) {
  /**
   * @description Configuración con el cliente apagado.
   * @param {string|null} motivo - Por qué, sin el valor; null si se apagó a propósito.
   * @returns {Readonly<Object>} La configuración deshabilitada.
   */
  const deshabilitado = (motivo) =>
    Object.freeze({
      habilitado: false,
      motivo,
      urlBase: null,
      usuario: null,
      password: null,
      customerId: null,
      cpOrigen: null,
    });

  const ambiente = String(env.CORREO_AMBIENTE ?? "").trim() || "apagado";
  if (!AMBIENTES.includes(ambiente)) {
    return deshabilitado("CORREO_AMBIENTE no es válido: tiene que ser apagado o produccion");
  }
  if (ambiente === "apagado") return deshabilitado(null);

  if (env.NODE_ENV !== "production") {
    return deshabilitado(
      "CORREO_AMBIENTE=produccion solo se acepta con NODE_ENV=production: la credencial es única"
    );
  }

  // La credencial no se recorta: un espacio de más es una credencial distinta, y es
  // mejor que el Correo la rechace a que mandemos otra cosa sin avisar.
  const usuario = typeof env.CORREO_USUARIO === "string" ? env.CORREO_USUARIO : "";
  const password = typeof env.CORREO_PASSWORD === "string" ? env.CORREO_PASSWORD : "";
  const customerId = String(env.CORREO_CUSTOMER_ID ?? "").trim();
  const cpOrigen = String(env.CORREO_CP_ORIGEN ?? "").trim();

  if (!usuario) return deshabilitado("Falta CORREO_USUARIO");
  if (usuario.includes(":") || /[\r\n]/.test(usuario)) {
    // Basic Auth separa usuario y contraseña con ":": un usuario con ":" se leería mal.
    return deshabilitado("CORREO_USUARIO no es válido");
  }
  if (!password) return deshabilitado("Falta CORREO_PASSWORD");
  if (/[\r\n]/.test(password)) return deshabilitado("CORREO_PASSWORD no es válido");
  if (!CUSTOMER_ID.test(customerId)) return deshabilitado("CORREO_CUSTOMER_ID no es válido");
  if (!CP.test(cpOrigen)) return deshabilitado("CORREO_CP_ORIGEN no es válido");

  return Object.freeze({
    habilitado: true,
    motivo: null,
    urlBase: URL_BASE.produccion,
    usuario,
    password,
    customerId,
    cpOrigen,
  });
}

module.exports = { leerConfigCorreo, URL_BASE, AMBIENTES };
