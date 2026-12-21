/**
 * @description Interfaz del repositorio de pedidos.
 *
 * Tiene dos caras. Afuera de una transacción, solo consulta. Adentro, el método
 * `transaccion` le pasa al trabajo un repositorio atado a esa transacción, con todo
 * lo que hace falta para crear un pedido: si cualquier paso falla, no queda nada.
 *
 * Así el servicio decide qué va junto sin saber qué es una transacción de Sequelize.
 */
class PedidoRepository {
  /**
   * @description Ejecuta un trabajo dentro de una transacción. Si el trabajo lanza
   * un error, se deshace todo lo que hizo.
   * @param {(tx: Object) => Promise<*>} _trabajo - Recibe un repositorio transaccional.
   * @returns {Promise<*>} Lo que devuelva el trabajo.
   */
  async transaccion(_trabajo) {
    throw new Error("Metodo transaccion no implementado");
  }

  /**
   * @description Indica si un error es un deadlock de la base: la transacción ya se
   * deshizo entera y se puede repetir desde el principio.
   * @param {Error} _error - Error de una transacción.
   * @returns {boolean} true si es un deadlock.
   */
  esBloqueoMutuo(_error) {
    return false;
  }

  /**
   * @description Busca un pedido por su número público, con sus ítems.
   * @param {string} _numero - Número del pedido, por ejemplo "VEL-4K7Q2X".
   * @returns {Promise<Object|null>} Pedido crudo, o null si no existe.
   */
  async buscarPorNumero(_numero) {
    throw new Error("Metodo buscarPorNumero no implementado");
  }

  /**
   * @description Busca la venta del panel registrada con una clave de idempotencia.
   * @param {string} _clave - Clave (un UUID en minúsculas).
   * @returns {Promise<Object|null>} id, numero, total, estadoPago, medioPago y
   *   huellaVenta, o null si la clave no se usó.
   */
  async buscarPorClaveVenta(_clave) {
    throw new Error("Metodo buscarPorClaveVenta no implementado");
  }

  /**
   * @description Lista los ids de los pedidos cuya reserva venció: pago pendiente o
   * rechazado, plazo pasado y sin comprobante informado. No bloquea nada: es solo la
   * lista de candidatos, y cada uno se vuelve a verificar con candado al cancelarlo.
   * @param {Date} _ahora - Momento de referencia.
   * @param {number} _limite - Máximo de pedidos por vuelta.
   * @returns {Promise<Array<{id: number, numero: string, medioPago: string,
   *   total: string, creadoEn: Date, expiraEn: Date}>>} Pedidos, los más viejos primero.
   */
  async listarVencidos(_ahora, _limite) {
    throw new Error("Metodo listarVencidos no implementado");
  }

  /**
   * @description Guarda el id de la preferencia. Con `anterior`, solo si la
   * guardada sigue siendo esa (compare-and-set).
   * @param {number} _pedidoId - Id del pedido.
   * @param {string} _preferenciaId - Id de la preferencia nueva.
   * @param {{anterior?: string|null}} [_opciones] - Valor que se espera encontrar.
   * @returns {Promise<boolean>} true si guardó.
   */
  async guardarPreferencia(_pedidoId, _preferenciaId, _opciones) {
    throw new Error("Metodo guardarPreferencia no implementado");
  }

  /**
   * @description Lista pedidos para el panel, del más nuevo al más viejo.
   * @param {{estadoPago: string|null, estadoPedido: string|null, avisoVencido: boolean,
   *   ahora: Date, pagina: number, limite: number}} _filtros - Filtros y página.
   *   `ahora` es el momento con el que se decide avisoVencido.
   * @returns {Promise<{filas: Object[], total: number}>} Una página y el total.
   */
  async listarParaPanel(_filtros) {
    throw new Error("Metodo listarParaPanel no implementado");
  }

  /**
   * @description Busca un pedido por id con sus ítems, eventos y zona de envío.
   * @param {number} _id - Id del pedido.
   * @returns {Promise<Object|null>} Pedido crudo, o null si no existe.
   */
  async buscarParaPanel(_id) {
    throw new Error("Metodo buscarParaPanel no implementado");
  }
}

/**
 * @description Interfaz del repositorio que se usa dentro de una transacción.
 *
 * Los tres primeros métodos tienen la misma forma que los de CotizacionRepository:
 * por eso el cotizador puede trabajar sobre las filas bloqueadas sin enterarse.
 */
class PedidoTransaccion {
  /**
   * @description Bloquea las variantes y las devuelve con su producto. El bloqueo
   * se toma en orden ascendente de id: si dos compras bloquean las mismas filas en
   * distinto orden, se traban entre sí.
   * @param {number[]} _ids - Ids de las variantes.
   * @returns {Promise<Array<Object>>} Variantes bloqueadas, con su producto.
   */
  async buscarVariantes(_ids) {
    throw new Error("Metodo buscarVariantes no implementado");
  }

  /**
   * @description Configuración de varios sets para venderlos (H8-2).
   * @param {number[]} _ids - Variantes de los sets.
   * @returns {Promise<Map<number, Array<Object>>>} Las partes de cada set.
   */
  async buscarPartesDeSets(_ids) {
    throw new Error("Metodo buscarPartesDeSets no implementado");
  }

  /**
   * @description Busca una zona de envío activa.
   * @param {number} _id - Id de la zona.
   * @returns {Promise<Object|null>} Zona, o null.
   */
  async buscarZonaEnvio(_id) {
    throw new Error("Metodo buscarZonaEnvio no implementado");
  }

  /**
   * @description Lista las zonas de envío activas.
   * @returns {Promise<Array<Object>>} Zonas.
   */
  async listarZonasEnvio() {
    throw new Error("Metodo listarZonasEnvio no implementado");
  }

  /**
   * @description Descuenta stock de una variante.
   * @param {number} _varianteId - Id de la variante.
   * @param {number} _cantidad - Unidades a descontar.
   * @returns {Promise<void>}
   * @throws {Error} STOCK_INSUFICIENTE si no alcanza.
   */
  async descontarStock(_varianteId, _cantidad) {
    throw new Error("Metodo descontarStock no implementado");
  }

  /**
   * @description Indica si un número de pedido ya está en uso.
   * @param {string} _numero - Número a verificar.
   * @returns {Promise<boolean>} true si existe.
   */
  async existeNumero(_numero) {
    throw new Error("Metodo existeNumero no implementado");
  }

  /**
   * @description Crea el pedido.
   * @param {Object} _datos - Datos del pedido.
   * @returns {Promise<Object>} Pedido creado, con su id.
   */
  async crearPedido(_datos) {
    throw new Error("Metodo crearPedido no implementado");
  }

  /**
   * @description Crea los ítems del pedido. Un ítem de set trae `esCombo: true` y
   * `componentes` (lo elegido, congelado: H8-2, K1).
   * @param {Array<Object>} _items - Ítems con su pedidoId.
   * @returns {Promise<void>}
   */
  async crearItems(_items) {
    throw new Error("Metodo crearItems no implementado");
  }

  /**
   * @description Agrega una fila a la bitácora del pedido.
   * @param {Object} _evento - Datos del evento.
   * @returns {Promise<void>}
   */
  async registrarEvento(_evento) {
    throw new Error("Metodo registrarEvento no implementado");
  }

  /**
   * @description Deja un mail en la bandeja de salida.
   * @param {Object} _email - Tipo, destinatario y datos.
   * @returns {Promise<void>}
   */
  async encolarEmail(_email) {
    throw new Error("Metodo encolarEmail no implementado");
  }

  /**
   * @description Deja una compra en la bandeja de salida para Meta.
   * @param {{pedidoId: number, eventTime: Date, proximoIntento: Date}} _evento - Pedido y hora congelada.
   * @returns {Promise<void>}
   */
  async encolarEventoMeta(_evento) {
    throw new Error("Metodo encolarEventoMeta no implementado");
  }

  /**
   * @description Lee un pedido y lo bloquea hasta el fin de la transacción.
   * @param {number} _id - Id del pedido.
   * @returns {Promise<Object|null>} Pedido crudo, o null si no existe.
   */
  async bloquearPedido(_id) {
    throw new Error("Metodo bloquearPedido no implementado");
  }

  /**
   * @description Lista los ítems de un pedido, con su variante y cantidad, si es un
   * set (`esCombo`) y lo elegido (`componentes`), para reponer el stock (K1).
   * @param {number} _pedidoId - Id del pedido.
   * @returns {Promise<Array<{varianteId: number|null, cantidad: number, esCombo: boolean,
   *   componentes: Array<{varianteId: number, cantidadPorSet: number}>}>>} Ítems.
   */
  async listarItems(_pedidoId) {
    throw new Error("Metodo listarItems no implementado");
  }

  /**
   * @description Devuelve unidades al stock de una variante.
   * @param {number} _varianteId - Id de la variante.
   * @param {number} _cantidad - Unidades a devolver.
   * @returns {Promise<void>}
   */
  async reponerStock(_varianteId, _cantidad) {
    throw new Error("Metodo reponerStock no implementado");
  }

  /**
   * @description Guarda los estados nuevos del pedido. Solo lo llama
   * PedidoEstadoService, después de validar la transición.
   * @param {number} _pedidoId - Id del pedido.
   * @param {{estadoPago?: string, estadoPedido?: string}} _estados - Estados nuevos.
   * @returns {Promise<void>}
   */
  async actualizarEstados(_pedidoId, _estados) {
    throw new Error("Metodo actualizarEstados no implementado");
  }

  /**
   * @description Guarda los datos del pago en el pedido: el id y el método del
   * procesador y, cuando se aprueba, el fin del vencimiento.
   * @param {number} _pedidoId - Id del pedido.
   * @param {{mpPaymentId?: string, mpMetodo?: string|null, expiraEn?: Date|null}} _datos - Datos del pago.
   * @returns {Promise<void>}
   */
  async guardarDatosPago(_pedidoId, _datos) {
    throw new Error("Metodo guardarDatosPago no implementado");
  }

  /**
   * @description Guarda el código de seguimiento del envío. Solo lo llama
   * PedidoEstadoService, al pasar el pedido a enviado.
   * @param {number} _pedidoId - Id del pedido.
   * @param {string} _seguimiento - Código del correo, ya validado.
   * @returns {Promise<void>}
   */
  async guardarSeguimiento(_pedidoId, _seguimiento) {
    throw new Error("Metodo guardarSeguimiento no implementado");
  }

  /**
   * @description Crea o bloquea la fila de un número de operación del banco. Es el
   * primer lock de la confirmación: operación, después pedidos.
   * @param {string} _operacion - Número normalizado.
   * @returns {Promise<void>}
   */
  async bloquearOperacionBanco(_operacion) {
    throw new Error("Metodo bloquearOperacionBanco no implementado");
  }

  /**
   * @description Toma el cupo de la transferencia: bloquea su fila hasta el fin de
   * la transacción. Tiene que ser lo primero de la transacción (ver
   * contarTransferenciasSinPagar).
   * @returns {Promise<void>}
   */
  async tomarCupoTransferencia() {
    throw new Error("Metodo tomarCupoTransferencia no implementado");
  }

  /**
   * @description Cuenta los pedidos de la tienda por transferencia que todavía
   * apartan stock: pago pendiente o rechazado y pedido no cancelado, sin mirar el
   * plazo.
   * @returns {Promise<number>} Cuántos hay.
   */
  async contarTransferenciasSinPagar() {
    throw new Error("Metodo contarTransferenciasSinPagar no implementado");
  }

  /**
   * @description Lee con bloqueo, en orden de id, los pedidos que ya usan un número
   * de operación.
   * @param {string} _operacion - Número normalizado.
   * @returns {Promise<Array<Object>>} id, numero, total, estadoPago, estadoPedido y
   *   revisionPagoDesde de cada uno.
   */
  async bloquearGrupoOperacion(_operacion) {
    throw new Error("Metodo bloquearGrupoOperacion no implementado");
  }

  /**
   * @description Guarda el número de operación del banco de una transferencia
   * confirmada.
   * @param {number} _pedidoId - Id del pedido.
   * @param {string} _operacion - Número normalizado.
   * @returns {Promise<void>}
   */
  async guardarOperacionBanco(_pedidoId, _operacion) {
    throw new Error("Metodo guardarOperacionBanco no implementado");
  }

  /**
   * @description Guarda la marca de revisión de pago. Solo la escriben
   * PedidoEstadoService.marcarRevisionPago y resolverRevisionPago.
   * @param {number} _pedidoId - Id del pedido.
   * @param {{desde: Date|null, clave: string|null}} _revision - Desde cuándo está
   *   marcado (null al resolver) y la clave del último pago que lo marcó.
   * @returns {Promise<void>}
   */
  async guardarRevisionPago(_pedidoId, _revision) {
    throw new Error("Metodo guardarRevisionPago no implementado");
  }

  /**
   * @description Indica si el pedido ya tiene un evento con ese detalle exacto.
   * @param {number} _pedidoId - Id del pedido.
   * @param {string} _detalle - Detalle del evento.
   * @returns {Promise<boolean>} true si ya existe.
   */
  async existeEvento(_pedidoId, _detalle) {
    throw new Error("Metodo existeEvento no implementado");
  }

  /**
   * @description Cambia el medio de pago de un pedido. Solo esa columna: nunca un
   * importe. Solo lo llama PedidoEstadoService.cambiarMedioPago.
   * @param {number} _pedidoId - Id del pedido.
   * @param {"efectivo"|"transferencia"} _medioPago - Medio nuevo.
   * @returns {Promise<void>}
   */
  async cambiarMedioPago(_pedidoId, _medioPago) {
    throw new Error("Metodo cambiarMedioPago no implementado");
  }

  /**
   * @description Guarda cuándo se avisó que la clienta transfirió y el plazo que
   * abre el aviso. Solo lo llama PedidoEstadoService.registrarAviso.
   * @param {number} _pedidoId - Id del pedido.
   * @param {Date} _fecha - Momento del aviso.
   * @param {Date} _expiraEn - Plazo nuevo para que la dueña decida.
   * @returns {Promise<void>}
   */
  async guardarAviso(_pedidoId, _fecha, _expiraEn) {
    throw new Error("Metodo guardarAviso no implementado");
  }
}

module.exports = { PedidoRepository, PedidoTransaccion };
