const { aCentavos } = require("../utils/dinero");
const { entradaPropia } = require("../utils/entradaPropia");
const { clasificarAvisoPago, EN_CURSO } = require("./clasificarAvisoPago");

/** Estados de Mercado Pago que mueven el pedido, traducidos a los nuestros. */
const RESULTADO_POR_ESTADO = Object.freeze({ approved: "aprobado", rejected: "rechazado" });

/**
 * @description Texto de Mercado Pago apto para el historial y el log: solo
 * minúsculas, dígitos y guion bajo, hasta 40 caracteres. Los estados y detalles
 * reales cumplen (`charged_back`, `partially_refunded`); cualquier otra cosa se
 * guarda como "otro", sin copiar lo que mandó el proveedor.
 * @param {*} valor - Estado o detalle del pago.
 * @returns {string} El texto, "sin_detalle" si no hay, u "otro".
 */
const textoSeguro = (valor) => {
  if (valor === null || valor === undefined) return "sin_detalle";
  return typeof valor === "string" && /^[a-z0-9_]{1,40}$/.test(valor) ? valor : "otro";
};

/**
 * @description Indica si el pago cubre exactamente el total del pedido, en pesos.
 * @param {{monto: string, moneda: string}} pago - Pago normalizado.
 * @param {{total: string}} pedido - Pedido con su total.
 * @returns {boolean} true si coinciden moneda e importe al centavo.
 */
const coincideImporte = (pago, pedido) =>
  pago.moneda === "ARS" && aCentavos(pago.monto) === aCentavos(pedido.total);

/**
 * @description Procesa los avisos de pago del procesador.
 *
 * El aviso solo trae un id: todo lo demás se consulta al procesador, que es la única
 * fuente de verdad. Antes de mover el pedido verifica que el pago sea de ese pedido,
 * que el pedido se pague por ese medio y, si se aprobó, que el importe coincida.
 *
 * Distingue dos tipos de problema. Lo que no cuadra (pedido desconocido, monto
 * distinto) se anota y se devuelve: reintentar no lo arreglaría. Lo pasajero (el
 * procesador no responde) se lanza, para que el aviso se reintente.
 */
class PagoWebhookService {
  /**
   * @description Instancia el servicio.
   * @param {Object} deps - Dependencias.
   * @param {Object} deps.procesadorPagos - Implementación de ProcesadorPagos.
   * @param {Object} deps.pedidoRepository - Implementación de PedidoRepository.
   * @param {Object} deps.pedidoEstadoService - Instancia de PedidoEstadoService.
   * @param {{error: Function}} [deps.logger] - Dónde anotar lo que no cuadra.
   */
  constructor({ procesadorPagos, pedidoRepository, pedidoEstadoService, logger = console }) {
    this.procesador = procesadorPagos;
    this.repositorio = pedidoRepository;
    this.estados = pedidoEstadoService;
    this.logger = logger;
  }

  /**
   * @description Consulta un pago y, si corresponde, mueve el estado de su pedido.
   * @param {string} pagoId - Id del pago que trae el aviso.
   * @returns {Promise<{procesado: boolean, numero?: string, motivo?: string}>}
   *   procesado en true si el pedido cambió de estado; si no, el motivo.
   * @throws {Error} PROCESADOR_NO_DISPONIBLE, PAGO_NO_ENCONTRADO o
   *   PROCESADOR_NO_CONFIGURADO: el aviso tiene que reintentarse.
   */
  async procesarNotificacion(pagoId) {
    const pago = await this.procesador.obtenerPago(String(pagoId));
    return this.aplicarPago(pago);
  }

  /**
   * @description Aplica a su pedido un pago ya consultado al procesador.
   *
   * Es el único camino para registrar un resultado de pago: lo usan el webhook
   * (después de consultar por id) y la reconciliación (después de buscar por
   * referencia). Así las validaciones, la idempotencia y la transacción son las
   * mismas venga de donde venga el pago.
   *
   * @param {{id: string, estado: string, referencia: string|null, monto: string,
   *   moneda: string, metodo: string|null}} pago - Pago normalizado.
   * @param {{origen?: string}} [opciones] - origen: "job" cuando aplica la
   *   reconciliación. Por defecto, "webhook".
   * @returns {Promise<{procesado: boolean, numero?: string, motivo?: string}>}
   *   procesado en true si el pedido cambió de estado; si no, el motivo.
   */
  async aplicarPago(pago, opciones = {}) {
    const origen = opciones.origen ?? "webhook";
    const prefijo = `[${origen}]`;

    // Un pago en curso no mueve nada en ningún caso: ni hace falta buscar el pedido.
    if (EN_CURSO.includes(pago.estado)) {
      return { procesado: false, motivo: "SIN_RESULTADO" };
    }

    const pedido = pago.referencia ? await this.repositorio.buscarPorNumero(pago.referencia) : null;
    if (!pedido) {
      this.logger.error(`${prefijo} pago ${pago.id}: no hay pedido "${pago.referencia}"`);
      return { procesado: false, motivo: "PEDIDO_DESCONOCIDO" };
    }

    const { numero } = pedido;
    if (pedido.medioPago !== "mercadopago") {
      this.logger.error(`${prefijo} pago ${pago.id}: ${numero} no es de Mercado Pago`);
      return { procesado: false, numero, motivo: "MEDIO_INCORRECTO" };
    }

    // Qué es este pago para el pedido, con el estado que devolvió la consulta a
    // Mercado Pago (no el del aviso): un aviso atrasado trae el estado actual.
    const { accion, motivo } = clasificarAvisoPago({ pago, pedido });
    const datosPago = {
      pagoId: /^[A-Za-z0-9_-]{1,40}$/.test(String(pago.id)) ? String(pago.id) : "otro",
      estado: textoSeguro(pago.estado),
      detalle: textoSeguro(pago.detalle),
      origen,
    };

    if (accion === "ignorar") {
      return { procesado: false, numero, motivo: "SIN_RESULTADO" };
    }

    if (accion === "revisar") {
      const r = await this.estados.marcarRevisionPago(pedido.id, { ...datosPago, motivo });
      if (r.marcado) {
        this.logger.error(
          `${prefijo} pago ${pago.id}: ${numero} requiere revisión de pago (${datosPago.estado}/${datosPago.detalle}, ${motivo}); se bloquea la preparación`
        );
      }
      return { procesado: false, numero, motivo: r.marcado ? "REVISION_PAGO" : r.motivo };
    }

    if (accion === "anotar") {
      const r = await this.estados.anotarPago(pedido.id, datosPago);
      return { procesado: false, numero, motivo: r.anotado ? "ANOTADO" : r.motivo };
    }

    const resultado = entradaPropia(RESULTADO_POR_ESTADO, pago.estado);
    if (accion === "aprobar" && !coincideImporte(pago, pedido)) {
      this.logger.error(
        `${prefijo} pago ${pago.id}: ${numero} cobró ${pago.monto} ${pago.moneda} y el total es ${pedido.total} ARS`
      );
      return { procesado: false, numero, motivo: "MONTO_NO_COINCIDE" };
    }

    const r = await this.estados.registrarResultadoPago(pedido.id, {
      estado: resultado,
      pagoId: pago.id,
      metodo: pago.metodo,
      ...opciones,
    });

    if (r.motivo === "REQUIERE_REVISION") {
      this.logger.error(`${prefijo} pago ${pago.id}: ${numero} aprobado sobre un pedido cerrado`);
    }

    if (r.motivo === "PAGO_DUPLICADO") {
      this.logger.error(
        `${prefijo} pago ${pago.id}: ${numero} ya estaba aprobado con otro pago, posible cobro duplicado`
      );
    }

    return r.cambiado
      ? { procesado: true, numero }
      : { procesado: false, numero, motivo: r.motivo };
  }
}

module.exports = { PagoWebhookService, RESULTADO_POR_ESTADO, coincideImporte };
