const { esEmailSimple } = require("../config/mail");

/**
 * Los únicos tipos de mail que van a la dueña (t11 parte 2a, diseño aprobado por
 * el mentor el 06/12). Lista cerrada: esta puerta no acepta otros tipos, y
 * mailsClienta.js no acepta estos. Así ningún camino manda los mails del otro.
 */
const TIPOS_DUENA = Object.freeze([
  "arrepentimiento_aviso",
  "aviso_pago_aprobado",
  "aviso_pedido_transferencia",
  "aviso_transferencia_informada",
  "aviso_revision_pago",
]);

/**
 * Los únicos datos que se guardan en un aviso. Cualquier otro campo se descarta
 * antes de llegar a la cola: los datos de la clienta (nombre, email, teléfono,
 * dirección, motivo) no van en un mail que se puede falsificar. Los ve en el panel.
 */
const CAMPOS_AVISO = Object.freeze([
  "numero",
  "total",
  "medioPago",
  "causa",
  "codigo",
  "pedidoNumero",
]);

/**
 * @description Indica si un tipo de mail es de los que van a la dueña.
 * @param {*} tipo - Tipo de mail.
 * @returns {boolean} true si está en TIPOS_DUENA.
 */
const esTipoDuena = (tipo) => TIPOS_DUENA.includes(tipo);

/**
 * @description Lee a dónde van los avisos. El destinatario sale siempre de
 * EMAIL_AVISOS: ningún servicio lo recibe por parámetro.
 *
 * No sirve si falta, si no es una dirección simple, o si es la misma que
 * EMAIL_REMITENTE: esa casilla solo envía, así que los avisos no le llegarían a nadie.
 *
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {{destino: string|null, motivo: string|null}} El destino, o por qué no
 *   hay. El motivo nombra la variable, nunca su valor.
 */
const leerDestinoAvisos = (env = process.env) => {
  const destino = String(env.EMAIL_AVISOS ?? "").trim();
  const remitente = String(env.EMAIL_REMITENTE ?? "").trim();
  if (!destino) return { destino: null, motivo: "Falta EMAIL_AVISOS" };
  if (!esEmailSimple(destino)) return { destino: null, motivo: "EMAIL_AVISOS no es válido" };
  if (remitente && destino.toLowerCase() === remitente.toLowerCase()) {
    return {
      destino: null,
      motivo: "EMAIL_AVISOS es igual a EMAIL_REMITENTE, que no recibe correo",
    };
  }
  return { destino, motivo: null };
};

/**
 * @description Arma la fila de un aviso a la dueña, sin encolarla. Lo usa quien
 * escribe la cola por su cuenta (el repositorio de arrepentimientos); los
 * servicios de pedidos usan encolarParaDuena.
 * @param {Object} aviso - Aviso.
 * @param {string} aviso.tipo - Uno de TIPOS_DUENA.
 * @param {Object} aviso.datos - Datos; solo se guardan los de CAMPOS_AVISO.
 * @param {number} [aviso.pedidoId] - Pedido, si lo hay.
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {{tipo: string, destinatario: string, datos: Object, pedidoId?: number}|null}
 *   La fila, o null si no hay a dónde mandarla.
 * @throws {Error} TIPO_NO_ES_DE_LA_DUENA: error de programación.
 */
const avisoParaDuena = ({ tipo, datos = {}, pedidoId }, env = process.env) => {
  if (!esTipoDuena(tipo)) {
    throw new Error(`TIPO_NO_ES_DE_LA_DUENA: ${tipo}`);
  }
  const { destino } = leerDestinoAvisos(env);
  if (!destino) return null;

  const minimos = {};
  for (const campo of CAMPOS_AVISO) {
    if (datos[campo] !== undefined) minimos[campo] = datos[campo];
  }
  return {
    ...(pedidoId === undefined ? {} : { pedidoId }),
    tipo,
    destinatario: destino,
    datos: minimos,
  };
};

/**
 * @description Encola un aviso a la dueña, adentro de la transacción del cambio
 * que lo origina: si el cambio vuelve atrás, el aviso no existe.
 *
 * Sin destino válido no encola nada y la operación sigue: sin avisos, la tienda
 * vende y los mails a las clientas salen igual. La falta se avisa al arrancar
 * (revisarDestinoAvisos).
 *
 * Es la única puerta para los avisos a la dueña (lo verifica
 * tests/services/mailsDuena.test.js).
 *
 * @param {Object} tx - Repositorio transaccional.
 * @param {Object} aviso - Lo mismo que recibe avisoParaDuena.
 * @param {Object} [env] - Variables de entorno. Se puede pasar para probar.
 * @returns {Promise<boolean>} True si lo encoló.
 * @throws {Error} TIPO_NO_ES_DE_LA_DUENA, o el error de la base al encolar.
 */
const encolarParaDuena = async (tx, aviso, env = process.env) => {
  const fila = avisoParaDuena(aviso, env);
  if (!fila) return false;
  await tx.encolarEmail(fila);
  return true;
};

/**
 * @description Al arrancar, avisa si la dueña no va a recibir avisos. En
 * producción es un error: la variable está en la lista de verificación del
 * deploy (docs/emails.md). No frena el arranque: la tienda tiene que seguir vendiendo.
 * @param {Object} [opciones] - Opciones.
 * @param {Object} [opciones.env] - Variables de entorno.
 * @param {Object} [opciones.logger] - Con warn y error.
 * @returns {boolean} true si hay destino válido.
 */
const revisarDestinoAvisos = ({ env = process.env, logger = console } = {}) => {
  const { motivo } = leerDestinoAvisos(env);
  if (!motivo) return true;
  const texto = `[avisos] ${motivo}: la dueña no va a recibir avisos de la tienda.`;
  if (env.NODE_ENV === "production") {
    logger.error(texto);
  } else {
    logger.warn(texto);
  }
  return false;
};

module.exports = {
  TIPOS_DUENA,
  CAMPOS_AVISO,
  esTipoDuena,
  leerDestinoAvisos,
  avisoParaDuena,
  encolarParaDuena,
  revisarDestinoAvisos,
};
