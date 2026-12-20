/**
 * Prueba con MySQL real de un pedido mal guardado (D1 y D2,
 * claude/diseno-pedido-sets-panel.md).
 *
 * 1. Paridad (P7): la regla en SQL (sqlPedidoInconsistente, la del listado) y la
 *    regla en JS (esItemInconsistente, la de cada transición) dicen lo mismo para
 *    cada caso: común sano, set sano, set sin elegidos, común con elegidos, y
 *    es_combo con un valor que no es 0 ni 1.
 * 2. Por HTTP, D1: avanzar la preparación de un pedido roto da 409
 *    PEDIDO_INCONSISTENTE y el estado no cambia (relectura), desde nuevo y desde
 *    enviado (→ entregado). Uno sano avanza.
 * 3. Por HTTP, D1: cancelar a mano un pedido roto da 409 PEDIDO_INCONSISTENTE (antes
 *    respondía 500) y no devuelve stock.
 * 4. Por HTTP, D2: el listado y el detalle marcan los rotos y no los sanos.
 *
 * Requiere el servidor corriendo, la base accesible con las variables del .env y un
 * usuario administrador. Crea pedidos, los rompe a mano en la base local y al final
 * los deja cancelados, con los ítems como estaban, y devuelve el stock.
 *
 *   node scripts/probar-pedido-inconsistente.js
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
const NOMBRE = "Prueba de pedidos mal guardados";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Rompe pedidos a mano en la base: nunca contra una base o una API reales. Va antes
// de cargar los modelos, que abren la conexión.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
  exigirApiLocal(NOMBRE, BASE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const { sqlPedidoInconsistente } = require("../src/repositories/sequelize/condiciones");
const { esItemInconsistente } = require("../src/services/sets/itemsDelPedido");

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
  const leerStock = async () => {
    const { cuerpo } = await pedir(`/admin/productos/${ficha.id}`, { cookie });
    return cuerpo.variantes.find((x) => x.id === v.id).stock;
  };
  const fijarStock = async (stock) => {
    const { status } = await pedir(`/admin/productos/${ficha.id}/variantes/${v.id}`, {
      method: "PATCH",
      body: { stock },
      cookie,
    });
    if (status !== 200) fallar(`No se pudo fijar el stock en ${stock} (HTTP ${status})`);
  };
  const stockOriginal = await leerStock();
  await fijarStock(30);

  const creados = [];
  const componentesAgregados = [];

  /**
   * @description Crea un pedido por la API (un ítem común de 1 unidad).
   * @param {string} sufijo - Para distinguir a la clienta.
   * @param {boolean} aprobado - Si se deja con el pago aprobado (para prepararlo).
   * @returns {Promise<{pedido: Object, item: Object}>} El pedido y su ítem, de la base.
   */
  const crear = async (sufijo, aprobado) => {
    const { cuerpo: cotizacion } = await pedir("/cotizar", {
      method: "POST",
      body: { items: [{ varianteId: v.id, cantidad: 1 }], medioPago: "transferencia" },
    });
    const { status, cuerpo } = await pedir("/pedidos", {
      method: "POST",
      body: {
        items: [{ varianteId: v.id, cantidad: 1 }],
        cliente: {
          nombre: `Prueba Inconsistente ${sufijo}`,
          email: `inconsistente-${sufijo}@ejemplo.test`,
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
    if (aprobado) await pedido.update({ estadoPago: "aprobado", expiraEn: null });
    const item = await db.PedidoItem.findOne({ where: { pedidoId: pedido.id } });
    return { pedido, item };
  };

  /** Le agrega a un ítem un elegido, como si fuera parte de un set. */
  const agregarElegido = async (item) => {
    const c = await db.PedidoItemComponente.create({
      pedidoItemId: item.id,
      parteNombre: "Prueba",
      varianteId: v.id,
      nombreProducto: "Prueba",
      nombreVariante: "Prueba",
      cantidadPorSet: 1,
    });
    componentesAgregados.push(c.id);
  };

  /** Fija es_combo a mano (también valores que el modelo no permitiría). */
  const fijarEsCombo = (item, valor) =>
    db.sequelize.query("UPDATE pedido_items SET es_combo = :valor WHERE id = :id", {
      replacements: { valor, id: item.id },
    });

  /** Eventos del pedido, para comprobar que un rechazo no deja nada. */
  const eventos = (pedidoId) => db.PedidoEvento.count({ where: { pedidoId } });

  try {
    // Los casos
    const comun = await crear("comun", true);
    const setSano = await crear("set-sano", true);
    await fijarEsCombo(setSano.item, 1);
    await agregarElegido(setSano.item);
    const setVacio = await crear("set-vacio", true);
    await fijarEsCombo(setVacio.item, 1);
    const comunConElegidos = await crear("comun-con-elegidos", true);
    await agregarElegido(comunConElegidos.item);
    const raroConElegidos = await crear("raro-con-elegidos", true);
    await fijarEsCombo(raroConElegidos.item, 2);
    await agregarElegido(raroConElegidos.item);
    const raroSinElegidos = await crear("raro-sin-elegidos", true);
    await fijarEsCombo(raroSinElegidos.item, 2);

    const CASOS = [
      ["común sano", comun, false],
      ["set con lo elegido", setSano, false],
      ["set sin nada elegido", setVacio, true],
      ["común con elegidos", comunConElegidos, true],
      ["es_combo = 2 con elegidos", raroConElegidos, true],
      ["es_combo = 2 sin elegidos", raroSinElegidos, true],
    ];

    // 1. Paridad SQL / JS
    for (const [caso, { pedido }, esperado] of CASOS) {
      const [fila] = await db.sequelize.query(
        `SELECT ${sqlPedidoInconsistente("Pedido")} AS inconsistente FROM pedidos \`Pedido\` WHERE \`Pedido\`.\`id\` = :id`,
        { replacements: { id: pedido.id }, type: db.sequelize.QueryTypes.SELECT }
      );
      const items = await repositorio.transaccion((tx) => tx.listarItems(pedido.id));
      const enJs = items.some(esItemInconsistente);
      exigir(
        fila.inconsistente === (esperado ? 1 : 0),
        `1 (${caso}): la regla en SQL dio ${fila.inconsistente}, se esperaba ${esperado}`
      );
      exigir(
        enJs === esperado,
        `1 (${caso}): la regla en JS dio ${enJs}, se esperaba ${esperado} (esCombo leído: ${JSON.stringify(items[0]?.esCombo)})`
      );
    }
    console.log("✓ 1. Paridad: la regla en SQL y en JS dicen lo mismo en los 6 casos");

    // 2. D1 por HTTP: no avanza y nada cambia
    const preparar = (pedido, hacia) =>
      pedir(`/admin/pedidos/${pedido.id}/preparacion`, {
        method: "PATCH",
        body: { estado: hacia, ...(hacia === "enviado" ? { seguimiento: "AB123456789" } : {}) },
        cookie,
      });
    for (const [caso, { pedido }, esperado] of CASOS.filter(([, , roto]) => roto)) {
      const antes = await eventos(pedido.id);
      const r = await preparar(pedido, "en_preparacion");
      await pedido.reload();
      exigir(
        r.status === 409 && r.cuerpo?.error === "PEDIDO_INCONSISTENTE",
        `2 (${caso}): avanzar respondió ${r.status} ${JSON.stringify(r.cuerpo)}`
      );
      exigir(
        pedido.estadoPedido === "nuevo",
        `2 (${caso}): el estado cambió a ${pedido.estadoPedido}`
      );
      exigir((await eventos(pedido.id)) === antes, `2 (${caso}): quedó un evento`);
      exigir(esperado, "caso mal armado");
    }
    // Desde enviado → entregado (la transición que la primera versión no nombraba)
    await setVacio.pedido.update({ estadoPedido: "enviado" });
    const entregar = await preparar(setVacio.pedido, "entregado");
    await setVacio.pedido.reload();
    exigir(
      entregar.status === 409 && setVacio.pedido.estadoPedido === "enviado",
      `2: entregar un pedido roto respondió ${entregar.status} y quedó en ${setVacio.pedido.estadoPedido}`
    );
    for (const [caso, { pedido }] of CASOS.filter(([, , roto]) => !roto)) {
      const r = await preparar(pedido, "en_preparacion");
      await pedido.reload();
      exigir(
        r.status === 200 && pedido.estadoPedido === "en_preparacion",
        `2 (${caso}): un pedido sano no avanzó (${r.status})`
      );
    }
    console.log(
      "✓ 2. D1: los rotos no avanzan (409, sin evento, desde nuevo y desde enviado); los sanos sí"
    );

    // 3. D1: cancelar a mano un pedido roto, con el pago pendiente
    const pendiente = await crear("cancelar", false);
    await fijarEsCombo(pendiente.item, 1);
    const stockAntes = await leerStock();
    const cancelar = await pedir(`/admin/pedidos/${pendiente.pedido.id}/cancelacion`, {
      method: "POST",
      body: { motivo: "Prueba de un pedido roto" },
      cookie,
    });
    await pendiente.pedido.reload();
    exigir(
      cancelar.status === 409 && cancelar.cuerpo?.error === "PEDIDO_INCONSISTENTE",
      `3: cancelar respondió ${cancelar.status} ${JSON.stringify(cancelar.cuerpo)}`
    );
    exigir(pendiente.pedido.estadoPedido === "nuevo", "3: el pedido quedó cancelado");
    exigir((await leerStock()) === stockAntes, "3: cambió el stock");
    console.log("✓ 3. D1: cancelar un pedido roto da 409 PEDIDO_INCONSISTENTE y no toca el stock");

    // 4. D2: listado y detalle
    // Los pedidos de la prueba son los más nuevos: entran en la primera página.
    const { status: estadoListado, cuerpo: pagina } = await pedir("/admin/pedidos?limite=50", {
      cookie,
    });
    exigir(estadoListado === 200, `4: el listado respondió ${estadoListado}`);
    for (const [caso, { pedido }, esperado] of CASOS) {
      const fila = pagina.datos.find((p) => p.id === pedido.id);
      const { cuerpo: detalle } = await pedir(`/admin/pedidos/${pedido.id}`, { cookie });
      exigir(fila, `4 (${caso}): no está en el listado`);
      exigir(fila.inconsistente === esperado, `4 (${caso}): el listado dice ${fila.inconsistente}`);
      exigir(
        detalle.inconsistente === esperado,
        `4 (${caso}): el detalle dice ${detalle.inconsistente}`
      );
    }
    console.log("✓ 4. D2: el listado y el detalle marcan los rotos y no los sanos");

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Los ítems vuelven a ser comunes sin elegidos, los pedidos quedan cancelados y
    // el stock vuelve a su valor.
    if (componentesAgregados.length > 0) {
      await db.PedidoItemComponente.destroy({ where: { id: componentesAgregados } });
    }
    if (creados.length > 0) {
      await db.sequelize.query("UPDATE pedido_items SET es_combo = 0 WHERE pedido_id IN (:ids)", {
        replacements: { ids: creados },
      });
      await db.Pedido.update(
        { estadoPago: "cancelado", estadoPedido: "cancelado" },
        { where: { id: creados } }
      );
    }
    await fijarStock(stockOriginal);
    console.log(`Stock restaurado a ${stockOriginal}`);
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
