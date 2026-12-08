/**
 * Prueba con MySQL real del procedimiento ops/corregir-confirmacion-transferencia.md
 * (threat model de pagos, fila 6: condición para habilitar la transferencia).
 *
 * Los comandos C1, C2 y C3 se leen **del procedimiento**, no de una copia: si alguien
 * cambia el SQL del documento, esta prueba corre el nuevo.
 *
 * 1. Antes: A confirmado con un número; B con el mismo número da 409
 *    OPERACION_YA_USADA.
 * 2. C1 sobre A muestra lo que el procedimiento pide comprobar.
 * 3. C2 y C3 afectan 1 fila cada uno; pegados otra vez, 0 (no duplican). C4 frena el
 *    mail «Confirmamos tu pago» que seguía pendiente; pegado otra vez, 0.
 * 4. A queda pendiente, sin número, con plazo de 72 h, con la anotación de quien lo
 *    corrigió, sin mails nuevos y con el de pago confirmado descartado.
 * 5. B se confirma con el mismo número, sin pagoCompartido: 200.
 * 6. C2 no hace nada en los casos de «Cuándo NO usarlo»: pedido en preparación,
 *    número compartido por dos pedidos, revisión de pago pendiente, solicitud de
 *    arrepentimiento (escrito en minúsculas), pedido sin confirmar y
 *    pago devuelto (conserva el número, pero ya no está aprobado).
 *
 * Requiere el servidor corriendo, la base accesible con las variables del .env, un
 * usuario administrador y la transferencia habilitada. Crea pedidos y cambia stock;
 * al final los deja cancelados y devuelve el stock.
 *
 *   node scripts/probar-correccion-confirmacion.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  exigirEntornoDeDesarrollo,
  exigirApiLocal,
  exigirBaseLocal,
} = require("../src/config/soloDesarrollo");

const BASE = process.env.VELUA_API_URL || `http://localhost:${process.env.PORT || 3000}/api/v1`;
const NOMBRE = "Prueba de la corrección manual de una confirmación";
const PROCEDIMIENTO = path.join(__dirname, "..", "ops", "corregir-confirmacion-transferencia.md");

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea pedidos y los corrige a mano: nunca contra una base o una API reales. Va
// antes de cargar los modelos, que abren la conexión.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
  exigirApiLocal(NOMBRE, BASE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");

/**
 * @description Lee los comandos del procedimiento: cada bloque ```sql que empieza
 * con `-- C<n>`.
 * @returns {Record<string, string>} Comando por nombre (C1 a C4).
 */
const leerComandos = () => {
  const texto = fs.readFileSync(PROCEDIMIENTO, "utf8");
  const comandos = {};
  for (const [, nombre, sql] of texto.matchAll(/```sql\r?\n-- (C\d+)\r?\n([\s\S]*?)```/g)) {
    comandos[nombre] = sql.trim();
  }
  for (const nombre of ["C1", "C2", "C3", "C4"]) {
    if (!comandos[nombre]) fallar(`El procedimiento no tiene el comando ${nombre}`);
  }
  return comandos;
};

/** Formato de cada valor que se reemplaza, como lo escribiría una persona. */
const FORMATOS = Object.freeze({
  NUMERO: /^VEL-[A-Z0-9]{6}$/,
  OPERACION: /^[A-Z1-9][A-Z0-9]{3,39}$/,
  USUARIO_ID: /^\d+$/,
  MOTIVO: /^[A-Za-z0-9 ]{1,120}$/,
});

/**
 * @description Reemplaza los valores entre < > como lo haría una persona. Solo
 * acepta valores con el formato esperado (son de la prueba, no de afuera) y exige
 * que no quede ningún < > sin reemplazar.
 * @param {string} sql - Comando del procedimiento.
 * @param {Record<string, string|number>} valores - NUMERO, OPERACION, USUARIO_ID, MOTIVO.
 * @returns {string} El comando listo para correr.
 */
const completar = (sql, valores) => {
  let listo = sql;
  for (const [nombre, valor] of Object.entries(valores)) {
    if (!FORMATOS[nombre].test(String(valor))) {
      throw new Error(`Valor de prueba con formato inesperado: ${nombre}`);
    }
    listo = listo.replaceAll(`<${nombre}>`, String(valor));
  }
  if (/<[A-Z_]+>/.test(listo)) throw new Error("Quedó un valor sin reemplazar");
  return listo;
};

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
 * @description Afirma una condición de la prueba.
 * @param {boolean} condicion - Lo que tiene que cumplirse.
 * @param {string} mensaje - Qué falló, si no se cumple.
 * @returns {void}
 */
const exigir = (condicion, mensaje) => {
  if (!condicion) throw new Error(mensaje);
};

/**
 * @description Un número de operación nuevo para la prueba, sin ceros a la
 * izquierda (la API los sacaría).
 * @returns {string} Número de 10 dígitos.
 */
const operacionNueva = () => `7${crypto.randomInt(100000000, 999999999)}`;

(async () => {
  console.log(`Probando contra ${BASE}\n`);
  const comandos = leerComandos();

  const { cuerpo: listado } = await pedir("/productos?limite=50");
  const conStock = listado.datos.find((p) => p.hayStock);
  if (!conStock) fallar("No hay productos con stock en el catálogo");
  const { cuerpo: ficha } = await pedir(`/productos/${conStock.slug}`);
  const v = ficha.variantes.find((x) => x.hayStock);

  const cookie = await entrarAlPanel();
  const [{ id: usuarioId }] = await db.sequelize.query("SELECT id FROM usuarios WHERE email = ?", {
    replacements: [process.env.ADMIN_EMAIL],
    type: db.sequelize.QueryTypes.SELECT,
  });
  const { cuerpo: fichaPanel } = await pedir(`/admin/productos/${ficha.id}`, { cookie });
  const stockOriginal = fichaPanel.variantes.find((x) => x.id === v.id).stock;
  await fijarStock(cookie, ficha.id, v.id, 40);

  const creados = [];
  const codigosArrepentimiento = [];
  const MOTIVO = "la transferencia era de otro pedido";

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
          nombre: `Prueba Correccion ${sufijo}`,
          email: `correccion-${sufijo}@ejemplo.test`,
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
   * @description Confirma por HTTP el pago de un pedido, como el panel.
   * @param {Object} pedido - Pedido.
   * @param {string} numeroOperacion - Número de operación.
   * @param {{pedidosVistos: number[], sumaVista: string}|null} [huella] - Para un
   *   pago compartido, lo que vio la dueña en el 409.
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
   * @description Corre un comando del procedimiento.
   * @param {string} nombre - C1, C2, C3 o C4.
   * @param {Object} pedido - Pedido sobre el que se corre.
   * @param {string} operacion - Número de operación.
   * @returns {Promise<{filas: Array, afectadas: number}>} Filas (C1) o afectadas (C2 a C4).
   */
  const correr = async (nombre, pedido, operacion) => {
    const sql = completar(comandos[nombre], {
      NUMERO: pedido.numero,
      OPERACION: operacion,
      USUARIO_ID: usuarioId,
      MOTIVO,
    });
    // Con MySQL, Sequelize devuelve [filas, …] en un SELECT, [resultado, resultado]
    // en un UPDATE y [id insertado, filas afectadas] en un INSERT.
    const [resultado, extra] = await db.sequelize.query(sql);
    if (Array.isArray(resultado)) return { filas: resultado, afectadas: 0 };
    return { filas: [], afectadas: typeof extra === "number" ? extra : resultado.affectedRows };
  };

  /** Lee de nuevo un pedido. */
  const releer = (pedido) => db.Pedido.findByPk(pedido.id);

  try {
    // 1. Antes de corregir
    const a = await crearPendiente(`a-${crypto.randomInt(1e6)}`);
    const b = await crearPendiente(`b-${crypto.randomInt(1e6)}`);
    const op1 = operacionNueva();
    const confA = await confirmar(a, op1);
    exigir(
      confA.status === 200 && confA.cuerpo.confirmado === true,
      `A no se confirmó (${confA.status})`
    );
    const antesB = await confirmar(b, op1);
    exigir(
      antesB.status === 409 && antesB.cuerpo.error === "OPERACION_YA_USADA",
      `Antes de corregir, B con el mismo número tendría que dar 409 OPERACION_YA_USADA (dio ${antesB.status})`
    );
    console.log("✓ 1. A confirmado; B con el mismo número da 409 OPERACION_YA_USADA");

    // 2. C1
    const { filas } = await correr("C1", a, op1);
    exigir(filas.length === 1, `C1 tendría que devolver 1 fila (devolvió ${filas.length})`);
    const [c1] = filas;
    exigir(
      c1.medio_pago === "transferencia" &&
        c1.estado_pago === "aprobado" &&
        c1.estado_pedido === "nuevo" &&
        c1.operacion_banco === op1 &&
        c1.revision_pago_desde === null &&
        Number(c1.pedidos_con_la_operacion) === 1 &&
        Number(c1.arrepentimientos) === 0,
      `C1 no muestra lo esperado: ${JSON.stringify(c1)}`
    );
    console.log("✓ 2. C1 muestra lo que el procedimiento pide comprobar");

    // 3. C2 y C3, y otra vez
    const mailsAntes = await db.EmailPendiente.count({ where: { pedidoId: a.id } });
    const antesDeCorregir = Date.now();
    exigir((await correr("C2", a, op1)).afectadas === 1, "C2 tendría que afectar 1 fila");
    exigir((await correr("C3", a, op1)).afectadas === 1, "C3 tendría que afectar 1 fila");
    exigir(
      (await correr("C2", a, op1)).afectadas === 0,
      "C2 pegado otra vez tendría que afectar 0"
    );
    exigir(
      (await correr("C3", a, op1)).afectadas === 0,
      "C3 pegado otra vez tendría que afectar 0"
    );
    // El enviador está apagado en local y en el CI: el mail sigue pendiente.
    exigir((await correr("C4", a, op1)).afectadas === 1, "C4 tendría que frenar 1 mail");
    exigir(
      (await correr("C4", a, op1)).afectadas === 0,
      "C4 pegado otra vez tendría que afectar 0"
    );
    console.log("✓ 3. C2, C3 y C4 afectan 1 fila; pegados otra vez, 0");

    // 4. Cómo quedó A
    const aCorregido = await releer(a);
    exigir(aCorregido.estadoPago === "pendiente", `A quedó ${aCorregido.estadoPago}`);
    exigir(aCorregido.operacionBanco === null, "A conserva el número de operación");
    const horas = (aCorregido.expiraEn.getTime() - antesDeCorregir) / 36e5;
    exigir(horas > 71.9 && horas < 72.1, `El plazo de A no es de 72 h (${horas.toFixed(2)} h)`);
    const correcciones = await db.PedidoEvento.findAll({
      where: { pedidoId: a.id, detalle: { [db.Sequelize.Op.like]: "Corrección manual:%" } },
    });
    exigir(correcciones.length === 1, `A tiene ${correcciones.length} anotaciones de corrección`);
    const [evento] = correcciones;
    exigir(
      evento.estadoAnterior === "aprobado" &&
        evento.estadoNuevo === "pendiente" &&
        evento.campo === "pago" &&
        evento.origen === "panel" &&
        evento.usuarioId === usuarioId &&
        evento.detalle.includes(`(operación ${op1})`) &&
        evento.detalle.endsWith(`Motivo: ${MOTIVO}`),
      `La anotación no es la esperada: ${JSON.stringify(evento.toJSON())}`
    );
    exigir(
      (await db.EmailPendiente.count({ where: { pedidoId: a.id } })) === mailsAntes,
      "La corrección encoló mails"
    );
    const confirmados = await db.EmailPendiente.findAll({
      where: { pedidoId: a.id, tipo: "pago_confirmado" },
    });
    exigir(
      confirmados.length === 1 &&
        confirmados[0].estado === "descartado" &&
        confirmados[0].ultimoError === "CORRECCION_MANUAL",
      "El mail de pago confirmado de A no quedó descartado"
    );
    console.log(
      "✓ 4. A: pendiente, sin número, plazo de 72 h, anotado con el usuario, mail de pago frenado"
    );

    // 5. B con el mismo número
    const confB = await confirmar(b, op1);
    exigir(
      confB.status === 200 && confB.cuerpo.confirmado === true && !confB.cuerpo.compartidaCon,
      `B no se confirmó con el mismo número (${confB.status} ${JSON.stringify(confB.cuerpo)})`
    );
    const bConfirmado = await releer(b);
    exigir(
      bConfirmado.estadoPago === "aprobado" && bConfirmado.operacionBanco === op1,
      "B no quedó aprobado con el número"
    );
    // C4 no toca un mail que ya salió: B tiene el suyo; lo damos por enviado.
    await db.EmailPendiente.update(
      { estado: "enviado", enviadoEn: new Date() },
      { where: { pedidoId: b.id, tipo: "pago_confirmado" } }
    );
    exigir((await correr("C4", b, op1)).afectadas === 0, "C4 tocó un mail ya enviado");
    const enviadoB = await db.EmailPendiente.findOne({
      where: { pedidoId: b.id, tipo: "pago_confirmado" },
    });
    exigir(enviadoB.estado === "enviado", "C4 cambió el estado de un mail ya enviado");
    console.log(
      "✓ 5. B se confirma con el mismo número, sin pago compartido; C4 no toca un mail ya enviado"
    );

    // 6. C2 no hace nada donde no corresponde
    /**
     * @description Comprueba que C2 no toque un pedido.
     * @param {Object} pedido - Pedido.
     * @param {string} operacion - Número con el que se correría.
     * @param {string} caso - Para el mensaje.
     * @returns {Promise<void>}
     */
    const c2NoToca = async (pedido, operacion, caso) => {
      const antes = (await releer(pedido)).toJSON();
      exigir(
        (await correr("C2", pedido, operacion)).afectadas === 0,
        `C2 cambió un pedido ${caso}`
      );
      const despues = (await releer(pedido)).toJSON();
      exigir(
        JSON.stringify(antes) === JSON.stringify(despues),
        `C2 dejó distinto un pedido ${caso}`
      );
    };

    const enPreparacion = await crearPendiente(`c-${crypto.randomInt(1e6)}`);
    const op2 = operacionNueva();
    exigir((await confirmar(enPreparacion, op2)).status === 200, "No se confirmó el pedido C");
    await db.Pedido.update({ estadoPedido: "en_preparacion" }, { where: { id: enPreparacion.id } });
    await c2NoToca(enPreparacion, op2, "en preparación");

    const d = await crearPendiente(`d-${crypto.randomInt(1e6)}`);
    const e = await crearPendiente(`e-${crypto.randomInt(1e6)}`);
    const op3 = operacionNueva();
    exigir((await confirmar(d, op3)).status === 200, "No se confirmó el pedido D");
    const conflicto = await confirmar(e, op3);
    exigir(conflicto.status === 409, "E con el número de D tendría que dar 409");
    const compartido = await confirmar(e, op3, {
      pedidosVistos: conflicto.cuerpo.details.pedidos.map((p) => p.id),
      sumaVista: conflicto.cuerpo.details.sumaConEste,
    });
    exigir(compartido.status === 200, `E no se confirmó como compartido (${compartido.status})`);
    const { filas: grupo } = await correr("C1", d, op3);
    exigir(
      Number(grupo[0].pedidos_con_la_operacion) === 2,
      "C1 no muestra que el número lo usan 2 pedidos"
    );
    await c2NoToca(d, op3, "con el número compartido");

    const conRevision = await crearPendiente(`f-${crypto.randomInt(1e6)}`);
    const op4 = operacionNueva();
    exigir((await confirmar(conRevision, op4)).status === 200, "No se confirmó el pedido F");
    await db.Pedido.update(
      { revisionPagoDesde: new Date(), revisionPagoClave: "prueba-correccion" },
      { where: { id: conRevision.id } }
    );
    await c2NoToca(conRevision, op4, "con revisión de pago pendiente");

    const sinConfirmar = await crearPendiente(`g-${crypto.randomInt(1e6)}`);
    await c2NoToca(sinConfirmar, operacionNueva(), "sin confirmar");

    // Solicitud de arrepentimiento con el número en minúsculas: la API lo guarda en mayúsculas.
    const conArrepentimiento = await crearPendiente(`i-${crypto.randomInt(1e6)}`);
    const op6 = operacionNueva();
    exigir((await confirmar(conArrepentimiento, op6)).status === 200, "No se confirmó el pedido I");
    const solicitud = await pedir("/arrepentimientos", {
      method: "POST",
      body: {
        pedidoNumero: conArrepentimiento.numero.toLowerCase(),
        nombre: "Prueba Correccion",
        email: "correccion-arrepentimiento@ejemplo.test",
      },
    });
    exigir(solicitud.status === 201, `No se registró el arrepentimiento (${solicitud.status})`);
    codigosArrepentimiento.push(solicitud.cuerpo.codigo);
    const { filas: conSolicitud } = await correr("C1", conArrepentimiento, op6);
    exigir(
      Number(conSolicitud[0].arrepentimientos) === 1,
      "C1 no muestra la solicitud de arrepentimiento"
    );
    await c2NoToca(conArrepentimiento, op6, "con una solicitud de arrepentimiento");

    // Conserva el número pero ya no está aprobado: solo lo frena estado_pago.
    const devuelto = await crearPendiente(`h-${crypto.randomInt(1e6)}`);
    const op5 = operacionNueva();
    exigir((await confirmar(devuelto, op5)).status === 200, "No se confirmó el pedido H");
    await db.Pedido.update({ estadoPago: "devuelto" }, { where: { id: devuelto.id } });
    await c2NoToca(devuelto, op5, "con el pago devuelto");
    console.log(
      "✓ 6. C2 no toca un pedido en preparación, compartido, en revisión, con arrepentimiento, sin confirmar ni devuelto"
    );

    console.log("\n✓ Todo en orden");
  } catch (error) {
    process.exitCode = 1;
    console.error(`\n✗ ${error.message}`);
  } finally {
    // Los pedidos de prueba quedan cancelados y el stock vuelve a su valor.
    if (creados.length > 0) {
      await db.Pedido.update(
        {
          estadoPago: "cancelado",
          estadoPedido: "cancelado",
          expiraEn: null,
          revisionPagoDesde: null,
          revisionPagoClave: null,
        },
        { where: { id: creados } }
      );
    }
    // Las solicitudes de prueba y sus mails se borran: no son pedidos que se cancelan.
    for (const codigo of codigosArrepentimiento) {
      await db.sequelize.query(
        "DELETE FROM emails_pendientes WHERE pedido_id IS NULL AND JSON_UNQUOTE(JSON_EXTRACT(datos, '$.codigo')) = ?",
        { replacements: [codigo] }
      );
      await db.sequelize.query("DELETE FROM arrepentimientos WHERE codigo = ?", {
        replacements: [codigo],
      });
    }
    await fijarStock(cookie, ficha.id, v.id, stockOriginal);
    console.log(`Stock restaurado a ${stockOriginal}`);
    await db.sequelize.close();
  }
})().catch((error) => fallar(error.message));
