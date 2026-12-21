/**
 * Prueba con MySQL real de las compras para Meta (claude/diseno-capi-meta-etapa1.md).
 * No llama a Meta: levanta un servidor falso en 127.0.0.1 que anota lo que recibe
 * y responde lo que cada paso le pide. El token es inventado.
 *
 * 1. La migración: `pedidos.user_agent`, `eventos_meta` con `pedido_id` único y el
 *    consentimiento por pedido (`consentimiento_meta` NOT NULL DEFAULT false).
 * 2. Encolado (C1, C3, C5): aprobar un pago de la tienda deja una fila con la hora
 *    de la aprobación; aprobarlo de nuevo no deja otra; el índice único rechaza una
 *    segunda fila; una venta del panel, un pedido sin user agent y uno sin
 *    consentimiento no encolan; con la integración apagada, tampoco.
 * 3. Envío (C2): el cuerpo que recibe Meta tiene exactamente las claves del diseño,
 *    el mail con hash, el token en el cuerpo y no en la URL.
 * 4. Reintento (C9): un 500 deja la fila pendiente con espera, y el reintento manda
 *    el mismo event_time.
 * 5. Interruptor (C11): con el token rechazado, una sola llamada para dos compras, y
 *    las dos vuelven sin gastar intento.
 * 6. Vencido (C9): una compra aprobada hace 7 días pasa a vencido sin llamar.
 * 7. Limpieza (C13): el user agent se borra al terminar el evento; un pago rechazado
 *    lo conserva.
 * 8. Colgados y marcas tardías (C12), y SKIP LOCKED.
 *
 * Al terminar, bien o mal, borra sus pedidos (con sus eventos y mails, por las FK)
 * y los de corridas anteriores (marcados en el mail).
 *
 *   node scripts/probar-enviador-meta.js
 *
 * En el CI corre con TZ=America/Argentina/Buenos_Aires, como el enviador de mails.
 * Termina con código 1 si algo no se cumple.
 */
require("dotenv").config();

const http = require("node:http");
const crypto = require("node:crypto");
const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba de las compras para Meta";

/** Dominio de los mails de este script: marca sus pedidos para borrarlos. */
const DOMINIO = "prueba-meta.example.test";

/** Token inventado con la forma de uno real: no sirve fuera de este script. */
const TOKEN = "TOKENDEPRUEBA_inventado_0123456789";

const UA = "Mozilla/5.0 (prueba)";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const SequelizeEventoMetaRepository = require("../src/repositories/sequelize/SequelizeEventoMetaRepository");
const { PedidoEstadoService } = require("../src/services/PedidoEstadoService");
const { ClienteMeta } = require("../src/services/clienteMeta");
const { EnviadorMeta, ESPERA_INTERRUPTOR_MS } = require("../src/jobs/enviadorMeta");

let errores = 0;

/**
 * @description Anota el resultado de una verificación.
 * @param {string} descripcion - Qué se verifica.
 * @param {boolean} ok - Si se cumple.
 * @param {*} [detalle] - Qué se vio, si falla.
 * @returns {void}
 */
const verificar = (descripcion, ok, detalle) => {
  if (ok) {
    console.log(`  ✓ ${descripcion}`);
  } else {
    errores++;
    console.error(
      `  ✗ ${descripcion}${detalle === undefined ? "" : `: ${JSON.stringify(detalle)}`}`
    );
  }
};

/** Lo que recibe el Meta falso, y lo que responde. */
const recibido = [];
let responder = () => ({ status: 200, cuerpo: { events_received: 1 } });

const servidor = http.createServer((req, res) => {
  let cuerpo = "";
  req.on("data", (c) => (cuerpo += c));
  req.on("end", () => {
    recibido.push({ url: req.url, cuerpo: JSON.parse(cuerpo) });
    const r = responder();
    res.writeHead(r.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r.cuerpo));
  });
});

/**
 * @description Crea un pedido de prueba, pendiente.
 * @param {Object} [cambios] - Campos a cambiar.
 * @returns {Promise<Object>} El pedido.
 */
const crearPedido = async (cambios = {}) => {
  const sufijo = crypto.randomBytes(3).toString("hex").toUpperCase();
  const p = await db.Pedido.create({
    numero: `VEL-M${sufijo}`.slice(0, 20),
    canal: "tienda",
    clienteNombre: "Prueba Meta",
    clienteEmail: `compra-${sufijo.toLowerCase()}@${DOMINIO}`,
    clienteTelefono: "0000000000",
    metodoEntrega: "retiro",
    subtotal: "1000.00",
    total: "1000.00",
    medioPago: "mercadopago",
    estadoPago: "pendiente",
    expiraEn: new Date(Date.now() + 60 * 60 * 1000),
    userAgent: UA,
    consentimientoMeta: true,
    consentimientoMetaVersion: "1",
    ...cambios,
  });
  return p.get({ plain: true });
};

/**
 * @description Aprueba el pago de un pedido como lo haría el webhook.
 * @param {number} id - Pedido.
 * @param {Object} [opciones] - Reloj y configuración.
 * @returns {Promise<Object>} El resultado del servicio.
 */
const aprobar = (id, { ahora = new Date(), habilitado = true } = {}) =>
  new PedidoEstadoService(new SequelizePedidoRepository(db), () => ahora, undefined, {
    habilitado,
  }).registrarResultadoPago(id, {
    estado: "aprobado",
    pagoId: `prueba-${crypto.randomBytes(4).toString("hex")}`,
    metodo: "visa",
  });

const filasDe = (pedidoId) => db.EventoMeta.findAll({ where: { pedidoId }, raw: true });

const uaDe = async (id) => (await db.Pedido.findByPk(id, { attributes: ["userAgent"] })).userAgent;

const limpiar = async () => {
  const { Op } = require("sequelize");
  const pedidos = await db.Pedido.findAll({
    where: { clienteEmail: { [Op.like]: `%@${DOMINIO}` } },
    attributes: ["id"],
    raw: true,
  });
  const ids = pedidos.map((p) => p.id);
  if (ids.length === 0) return;
  await db.EventoMeta.destroy({ where: { pedidoId: ids } });
  await db.EmailPendiente.destroy({ where: { pedidoId: ids } });
  await db.PedidoEvento.destroy({ where: { pedidoId: ids } });
  await db.Pedido.destroy({ where: { id: ids } });
};

const probar = async () => {
  await new Promise((ok) => servidor.listen(0, "127.0.0.1", ok));
  const { port } = servidor.address();
  const config = {
    urlEventos: `http://127.0.0.1:${port}/v25.0/1000000000000001/events`,
    token: TOKEN,
    codigoPrueba: null,
  };
  const repositorio = new SequelizeEventoMetaRepository(db);
  const logs = [];
  const logger = {
    info: (m) => logs.push(m),
    warn: (m) => logs.push(m),
    error: (m) => logs.push(m),
  };
  let reloj = new Date();
  const enviador = new EnviadorMeta({
    repositorio,
    cliente: new ClienteMeta({ config }),
    logger,
    ahora: () => reloj,
  });

  await limpiar();

  console.log("\n1. Migración");
  const columnas = await db.sequelize.getQueryInterface().describeTable("pedidos");
  verificar("pedidos.user_agent existe", Boolean(columnas.user_agent));
  const [indices] = await db.sequelize.query(
    "SHOW INDEX FROM eventos_meta WHERE Column_name = 'pedido_id'"
  );
  verificar(
    "eventos_meta.pedido_id tiene índice único",
    indices.some((i) => Number(i.Non_unique) === 0)
  );
  const [[cons]] = await db.sequelize.query(
    "SELECT COLUMN_DEFAULT AS d, IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos' AND COLUMN_NAME = 'consentimiento_meta'"
  );
  verificar(
    "consentimiento_meta es NOT NULL con default false (C16)",
    cons && cons.n === "NO" && String(cons.d) === "0",
    cons
  );
  const sinDecir = await db.Pedido.create({
    numero: `VEL-D${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
    clienteNombre: "Prueba Meta",
    clienteEmail: `sin-decir@${DOMINIO}`,
    clienteTelefono: "0000000000",
    metodoEntrega: "retiro",
    subtotal: "1000.00",
    total: "1000.00",
    medioPago: "mercadopago",
  });
  const [[crudo]] = await db.sequelize.query(
    "SELECT consentimiento_meta AS c FROM pedidos WHERE id = :id",
    { replacements: { id: sinDecir.id } }
  );
  verificar("un pedido que no lo dice queda en false en la base", Number(crudo?.c) === 0, crudo);

  console.log("\n2. Encolado");
  const aprobadaEn = new Date(Math.floor(Date.now() / 1000) * 1000);
  const a = await crearPedido();
  await aprobar(a.id, { ahora: aprobadaEn });
  let filas = await filasDe(a.id);
  verificar(
    "aprobar deja una fila pendiente",
    filas.length === 1 && filas[0].estado === "pendiente",
    filas
  );
  verificar(
    "con la hora de la aprobación",
    filas[0] && new Date(filas[0].eventTime).getTime() === aprobadaEn.getTime(),
    filas[0]?.eventTime
  );
  await aprobar(a.id);
  verificar("aprobar de nuevo no deja otra", (await filasDe(a.id)).length === 1);
  let rechazoIndice = false;
  try {
    await new SequelizePedidoRepository(db).transaccion((tx) =>
      tx.encolarEventoMeta({ pedidoId: a.id, eventTime: new Date(), proximoIntento: new Date() })
    );
  } catch (error) {
    rechazoIndice = error.name === "SequelizeUniqueConstraintError";
  }
  verificar("el índice único rechaza una segunda fila", rechazoIndice);

  const panel = await crearPedido({ canal: "panel", expiraEn: null });
  await aprobar(panel.id);
  verificar("una venta del panel no encola", (await filasDe(panel.id)).length === 0);
  const sinUa = await crearPedido({ userAgent: null });
  await aprobar(sinUa.id);
  verificar("un pedido sin user agent no encola", (await filasDe(sinUa.id)).length === 0);
  const sinConsentimiento = await crearPedido({
    consentimientoMeta: false,
    consentimientoMetaVersion: null,
  });
  await aprobar(sinConsentimiento.id);
  verificar(
    "un pedido sin consentimiento no encola (C16)",
    (await filasDe(sinConsentimiento.id)).length === 0
  );
  const apagada = await crearPedido();
  await aprobar(apagada.id, { habilitado: false });
  verificar("con la integración apagada no encola", (await filasDe(apagada.id)).length === 0);

  console.log("\n3. Envío");
  reloj = new Date();
  await enviador.ejecutarVuelta();
  const deA = recibido.filter((r) => r.cuerpo.data?.[0]?.event_id === a.numero);
  verificar("Meta recibe una llamada para la compra", deA.length === 1, recibido.length);
  const cuerpo = deA[0]?.cuerpo;
  verificar(
    "el token va en el cuerpo y no en la URL",
    cuerpo?.access_token === TOKEN && !deA[0].url.includes(TOKEN)
  );
  verificar("un solo evento por llamada", cuerpo?.data?.length === 1);
  const ev = cuerpo?.data?.[0] ?? {};
  verificar(
    "el evento tiene exactamente las claves del diseño",
    JSON.stringify(Object.keys(ev).sort()) ===
      JSON.stringify(
        [
          "action_source",
          "custom_data",
          "event_id",
          "event_name",
          "event_source_url",
          "event_time",
          "user_data",
        ].sort()
      ) &&
      JSON.stringify(Object.keys(ev.user_data ?? {}).sort()) ===
        JSON.stringify(["client_user_agent", "em"]) &&
      JSON.stringify(Object.keys(ev.custom_data ?? {}).sort()) ===
        JSON.stringify(["currency", "order_id", "value"]),
    ev
  );
  verificar(
    "mail con hash, nunca en claro",
    ev.user_data?.em?.[0] === crypto.createHash("sha256").update(a.clienteEmail).digest("hex") &&
      !JSON.stringify(cuerpo).includes(a.clienteEmail)
  );
  verificar(
    "event_time es la hora de la aprobación",
    ev.event_time === aprobadaEn.getTime() / 1000,
    ev.event_time
  );
  filas = await filasDe(a.id);
  verificar("la fila queda enviada", filas[0]?.estado === "enviado", filas[0]?.estado);
  verificar("los paneles y apagados no llegaron a Meta", recibido.length === 1, recibido.length);
  await enviador.ejecutarVuelta();
  verificar("la vuelta siguiente borra el user agent (C13)", (await uaDe(a.id)) === null);

  console.log("\n4. Reintento");
  const d = await crearPedido();
  const dEn = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  await aprobar(d.id, { ahora: dEn });
  responder = () => ({ status: 500, cuerpo: {} });
  recibido.length = 0;
  reloj = new Date();
  await enviador.ejecutarVuelta();
  filas = await filasDe(d.id);
  verificar(
    "un 500 la deja pendiente con un minuto de espera",
    filas[0]?.estado === "pendiente" &&
      filas[0]?.intentos === 1 &&
      new Date(filas[0].proximoIntento).getTime() >= reloj.getTime() + 59_000,
    filas[0]
  );
  responder = () => ({ status: 200, cuerpo: { events_received: 1 } });
  reloj = new Date(reloj.getTime() + 2 * 60_000);
  await enviador.ejecutarVuelta();
  const llamadasD = recibido.filter((r) => r.cuerpo.data[0].event_id === d.numero);
  verificar(
    "el reintento manda el mismo event_time",
    llamadasD.length === 2 &&
      llamadasD.every((r) => r.cuerpo.data[0].event_time === dEn.getTime() / 1000),
    llamadasD.map((r) => r.cuerpo.data[0].event_time)
  );
  verificar("y queda enviada", (await filasDe(d.id))[0]?.estado === "enviado");

  console.log("\n5. Interruptor");
  const e = await crearPedido();
  const f = await crearPedido();
  await aprobar(e.id);
  await aprobar(f.id);
  responder = () => ({ status: 400, cuerpo: { error: { code: 190, message: "token" } } });
  recibido.length = 0;
  logs.length = 0;
  reloj = new Date(reloj.getTime() + 60_000);
  await enviador.ejecutarVuelta();
  verificar("una sola llamada con el token rechazado", recibido.length === 1, recibido.length);
  const ef = [...(await filasDe(e.id)), ...(await filasDe(f.id))];
  verificar(
    "las dos vuelven a pendiente sin gastar intento",
    ef.length === 2 && ef.every((x) => x.estado === "pendiente" && x.intentos === 0),
    ef.map((x) => [x.estado, x.intentos])
  );
  verificar(
    "un solo registro, sin el token",
    logs.filter((l) => /token rechazado/.test(l)).length === 1 && !logs.join().includes(TOKEN)
  );
  responder = () => ({ status: 200, cuerpo: { events_received: 1 } });
  reloj = new Date(reloj.getTime() + ESPERA_INTERRUPTOR_MS + 60_000);
  await enviador.ejecutarVuelta();
  const ef2 = [...(await filasDe(e.id)), ...(await filasDe(f.id))];
  verificar(
    "al vencer el corte, salen las dos",
    ef2.every((x) => x.estado === "enviado"),
    ef2.map((x) => x.estado)
  );

  console.log("\n6. Vencido");
  const g = await crearPedido();
  await aprobar(g.id, { ahora: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) });
  recibido.length = 0;
  reloj = new Date();
  await enviador.ejecutarVuelta();
  verificar(
    "aprobada hace 7 días: vencida, sin llamar",
    (await filasDe(g.id))[0]?.estado === "vencido" && recibido.length === 0
  );
  await enviador.ejecutarVuelta();
  verificar("y su user agent se borra", (await uaDe(g.id)) === null);

  console.log("\n7. Limpieza");
  const r = await crearPedido({ estadoPago: "rechazado" });
  await enviador.ejecutarVuelta();
  verificar("un pago rechazado conserva el user agent", (await uaDe(r.id)) === UA);
  verificar("una venta del panel aprobada pierde el user agent", (await uaDe(panel.id)) === null);

  console.log("\n8. Colgados, marcas tardías y SKIP LOCKED");
  const h = await crearPedido();
  await aprobar(h.id);
  const [filaH] = await filasDe(h.id);
  const viejo = new Date(Date.now() - 60 * 60 * 1000);
  await db.EventoMeta.update(
    { estado: "enviando", tomadoEn: viejo, intentos: 1 },
    { where: { id: filaH.id } }
  );
  await repositorio.liberarColgados(new Date(Date.now() - 10 * 60 * 1000), 7);
  verificar(
    "un enviando colgado vuelve a pendiente",
    (await filasDe(h.id))[0]?.estado === "pendiente"
  );
  await repositorio.marcarEnviado({ id: filaH.id, tomadoEn: viejo }, new Date());
  verificar(
    "una marca de la toma vieja no la pisa",
    (await filasDe(h.id))[0]?.estado === "pendiente"
  );

  const t = await db.sequelize.transaction();
  try {
    await db.sequelize.query("SELECT id FROM eventos_meta WHERE id = :id FOR UPDATE", {
      replacements: { id: filaH.id },
      transaction: t,
    });
    const lote = await repositorio.tomarLote(new Date(Date.now() + 60_000), 50);
    verificar(
      "SKIP LOCKED: la fila bloqueada no sale en el lote",
      !lote.some((x) => x.id === filaH.id)
    );
    for (const x of lote) await repositorio.devolverSinIntento(x, "PRUEBA", new Date());
  } finally {
    await t.rollback();
  }
};

const main = async () => {
  try {
    await probar();
  } catch (error) {
    errores++;
    console.error(`\n✗ error inesperado: ${error.stack}`);
  } finally {
    await limpiar().catch((e) => console.error(`no se pudo limpiar: ${e.message}`));
    servidor.close();
    await db.sequelize.close();
  }
  if (errores > 0) fallar(`${errores} verificación(es) no se cumplieron`);
  console.log("\n✓ Compras para Meta: todo en orden");
};

main();
