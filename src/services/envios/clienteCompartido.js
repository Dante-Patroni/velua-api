const { leerConfigCorreo } = require("../../config/correo");
const { ClienteMiCorreo } = require("./clienteMiCorreo");
const { PresupuestoCorreo } = require("./presupuestoCorreo");
const { EnvioCorreoService } = require("./EnvioCorreoService");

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
let presupuesto = null;
let envioCorreo = null;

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

/**
 * @description El tope de llamadas al Correo, repartido por canal, el mismo para toda
 * la API (presupuestoCorreo.js, condición C3).
 * @returns {PresupuestoCorreo} El presupuesto.
 */
const obtenerPresupuestoCorreo = () => {
  if (presupuesto === null) presupuesto = new PresupuestoCorreo();
  return presupuesto;
};

/**
 * @description El servicio de envío por Correo de la tienda, con su caché, el mismo
 * para `/cotizar`, `POST /pedidos` y las sucursales: así la recotización del checkout
 * encuentra lo que cotizó el carrito.
 * @param {Object} [env] - Variables de entorno (para probar).
 * @returns {EnvioCorreoService} El servicio.
 */
const obtenerEnvioCorreoService = (env = process.env) => {
  if (envioCorreo === null) {
    envioCorreo = new EnvioCorreoService({
      cliente: obtenerClienteMiCorreo(env),
      presupuesto: obtenerPresupuestoCorreo(),
    });
  }
  return envioCorreo;
};

/**
 * @description El cliente para la cotización del panel (E1a-1): el mismo cliente
 * compartido, pero cada llamada gasta del canal `panel` del presupuesto. Con el tope
 * del panel lleno, responde como un error del Correo y el panel dice «no se pudo
 * cotizar» (nunca un precio supuesto).
 * @param {Object} [env] - Variables de entorno (para probar).
 * @returns {{cotizar: Function}} El cliente del panel.
 */
const obtenerClienteDelPanel = (env = process.env) => {
  const compartido = obtenerClienteMiCorreo(env);
  return {
    /**
     * @description Cotiza si el canal del panel tiene lugar en el tope.
     * @param {Object} pedido - Lo mismo que ClienteMiCorreo.cotizar.
     * @returns {Promise<Object>} El resultado del cliente, o TOPE_LLENO.
     */
    cotizar: (pedido) =>
      obtenerPresupuestoCorreo().tomar("panel")
        ? compartido.cotizar(pedido)
        : Promise.resolve({ ok: false, codigo: "TOPE_LLENO" }),
  };
};

module.exports = {
  obtenerClienteMiCorreo,
  obtenerPresupuestoCorreo,
  obtenerEnvioCorreoService,
  obtenerClienteDelPanel,
  avisarCorte,
};
