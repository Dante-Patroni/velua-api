const { leerConfigCorreo } = require("../../config/correo");
const { ClienteMiCorreo } = require("./clienteMiCorreo");

/**
 * Un solo cliente de MiCorreo para toda la API: el token y el corte por credencial
 * rechazada se comparten. Con dos clientes, cada uno pediría su token y cada uno
 * golpearía la cuenta de la dueña por su lado antes de cortar.
 *
 * Se arma la primera vez que se usa. Con el Correo apagado o mal configurado, el
 * cliente responde DESHABILITADO; si la configuración tiene un error, se avisa una
 * vez en el log, con el nombre de la variable y nunca su valor.
 */

let cliente = null;

/**
 * @description Aviso de una sola línea en el log de Railway cuando el cliente corta por
 * una credencial rechazada. Lleva el código y la hora de fin, nunca la credencial.
 * @param {{codigo: string, hastaMs: number}} aviso - Lo que informa el cliente.
 * @returns {void}
 */
const avisarCorte = ({ codigo, hastaMs }) => {
  // eslint-disable-next-line no-console
  console.error(
    `[correo] ${codigo}: sin cotizar con el Correo hasta ${new Date(hastaMs).toISOString()}`
  );
};

/**
 * @description Devuelve el cliente compartido, armándolo la primera vez.
 * @param {Object} [env] - Variables de entorno (para probar).
 * @returns {ClienteMiCorreo} El cliente.
 */
const obtenerClienteMiCorreo = (env = process.env) => {
  if (cliente === null) {
    const config = leerConfigCorreo(env);
    // El motivo nombra la variable, nunca su valor (config/correo.js).
    // eslint-disable-next-line no-console
    if (config.motivo !== null) console.error(`[correo] apagado: ${config.motivo}`);
    cliente = new ClienteMiCorreo({ config, alCortar: avisarCorte });
  }
  return cliente;
};

module.exports = { obtenerClienteMiCorreo, avisarCorte };
