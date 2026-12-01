/**
 * Prueba con MySQL real de la revisión de pago (threat model de pagos, filas 1 y 2).
 *
 * 1. Un pago devuelto sobre el pago que respalda un pedido aprobado marca el
 *    pedido, con un solo evento, aunque lleguen dos avisos al mismo tiempo.
 * 2. Marca y evento en la misma transacción: si el evento falla, MySQL deshace la
 *    marca (ROLLBACK real, no simulado).
 * 3. Por HTTP: con la marca, avanzar la preparación da 409; un admin resuelve con
 *    un motivo (queda su usuario en el historial) y después avanza.
 * 4. El mismo aviso, después de resolver, no vuelve a marcar.
 * 5. La devolución del pago duplicado se anota una sola vez y no bloquea.
 * 6. La migración: las columnas con el tipo esperado, y up → down → up.
 *
 * Requiere el servidor corriendo, la base accesible con las variables del .env y un
 * usuario administrador. Crea pedidos y cambia stock; al final los deja cancelados
 * y devuelve el stock.
 *
 *   node scripts/probar-revision-pago.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const {
  exigirEntornoDeDesarrollo,
  exigirApiLocal,
  exigirBaseLocal,
} = require("../src/config/soloDesarrollo");

const BASE = process.env.VELUA_API_URL || `http://localhost:${process.env.PORT || 3000}/api/v1`;
const NOMBRE = "Prueba de la revisión de pago";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea pedidos, cambia stock y deshace y rehace una migración: nunca contra una
// base o una API reales. Va antes de cargar los modelos, que abren la conexión.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
  exigirApiLocal(NOMBRE, BASE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const { PedidoEstadoService } = require("../src/services/PedidoEstadoService");
const { PagoWebhookService } = require("../src/services/PagoWebhookService");
const migracion = require("../src/migrations/20261201000002-pedidos-revision-pago");

/**
 * @description Hace una petición JSON a la API.
 * @param {string} ruta - Ruta relativa a la base.
 * @param {Object} [opciones] - Método, cuerpo y cookie.
 * @returns {Promise<{status: number, cuerpo: *, respuesta: Response}>} Resultado.
 */
const pedir = async (ruta, { method = "GET", body, cookie } = {}) => {
  const respuesta = await fetch(`${BASE}${ruta}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await respuesta.text();
  return { status: respuesta.status, cuerpo: texto ? JSON.parse(texto) : null, respuesta };
};

/**
 * @description Inicia sesión en el panel y devuelve la cookie.
 * @returns {Promise<string>} La cookie de sesión, lista para el encabezado.
 */
const entrarAlPanel = async () => {
  const { status, respuesta } = await pedir("/auth/login", {
    method: "POST",
    body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD },
  });
  if (status !== 200) fallar(`No se pudo iniciar sesión en el panel (HTTP ${status})`);

  const cookie = respuesta.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("velua_sesion="));
  if (!cookie) fallar("El login no devolvió la cookie de sesión");
  return cookie;
};

/**
 * @description Cambia el stock de una variante desde el panel.
 * @param {string} cookie - Cookie de sesión.
 * @param {number} productoId - Id del producto.
 * @param {number} varianteId - Id de la variante.
 * @param {number} stock - Stock nuevo.
 * @returns {Promise<void>}
 */
const fijarStock = async (cookie, productoId, varianteId, stock) => {
  const { status } = await pedir(`/admin/productos/${productoId}/variantes/${varianteId}`, {
    method: "PATCH",
    body: { stock },
    cookie,
  });
  if (status !== 200) fallar(`No se pudo fijar el stock en ${stock} (HTTP ${status})`);
};

/**
 * @description Lee el stock real de una variante desde la ficha del panel.
 * @param {string} cookie - Cookie de sesión.
 * @param {number} productoId - Id del producto.
 * @param {number} varianteId - Id de la variante.
 * @returns {Promise<number>} Stock actual.
 */
const leerStock = async (cookie, productoId, varianteId) => {
  const { cuerpo } = await pedir(`/admin/productos/${productoId}`, { cookie });
  return cuerpo.variantes.find((v) => v.id === varianteId).stock;
};

/**
 * @description Afirma una condición de la prueba.
 * @param {boolean} condicion - Lo que tiene que cumplirse.
 * @param {string} mensaje - Qué falló, si no se cumple.
 * @returns {void}
 */
const exigir = (condicion, mensaje) => {
  if (!condicion) throw new Error(mensaje);
};

(async () => {
  console.log(`Probando contra ${BASE}\n`);

  const repositorio = new SequelizePedidoRepository(db);
  const estados = new PedidoEstadoService(repositorio);

  /**
   * @description Servicio del webhook con un procesador falso: el pago "consultado"
   * es el que se le pasa a aplicarPago. Todo lo demás (repositorio, estados,
   * transacciones) es el real.
   */
  const webhook = new PagoWebhookService({
    procesadorPagos: {},
    pedidoRepository: repositorio,
    pedidoEstadoService: estados,
    logger: { error: () => {} },
  });

  const { cuerpo: listado } = await pedir("/productos?limite=50");
  const conStock = listado.datos.find((p) => p.hayStock);
  if (!conStock) fallar("No hay productos con stock en el catálogo");
  const { cuerpo: ficha } = await pedir(`/productos/${conStock.slug}`);
  const v = ficha.variantes.find((x) => x.hayStock);

  const cookie = await entrarAlPanel();
  const stockOriginal = await leerStock(cookie, ficha.id, v.id);
  await fijarStock(cookie, ficha.id, v.id, 5);

  const creados = [];

  /**
   * @description Crea un pedido por la API y lo deja aprobado por Mercado Pago con
   * el pago indicado, como si el webhook lo hubiera aprobado.
   * @param {string} sufijo - Para distinguir a la clienta.
   * @param {string} pagoId - Id del pago que lo respalda.
   * @returns {Promise<Object>} El pedido, leído de la base.
   */
  const crearAprobado = async (sufijo, pagoId) => {
    const { status: estadoCotizacion, cuerpo: cotizacion } = await pedir("/cotizar", {
      method: "POST",
      body: { items: [{ varianteId: v.id, cantidad: 1 }], medioPago: "transferencia" },
    });
    exigir(estadoCotizacion === 200, `No se cotizó el pedido ${sufijo} (HTTP ${estadoCotizacion})`);
    const { status, cuerpo } = await pedir("/pedidos", {
      method: "POST",
      body: {
        items: [{ varianteId: v.id, cantidad: 1 }],
        cliente: {
          nombre: `Prueba Revision Pago ${sufijo}`,
          email: `revision-pago-${sufijo}@ejemplo.test`,
          telefono: "358 400-0000",
        },
        entrega: { metodo: "retiro" },
        medioPago: "transferencia",
        totalEsperado: cotizacion.totales.total,
      },
    });
    exigir(status === 201, `No se creó el pedido ${sufijo} (HTTP ${status})`);
    const pedido = await db.Pedido.findOne({ where: { numero: cuerpo.numero } });
    creados.push(pedido.id);
    await pedido.update({
      medioPago: "mercadopago",
      estadoPago: "aprobado",
      mpPaymentId: pagoId,
      expiraEn: null,
    });
    return pedido;
  };

  /**
   * @description Pago normalizado, como lo devuelve la consulta a Mercado Pago.
   * @param {Object} pedido - Pedido al que pertenece.
   * @param {Object} cambios - Id, estado y detalle.
   * @returns {Object} Pago.
   */
  const pagoDe = (pedido, cambios) => ({
    referencia: pedido.numero,
    monto: pedido.total,
    moneda: "ARS",
    metodo: "visa",
    ...cambios,
  });

  const eventosDe = (pedidoId, texto) =>
    db.PedidoEvento.count({
      where: { pedidoId, detalle: { [db.Sequelize.Op.like]: `%${texto}%` } },
    });

  try {
    // 1. Pago del pedido devuelto, con dos avisos al mismo tiempo
    const pedido = await crearAprobado("respaldo", "9001");
    const devuelto = pagoDe(pedido, { id: "9001", estado: "refunded", detalle: "refunded" });
    await Promise.all([webhook.aplicarPago(devuelto), webhook.aplicarPago(devuelto)]);
    await pedido.reload();
    exigir(pedido.revisionPagoDesde !== null, "El pago devuelto no marcó el pedido");
    exigir(
      pedido.revisionPagoClave === "9001:refunded:refunded",
      `Clave inesperada: ${pedido.revisionPagoClave}`
    );
    exigir(
      (await eventosDe(pedido.id, "Requiere revisión de pago")) === 1,
      "Dos avisos simultáneos dejaron más de un evento"
    );
    console.log(
      "✓ 1. El pago devuelto marca el pedido, con un solo evento entre dos avisos simultáneos"
    );

    // 2. ROLLBACK real: si el evento falla, la marca no queda
    const otro = await crearAprobado("rollback", "9101");
    const estadosQueFallan = new PedidoEstadoService({
      transaccion: (fn) =>
        repositorio.transaccion((tx) =>
          fn(
            new Proxy(tx, {
              get: (destino, nombre) =>
                nombre === "registrarEvento"
                  ? () => Promise.reject(new Error("FALLA_SIMULADA_DEL_EVENTO"))
                  : destino[nombre].bind(destino),
            })
          )
        ),
    });
    let fallo = false;
    try {
      await estadosQueFallan.marcarRevisionPago(otro.id, {
        pagoId: "9101",
        estado: "charged_back",
        detalle: "settled",
        motivo: "PRUEBA",
      });
    } catch (error) {
      fallo = error.message === "FALLA_SIMULADA_DEL_EVENTO";
    }
    await otro.reload();
    exigir(fallo, "La falla simulada del evento no llegó");
    exigir(
      otro.revisionPagoDesde === null && otro.revisionPagoClave === null,
      "La marca quedó escrita aunque el evento falló"
    );
    console.log("✓ 2. Si el evento falla, MySQL deshace la marca");

    // 3. HTTP: 409 al preparar, resolver como admin, después avanza
    const bloqueado = await pedir(`/admin/pedidos/${pedido.id}/preparacion`, {
      method: "PATCH",
      body: { estado: "en_preparacion" },
      cookie,
    });
    exigir(
      bloqueado.status === 409 && bloqueado.cuerpo.error === "REVISION_DE_PAGO_PENDIENTE",
      `Preparar con la marca respondió ${bloqueado.status}`
    );
    const resuelto = await pedir(`/admin/pedidos/${pedido.id}/revision-pago/resolucion`, {
      method: "POST",
      body: { motivo: "Prueba: la devolución fue verificada en Mercado Pago" },
      cookie,
    });
    exigir(
      resuelto.status === 200 && resuelto.cuerpo.resuelto === true,
      `Resolver respondió ${resuelto.status}`
    );
    const eventoResuelto = await db.PedidoEvento.findOne({
      where: {
        pedidoId: pedido.id,
        detalle: { [db.Sequelize.Op.like]: "Revisión de pago resuelta%" },
      },
    });
    exigir(eventoResuelto?.usuarioId, "La resolución no dejó el usuario en el historial");
    const avanza = await pedir(`/admin/pedidos/${pedido.id}/preparacion`, {
      method: "PATCH",
      body: { estado: "en_preparacion" },
      cookie,
    });
    exigir(avanza.status === 200, `Después de resolver, preparar respondió ${avanza.status}`);
    console.log("✓ 3. Con la marca, 409; resuelve un admin con motivo; después avanza");

    // 4. El mismo aviso después de resolver no vuelve a marcar
    await webhook.aplicarPago(devuelto);
    await pedido.reload();
    exigir(pedido.revisionPagoDesde === null, "El mismo aviso volvió a marcar el pedido resuelto");
    console.log("✓ 4. El mismo aviso, después de resolver, no vuelve a marcar");

    // 5. La devolución del duplicado se anota una vez y no bloquea
    const duplicado = await crearAprobado("duplicado", "9201");
    const devolucionDuplicado = pagoDe(duplicado, {
      id: "9202",
      estado: "refunded",
      detalle: "refunded",
    });
    await webhook.aplicarPago(devolucionDuplicado);
    await webhook.aplicarPago(devolucionDuplicado);
    await duplicado.reload();
    exigir(duplicado.revisionPagoDesde === null, "La devolución del duplicado bloqueó el pedido");
    exigir(
      (await eventosDe(duplicado.id, "Cambio en otro pago")) === 1,
      "La devolución del duplicado no quedó anotada exactamente una vez"
    );
    console.log("✓ 5. La devolución del pago duplicado se anota una vez y no bloquea");

    // 6. La migración: tipos, y up → down → up
    const columnas = () =>
      db.sequelize.query(
        `SELECT COLUMN_NAME AS nombre, COLUMN_TYPE AS tipo, COLLATION_NAME AS intercalacion
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
            AND COLUMN_NAME IN ('revision_pago_desde', 'revision_pago_clave')
          ORDER BY COLUMN_NAME`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const esperadas = JSON.stringify([
      { nombre: "revision_pago_clave", tipo: "varchar(130)", intercalacion: "ascii_bin" },
      { nombre: "revision_pago_desde", tipo: "datetime", intercalacion: null },
    ]);
    exigir(
      JSON.stringify(await columnas()) === esperadas,
      "Las columnas no tienen el tipo esperado"
    );
    const qi = db.sequelize.getQueryInterface();
    await migracion.up(qi);
    exigir(
      JSON.stringify(await columnas()) === esperadas,
      "up sobre las columnas existentes cambió algo"
    );
    await migracion.down(qi);
    exigir((await columnas()).length === 0, "down no sacó las columnas");
    await migracion.up(qi);
    exigir(
      JSON.stringify(await columnas()) === esperadas,
      "up después de down no las dejó iguales"
    );
    console.log("✓ 6. Migración: tipos esperados y up → down → up");

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Los pedidos de prueba quedan cancelados (están "aprobados" a mano, así que
    // no se pueden cancelar desde el panel) y el stock vuelve a su valor.
    if (creados.length > 0) {
      await db.Pedido.update(
        { estadoPago: "cancelado", estadoPedido: "cancelado", revisionPagoDesde: null },
        { where: { id: creados } }
      );
    }
    await fijarStock(cookie, ficha.id, v.id, stockOriginal);
    console.log(`Stock restaurado a ${stockOriginal}`);
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
