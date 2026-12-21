const crypto = require("node:crypto");
const { VERSIONES_PRIVACIDAD } = require("../config/meta");

/**
 * Compras para la API de Conversiones de Meta (claude/diseno-capi-meta-etapa1.md).
 *
 * Este módulo es la única puerta: decide qué compra se encola (C3) y arma lo que
 * se le manda a Meta con una lista blanca (C2). Los servicios no llaman a
 * tx.encolarEventoMeta directamente.
 */

/** Largo máximo del user agent que se guarda (C6). */
const LARGO_USER_AGENT = 512;

/** La página donde ocurre la compra: fija, nunca sale del pedido ni de la petición. */
const URL_COMPRA = "https://veluanature.com.ar/checkout";

/** Importe como lo guarda la base (DECIMAL(12,2) como cadena). */
const FORMA_IMPORTE = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * @description Deja el user agent listo para guardar: texto plano, sin caracteres
 * de control y recortado. Lo manda la clienta, así que nunca se usa para decidir
 * nada ni se muestra (C6).
 * @param {*} valor - El encabezado User-Agent tal como llegó.
 * @returns {string|null} El texto saneado, o null si no hay nada útil.
 */
const sanearUserAgent = (valor) => {
  if (typeof valor !== "string") return null;
  const sinControl = Array.from(valor)
    .filter((c) => {
      const n = c.codePointAt(0);
      return n > 0x1f && n !== 0x7f;
    })
    .join("");
  const limpio = sinControl.trim().slice(0, LARGO_USER_AGENT);
  return limpio === "" ? null : limpio;
};

/**
 * @description Decide qué consentimiento queda guardado en el pedido (C14, C15).
 *
 * Solo `true` (booleano) con una versión publicada del texto cuenta como
 * consentimiento. Todo lo demás —ausente, una versión vieja o desconocida— es
 * «no consintió», y la compra sigue igual (condición 1 del mentor: el
 * consentimiento nunca rompe la compra). Un tipo inválido lo frena antes la ruta.
 *
 * @param {*} consentimientoMeta - Lo que mandó la tienda.
 * @param {*} versionPrivacidad - La versión del texto que vio la clienta.
 * @param {readonly string[]} [versiones] - Versiones publicadas que cubren el envío.
 * @returns {{consentimientoMeta: boolean, consentimientoMetaVersion: string|null}}
 *   Lo que se guarda en el pedido.
 */
const resolverConsentimiento = (
  consentimientoMeta,
  versionPrivacidad,
  versiones = VERSIONES_PRIVACIDAD
) => {
  const acepto =
    consentimientoMeta === true &&
    typeof versionPrivacidad === "string" &&
    versiones.includes(versionPrivacidad);
  return acepto
    ? { consentimientoMeta: true, consentimientoMetaVersion: versionPrivacidad }
    : { consentimientoMeta: false, consentimientoMetaVersion: null };
};

/**
 * @description Encola la compra para Meta, dentro de la transacción que aprueba el
 * pago (C1: solo una fila; el envío lo hace el job, afuera). Falla segura: cualquier
 * condición que no se cumpla exactamente deja el pedido sin evento (C3).
 *
 * `eventTime` se congela acá, con la hora de la aprobación: cada reintento manda
 * el mismo valor, y el vencimiento de 7 días se cuenta desde él (C9).
 *
 * @param {Object} tx - Repositorio transaccional.
 * @param {Object} pedido - Pedido bloqueado, recién aprobado.
 * @param {Object} opciones - Configuración y reloj.
 * @param {boolean} opciones.habilitado - Si la integración está encendida.
 * @param {Date} opciones.ahora - Momento de la aprobación.
 * @returns {Promise<boolean>} True si encoló.
 */
const encolarEventoMeta = async (tx, pedido, { habilitado, ahora }) => {
  if (habilitado !== true) return false;
  if (pedido?.canal !== "tienda") return false;
  // Solo con el consentimiento de este pedido (C16): `true`, nunca un valor parecido.
  if (pedido.consentimientoMeta !== true) return false;
  if (typeof pedido.clienteEmail !== "string" || pedido.clienteEmail.trim() === "") return false;
  // Meta exige el navegador en un evento de sitio web: los pedidos de antes de
  // este cambio no lo tienen y no mandan nada.
  if (typeof pedido.userAgent !== "string" || pedido.userAgent === "") return false;
  if (!(ahora instanceof Date) || Number.isNaN(ahora.getTime())) return false;

  await tx.encolarEventoMeta({ pedidoId: pedido.id, eventTime: ahora, proximoIntento: ahora });
  return true;
};

/**
 * @description SHA-256 del mail normalizado (minúsculas y sin espacios en los
 * bordes), como lo pide Meta. Es un dato personal igual: solo sale en el payload.
 * @param {string} email - Mail del pedido.
 * @returns {string} Hash en hexadecimal.
 */
const hashEmail = (email) =>
  crypto.createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex");

/**
 * @description Arma el evento de compra. Lista blanca (C2): estas claves y
 * ninguna otra. Nunca nombre, teléfono, DNI, dirección ni productos.
 * @param {Object} datos - Lo que hace falta, leído del pedido y de la fila.
 * @param {string} datos.numero - Número de pedido: event_id y order_id.
 * @param {string} datos.total - Total del pedido (DECIMAL como cadena).
 * @param {string} datos.clienteEmail - Mail del pedido.
 * @param {string} datos.userAgent - User agent guardado al crear el pedido.
 * @param {Date} datos.eventTime - Hora congelada de la aprobación.
 * @returns {Object} El evento, listo para el arreglo `data`.
 * @throws {Error} DATOS_EVENTO_INVALIDOS si falta algo o tiene otra forma.
 */
const armarEventoCompra = ({ numero, total, clienteEmail, userAgent, eventTime }) => {
  const valido =
    typeof numero === "string" &&
    numero !== "" &&
    typeof total === "string" &&
    FORMA_IMPORTE.test(total) &&
    typeof clienteEmail === "string" &&
    clienteEmail.trim() !== "" &&
    typeof userAgent === "string" &&
    userAgent !== "" &&
    eventTime instanceof Date &&
    !Number.isNaN(eventTime.getTime());
  if (!valido) throw new Error("DATOS_EVENTO_INVALIDOS");

  return {
    event_name: "Purchase",
    event_time: Math.floor(eventTime.getTime() / 1000),
    event_id: numero,
    action_source: "website",
    event_source_url: URL_COMPRA,
    user_data: {
      em: [hashEmail(clienteEmail)],
      client_user_agent: userAgent,
    },
    custom_data: {
      currency: "ARS",
      // Meta pide un número. Solo se informa: ningún cálculo de dinero sale de acá.
      value: Number(total),
      order_id: numero,
    },
  };
};

module.exports = {
  resolverConsentimiento,
  sanearUserAgent,
  encolarEventoMeta,
  armarEventoCompra,
  hashEmail,
  LARGO_USER_AGENT,
  URL_COMPRA,
};
