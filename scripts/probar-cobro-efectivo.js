/**
 * Prueba con MySQL real del cobro en efectivo de una venta en persona
 * (claude/diseno-cobro-venta-en-persona.md; pedido del mentor del 12/12, AT8 y AT9).
 *
 * 1. Doble clic y pestañas: PARALELO cobros a la vez sobre la misma venta dejan
 *    **un** evento de aprobación y **un** mail de pago confirmado. El resto
 *    responde YA_COBRADO. Varias vueltas, porque el orden cambia.
 * 2. Carrera entre cobrar y cancelar: gana uno solo y el pedido queda coherente.
 *    Si ganó el cobro, la cancelación da PEDIDO_PAGADO y el stock no vuelve; si
 *    ganó la cancelación, el cobro da PEDIDO_NO_PAGABLE y el stock vuelve una vez.
 *
 * Si alguien saca el bloqueo del pedido (lee sin FOR UPDATE), la vuelta 1 deja
 * más de un evento o más de un mail: este script es la prueba de esa mutación.
 *
 * Usa los servicios directo contra la base (sin la API), con su propia
 * configuración: no depende de DESCUENTO_EFECTIVO.
 *
 *   node scripts/probar-cobro-efectivo.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const crypto = require("node:crypto");
const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del cobro en efectivo";
const PARALELO = 10;
const VUELTAS = 5;
const CARRERAS = 6;

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea ventas y cambia stock: nunca contra una base real. Va antes de cargar los
// modelos, que abren la conexión.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const SequelizeCotizacionRepository = require("../src/repositories/sequelize/SequelizeCotizacionRepository");
const { CheckoutService } = require("../src/services/CheckoutService");
const { CotizacionPanelService } = require("../src/services/CotizacionPanelService");
const { PedidoEstadoService } = require("../src/services/PedidoEstadoService");
const { Cotizador } = require("../src/services/cotizador");

/** Configuración propia del panel: efectivo habilitado y sin descuentos. */
const CONFIG = Object.freeze({
  umbralEnvioGratis: null,
  descuentoEfectivo: 0,
  descuentoTransferencia: 0,
  mediosDisponibles: Object.freeze({ efectivo: true, transferencia: true }),
});

/**
 * @description Afirma una condición de la prueba.
 * @param {boolean} condicion - Lo que tiene que cumplirse.
 * @param {string} mensaje - Qué falló, si no se cumple.
 * @returns {void}
 */
const exigir = (condicion, mensaje) => {
  if (!condicion) throw new Error(mensaje);
};

/**
 * @description Cuenta filas de una consulta, fuera de toda transacción.
 * @param {string} sql - Consulta con COUNT(*) AS cantidad.
 * @param {Array} reemplazos - Parámetros.
 * @returns {Promise<number>} Cuántas hay.
 */
const contar = async (sql, reemplazos) => {
  const [[{ cantidad }]] = await db.sequelize.query(sql, { replacements: reemplazos });
  return Number(cantidad);
};

(async () => {
  const repositorio = new SequelizePedidoRepository(db);
  const checkout = new CheckoutService(repositorio, CONFIG);
  const cotizaciones = new CotizacionPanelService(
    new Cotizador(new SequelizeCotizacionRepository(db), CONFIG),
    CONFIG
  );
  const estados = new PedidoEstadoService(repositorio, () => new Date(), CONFIG.mediosDisponibles);

  const [admin] = await db.sequelize.query(
    "SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1",
    { type: db.sequelize.QueryTypes.SELECT }
  );
  if (!admin) fallar("No hay un usuario admin en la base");
  const usuarioId = admin.id;

  const variante = await db.Variante.findOne({
    where: { activa: true },
    include: [{ model: db.Producto, as: "producto", where: { activo: true } }],
    order: [["id", "ASC"]],
  });
  if (!variante) fallar("No hay variantes activas en la base");
  const stockOriginal = variante.stock;
  const STOCK = 100;
  await variante.update({ stock: STOCK });

  const datosVenta = (etiqueta) => ({
    items: [{ varianteId: variante.id, cantidad: 1 }],
    cliente: {
      nombre: `Prueba Cobro ${etiqueta}`,
      email: `cobro-${etiqueta}@ejemplo.test`,
      telefono: "358 400-0000",
    },
    entrega: { metodo: "en_mano" },
    medioPago: "efectivo",
  });
  const { totales } = await cotizaciones.cotizar(datosVenta("cotizacion"));

  /**
   * @description Registra una venta en efectivo pendiente, como desde el panel.
   * @param {string} etiqueta - Para distinguir a la compradora.
   * @returns {Promise<{id: number, numero: string}>} La venta.
   */
  const nuevaVenta = async (etiqueta) => {
    const { venta } = await checkout.registrarVentaDelPanel(
      { ...datosVenta(etiqueta), totalEsperado: totales.total },
      { usuarioId, claveVenta: crypto.randomUUID() }
    );
    return venta;
  };

  const stock = async () => (await db.Variante.findByPk(variante.id)).stock;
  const cobro = { usuarioId, cobroConfirmado: true, totalVisto: totales.total };

  try {
    // 1. Muchos cobros a la vez sobre la misma venta.
    for (let n = 1; n <= VUELTAS; n += 1) {
      const venta = await nuevaVenta(`doble-${n}`);
      const resultados = await Promise.allSettled(
        Array.from({ length: PARALELO }, () => estados.registrarCobroEfectivo(venta.id, cobro))
      );
      const errores = resultados.filter((r) => r.status === "rejected");
      exigir(
        errores.length === 0,
        `Vuelta ${n}: errores inesperados: ${errores.map((r) => r.reason.message).join(", ")}`
      );
      const registrados = resultados.filter((r) => r.value.registrado).length;
      exigir(registrados === 1, `Vuelta ${n}: ${registrados} cobros registrados (tiene que ser 1)`);
      const eventos = await contar(
        `SELECT COUNT(*) AS cantidad FROM pedido_eventos
          WHERE pedido_id = ? AND campo = 'pago' AND estado_nuevo = 'aprobado'`,
        [venta.id]
      );
      exigir(eventos === 1, `Vuelta ${n}: ${eventos} eventos de aprobación (tiene que ser 1)`);
      const mails = await contar(
        `SELECT COUNT(*) AS cantidad FROM emails_pendientes
          WHERE pedido_id = ? AND tipo = 'pago_confirmado'`,
        [venta.id]
      );
      exigir(mails === 1, `Vuelta ${n}: ${mails} mails de pago confirmado (tiene que ser 1)`);
    }
    console.log(
      `✓ 1. ${VUELTAS} vueltas de ${PARALELO} cobros a la vez: un evento y un mail por venta`
    );

    // 2. Cobrar y cancelar a la vez.
    const ganadores = { cobro: 0, cancelacion: 0 };
    for (let n = 1; n <= CARRERAS; n += 1) {
      const venta = await nuevaVenta(`carrera-${n}`);
      const antes = await stock();
      const [rCobro, rCancelacion] = await Promise.allSettled([
        estados.registrarCobroEfectivo(venta.id, cobro),
        estados.cancelarManual(venta.id, { motivo: "Prueba de la carrera", usuarioId }),
      ]);
      const pedido = await db.Pedido.findByPk(venta.id);
      const despues = await stock();

      if (rCobro.status === "fulfilled" && rCobro.value.registrado) {
        exigir(
          rCancelacion.status === "rejected" && rCancelacion.reason.message === "PEDIDO_PAGADO",
          `Carrera ${n}: ganó el cobro y la cancelación no dio PEDIDO_PAGADO`
        );
        exigir(
          pedido.estadoPago === "aprobado",
          `Carrera ${n}: el cobro ganó pero no quedó aprobado`
        );
        exigir(despues === antes, `Carrera ${n}: ganó el cobro y el stock se movió`);
        ganadores.cobro += 1;
      } else {
        exigir(
          rCobro.status === "rejected" && rCobro.reason.message === "PEDIDO_NO_PAGABLE",
          `Carrera ${n}: ganó la cancelación y el cobro no dio PEDIDO_NO_PAGABLE`
        );
        exigir(
          rCancelacion.status === "fulfilled" && rCancelacion.value.cancelado,
          `Carrera ${n}: ni el cobro ni la cancelación ganaron`
        );
        exigir(
          pedido.estadoPago === "cancelado",
          `Carrera ${n}: la cancelación ganó pero no quedó cancelado`
        );
        exigir(despues === antes + 1, `Carrera ${n}: el stock no volvió exactamente una vez`);
        ganadores.cancelacion += 1;
      }
    }
    console.log(
      `✓ 2. ${CARRERAS} carreras de cobrar y cancelar: siempre gana uno solo ` +
        `(cobro ${ganadores.cobro}, cancelación ${ganadores.cancelacion})`
    );

    console.log("\n✓ Todo en orden");
  } catch (error) {
    fallar(error.message);
  } finally {
    await variante.update({ stock: stockOriginal });
    await db.sequelize.close();
  }
})();
