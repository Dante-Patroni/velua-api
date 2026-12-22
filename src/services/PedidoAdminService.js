const { avisoVencido } = require("./PedidoEstadoService");
const { itemPanel, esItemInconsistente } = require("./sets/itemsDelPedido");
const { booleanoDeMysql } = require("../repositories/sequelize/condiciones");

/** Pedidos por página si no se pide otra cantidad. */
const LIMITE_POR_DEFECTO = 20;

/**
 * @description Fila de la lista del panel: solo lo necesario para ubicar un
 * pedido. Los datos de contacto y la dirección van solo en el detalle.
 * `avisoVencido` lo calcula la API con su reloj: el panel no decide con el reloj
 * del navegador.
 * @param {Object} p - Pedido del repositorio.
 * @param {Date} ahora - Momento con el que se calcula avisoVencido.
 * @returns {Object} Fila para la lista.
 */
const aFilaPanel = (p, ahora) => ({
  id: p.id,
  numero: p.numero,
  canal: p.canal,
  creadoEn: p.creadoEn,
  clienteNombre: p.clienteNombre,
  total: p.total,
  medioPago: p.medioPago,
  estadoPago: p.estadoPago,
  estadoPedido: p.estadoPedido,
  metodoEntrega: p.metodoEntrega,
  expiraEn: p.expiraEn,
  avisoVencido: avisoVencido(p, ahora),
  revisionPagoDesde: p.revisionPagoDesde ?? null,
  // Falla cerrado: si la base no devolvió 0, se marca para revisar (D2).
  inconsistente: booleanoDeMysql(p.inconsistente) !== false,
});

/**
 * @description Dirección de entrega, o null si el pedido es para retirar.
 * @param {Object} p - Pedido del repositorio.
 * @returns {Object|null} La dirección.
 */
const direccionDe = (p) =>
  p.metodoEntrega === "envio"
    ? {
        calle: p.direccionCalle,
        numero: p.direccionNumero,
        extra: p.direccionExtra,
        ciudad: p.direccionCiudad,
        provincia: p.direccionProvincia,
        cp: p.direccionCp,
      }
    : null;

/**
 * @description Detalle del pedido para el panel: contacto, entrega, totales con
 * sus descuentos, pago, ítems e historial. No incluye el id de preferencia de
 * Mercado Pago, que es un dato interno: solo dice si existe.
 * @param {Object} p - Pedido del repositorio, con items y eventos.
 * @param {Date} ahora - Momento con el que se calcula avisoVencido.
 * @returns {Object} Detalle para el panel.
 */
const aDetallePanel = (p, ahora) => ({
  ...aFilaPanel(p, ahora),
  cliente: {
    nombre: p.clienteNombre,
    email: p.clienteEmail,
    telefono: p.clienteTelefono,
    documento: p.clienteDocumento,
  },
  entrega: {
    metodo: p.metodoEntrega,
    zona: p.zonaEnvio?.nombre ?? null,
    // Envío por Correo (D5): a domicilio o a sucursal, con el código de la sucursal
    // para cargarlo en MiCorreo. Null en los envíos por zona y en los retiros.
    correo:
      p.envioOrigen === "correo"
        ? { tipo: p.envioTipo ?? null, sucursal: p.envioSucursal ?? null }
        : null,
    direccion: direccionDe(p),
    seguimiento: p.seguimiento,
  },
  totales: {
    subtotal: p.subtotal,
    descuentoCupon: p.descuentoCupon,
    ajusteMedioPago: p.ajustePago,
    costoEnvio: p.costoEnvio,
    total: p.total,
  },
  pago: {
    pagoId: p.mpPaymentId,
    metodo: p.mpMetodo,
    comprobanteInformadoEn: p.comprobanteInformadoEn,
    // Si existe un link de Mercado Pago, sin el id: alcanza para que el panel
    // explique por qué no se cancela a mano (lo cancela el job, que consulta a
    // Mercado Pago). La regla la sigue aplicando PedidoEstadoService.
    tieneLinkMercadoPago: Boolean(p.mpPreferenceId),
  },
  notasCliente: p.notasCliente,
  notasInternas: p.notasInternas,
  // Con lo elegido en cada set, congelado, y la marca de ítem inconsistente (H8-3).
  items: (p.items ?? []).map(itemPanel),
  // En el detalle, la marca sale de los ítems con la regla en JS (los ítems ya están
  // leídos); la fila del listado usa su par en SQL.
  inconsistente: (p.items ?? []).some(esItemInconsistente),
  eventos: (p.eventos ?? []).map((e) => ({
    campo: e.campo,
    estadoAnterior: e.estadoAnterior,
    estadoNuevo: e.estadoNuevo,
    origen: e.origen,
    usuarioId: e.usuarioId,
    detalle: e.detalle,
    creadoEn: e.creadoEn,
  })),
});

/**
 * @description Consulta de pedidos para el panel. Solo lectura: los cambios de
 * estado pasan por PedidoEstadoService.
 */
class PedidoAdminService {
  /**
   * @description Instancia el servicio.
   * @param {Object} pedidoRepository - Con listarParaPanel y buscarParaPanel.
   * @param {() => Date} [ahora] - Reloj. Se inyecta para poder fijar la hora en los tests.
   */
  constructor(pedidoRepository, ahora = () => new Date()) {
    this.repositorio = pedidoRepository;
    this.ahora = ahora;
  }

  /**
   * @description Lista los pedidos, del más nuevo al más viejo.
   * @param {Object} [filtros] - Filtros opcionales.
   * @param {string|null} [filtros.estadoPago] - Estado de pago.
   * @param {string|null} [filtros.estadoPedido] - Estado de preparación.
   * @param {boolean} [filtros.avisoVencido] - Solo los avisos vencidos, los que
   *   esperan la decisión de la dueña.
   * @param {number} [filtros.pagina] - Página, desde 1.
   * @param {number} [filtros.limite] - Pedidos por página.
   * @returns {Promise<{datos: Object[], meta: {pagina: number, limite: number, total: number}}>}
   *   Una página de pedidos.
   */
  async listar({
    estadoPago = null,
    estadoPedido = null,
    avisoVencido: soloAvisosVencidos = false,
    pagina = 1,
    limite = LIMITE_POR_DEFECTO,
  } = {}) {
    // Un solo instante para el filtro y para el campo: un pedido que vence entre
    // la consulta y el cálculo no puede quedar filtrado y marcado distinto.
    const ahora = this.ahora();
    const { filas, total } = await this.repositorio.listarParaPanel({
      estadoPago,
      estadoPedido,
      avisoVencido: soloAvisosVencidos,
      ahora,
      pagina,
      limite,
    });
    return {
      datos: filas.map((p) => aFilaPanel(p, ahora)),
      meta: { pagina, limite, total },
    };
  }

  /**
   * @description Devuelve el detalle de un pedido.
   * @param {number} id - Id del pedido.
   * @returns {Promise<Object>} El detalle.
   * @throws {Error} NO_ENCONTRADO
   */
  async detalle(id) {
    const pedido = await this.repositorio.buscarParaPanel(id);
    if (!pedido) {
      throw new Error("NO_ENCONTRADO");
    }
    return aDetallePanel(pedido, this.ahora());
  }
}

module.exports = { PedidoAdminService, LIMITE_POR_DEFECTO };
