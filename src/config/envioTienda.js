/**
 * Interruptor del envío por Correo en la tienda (claude/diseno-e1-tienda-correo.md, D8).
 *
 * - `apagado` (o la variable vacía): la API rechaza el método `correo` en `/cotizar`,
 *   en `POST /pedidos` y en las sucursales, con ENVIO_NO_DISPONIBLE. La tienda sigue
 *   con las zonas, como hasta hoy. Es el valor por defecto, en cualquier entorno.
 * - `encendido`: la tienda cotiza el envío con el Correo.
 *
 * Se enciende recién cuando el checkout de la tienda sepa usar el método nuevo: así la
 * API puede estar en producción antes que la tienda sin cambiar nada (T10).
 *
 * Falla cerrado: un valor que no es ninguno de los dos deja el envío por Correo
 * apagado y lo dice una vez en el log, nombrando la variable y nunca su valor.
 *
 * Que el Correo esté configurado (CORREO_*) es otra cosa: con el interruptor encendido
 * y el Correo apagado, la tienda responde ENVIO_NO_DISPONIBLE igual.
 */

/** Valores que se aceptan en ENVIO_CORREO_TIENDA. */
const VALORES = Object.freeze(["apagado", "encendido"]);

/**
 * @description Lee el interruptor del envío por Correo en la tienda.
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {Readonly<{encendido: boolean, motivo: string|null}>} `motivo` es null salvo
 *   que el valor no sea válido.
 */
function leerConfigEnvioTienda(env = process.env) {
  const valor = String(env.ENVIO_CORREO_TIENDA ?? "").trim() || "apagado";
  if (!VALORES.includes(valor)) {
    return Object.freeze({
      encendido: false,
      motivo: "ENVIO_CORREO_TIENDA no es válido: tiene que ser apagado o encendido",
    });
  }
  return Object.freeze({ encendido: valor === "encendido", motivo: null });
}

const configEnvioTienda = leerConfigEnvioTienda();
if (configEnvioTienda.motivo !== null) {
  // eslint-disable-next-line no-console
  console.error(`[envio] correo en la tienda apagado: ${configEnvioTienda.motivo}`);
}

module.exports = { leerConfigEnvioTienda, configEnvioTienda };
