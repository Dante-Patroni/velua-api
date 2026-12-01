/**
 * Prueba con MySQL real del número de operación del banco al confirmar una
 * transferencia (threat model de pagos, fila 5).
 *
 * 1. Dos confirmaciones al mismo tiempo, en dos pedidos, con el mismo número escrito
 *    distinto: una responde 200 y la otra 409 OPERACION_YA_USADA. El perdedor queda
 *    pendiente, sin número y sin evento.
 * 2. Después, el mismo número en un tercer pedido: 409 con el número del pedido que
 *    lo usó.
 * 3. El índice único, sin el chequeo del código: guardar el número usado en otro
 *    pedido da OPERACION_YA_USADA y MySQL deshace la transacción.
 * 4. La migración: tipo y collation de la columna, índice único; down se niega con
 *    datos cargados; up → down → up sin datos (los números se guardan y se vuelven a
 *    poner al final).
 *
 * Requiere el servidor corriendo, la base accesible con las variables del .env, un
 * usuario administrador y la transferencia habilitada. Crea pedidos y cambia stock;
 * al final los deja cancelados y devuelve el stock.
 *
 *   node scripts/probar-operacion-banco.js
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
const NOMBRE = "Prueba del número de operación del banco";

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
const { normalizarOperacion } = require("../src/utils/operacionBanco");
const migracion = require("../src/migrations/20261201000003-pedidos-operacion-banco");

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
   * @description Crea un pedido por transferencia por la API, pendiente.
   * @param {string} sufijo - Para distinguir a la clienta.
   * @returns {Promise<Object>} El pedido, leído de la base.
   */
  const crearPendiente = async (sufijo) => {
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
          nombre: `Prueba Operacion Banco ${sufijo}`,
          email: `operacion-banco-${sufijo}@ejemplo.test`,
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
    return pedido;
  };

  /**
   * @description Confirma por HTTP el pago de un pedido con un número de operación.
   * @param {Object} pedido - Pedido.
   * @param {string} numeroOperacion - Número, tal como lo escribiría la dueña.
   * @returns {Promise<{status: number, cuerpo: *}>} Respuesta.
   */
  const confirmar = (pedido, numeroOperacion) =>
    pedir(`/admin/pedidos/${pedido.id}/pago-confirmado`, {
      method: "POST",
      body: { verificadoEnBanco: true, numeroOperacion },
      cookie,
    });

  const confirmaciones = (pedidoId) =>
    db.PedidoEvento.count({
      where: { pedidoId, detalle: { [db.Sequelize.Op.like]: "Transferencia confirmada%" } },
    });

  // Un número nuevo en cada corrida: la base de desarrollo guarda los de antes.
  const digitos = String(Date.now()).slice(-10);
  const escritoConSeparadores = `00${digitos.slice(0, 4)}-${digitos.slice(4, 7)} ${digitos.slice(7)}`;
  const operacion = normalizarOperacion(escritoConSeparadores);

  let guardados = [];

  try {
    // 1. Dos confirmaciones al mismo tiempo con el mismo número
    const a = await crearPendiente("a");
    const b = await crearPendiente("b");
    const respuestas = await Promise.all([
      confirmar(a, escritoConSeparadores),
      confirmar(b, digitos),
    ]);
    const estados = respuestas.map((r) => r.status).sort();
    exigir(
      JSON.stringify(estados) === "[200,409]",
      `Dos confirmaciones simultáneas respondieron ${estados.join(" y ")}`
    );
    const perdedora = respuestas.find((r) => r.status === 409);
    exigir(
      perdedora.cuerpo.error === "OPERACION_YA_USADA",
      `El 409 fue ${perdedora.cuerpo.error}, no OPERACION_YA_USADA`
    );
    await a.reload();
    await b.reload();
    const [ganador, perdedor] = a.estadoPago === "aprobado" ? [a, b] : [b, a];
    exigir(ganador.estadoPago === "aprobado", "Ningún pedido quedó aprobado");
    exigir(ganador.operacionBanco === operacion, `Se guardó ${ganador.operacionBanco}`);
    exigir(
      perdedor.estadoPago === "pendiente" && perdedor.operacionBanco === null,
      "El pedido que perdió quedó aprobado o con el número"
    );
    exigir((await confirmaciones(perdedor.id)) === 0, "El pedido que perdió tiene un evento");
    exigir((await confirmaciones(ganador.id)) === 1, "El ganador no tiene exactamente un evento");
    console.log("✓ 1. Dos confirmaciones simultáneas con el mismo número: una 200 y una 409");

    // 2. El mismo número, escrito de otra forma, en otro pedido
    const repetido = await confirmar(perdedor, `${digitos.slice(0, 5)}.${digitos.slice(5)}`);
    exigir(
      repetido.status === 409 &&
        repetido.cuerpo.error === "OPERACION_YA_USADA" &&
        repetido.cuerpo.details?.pedido === ganador.numero,
      `El número repetido respondió ${repetido.status} ${JSON.stringify(repetido.cuerpo)}`
    );
    console.log("✓ 2. El número repetido da 409 con el número del pedido que lo usó");

    // 3. El índice, sin el chequeo del código: MySQL frena y deshace
    let error = null;
    try {
      await repositorio.transaccion(async (tx) => {
        await tx.actualizarEstados(perdedor.id, { estadoPedido: "en_preparacion" });
        await tx.guardarOperacionBanco(perdedor.id, operacion);
      });
    } catch (e) {
      error = e;
    }
    exigir(error?.message === "OPERACION_YA_USADA", `El índice dio ${error?.message}`);
    await perdedor.reload();
    exigir(
      perdedor.estadoPedido !== "en_preparacion" && perdedor.operacionBanco === null,
      "La transacción no se deshizo después del choque con el índice"
    );
    console.log("✓ 3. El índice único frena el número repetido y MySQL deshace la transacción");

    // 4. La migración
    const columna = () =>
      db.sequelize.query(
        `SELECT COLUMN_TYPE AS tipo, COLLATION_NAME AS intercalacion, IS_NULLABLE AS nulos
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
            AND COLUMN_NAME = 'operacion_banco'`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const indice = () =>
      db.sequelize.query(
        `SELECT NON_UNIQUE AS noUnico FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
            AND INDEX_NAME = 'ux_pedidos_operacion_banco'`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const esperada = JSON.stringify([
      { tipo: "varchar(40)", intercalacion: "ascii_bin", nulos: "YES" },
    ]);
    const verificarIgual = async (cuando) => {
      exigir(
        JSON.stringify(await columna()) === esperada,
        `${cuando}: la columna no es la esperada`
      );
      const filas = await indice();
      exigir(
        filas.length === 1 && Number(filas[0].noUnico) === 0,
        `${cuando}: falta el índice único`
      );
    };
    await verificarIgual("Antes");

    const qi = db.sequelize.getQueryInterface();
    await migracion.up(qi);
    await verificarIgual("up sobre lo existente");

    let negado = false;
    try {
      await migracion.down(qi);
    } catch (e) {
      negado = /No se deshace/.test(e.message);
    }
    exigir(negado, "down con números cargados no se negó");
    await verificarIgual("Después del down negado");

    // Sin datos: se guardan los números, se vacían, down → up, y se vuelven a poner.
    guardados = await db.sequelize.query(
      "SELECT id, operacion_banco AS valor FROM pedidos WHERE operacion_banco IS NOT NULL",
      { type: db.sequelize.QueryTypes.SELECT }
    );
    await db.sequelize.query("UPDATE pedidos SET operacion_banco = NULL");
    await migracion.down(qi);
    exigir((await columna()).length === 0 && (await indice()).length === 0, "down no sacó todo");
    await migracion.up(qi);
    await verificarIgual("up después de down");
    console.log("✓ 4. Migración: tipo, índice único, down negado con datos y up → down → up");

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    for (const { id, valor } of guardados) {
      await db.sequelize.query("UPDATE pedidos SET operacion_banco = ? WHERE id = ?", {
        replacements: [valor, id],
      });
    }
    if (guardados.length > 0) console.log(`Números restaurados: ${guardados.length}`);
    // Los pedidos de prueba quedan cancelados y el stock vuelve a su valor.
    if (creados.length > 0) {
      await db.Pedido.update(
        { estadoPago: "cancelado", estadoPedido: "cancelado", expiraEn: null },
        { where: { id: creados } }
      );
    }
    await fijarStock(cookie, ficha.id, v.id, stockOriginal);
    console.log(`Stock restaurado a ${stockOriginal}`);
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
