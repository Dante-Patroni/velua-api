/**
 * Prueba con MySQL real del cupo de transferencias sin pagar (hallazgo H3 de la
 * t46; diseño aprobado por el mentor el 10/12).
 *
 * 1. Carrera: con lugar para CUPO pedidos más, PARALELO checkouts por
 *    transferencia al mismo tiempo crean **exactamente** CUPO; el resto da
 *    MEDIO_PAGO_NO_DISPONIBLE. Varias vueltas, porque el orden cambia.
 * 2. La fila del cupo borrada: el checkout la vuelve a crear y sigue ordenando a
 *    todos (no falla abierto).
 * 3. El conteo no mira el plazo: un pedido vencido, o avisado y vencido, sigue
 *    contando mientras no se cancele.
 *
 * Si alguien agrega una lectura común antes de tomar el cupo, la foto de
 * REPEATABLE READ queda vieja, el conteo da de menos y la vuelta 1 crea más de
 * CUPO: este script es la prueba de esa mutación.
 *
 * Usa el servicio directo contra la base (sin la API), con su propio tope: no
 * depende de TRANSFERENCIA_PENDIENTES_MAX.
 *
 *   node scripts/probar-cupo-transferencia.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del cupo de transferencias";
const CUPO = 3;
const PARALELO = 10;
const VUELTAS = 5;

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea pedidos y cambia stock: nunca contra una base real. Va antes de cargar los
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
const { Cotizador } = require("../src/services/cotizador");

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
 * @description Cuenta los pedidos que ocupan el cupo, con el mismo criterio que
 * el repositorio, fuera de toda transacción.
 * @returns {Promise<number>} Cuántos hay.
 */
const contarSinPagar = async () => {
  const [[{ cantidad }]] = await db.sequelize.query(
    `SELECT COUNT(*) AS cantidad FROM pedidos
      WHERE canal = 'tienda' AND medio_pago = 'transferencia'
        AND estado_pago IN ('pendiente', 'rechazado') AND estado_pedido <> 'cancelado'`
  );
  return Number(cantidad);
};

(async () => {
  const repositorio = new SequelizePedidoRepository(db);
  const config = { transferenciaHabilitada: true, descuentoTransferencia: 0 };
  const silencioso = { error: () => {}, warn: () => {} };

  const variante = await db.Variante.findOne({
    where: { activa: true },
    include: [{ model: db.Producto, as: "producto", where: { activo: true } }],
    order: [["id", "ASC"]],
  });
  if (!variante) fallar("No hay variantes activas en la base");
  const stockOriginal = variante.stock;
  // Una unidad por pedido, con stock de sobra: el límite tiene que ser el cupo, no el stock.
  await variante.update({ stock: PARALELO * (VUELTAS + 1) * 2 });

  const items = [{ varianteId: variante.id, cantidad: 1 }];
  const cotizador = new Cotizador(new SequelizeCotizacionRepository(db), {
    ...config,
    mediosDisponibles: { transferencia: true },
  });
  const { totales } = await cotizador.cotizar({ items, medioPago: "transferencia" });

  const creados = [];

  /**
   * @description Lanza PARALELO checkouts por transferencia a la vez, con lugar
   * para CUPO más.
   * @param {string} etiqueta - Para distinguir a las clientas de cada vuelta.
   * @returns {Promise<{creados: number, rechazados: number, otros: string[]}>}
   */
  const vuelta = async (etiqueta) => {
    const antes = await contarSinPagar();
    const servicio = new CheckoutService(
      repositorio,
      { ...config, transferenciaPendientesMax: antes + CUPO },
      undefined,
      null,
      silencioso
    );
    const resultados = await Promise.allSettled(
      Array.from({ length: PARALELO }, (_, i) =>
        servicio.crearPedido({
          items,
          cliente: {
            nombre: `Prueba Cupo ${etiqueta} ${i}`,
            email: `cupo-${etiqueta}-${i}@ejemplo.test`,
            telefono: "358 400-0000",
          },
          entrega: { metodo: "retiro" },
          medioPago: "transferencia",
          totalEsperado: totales.total,
        })
      )
    );
    const ok = resultados.filter((r) => r.status === "fulfilled");
    ok.forEach((r) => creados.push(r.value.numero));
    const otros = resultados
      .filter((r) => r.status === "rejected" && r.reason.message !== "MEDIO_PAGO_NO_DISPONIBLE")
      .map((r) => r.reason.message);
    return {
      creados: ok.length,
      rechazados: resultados.length - ok.length - otros.length,
      otros,
      despues: (await contarSinPagar()) - antes,
    };
  };

  try {
    // 1. La carrera
    for (let n = 1; n <= VUELTAS; n++) {
      const r = await vuelta(`v${n}`);
      exigir(r.otros.length === 0, `Vuelta ${n}: errores inesperados: ${r.otros.join(", ")}`);
      exigir(
        r.creados === CUPO && r.despues === CUPO,
        `Vuelta ${n}: se crearon ${r.creados} (en la base, ${r.despues}) con lugar para ${CUPO}`
      );
      exigir(r.rechazados === PARALELO - CUPO, `Vuelta ${n}: ${r.rechazados} rechazados`);
    }
    console.log(
      `✓ 1. ${VUELTAS} vueltas de ${PARALELO} checkouts en paralelo: exactamente ${CUPO} por vuelta`
    );

    // 2. Sin la fila del cupo
    await db.sequelize.query("DELETE FROM cupos WHERE nombre = 'transferencia'");
    const r = await vuelta("sin-fila");
    exigir(r.otros.length === 0, `Sin la fila: errores inesperados: ${r.otros.join(", ")}`);
    exigir(r.creados === CUPO, `Sin la fila: se crearon ${r.creados} con lugar para ${CUPO}`);
    const [[{ filas }]] = await db.sequelize.query(
      "SELECT COUNT(*) AS filas FROM cupos WHERE nombre = 'transferencia'"
    );
    exigir(Number(filas) === 1, "La fila del cupo no se volvió a crear");
    console.log(`✓ 2. Sin la fila del cupo: se vuelve a crear y siguen pasando ${CUPO}`);

    // 3. El conteo del repositorio no mira el plazo: un vencido o un avisado
    //    vencido siguen apartando stock hasta que alguien los cancela.
    const contarEnTx = () => repositorio.transaccion((tx) => tx.contarTransferenciasSinPagar());
    const antes = await contarEnTx();
    await db.sequelize.query(
      `UPDATE pedidos SET expira_en = NOW() - INTERVAL 1 HOUR,
              comprobante_informado_en = IF(numero = :primero, NOW() - INTERVAL 2 HOUR, NULL)
        WHERE numero IN (:numeros)`,
      { replacements: { numeros: creados, primero: creados[0] } }
    );
    exigir(
      (await contarEnTx()) === antes,
      "Al vencer el plazo, los pedidos dejaron de contar para el cupo"
    );
    console.log("✓ 3. Vencidos y avisados vencidos siguen contando para el cupo");

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Lo creado deja de ocupar el cupo y el stock vuelve a como estaba.
    if (creados.length > 0) {
      await db.sequelize.query(
        `UPDATE pedidos SET estado_pago = 'cancelado', estado_pedido = 'cancelado'
          WHERE numero IN (:numeros)`,
        { replacements: { numeros: creados } }
      );
    }
    await db.sequelize.query(
      "INSERT INTO cupos (nombre) VALUES ('transferencia') ON DUPLICATE KEY UPDATE nombre = nombre"
    );
    await variante.update({ stock: stockOriginal });
    console.log(
      `${creados.length} pedidos de prueba cancelados; stock restaurado a ${stockOriginal}`
    );
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
