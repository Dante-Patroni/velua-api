/**
 * Prueba con MySQL real del plazo del aviso de transferencia (threat model, fila 3).
 *
 * 1. Dos "Ya transferí" simultáneos sobre el mismo pedido: se registra uno solo,
 *    con un solo evento, y el plazo queda en aviso + PLAZO_AVISO_HORAS (24 por
 *    defecto, TRANSFERENCIA_AVISO_HORAS; se extiende una vez). La API local y
 *    este script tienen que leer el mismo .env.
 * 2. Con el plazo del aviso vencido, el job no lo encuentra ni lo cancela.
 * 3. El borde exacto: con `expiraEn` igual a "ahora", el filtro del panel (WHERE en
 *    MySQL) y el campo avisoVencido dicen lo mismo, y un segundo antes también.
 * 4. Por HTTP: con avisoVencido=true el pedido aparece en la primera página aunque
 *    haya más pedidos que el tamaño de página, y sin el filtro no.
 * 5. La migración del plazo: aplicada otra vez da los mismos valores (up → down →
 *    up), y no toca pedidos confirmados ni cancelados.
 *
 * Requiere el servidor corriendo, la base accesible con las variables del .env y un
 * usuario administrador.
 *
 *   node scripts/probar-plazo-aviso.js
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
const NOMBRE = "Prueba del plazo del aviso";
const HORA = 60 * 60 * 1000;
// Varias vueltas de avisos simultáneos: el que gana depende del momento.
const VUELTAS = 4;

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea pedidos, cambia stock y aplica una migración de datos: nunca contra una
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
const {
  PedidoEstadoService,
  avisoVencido,
  PLAZO_AVISO_HORAS,
} = require("../src/services/PedidoEstadoService");
const { PedidoAdminService } = require("../src/services/PedidoAdminService");
const migracion = require("../src/migrations/20261201000001-pedidos-plazo-aviso");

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

  // Una variante con stock, con unidades de sobra para todos los pedidos
  const { cuerpo: listado } = await pedir("/productos?limite=50");
  const conStock = listado.datos.find((p) => p.hayStock);
  if (!conStock) fallar("No hay productos con stock en el catálogo");
  const { cuerpo: ficha } = await pedir(`/productos/${conStock.slug}`);
  const v = ficha.variantes.find((x) => x.hayStock);

  const cookie = await entrarAlPanel();
  const stockOriginal = await leerStock(cookie, ficha.id, v.id);
  // Un pedido por vuelta, más el del borde, el más nuevo, el de la migración y el resuelto.
  const necesarios = VUELTAS + 4;
  await fijarStock(cookie, ficha.id, v.id, necesarios);
  console.log(`Variante ${ficha.nombre} ${v.nombre}: stock ${stockOriginal} → ${necesarios}\n`);

  const creados = [];

  /**
   * @description Crea un pedido por transferencia por la API, como la tienda.
   * @param {string} sufijo - Para distinguir a la clienta.
   * @returns {Promise<Object>} El pedido, leído de la base.
   */
  const crearPedido = async (sufijo) => {
    const { status: estadoCotizacion, cuerpo: cotizacion } = await pedir("/cotizar", {
      method: "POST",
      body: { items: [{ varianteId: v.id, cantidad: 1 }], medioPago: "transferencia" },
    });
    exigir(
      estadoCotizacion === 200,
      `No se cotizó el pedido ${sufijo} (HTTP ${estadoCotizacion}): ${JSON.stringify(cotizacion)}`
    );
    const { status, cuerpo } = await pedir("/pedidos", {
      method: "POST",
      body: {
        items: [{ varianteId: v.id, cantidad: 1 }],
        cliente: {
          nombre: `Prueba Plazo Aviso ${sufijo}`,
          email: `plazo-aviso-${sufijo}@ejemplo.test`,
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

  try {
    // 1. Dos avisos simultáneos de la clienta, por HTTP
    let ultimo;
    for (let vuelta = 1; vuelta <= VUELTAS; vuelta++) {
      const pedido = await crearPedido(`doble-${vuelta}`);
      const [a, b] = await Promise.all([
        pedir(`/pedidos/${pedido.numero}/comprobante`, { method: "POST" }),
        pedir(`/pedidos/${pedido.numero}/comprobante`, { method: "POST" }),
      ]);
      exigir(a.status === 200 && b.status === 200, `Vuelta ${vuelta}: un aviso no respondió 200`);

      await pedido.reload();
      const eventos = await db.PedidoEvento.count({
        where: { pedidoId: pedido.id, campo: "aviso" },
      });
      exigir(eventos === 1, `Vuelta ${vuelta}: ${eventos} eventos de aviso, tenía que haber 1`);
      exigir(pedido.comprobanteInformadoEn !== null, `Vuelta ${vuelta}: el aviso no quedó`);
      // DATETIME guarda segundos: se compara con un segundo de tolerancia.
      const esperado = pedido.comprobanteInformadoEn.getTime() + PLAZO_AVISO_HORAS * HORA;
      exigir(
        Math.abs(pedido.expiraEn.getTime() - esperado) <= 1000,
        `Vuelta ${vuelta}: el plazo no quedó en aviso + ${PLAZO_AVISO_HORAS} h (${pedido.expiraEn.toISOString()})`
      );
      ultimo = pedido;
    }
    console.log(
      `✓ 1. ${VUELTAS} vueltas de dos avisos simultáneos: uno solo, plazo aviso + ${PLAZO_AVISO_HORAS} h`
    );

    // 2. Con el plazo del aviso vencido, el job no lo encuentra ni lo cancela
    const vencido = new Date(Math.floor((Date.now() - HORA) / 1000) * 1000);
    await ultimo.update({ expiraEn: vencido });
    const delJob = await repositorio.listarVencidos(new Date(), 500);
    exigir(!delJob.some((p) => p.id === ultimo.id), "El job encontró un pedido avisado");
    const cancelacion = await estados.cancelarVencido(ultimo.id);
    exigir(cancelacion.cancelado === false, "El job canceló un pedido avisado");
    await ultimo.reload();
    exigir(ultimo.estadoPedido !== "cancelado", "El pedido avisado quedó cancelado");
    console.log("✓ 2. El job no encuentra ni cancela un pedido avisado con el plazo vencido");

    // 3. El borde exacto: el WHERE de MySQL y el campo con el mismo instante
    const enElBorde = await crearPedido("borde");
    await enElBorde.update({
      comprobanteInformadoEn: new Date(vencido.getTime() - PLAZO_AVISO_HORAS * HORA),
    });
    await enElBorde.update({ expiraEn: vencido });
    for (const [caso, ahora, esperado] of [
      ["en el borde", vencido, true],
      ["un segundo antes", new Date(vencido.getTime() - 1000), false],
    ]) {
      const panel = new PedidoAdminService(repositorio, () => ahora);
      const { datos } = await panel.listar({ avisoVencido: true, limite: 50 });
      const filtrado = datos.some((p) => p.id === enElBorde.id);
      const campo = avisoVencido(enElBorde.toJSON(), ahora);
      exigir(
        filtrado === esperado && campo === esperado,
        `Borde, ${caso}: filtro ${filtrado}, campo ${campo}, tenía que ser ${esperado}`
      );
    }
    console.log("✓ 3. En el borde exacto, el filtro de MySQL y el campo dicen lo mismo");

    // 4. Por HTTP, en la primera página aunque haya más pedidos que el tamaño
    await crearPedido("mas-nuevo");
    const sinFiltro = await pedir("/admin/pedidos?limite=1", { cookie });
    const conFiltro = await pedir("/admin/pedidos?avisoVencido=true&limite=1", { cookie });
    exigir(sinFiltro.cuerpo.meta.total > 1, "Hacen falta más pedidos que el tamaño de página");
    exigir(
      sinFiltro.cuerpo.datos[0].id !== enElBorde.id,
      "Sin filtro, el pedido no debía estar primero"
    );
    exigir(
      conFiltro.status === 200 &&
        conFiltro.cuerpo.datos[0].id === enElBorde.id &&
        conFiltro.cuerpo.datos[0].avisoVencido === true,
      "Con avisoVencido=true, el pedido no apareció primero en la primera página"
    );
    const invalido = await pedir("/admin/pedidos?avisoVencido=1", { cookie });
    exigir(invalido.status === 400, `avisoVencido=1 respondió ${invalido.status}, no 400`);
    console.log("✓ 4. Con el filtro, primero en la primera página; un valor inválido es 400");

    // 5. La migración: otra vez da lo mismo, y no toca pedidos resueltos
    const viejo = await crearPedido("migracion");
    const avisoViejo = new Date(vencido.getTime() - 100 * HORA);
    await viejo.update({
      comprobanteInformadoEn: avisoViejo,
      expiraEn: new Date(avisoViejo.getTime() + 24 * HORA),
    });
    const resuelto = await crearPedido("resuelto");
    await resuelto.update({
      estadoPago: "cancelado",
      estadoPedido: "cancelado",
      comprobanteInformadoEn: avisoViejo,
      expiraEn: new Date(avisoViejo.getTime() + 24 * HORA),
    });

    const qi = db.sequelize.getQueryInterface();
    await migracion.up(qi);
    await viejo.reload();
    const despuesDeUp = viejo.expiraEn.getTime();
    exigir(
      despuesDeUp === avisoViejo.getTime() + 72 * HORA,
      `up: el plazo del aviso viejo quedó en ${viejo.expiraEn.toISOString()}, no en aviso + 72 h`
    );
    await migracion.down(qi);
    await migracion.up(qi);
    await viejo.reload();
    exigir(viejo.expiraEn.getTime() === despuesDeUp, "up → down → up cambió el plazo");
    await resuelto.reload();
    exigir(
      resuelto.expiraEn.getTime() === avisoViejo.getTime() + 24 * HORA,
      "La migración tocó un pedido cancelado"
    );
    console.log(
      "✓ 5. Migración: aviso + 72 h, igual después de up → down → up, sin tocar cancelados"
    );

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Cancelar lo que quedó vivo (los avisados nunca vencen solos) y devolver el stock
    for (const id of creados) {
      await pedir(`/admin/pedidos/${id}/cancelacion`, {
        method: "POST",
        body: { motivo: "Prueba del plazo del aviso", confirmaSinPago: true },
        cookie,
      });
    }
    await fijarStock(cookie, ficha.id, v.id, stockOriginal);
    console.log(`Stock restaurado a ${stockOriginal}`);
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
