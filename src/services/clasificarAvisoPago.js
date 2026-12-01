/**
 * Qué hacer con un pago de Mercado Pago, según su estado **y** según qué es ese
 * pago para el pedido (threat model de pagos, filas 1 y 2; diseño aprobado por el
 * mentor de seguridad el 01/12).
 *
 * Un "pago devuelto" no significa lo mismo si es el pago que aprobó el pedido (se
 * fue la plata: alerta) o el duplicado que la dueña devolvió a propósito (todo en
 * orden). Por eso la regla mira tres situaciones:
 *
 * - **Pedido aprobado, y este es el pago que lo respalda** (`mpPaymentId`): solo
 *   `approved` + `accredited` es normal. Cualquier otra cosa (devuelto, devuelto en
 *   parte, contracargo, disputa, cancelado, rechazado, un estado nuevo) se revisa y
 *   bloquea la preparación.
 * - **Pedido aprobado, y este es otro pago** (por ejemplo, un cobro duplicado):
 *   devuelto, cancelado o rechazado se anota en el historial sin bloquear; una
 *   disputa o cualquier estado desconocido se revisa.
 * - **Pedido sin un pago que lo respalde** (pendiente o rechazado): aprueba solo
 *   `approved` + `accredited`; `rejected` lo rechaza; los estados en curso y
 *   `cancelled` (un pago que nunca se cobró) se ignoran; todo lo demás se revisa.
 *
 * Un pedido cerrado (cancelado o devuelto) no se puede despachar: lo que llega se
 * anota, y un pago acreditado sigue el camino de siempre (REQUIERE_REVISION).
 *
 * Función pura: no consulta ni escribe nada.
 */

/** Estados de un pago que todavía no terminó: nunca mueven nada. */
const EN_CURSO = Object.freeze(["pending", "in_process", "authorized"]);

/** Estados de otro pago del pedido que solo se anotan: no hay plata en juego. */
const OTRO_PAGO_SIN_COBRO = Object.freeze(["refunded", "cancelled", "rejected"]);

/** Estados del pedido que no tienen un pago que los respalde. */
const SIN_RESPALDO = Object.freeze(["pendiente", "rechazado"]);

/** Estados del pedido cerrados: ya no se prepara ni se despacha. */
const CERRADOS = Object.freeze(["cancelado", "devuelto"]);

/**
 * @description Indica si el pago está aprobado y acreditado por completo. Es el
 * único estado que aprueba un pedido: `approved` con otro detalle (por ejemplo,
 * `partially_refunded`) o sin detalle no alcanza.
 * @param {{estado: string, detalle: string|null}} pago - Pago normalizado.
 * @returns {boolean} true si se puede aprobar con este pago.
 */
const estaAcreditado = (pago) => pago.estado === "approved" && pago.detalle === "accredited";

/**
 * @description Decide qué hacer con un pago consultado a Mercado Pago.
 * @param {Object} datos - Datos de la decisión.
 * @param {{id: string, estado: string, detalle: string|null}} datos.pago - Pago
 *   normalizado, tal como lo devuelve Mercado Pago al consultarlo.
 * @param {{estadoPago: string, mpPaymentId: string|null}} datos.pedido - Pedido.
 * @returns {{accion: "aprobar"|"rechazar"|"ignorar"|"revisar"|"anotar", motivo: string}}
 *   La acción y un motivo para el historial y el log.
 */
function clasificarAvisoPago({ pago, pedido }) {
  const estado = typeof pago.estado === "string" ? pago.estado : "";

  if (CERRADOS.includes(pedido.estadoPago)) {
    if (estaAcreditado(pago)) return { accion: "aprobar", motivo: "PEDIDO_CERRADO" };
    if (EN_CURSO.includes(estado)) return { accion: "ignorar", motivo: "EN_CURSO" };
    return { accion: "anotar", motivo: "PEDIDO_CERRADO" };
  }

  if (pedido.estadoPago === "aprobado") {
    // Un pedido de Mercado Pago aprobado tiene que tener el pago que lo aprobó. Si no
    // lo tiene (hoy ningún camino del código lo produce), no se puede saber si este
    // pago es el que lo respalda: todo lo que no sea acreditado se revisa.
    const sinRespaldoRegistrado = pedido.mpPaymentId === null || pedido.mpPaymentId === undefined;
    if (sinRespaldoRegistrado && !estaAcreditado(pago)) {
      return { accion: "revisar", motivo: "APROBADO_SIN_PAGO_REGISTRADO" };
    }

    const esElRespaldo =
      pedido.mpPaymentId !== null &&
      pedido.mpPaymentId !== undefined &&
      String(pedido.mpPaymentId) === String(pago.id);

    if (esElRespaldo) {
      return estaAcreditado(pago)
        ? { accion: "aprobar", motivo: "RESPALDO_ACREDITADO" }
        : { accion: "revisar", motivo: "CAMBIO_EL_PAGO_DEL_PEDIDO" };
    }

    if (estaAcreditado(pago)) return { accion: "aprobar", motivo: "OTRO_PAGO_ACREDITADO" };
    if (EN_CURSO.includes(estado)) return { accion: "ignorar", motivo: "EN_CURSO" };
    if (OTRO_PAGO_SIN_COBRO.includes(estado)) {
      return { accion: "anotar", motivo: "OTRO_PAGO_SIN_COBRO" };
    }
    return { accion: "revisar", motivo: "OTRO_PAGO_EN_DISPUTA_O_DESCONOCIDO" };
  }

  if (SIN_RESPALDO.includes(pedido.estadoPago)) {
    if (estaAcreditado(pago)) return { accion: "aprobar", motivo: "ACREDITADO" };
    if (estado === "rejected") return { accion: "rechazar", motivo: "RECHAZADO" };
    if (EN_CURSO.includes(estado) || estado === "cancelled") {
      return { accion: "ignorar", motivo: "SIN_COBRO_TODAVIA" };
    }
    return { accion: "revisar", motivo: "ESTADO_SIN_APROBAR" };
  }

  // Un estado del pedido que esta regla no conoce: ante la duda, una persona lo mira.
  return { accion: "revisar", motivo: "PEDIDO_EN_ESTADO_DESCONOCIDO" };
}

module.exports = { clasificarAvisoPago, estaAcreditado, EN_CURSO, OTRO_PAGO_SIN_COBRO, CERRADOS };
