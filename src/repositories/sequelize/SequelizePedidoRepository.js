const { Op, literal } = require("sequelize");

const { PedidoRepository, PedidoTransaccion } = require("../PedidoRepository");
const { ESTADOS_PAGO_VENCIBLES } = require("../../services/transicionesPedido");
const {
  sqlCategoriaVisibleDeProducto,
  sqlEsSet,
  sqlPedidoInconsistente,
  booleanoDeMysql,
} = require("./condiciones");
const { leerPartesDeSets } = require("./partesDeSets");

/**
 * @description Condición de "aviso vencido" para el filtro del panel. Es la misma
 * regla que avisoVencido (PedidoEstadoService), escrita como WHERE: pago pendiente
 * o rechazado, pedido sin cancelar, con aviso y con `expiraEn <= ahora` (el mismo
 * borde). tests/repositories/avisoVencido.test.js compara las dos.
 * @param {Date} ahora - Momento de referencia.
 * @returns {Object} Condición para el `where` de Sequelize.
 */
const condicionAvisoVencido = (ahora) => ({
  estadoPago: { [Op.in]: ESTADOS_PAGO_VENCIBLES },
  estadoPedido: { [Op.ne]: "cancelado" },
  comprobanteInformadoEn: { [Op.ne]: null },
  expiraEn: { [Op.lte]: ahora },
});

/** Índice único de la clave de idempotencia (migración 20261111000001). */
const INDICE_CLAVE_VENTA = "ux_pedidos_clave_venta";

/**
 * @description Si el error es el choque con el índice único de la clave de venta.
 * Se decide por el errno 1062 (igual en MySQL y MariaDB) y por el nombre del índice
 * en el mensaje; nunca por el nombre del código, que el driver etiqueta con la tabla
 * de MySQL (en MariaDB, otros errores llegan con nombres que no son los suyos).
 * @param {Error} error - Error de Sequelize.
 * @returns {boolean} true si es una clave de venta repetida.
 */
const esClaveVentaRepetida = (error) =>
  error?.parent?.errno === 1062 &&
  String(error.parent.sqlMessage ?? error.parent.message ?? "").includes(INDICE_CLAVE_VENTA);

/** ER_LOCK_DEADLOCK: InnoDB eligió esta transacción como víctima y la deshizo entera. */
const ERRNO_BLOQUEO_MUTUO = 1213;

/**
 * @description Repositorio atado a una transacción de Sequelize. Todas sus
 * operaciones corren dentro de ella.
 */
class SequelizePedidoTransaccion extends PedidoTransaccion {
  /**
   * @description Instancia el repositorio transaccional.
   * @param {Object} models - Diccionario con los modelos y la instancia de sequelize.
   * @param {import("sequelize").Transaction} transaction - Transacción en curso.
   */
  constructor(models, transaction) {
    super();
    this.models = models;
    this.t = transaction;
  }

  /**
   * @description Bloquea las variantes en orden de id y las devuelve con su producto.
   *
   * La lectura con FOR UPDATE devuelve siempre el dato más reciente y, mientras dure
   * la transacción, nadie más puede modificar esas filas: el stock que se lee acá es
   * el que se va a descontar. El producto se lee aparte, sin bloquear, porque solo
   * hace falta su nombre, si está publicado y desde cuándo se puede vender, y si su
   * categoría está visible (`categoriaVisible`, la misma regla que el catálogo).
   *
   * **Carrera declarada:** producto y categoría se leen sin bloqueo. Si la dueña
   * apaga el producto o la categoría mientras alguien paga, ese pedido puede salir.
   * Es la misma ventana que ya existía con el producto.
   *
   * `esSet` (H8) se lee aparte, con la regla única `sqlEsSet` y **con `FOR SHARE`**
   * (revisión del #137). Una lectura común vería la foto de la primera lectura común
   * de la transacción, que en el checkout por transferencia es el conteo del cupo,
   * anterior a este bloqueo: una variante que se convirtió en set mientras el
   * checkout esperaba se vendería como un producto común. Se lee después del FOR
   * UPDATE de las variantes, igual que la configuración de sets bloquea primero la
   * variante y después escribe las partes: el orden es el mismo, no hay bloqueo
   * mutuo (lo prueba scripts/probar-venta-sets.js, pasos 7 y 9).
   *
   * @param {number[]} ids - Ids de las variantes.
   * @returns {Promise<Array<Object>>} Variantes bloqueadas, con su producto.
   */
  async buscarVariantes(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return [];
    }

    const { sequelize } = this.models;
    const SELECT = { type: sequelize.QueryTypes.SELECT, transaction: this.t };

    const variantes = await sequelize.query(
      `SELECT id, nombre, sku, precio, precio_anterior AS precioAnterior, stock, activa,
              producto_id AS productoId, peso_gramos AS pesoGramos
         FROM variantes
        WHERE id IN (:ids)
        ORDER BY id ASC
          FOR UPDATE`,
      { ...SELECT, replacements: { ids } }
    );

    if (variantes.length === 0) {
      return [];
    }

    const productos = await sequelize.query(
      `SELECT pr.id, pr.nombre, pr.slug, pr.activo,
              DATE_FORMAT(pr.disponible_desde, '%Y-%m-%d') AS disponibleDesde,
              ${sqlCategoriaVisibleDeProducto("pr")} AS categoriaVisible
         FROM productos pr
        WHERE pr.id IN (:ids)`,
      { ...SELECT, replacements: { ids: [...new Set(variantes.map((v) => v.productoId))] } }
    );
    const productoPorId = new Map(productos.map((p) => [p.id, p]));

    const sets = await sequelize.query(
      `SELECT v.id, ${sqlEsSet("v", { bloquear: true })} AS esSet
         FROM variantes v
        WHERE v.id IN (:ids)`,
      { ...SELECT, replacements: { ids: variantes.map((v) => v.id) } }
    );
    // Solo 1 o 0 valen: cualquier otro valor, o una variante que no vino en esta
    // lectura, queda undefined y el cotizador corta con DATOS_DE_VENTA_INCOMPLETOS en
    // vez de suponer «no es set», que habilitaría vender (revisión del #136).
    const esSetPorId = new Map(sets.map((s) => [s.id, booleanoDeMysql(s.esSet)]));

    return variantes.map((v) => ({
      ...v,
      activa: Boolean(v.activa),
      esSet: esSetPorId.get(v.id),
      producto: productoPorId.has(v.productoId)
        ? {
            ...productoPorId.get(v.productoId),
            activo: Boolean(productoPorId.get(v.productoId).activo),
            // Solo 1 es visible: 0, null o cualquier otra cosa no lo es.
            categoriaVisible: productoPorId.get(v.productoId).categoriaVisible === 1,
          }
        : null,
    }));
  }

  /**
   * @description Configuración de varios sets para venderlos (H8-2). Se llama
   * después de bloquear las variantes (un cambio de configuración bloquea la misma
   * fila del set y espera), y se lee con FOR SHARE: así ve el último commit y no la
   * foto de la transacción (ver leerPartesDeSets).
   * @param {number[]} ids - Variantes de los sets.
   * @returns {Promise<Map<number, Array<Object>>>} Las partes de cada set.
   */
  buscarPartesDeSets(ids) {
    return leerPartesDeSets(this.models.sequelize, ids, { transaction: this.t, bloquear: true });
  }

  /**
   * @description Busca una zona de envío activa.
   * @param {number} id - Id de la zona.
   * @returns {Promise<Object|null>} Zona cruda, o null.
   */
  async buscarZonaEnvio(id) {
    const zona = await this.models.ZonaEnvio.findOne({
      where: { id, activa: true },
      transaction: this.t,
    });
    return zona ? zona.toJSON() : null;
  }

  /**
   * @description Lista las zonas de envío activas.
   * @returns {Promise<Array<Object>>} Zonas crudas.
   */
  async listarZonasEnvio() {
    const zonas = await this.models.ZonaEnvio.findAll({
      where: { activa: true },
      order: [["orden", "ASC"]],
      transaction: this.t,
    });
    return zonas.map((z) => z.toJSON());
  }

  /**
   * @description Descuenta stock con la condición en la misma sentencia.
   *
   * La fila ya está bloqueada, así que en teoría siempre alcanza. La condición
   * `stock >= cantidad` es una segunda barrera: si alguna vez se llamara sin el
   * bloqueo previo, el stock no puede quedar negativo.
   *
   * @param {number} varianteId - Id de la variante.
   * @param {number} cantidad - Unidades a descontar.
   * @returns {Promise<void>}
   * @throws {Error} STOCK_INSUFICIENTE si no se pudo descontar.
   */
  async descontarStock(varianteId, cantidad) {
    const [, resultado] = await this.models.sequelize.query(
      "UPDATE variantes SET stock = stock - :cantidad WHERE id = :id AND stock >= :cantidad",
      { replacements: { id: varianteId, cantidad }, transaction: this.t }
    );

    const afectadas = resultado?.affectedRows ?? resultado;
    if (afectadas !== 1) {
      throw new Error("STOCK_INSUFICIENTE");
    }
  }

  /**
   * @description Indica si un número de pedido ya está en uso.
   * @param {string} numero - Número a verificar.
   * @returns {Promise<boolean>} true si existe.
   */
  async existeNumero(numero) {
    return (await this.models.Pedido.count({ where: { numero }, transaction: this.t })) > 0;
  }

  /**
   * @description Crea el pedido.
   * @param {Object} datos - Datos del pedido.
   * @returns {Promise<Object>} Pedido creado, con su id.
   */
  async crearPedido(datos) {
    try {
      const pedido = await this.models.Pedido.create(datos, { transaction: this.t });
      return pedido.toJSON();
    } catch (error) {
      // Otra venta con la misma clave se guardó primero: el servicio lo trata como
      // un reintento. Cualquier otro error sigue tal cual.
      if (esClaveVentaRepetida(error)) {
        throw new Error("CLAVE_VENTA_DUPLICADA", { cause: error });
      }
      throw error;
    }
  }

  /**
   * @description Crea los ítems del pedido. Un ítem de set (`esCombo: true`) se
   * guarda con lo elegido, congelado (H8-2, K1), en la misma transacción.
   * @param {Array<Object>} items - Ítems con su pedidoId; los de set, con `componentes`.
   * @returns {Promise<void>}
   */
  async crearItems(items) {
    for (const { componentes, ...item } of items) {
      const creado = await this.models.PedidoItem.create(item, { transaction: this.t });
      if (item.esCombo === true) {
        await this.models.PedidoItemComponente.bulkCreate(
          componentes.map((c) => ({ ...c, pedidoItemId: creado.id })),
          { transaction: this.t }
        );
      }
    }
  }

  /**
   * @description Agrega una fila a la bitácora.
   * @param {Object} evento - Datos del evento.
   * @returns {Promise<void>}
   */
  async registrarEvento(evento) {
    await this.models.PedidoEvento.create(evento, { transaction: this.t });
  }

  /**
   * @description Deja un mail en la bandeja de salida, listo para enviar.
   * @param {Object} email - Tipo, destinatario, datos y pedido.
   * @returns {Promise<void>}
   */
  async encolarEmail(email) {
    await this.models.EmailPendiente.create(
      { enviarDesde: new Date(), ...email },
      { transaction: this.t }
    );
  }

  /**
   * @description Deja una compra en la bandeja de salida para Meta. El índice único
   * de `pedido_id` garantiza una sola compra por pedido (C5).
   * @param {{pedidoId: number, eventTime: Date, proximoIntento: Date}} evento - Pedido y hora congelada.
   * @returns {Promise<void>}
   */
  async encolarEventoMeta({ pedidoId, eventTime, proximoIntento }) {
    // Acoplamiento a cuidar (revisión del mentor, #147): este create corre adentro de
    // la transacción que aprueba el pago. Si el pedido ya tuviera su fila, el índice
    // único de pedido_id lo haría fallar y, con él, se revertiría la aprobación.
    // Hoy no se llega: «aprobado» solo pasa a «devuelto», así que un pedido se aprueba
    // una sola vez. Si algún día se agrega una vuelta a «aprobado», este create tiene
    // que ser idempotente (por ejemplo, INSERT … ON DUPLICATE KEY UPDATE id = id).
    await this.models.EventoMeta.create(
      { pedidoId, eventTime, proximoIntento },
      { transaction: this.t }
    );
  }

  /**
   * @description Lee un pedido con FOR UPDATE. Mientras dure la transacción, nadie
   * más puede cambiarlo: si el webhook quiere aprobarlo al mismo tiempo, espera.
   * @param {number} id - Id del pedido.
   * @returns {Promise<Object|null>} Pedido crudo, o null.
   */
  async bloquearPedido(id) {
    const pedido = await this.models.Pedido.findByPk(id, {
      transaction: this.t,
      lock: this.t.LOCK.UPDATE,
    });
    return pedido ? pedido.toJSON() : null;
  }

  /**
   * @description Lista los ítems de un pedido.
   * @param {number} pedidoId - Id del pedido.
   * @returns {Promise<Array<{varianteId: number|null, cantidad: number}>>} Ítems.
   */
  async listarItems(pedidoId) {
    const items = await this.models.PedidoItem.findAll({
      where: { pedidoId },
      attributes: ["id", "varianteId", "cantidad", "esCombo"],
      include: [
        {
          model: this.models.PedidoItemComponente,
          as: "componentes",
          required: false,
          attributes: ["varianteId", "cantidadPorSet"],
        },
      ],
      transaction: this.t,
    });
    return items.map((i) => i.toJSON());
  }

  /**
   * @description Devuelve unidades al stock de una variante.
   * @param {number} varianteId - Id de la variante.
   * @param {number} cantidad - Unidades a devolver.
   * @returns {Promise<void>}
   */
  async reponerStock(varianteId, cantidad) {
    await this.models.sequelize.query(
      "UPDATE variantes SET stock = stock + :cantidad WHERE id = :id",
      { replacements: { id: varianteId, cantidad }, transaction: this.t }
    );
  }

  /**
   * @description Guarda los estados nuevos del pedido.
   * @param {number} pedidoId - Id del pedido.
   * @param {{estadoPago?: string, estadoPedido?: string}} estados - Estados nuevos.
   * @returns {Promise<void>}
   */
  async actualizarEstados(pedidoId, estados) {
    await this.models.Pedido.update(estados, {
      where: { id: pedidoId },
      transaction: this.t,
    });
  }

  /**
   * @description Guarda los datos del pago en el pedido.
   * @param {number} pedidoId - Id del pedido.
   * @param {{mpPaymentId?: string, mpMetodo?: string|null, expiraEn?: Date|null}} datos - Datos del pago.
   * @returns {Promise<void>}
   */
  async guardarDatosPago(pedidoId, datos) {
    await this.models.Pedido.update(datos, {
      where: { id: pedidoId },
      transaction: this.t,
    });
  }
  /**
   * @description Guarda el código de seguimiento del envío.
   *
   * Recibe solo el código y arma el objeto acá: aunque quien llame pase algo de
   * más, este método no puede tocar otra columna del pedido.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {string} seguimiento - Código del correo, ya validado.
   * @returns {Promise<void>}
   */
  async guardarSeguimiento(pedidoId, seguimiento) {
    await this.models.Pedido.update(
      { seguimiento },
      { where: { id: pedidoId }, transaction: this.t }
    );
  }

  /**
   * @description Crea o bloquea la fila de un número de operación del banco, en una
   * sola sentencia. Si no existe, la inserta; si existe, el ON DUPLICATE KEY UPDATE
   * la bloquea. En los dos casos la transacción queda con un lock exclusivo sobre una
   * fila real, y cualquier otra confirmación con el mismo número espera acá.
   *
   * No se usa SELECT ... FOR UPDATE para esto: sobre una fila que no existe, InnoDB
   * bloquea un hueco del índice, que dos transacciones pueden tomar a la vez.
   *
   * Es el **primer** lock de la confirmación (ver "Orden de bloqueos" en
   * docs/maquina-estados.md): operación, después pedidos.
   * @param {string} operacion - Número normalizado.
   * @returns {Promise<void>}
   */
  async bloquearOperacionBanco(operacion) {
    await this.models.sequelize.query(
      `INSERT INTO operaciones_banco (operacion) VALUES (?)
         ON DUPLICATE KEY UPDATE operacion = operacion`,
      { replacements: [operacion], transaction: this.t }
    );
  }

  /**
   * @description Toma el cupo de la transferencia (hallazgo H3 de la t46). Bloquea
   * la fila `transferencia` de `cupos` hasta el commit o el rollback: los checkouts
   * por transferencia pasan de a uno.
   *
   * Mismo método que bloquearOperacionBanco: `INSERT … ON DUPLICATE KEY UPDATE`
   * deja un lock exclusivo sobre una fila real, exista o no. Con
   * `SELECT … FOR UPDATE`, si alguien borrara la fila, no se bloquearía nada y
   * los checkouts dejarían de ordenarse en silencio (fallaría abierto). Así, la
   * fila se vuelve a crear. Si falta la tabla, la sentencia falla y no se crea
   * el pedido (falla cerrado).
   * @returns {Promise<void>}
   */
  async tomarCupoTransferencia() {
    await this.models.sequelize.query(
      `INSERT INTO cupos (nombre) VALUES ('transferencia')
         ON DUPLICATE KEY UPDATE nombre = nombre`,
      { transaction: this.t }
    );
  }

  /**
   * @description Cuenta los pedidos de la tienda por transferencia que apartan
   * stock: pago pendiente o rechazado y pedido no cancelado. **No mira el plazo**:
   * un vencido sigue apartando stock hasta que el job lo cancela, y uno avisado,
   * hasta que decide la dueña.
   *
   * Es una lectura común: en REPEATABLE READ (el aislamiento por defecto de MySQL,
   * que usa la API) la primera lectura común de la transacción fija la foto que
   * ven las siguientes. Por eso va **justo después** de tomarCupoTransferencia, y
   * antes de cualquier otra lectura: así la foto es posterior al commit del
   * checkout anterior. Si se leyera algo antes, contaría de menos (lo prueba
   * scripts/probar-cupo-transferencia.js).
   * @returns {Promise<number>} Cuántos hay.
   */
  async contarTransferenciasSinPagar() {
    const [[{ cantidad }]] = await this.models.sequelize.query(
      `SELECT COUNT(*) AS cantidad FROM pedidos
        WHERE canal = 'tienda'
          AND medio_pago = 'transferencia'
          AND estado_pago IN ('pendiente', 'rechazado')
          AND estado_pedido <> 'cancelado'`,
      { transaction: this.t }
    );
    return Number(cantidad);
  }

  /**
   * @description Lee con bloqueo los pedidos que ya usan un número de operación, en
   * orden de id. Es una lectura actual (no la foto de la transacción): ve también un
   * pedido que se sumó al grupo hace un instante. Va por el índice del número, que
   * está ordenado por id dentro de cada número, así que bloquea en orden ascendente.
   * @param {string} operacion - Número normalizado.
   * @returns {Promise<Array<{id: number, numero: string, total: string,
   *   estadoPago: string, estadoPedido: string, revisionPagoDesde: Date|null}>>} Los
   *   pedidos del grupo, bloqueados.
   */
  async bloquearGrupoOperacion(operacion) {
    const pedidos = await this.models.Pedido.findAll({
      attributes: ["id", "numero", "total", "estadoPago", "estadoPedido", "revisionPagoDesde"],
      where: { operacionBanco: operacion },
      order: [["id", "ASC"]],
      transaction: this.t,
      lock: this.t.LOCK.UPDATE,
    });
    return pedidos.map((p) => p.toJSON());
  }

  /**
   * @description Guarda el número de operación del banco de un pedido. La fila de
   * operaciones_banco ya existe (bloquearOperacionBanco): la clave foránea lo exige.
   * @param {number} pedidoId - Id del pedido.
   * @param {string} operacion - Número normalizado.
   * @returns {Promise<void>}
   */
  async guardarOperacionBanco(pedidoId, operacion) {
    await this.models.Pedido.update(
      { operacionBanco: operacion },
      { where: { id: pedidoId }, transaction: this.t }
    );
  }

  /**
   * @description Guarda la marca de revisión de pago. Como guardarSeguimiento,
   * arma el objeto acá: no puede tocar otra columna.
   * @param {number} pedidoId - Id del pedido.
   * @param {{desde: Date|null, clave: string|null}} revision - Desde cuándo está
   *   marcado (null al resolver) y la clave del último pago que lo marcó.
   * @returns {Promise<void>}
   */
  async guardarRevisionPago(pedidoId, { desde, clave }) {
    await this.models.Pedido.update(
      { revisionPagoDesde: desde, revisionPagoClave: clave },
      { where: { id: pedidoId }, transaction: this.t }
    );
  }

  /**
   * @description Indica si el pedido ya tiene un evento con ese detalle exacto.
   * Comparación por igualdad (sin LIKE), dentro de la transacción.
   * @param {number} pedidoId - Id del pedido.
   * @param {string} detalle - Detalle del evento.
   * @returns {Promise<boolean>} true si ya existe.
   */
  async existeEvento(pedidoId, detalle) {
    const cantidad = await this.models.PedidoEvento.count({
      where: { pedidoId, detalle },
      transaction: this.t,
    });
    return cantidad > 0;
  }

  /**
   * @description Cambia el medio de pago. Arma el objeto acá, con una sola columna,
   * y además limita el UPDATE con `fields`: aunque alguien agregue un importe al
   * objeto, Sequelize no lo escribe (el precio acordado no se recalcula).
   * @param {number} pedidoId - Id del pedido.
   * @param {"efectivo"|"transferencia"} medioPago - Medio nuevo.
   * @returns {Promise<void>}
   */
  async cambiarMedioPago(pedidoId, medioPago) {
    await this.models.Pedido.update(
      { medioPago },
      { where: { id: pedidoId }, fields: ["medioPago"], transaction: this.t }
    );
  }

  /**
   * @description Guarda cuándo se avisó que la clienta transfirió y el plazo que
   * abre el aviso. Como guardarSeguimiento, arma el objeto acá: no puede tocar
   * otra columna.
   * @param {number} pedidoId - Id del pedido.
   * @param {Date} fecha - Momento del aviso.
   * @param {Date} expiraEn - Plazo nuevo para que la dueña decida.
   * @returns {Promise<void>}
   */
  async guardarAviso(pedidoId, fecha, expiraEn) {
    await this.models.Pedido.update(
      { comprobanteInformadoEn: fecha, expiraEn },
      { where: { id: pedidoId }, transaction: this.t }
    );
  }
}

/**
 * @description Implementación en Sequelize del repositorio de pedidos.
 */
class SequelizePedidoRepository extends PedidoRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos y la instancia de sequelize.
   */
  constructor(models) {
    super();
    this.models = models;
  }

  /**
   * @description Ejecuta un trabajo dentro de una transacción administrada: si el
   * trabajo termina bien se confirma, y si lanza un error se deshace todo.
   * @param {(tx: SequelizePedidoTransaccion) => Promise<*>} trabajo - Trabajo a ejecutar.
   * @returns {Promise<*>} Lo que devuelva el trabajo.
   */
  transaccion(trabajo) {
    return this.models.sequelize.transaction((t) =>
      trabajo(new SequelizePedidoTransaccion(this.models, t))
    );
  }

  /**
   * @description Indica si un error es un deadlock (ER_LOCK_DEADLOCK). InnoDB ya
   * deshizo la transacción entera: repetirla desde el principio es seguro.
   * @param {Error} error - Error de una transacción.
   * @returns {boolean} true si es un deadlock.
   */
  esBloqueoMutuo(error) {
    return error?.parent?.errno === ERRNO_BLOQUEO_MUTUO;
  }

  /**
   * @description Los ítems de un pedido con lo elegido en cada set, congelado (H8-3).
   * @returns {Object} Include de Sequelize.
   */
  #itemsConComponentes() {
    return {
      model: this.models.PedidoItem,
      as: "items",
      include: [{ model: this.models.PedidoItemComponente, as: "componentes" }],
    };
  }

  /**
   * @description Orden de los ítems y de lo elegido: por id, **explícito**. Sin
   * `ORDER BY`, SQL no garantiza el orden, y el de lo elegido agrupa las partes
   * (revisión del diseño H8-3, A2).
   * @returns {Array<Array>} Orden de Sequelize.
   */
  #ordenDeItems() {
    const items = { model: this.models.PedidoItem, as: "items" };
    return [
      [items, "id", "ASC"],
      [items, { model: this.models.PedidoItemComponente, as: "componentes" }, "id", "ASC"],
    ];
  }

  /**
   * @description Busca un pedido por su número público, con sus ítems y lo elegido
   * en cada set.
   * @param {string} numero - Número del pedido.
   * @returns {Promise<Object|null>} Pedido crudo, o null.
   */
  async buscarPorNumero(numero) {
    const pedido = await this.models.Pedido.findOne({
      where: { numero },
      include: [this.#itemsConComponentes()],
      order: this.#ordenDeItems(),
    });
    return pedido ? pedido.toJSON() : null;
  }

  /**
   * @description Busca la venta del panel registrada con una clave de idempotencia.
   * Sin transacción: se llama antes de crear y después de un choque con el índice,
   * cuando la otra venta ya está confirmada.
   * @param {string} clave - Clave (un UUID en minúsculas).
   * @returns {Promise<Object|null>} id, numero, total, estadoPago, medioPago y
   *   huellaVenta, o null.
   */
  async buscarPorClaveVenta(clave) {
    const pedido = await this.models.Pedido.findOne({
      where: { claveVenta: clave },
      attributes: ["id", "numero", "total", "estadoPago", "medioPago", "huellaVenta"],
    });
    return pedido ? pedido.toJSON() : null;
  }

  /**
   * @description Lista pedidos para el panel. Pide a la base solo las columnas de
   * la lista: los datos de contacto no salen de MySQL si no hacen falta.
   * `comprobanteInformadoEn` se pide para calcular avisoVencido, no se muestra.
   * @param {{estadoPago: string|null, estadoPedido: string|null, avisoVencido: boolean,
   *   ahora: Date, pagina: number, limite: number}} filtros - Filtros y página.
   * @returns {Promise<{filas: Object[], total: number}>} Una página y el total.
   */
  async listarParaPanel({ estadoPago, estadoPedido, avisoVencido, ahora, pagina, limite }) {
    const where = {};
    if (estadoPago) where.estadoPago = estadoPago;
    if (estadoPedido) where.estadoPedido = estadoPedido;
    // En un Op.and aparte: se suma a los otros filtros sin pisar sus claves.
    if (avisoVencido === true) where[Op.and] = [condicionAvisoVencido(ahora)];

    const { rows, count } = await this.models.Pedido.findAndCountAll({
      attributes: [
        "id",
        "numero",
        "canal",
        "creadoEn",
        "clienteNombre",
        "total",
        "medioPago",
        "estadoPago",
        "estadoPedido",
        "metodoEntrega",
        "expiraEn",
        "comprobanteInformadoEn",
        "revisionPagoDesde",
        // D2: si tiene algún ítem mal guardado, con la misma regla que las
        // transiciones (esItemInconsistente, comparadas por un script contra MySQL).
        [literal(sqlPedidoInconsistente("Pedido")), "inconsistente"],
      ],
      where,
      order: [
        ["creadoEn", "DESC"],
        ["id", "DESC"],
      ],
      limit: limite,
      offset: (pagina - 1) * limite,
    });
    return { filas: rows.map((r) => r.toJSON()), total: count };
  }

  /**
   * @description Busca un pedido por id con sus ítems, su historial de eventos y
   * el nombre de la zona de envío.
   * @param {number} id - Id del pedido.
   * @returns {Promise<Object|null>} Pedido crudo, o null.
   */
  async buscarParaPanel(id) {
    const pedido = await this.models.Pedido.findByPk(id, {
      include: [
        this.#itemsConComponentes(),
        { model: this.models.PedidoEvento, as: "eventos" },
        { model: this.models.ZonaEnvio, as: "zonaEnvio", attributes: ["id", "nombre"] },
      ],
      order: [
        ...this.#ordenDeItems(),
        [{ model: this.models.PedidoEvento, as: "eventos" }, "id", "ASC"],
      ],
    });
    return pedido ? pedido.toJSON() : null;
  }

  /**
   * @description Lista los pedidos con la reserva vencida, con los datos que el job
   * necesita para decidir qué hacer con cada uno.
   * @param {Date} ahora - Momento de referencia.
   * @param {number} limite - Máximo de pedidos por vuelta.
   * @returns {Promise<Array<{id: number, numero: string, medioPago: string,
   *   total: string, creadoEn: Date, expiraEn: Date}>>} Pedidos, los más viejos primero.
   */
  async listarVencidos(ahora, limite) {
    const pedidos = await this.models.Pedido.findAll({
      attributes: ["id", "numero", "medioPago", "total", "creadoEn", "expiraEn"],
      where: {
        estadoPago: { [Op.in]: ESTADOS_PAGO_VENCIBLES },
        expiraEn: { [Op.lte]: ahora },
        comprobanteInformadoEn: null,
      },
      order: [["expiraEn", "ASC"]],
      limit: limite,
    });
    return pedidos.map((p) => p.toJSON());
  }

  /**
   * @description Guarda el id de la preferencia del pedido.
   *
   * Con `anterior`, la escritura es condicional (compare-and-set): solo guarda si
   * la preferencia guardada sigue siendo esa. Si dos reintentos crean una
   * preferencia a la vez, gana uno solo; el otro lee la del ganador y la usa, y
   * la suya nunca llega a la clienta. `anterior: null` significa "sin preferencia".
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {string} preferenciaId - Id de la preferencia nueva.
   * @param {{anterior?: string|null}} [opciones] - Valor que se espera encontrar.
   * @returns {Promise<boolean>} true si guardó; false si otro escribió antes.
   */
  async guardarPreferencia(pedidoId, preferenciaId, opciones = {}) {
    const where = { id: pedidoId };
    if ("anterior" in opciones) {
      // Con null, Sequelize genera IS NULL
      where.mpPreferenceId = opciones.anterior;
    }
    const [filas] = await this.models.Pedido.update({ mpPreferenceId: preferenciaId }, { where });
    return filas === 1;
  }
}

module.exports = SequelizePedidoRepository;
