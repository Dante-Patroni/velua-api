/**
 * Prueba con MySQL real del número de operación del banco al confirmar una
 * transferencia (threat model de pagos, fila 5; opción 2 aprobada por el mentor el
 * 01/12).
 *
 * 1. Dos confirmaciones simultáneas con un número nuevo, en dos pedidos y sin
 *    pagoCompartido: una 200 y una 409 OPERACION_YA_USADA con el ganador en la lista.
 *    La operación queda una sola vez; el perdedor, pendiente y sin eventos.
 * 2. El perdedor, con pagoCompartido: 200 y un evento en cada pedido del grupo.
 * 3. Un tercer pedido: 409 con los dos anteriores y la suma de los tres.
 * 4. Dos confirmaciones simultáneas con un número existente y pagoCompartido: las
 *    dos confirman y la segunda ve a la primera (la fila de la operación las ordena).
 * 5. Orden de bloqueos: confirmaciones compartidas contra dobles clics sobre el grupo,
 *    en varias rondas; el contador de deadlocks de InnoDB no se mueve.
 * 6. Ningún rechazo con un número nuevo deja su operación: pedido no pagable (409),
 *    pedido inexistente (404) y doble clic sobre un pedido ya aprobado (200
 *    YA_CONFIRMADO). Toda salida después de bloquear la operación tiene que ser un
 *    error dentro de la transacción, no un return.
 * 7. La migración: tipos y collation, clave foránea, índice no único, down negado
 *    con datos y up → down → up sin datos.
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

  const { cuerpo: listado } = await pedir("/productos?limite=50");
  const conStock = listado.datos.find((p) => p.hayStock);
  if (!conStock) fallar("No hay productos con stock en el catálogo");
  const { cuerpo: ficha } = await pedir(`/productos/${conStock.slug}`);
  const v = ficha.variantes.find((x) => x.hayStock);

  const cookie = await entrarAlPanel();
  const stockOriginal = await leerStock(cookie, ficha.id, v.id);
  await fijarStock(cookie, ficha.id, v.id, 40);

  const creados = [];
  const Op = db.Sequelize.Op;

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
   * @description Confirma por HTTP el pago de un pedido.
   * @param {Object} pedido - Pedido.
   * @param {string} numeroOperacion - Número, tal como lo escribiría la dueña.
   * @param {{pedidosVistos: number[], sumaVista: string}|null} [huella] - Lo que vio
   *   en el 409; si viene, manda pagoCompartido: true con la huella, como el panel.
   * @returns {Promise<{status: number, cuerpo: *}>} Respuesta.
   */
  const confirmar = (pedido, numeroOperacion, huella = null) =>
    pedir(`/admin/pedidos/${pedido.id}/pago-confirmado`, {
      method: "POST",
      body: huella
        ? { verificadoEnBanco: true, numeroOperacion, pagoCompartido: true, ...huella }
        : { verificadoEnBanco: true, numeroOperacion },
      cookie,
    });

  /**
   * @description La huella que manda el panel: los ids y la suma del 409 que vio.
   * @param {{cuerpo: *}} respuesta - Un 409 OPERACION_YA_USADA o GRUPO_CAMBIO.
   * @returns {{pedidosVistos: number[], sumaVista: string}} Huella.
   */
  const huellaDe = ({ cuerpo }) => ({
    pedidosVistos: cuerpo.details.pedidos.map((p) => p.id),
    sumaVista: cuerpo.details.sumaConEste,
  });

  const eventos = (pedidoId, texto) =>
    db.PedidoEvento.count({ where: { pedidoId, detalle: { [Op.like]: `${texto}%` } } });

  const filasOperacion = async (operacion) => {
    const [{ n }] = await db.sequelize.query(
      "SELECT COUNT(*) AS n FROM operaciones_banco WHERE operacion = ?",
      { replacements: [operacion], type: db.sequelize.QueryTypes.SELECT }
    );
    return Number(n);
  };

  const deadlocks = async () => {
    const [{ n }] = await db.sequelize.query(
      "SELECT COUNT AS n FROM information_schema.INNODB_METRICS WHERE NAME = 'lock_deadlocks'",
      { type: db.sequelize.QueryTypes.SELECT }
    );
    return Number(n);
  };

  // Números nuevos en cada corrida: la base de desarrollo guarda los de antes.
  const base = String(Date.now()).slice(-9);
  const numero = (i) => `${i}${base}`;

  let guardados = { pedidos: [], operaciones: [] };

  try {
    // 1. Número nuevo, dos confirmaciones simultáneas sin pagoCompartido
    const n1 = numero(1);
    const a = await crearPendiente("a");
    const b = await crearPendiente("b");
    const respuestas = await Promise.all([confirmar(a, `00${n1}`), confirmar(b, n1)]);
    const estados = respuestas.map((r) => r.status).sort();
    exigir(
      JSON.stringify(estados) === "[200,409]",
      `Dos confirmaciones simultáneas respondieron ${estados.join(" y ")}`
    );
    await a.reload();
    await b.reload();
    const [ganador, perdedor] = a.estadoPago === "aprobado" ? [a, b] : [b, a];
    const rechazo = respuestas.find((r) => r.status === 409).cuerpo;
    exigir(
      rechazo.error === "OPERACION_YA_USADA" &&
        rechazo.details?.pedidos?.length === 1 &&
        rechazo.details.pedidos[0].numero === ganador.numero &&
        rechazo.details.pedidos[0].id === ganador.id,
      `El 409 no trajo al ganador: ${JSON.stringify(rechazo)}`
    );
    exigir(ganador.operacionBanco === n1, `Se guardó ${ganador.operacionBanco}`);
    exigir(
      perdedor.estadoPago === "pendiente" && perdedor.operacionBanco === null,
      "El pedido que perdió quedó aprobado o con el número"
    );
    exigir((await eventos(perdedor.id, "Transferencia")) === 0, "El que perdió tiene eventos");
    exigir((await filasOperacion(n1)) === 1, "La operación no quedó exactamente una vez");
    console.log(
      "✓ 1. Número nuevo y dos confirmaciones simultáneas: una 200 y una 409 con el grupo"
    );

    // 2. El perdedor, con pagoCompartido
    const compartida = await confirmar(
      perdedor,
      n1,
      huellaDe(respuestas.find((r) => r.status === 409))
    );
    exigir(
      compartida.status === 200 &&
        JSON.stringify(compartida.cuerpo.compartidaCon) === JSON.stringify([ganador.numero]),
      `pagoCompartido respondió ${compartida.status} ${JSON.stringify(compartida.cuerpo)}`
    );
    exigir(
      (await eventos(ganador.id, "Transferencia compartida con")) === 1 &&
        (await eventos(perdedor.id, "Transferencia confirmada")) === 1,
      "No quedó un evento en cada pedido del grupo"
    );
    console.log(
      "✓ 2. Con pagoCompartido y la huella confirma, y deja un evento en cada pedido del grupo"
    );

    // 3. Un tercer pedido
    const c = await crearPendiente("c");
    const tercero = await confirmar(c, n1);
    const totales = [a, b, c].reduce((acc, p) => acc + Math.round(Number(p.total) * 100), 0);
    exigir(
      tercero.status === 409 &&
        tercero.cuerpo.details?.pedidos?.length === 2 &&
        tercero.cuerpo.details.sumaConEste === (totales / 100).toFixed(2),
      `El tercer pedido respondió ${tercero.status} ${JSON.stringify(tercero.cuerpo)}`
    );
    exigir(
      (await confirmar(c, n1, huellaDe(tercero))).status === 200,
      "El tercero no confirmó con pagoCompartido"
    );
    console.log(
      "✓ 3. Un tercer pedido vuelve a pasar por el 409, con los dos anteriores y la suma"
    );

    // 4. Dos pestañas: las dos ven el grupo {a, b, c} y confirman a la vez
    const d = await crearPendiente("d");
    const e = await crearPendiente("e");
    const vistas = [await confirmar(d, n1), await confirmar(e, n1)];
    exigir(
      vistas.every((r) => r.status === 409 && r.cuerpo.details?.pedidos?.length === 3),
      `D y E no vieron el mismo grupo: ${vistas.map((r) => r.status).join(" y ")}`
    );
    const delGrupo = { where: { pedidoId: [a.id, b.id, c.id, d.id, e.id] } };
    const eventosAntes = await db.PedidoEvento.count(delGrupo);
    const dobles = await Promise.all([
      confirmar(d, n1, huellaDe(vistas[0])),
      confirmar(e, n1, huellaDe(vistas[1])),
    ]);
    exigir(
      JSON.stringify(dobles.map((r) => r.status).sort()) === "[200,409]",
      `Dos compartidas simultáneas respondieron ${dobles.map((r) => r.status).join(" y ")}`
    );
    await d.reload();
    await e.reload();
    const [ganadorDe, perdedorDe] = d.estadoPago === "aprobado" ? [d, e] : [e, d];
    const cambio = dobles.find((r) => r.status === 409);
    exigir(
      cambio.cuerpo.error === "GRUPO_CAMBIO" &&
        cambio.cuerpo.details?.pedidos?.length === 4 &&
        cambio.cuerpo.details.pedidos.some((p) => p.id === ganadorDe.id),
      `La segunda no recibió GRUPO_CAMBIO con el ganador: ${JSON.stringify(cambio.cuerpo)}`
    );
    exigir(
      perdedorDe.estadoPago === "pendiente" && perdedorDe.operacionBanco === null,
      "La pestaña que perdió quedó aprobada o con el número"
    );
    // El ganador deja uno en él y uno en cada pedido de {a, b, c}; el perdedor, ninguno.
    const nuevosEventos = (await db.PedidoEvento.count(delGrupo)) - eventosAntes;
    exigir(
      nuevosEventos === 4 && (await eventos(perdedorDe.id, "Transferencia")) === 0,
      `GRUPO_CAMBIO dejó eventos (${nuevosEventos} nuevos en el grupo, se esperaban 4)`
    );
    const reintento = await confirmar(perdedorDe, n1, huellaDe(cambio));
    exigir(
      reintento.status === 200 && reintento.cuerpo.compartidaCon?.length === 4,
      `Con la huella nueva respondió ${reintento.status} ${JSON.stringify(reintento.cuerpo)}`
    );
    console.log(
      "✓ 4. Dos pestañas con el mismo grupo: una confirma, la otra recibe GRUPO_CAMBIO sin escribir nada"
    );

    // 5. Orden de bloqueos: compartidas contra dobles clics sobre pedidos del grupo
    const antes = await deadlocks();
    const n2 = numero(2);
    const primero = await crearPendiente("f0");
    exigir((await confirmar(primero, n2)).status === 200, "No se confirmó el primero de la ronda");
    for (let ronda = 0; ronda < 8; ronda += 1) {
      const nuevo = await crearPendiente(`f${ronda + 1}`);
      const visto = await confirmar(nuevo, n2);
      exigir(visto.status === 409, `Ronda ${ronda}: el nuevo respondió ${visto.status}`);
      const huella = huellaDe(visto);
      const carrera = [confirmar(nuevo, n2, huella), confirmar(primero, n2, huella)];
      const r = await Promise.all(ronda % 2 ? carrera.reverse() : carrera);
      exigir(
        r.every((x) => x.status === 200),
        `Ronda ${ronda}: respondieron ${r.map((x) => `${x.status} ${x.cuerpo?.error ?? ""}`).join(" y ")}`
      );
    }
    const despues = await deadlocks();
    exigir(despues === antes, `InnoDB registró ${despues - antes} deadlock(s)`);
    console.log("✓ 5. Compartidas contra dobles clics en 8 rondas: sin deadlocks");

    // 6. Ningún rechazo con un número nuevo deja su operación
    const g = await crearPendiente("g");
    await db.Pedido.update(
      { estadoPedido: "cancelado", estadoPago: "cancelado" },
      { where: { id: g.id } }
    );
    const rechazos = [
      ["pedido no pagable", g, 409],
      ["pedido inexistente", { id: 2147483000 }, 404],
      ["doble clic", ganador, 200],
    ];
    for (const [caso, objetivo, esperado] of rechazos) {
      const nuevo = numero(3) + caso.length;
      const r = await confirmar(objetivo, nuevo);
      exigir(r.status === esperado, `${caso}: respondió ${r.status}, se esperaba ${esperado}`);
      if (caso === "doble clic") {
        exigir(r.cuerpo.motivo === "YA_CONFIRMADO", `doble clic: ${JSON.stringify(r.cuerpo)}`);
      }
      exigir((await filasOperacion(nuevo)) === 0, `${caso}: la operación nueva quedó en la base`);
    }
    console.log("✓ 6. Ningún rechazo con un número nuevo deja su operación (409, 404, doble clic)");

    // 7. La migración
    const columnas = () =>
      db.sequelize.query(
        `SELECT TABLE_NAME AS tabla, COLUMN_TYPE AS tipo, COLLATION_NAME AS intercalacion
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND ((TABLE_NAME = 'pedidos' AND COLUMN_NAME = 'operacion_banco')
              OR (TABLE_NAME = 'operaciones_banco' AND COLUMN_NAME = 'operacion'))
          ORDER BY TABLE_NAME`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const indice = () =>
      db.sequelize.query(
        `SELECT NON_UNIQUE AS noUnico FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
            AND INDEX_NAME = 'ix_pedidos_operacion_banco'`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const claveForanea = () =>
      db.sequelize.query(
        `SELECT REFERENCED_TABLE_NAME AS tabla FROM information_schema.KEY_COLUMN_USAGE
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
            AND CONSTRAINT_NAME = 'fk_pedidos_operacion_banco'`,
        { type: db.sequelize.QueryTypes.SELECT }
      );
    const esperadas = JSON.stringify([
      { tabla: "operaciones_banco", tipo: "varchar(40)", intercalacion: "ascii_bin" },
      { tabla: "pedidos", tipo: "varchar(40)", intercalacion: "ascii_bin" },
    ]);
    const verificar = async (cuando) => {
      exigir(
        JSON.stringify(await columnas()) === esperadas,
        `${cuando}: las columnas no son las esperadas`
      );
      const filas = await indice();
      exigir(
        filas.length === 1 && Number(filas[0].noUnico) === 1,
        `${cuando}: falta el índice no único`
      );
      const fk = await claveForanea();
      exigir(
        fk.length === 1 && fk[0].tabla === "operaciones_banco",
        `${cuando}: falta la clave foránea`
      );
    };
    await verificar("Antes");

    let fkFrena = false;
    try {
      await db.sequelize.query(
        "UPDATE pedidos SET operacion_banco = 'NO-REGISTRADO' WHERE id = ?",
        {
          replacements: [g.id],
        }
      );
    } catch (error) {
      fkFrena = error?.parent?.errno === 1452;
    }
    exigir(fkFrena, "La clave foránea dejó guardar un número sin registrar");

    const qi = db.sequelize.getQueryInterface();
    await migracion.up(qi);
    await verificar("up sobre lo existente");

    let negado = false;
    try {
      await migracion.down(qi);
    } catch (error) {
      negado = /No se deshace/.test(error.message);
    }
    exigir(negado, "down con números cargados no se negó");
    await verificar("Después del down negado");

    guardados = {
      pedidos: await db.sequelize.query(
        "SELECT id, operacion_banco AS valor FROM pedidos WHERE operacion_banco IS NOT NULL",
        { type: db.sequelize.QueryTypes.SELECT }
      ),
      operaciones: await db.sequelize.query("SELECT operacion, creado_en FROM operaciones_banco", {
        type: db.sequelize.QueryTypes.SELECT,
      }),
    };
    await db.sequelize.query("UPDATE pedidos SET operacion_banco = NULL");
    await migracion.down(qi);
    exigir((await columnas()).length === 0 && (await indice()).length === 0, "down no sacó todo");
    await migracion.up(qi);
    await verificar("up después de down");
    console.log(
      "✓ 7. Migración: tipos, clave foránea, índice no único, down negado y up → down → up"
    );

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Primero las operaciones (la clave foránea las exige), después los pedidos.
    for (const { operacion, creado_en: creadoEn } of guardados.operaciones) {
      await db.sequelize.query(
        "INSERT IGNORE INTO operaciones_banco (operacion, creado_en) VALUES (?, ?)",
        { replacements: [operacion, creadoEn] }
      );
    }
    for (const { id, valor } of guardados.pedidos) {
      await db.sequelize.query("UPDATE pedidos SET operacion_banco = ? WHERE id = ?", {
        replacements: [valor, id],
      });
    }
    if (guardados.pedidos.length > 0) {
      console.log(`Números restaurados: ${guardados.pedidos.length}`);
    }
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
