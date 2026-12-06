/**
 * Prueba con MySQL real del enviador de mails (t11). No llama a Resend: el
 * transporte es falso y anota lo que le pidieron mandar.
 *
 * 1. La migración: estados nuevos (enviando, descartado), columna tomado_en, y
 *    `up` repetible.
 * 2. El descarte de la cola vieja: lo pendiente pasa a descartado, menos el código
 *    de arrepentimiento; lo enviado no se toca. El `down` se niega con filas
 *    descartadas.
 * 3. SKIP LOCKED: con otra transacción que tiene filas bloqueadas, tomarLote las
 *    saltea en vez de esperarlas, y ninguna fila sale en dos lotes.
 * 4. Prioridad: el código de arrepentimiento sale primero aunque haya entrado último.
 * 5. Una vuelta de punta a punta con el transporte falso: enviado, reintento con
 *    espera, fallido, y todo a EMAIL_DESTINO_PRUEBA.
 * 6. Colgados: un `enviando` viejo vuelve a pendiente; si agotó los intentos, fallido.
 * 7. Una marca tardía no pisa un mail liberado ni una toma posterior.
 *
 * La API puede estar corriendo (en el CI lo está) y encolar mails mientras tanto:
 * cada paso cuenta solo sus propias filas (marcadas en `datos.marca`), y las ajenas
 * que llegue a tomar vuelven a la cola como estaban. Al terminar, bien o mal, borra
 * las filas de esta y de cualquier corrida anterior del script.
 *
 * Ojo: el paso 2 corre el `up` de la migración, que descarta lo pendiente de antes
 * en la base local (menos los códigos de arrepentimiento).
 *
 *   node scripts/probar-enviador.js
 *
 * En el CI corre con TZ=America/Argentina/Buenos_Aires: así se ve si una fecha se
 * corre por la zona horaria del proceso. Termina con código 1 si algo no se cumple.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del enviador de mails";

/** Prefijo de `datos.marca` en las filas de este script. */
const PREFIJO_MARCA = "prueba-enviador-";

/**
 * @description Error de una condición de la prueba que no se cumplió.
 */
class FallaDePrueba extends Error {}

/**
 * @description Corta la prueba si una condición no se cumple. Lanza en vez de
 * cortar el proceso, para que la limpieza del final corra igual.
 * @param {boolean} condicion - Lo que tiene que ser cierto.
 * @param {string} mensaje - Qué falló.
 * @returns {void}
 * @throws {FallaDePrueba} Si la condición no se cumple.
 */
const exigir = (condicion, mensaje) => {
  if (!condicion) throw new FallaDePrueba(mensaje);
};

// Corre una migración e inserta y borra filas: nunca contra una base real.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  console.error(`\n✗ ${error.message}`);
  process.exit(1);
}

const db = require("../src/models");
const migracion = require("../src/migrations/20261205000001-emails-enviador");
const SequelizeEmailRepository = require("../src/repositories/sequelize/SequelizeEmailRepository");
const { EnviadorEmails, INTENTOS_MAX, PRIORIDAD } = require("../src/jobs/enviadorEmails");
const { leerConfigMail } = require("../src/config/mail");

// Sin el SQL de cada consulta en la salida: se lee mejor qué paso pasó.
db.sequelize.options.logging = false;

const MARCA = `${PREFIJO_MARCA}${Date.now()}`;
const creados = [];
const mios = () => new Set(creados.map(String));

/** Filas ajenas que tomó algún paso, con su estado previo, para devolverlas a la cola. */
const ajenasTomadas = new Map();

/**
 * @description Inserta un mail de prueba en la bandeja.
 * @param {Object} [cambios] - Campos a cambiar.
 * @returns {Promise<Object>} La fila creada.
 */
const encolar = async (cambios = {}) => {
  const { datos, ...resto } = cambios;
  const fila = await db.EmailPendiente.create({
    tipo: "pago_confirmado",
    destinatario: "clienta@ejemplo.test",
    datos: { numero: "VEL-TV89DE", nombre: "Ana", total: "8075.00", ...datos, marca: MARCA },
    enviarDesde: new Date(Date.now() - 60 * 1000),
    ...resto,
  });
  creados.push(fila.id);
  return fila;
};

/**
 * @description Lee el estado actual de unas filas.
 * @param {Array<number|string>} ids - Ids.
 * @returns {Promise<Map<string, Object>>} Filas por id.
 */
const leer = async (ids) => {
  const filas = await db.EmailPendiente.findAll({ where: { id: ids }, raw: true });
  return new Map(filas.map((f) => [String(f.id), f]));
};

/**
 * @description Separa un lote en filas propias y ajenas, y anota las ajenas para
 * devolverlas a la cola al final.
 * @param {Object[]} lote - Mails tomados.
 * @returns {Object[]} Solo los propios.
 */
const soloMios = (lote) => {
  const propios = mios();
  for (const m of lote) {
    if (!propios.has(String(m.id))) ajenasTomadas.set(String(m.id), m.intentos - 1);
  }
  return lote.filter((m) => propios.has(String(m.id)));
};

/**
 * @description Deja fuera de juego las filas pendientes que no son de esta prueba,
 * para que no se mezclen en los lotes. Se marcan descartadas con un código propio
 * y vuelven a pendiente al final.
 * @returns {Promise<void>}
 */
const apartarAjenas = async () => {
  await db.sequelize.query(
    `UPDATE emails_pendientes SET estado = 'descartado', ultimo_error = 'APARTADO_POR_PRUEBA'
      WHERE estado = 'pendiente' AND (JSON_EXTRACT(datos, '$.marca') IS NULL
        OR JSON_UNQUOTE(JSON_EXTRACT(datos, '$.marca')) <> :marca)`,
    { replacements: { marca: MARCA } }
  );
};

/**
 * @description Deja todo como estaba: borra las filas de esta y de corridas
 * anteriores del script, devuelve a pendiente las apartadas y las ajenas tomadas.
 * @returns {Promise<void>}
 */
const limpiar = async () => {
  await db.sequelize.query(
    `DELETE FROM emails_pendientes
      WHERE JSON_UNQUOTE(JSON_EXTRACT(datos, '$.marca')) LIKE :prefijo`,
    { replacements: { prefijo: `${PREFIJO_MARCA}%` } }
  );
  await db.sequelize.query(
    `UPDATE emails_pendientes SET estado = 'pendiente', ultimo_error = NULL
      WHERE ultimo_error = 'APARTADO_POR_PRUEBA'`
  );
  for (const [id, intentos] of ajenasTomadas) {
    await db.EmailPendiente.update(
      { estado: "pendiente", tomadoEn: null, intentos },
      { where: { id, estado: ["enviando", "enviado", "fallido"] } }
    );
  }
};

/**
 * @description Corre los siete pasos.
 * @returns {Promise<void>}
 */
const probar = async () => {
  const qi = db.sequelize.getQueryInterface();
  const repo = new SequelizeEmailRepository(db);

  // 1. Migración
  await migracion.up(qi, db.Sequelize);
  await migracion.up(qi, db.Sequelize);
  const columnas = await qi.describeTable("emails_pendientes");
  exigir(Boolean(columnas.tomado_en), "Falta la columna tomado_en");
  for (const estado of ["enviando", "descartado"]) {
    exigir(columnas.estado.type.includes(`'${estado}'`), `El ENUM no tiene ${estado}`);
  }
  console.log("✓ 1. Migración: estados enviando y descartado, tomado_en, up repetible");

  // 2. Descarte de la cola vieja
  const viejoPedido = await encolar();
  const viejoCodigo = await encolar({
    tipo: "arrepentimiento_recibido",
    datos: { codigo: "ARR-K7Q2XM" },
  });
  const viejoAviso = await encolar({
    tipo: "arrepentimiento_aviso",
    destinatario: "duena@ejemplo.test",
    datos: { codigo: "ARR-K7Q2XM", email: "clienta@ejemplo.test" },
  });
  const yaEnviado = await encolar({ estado: "enviado", enviadoEn: new Date() });
  await migracion.up(qi, db.Sequelize);
  let e = await leer([viejoPedido.id, viejoCodigo.id, viejoAviso.id, yaEnviado.id]);
  exigir(e.get(String(viejoPedido.id)).estado === "descartado", "El pedido viejo no se descartó");
  exigir(
    e.get(String(viejoAviso.id)).estado === "descartado",
    "El aviso viejo a la dueña no se descartó"
  );
  exigir(
    e.get(String(viejoCodigo.id)).estado === "pendiente",
    "El código de arrepentimiento se descartó"
  );
  exigir(e.get(String(yaEnviado.id)).estado === "enviado", "El descarte tocó un mail enviado");
  exigir(
    e.get(String(viejoPedido.id)).ultimoError === "COLA_ANTERIOR",
    "El descartado no dice por qué"
  );
  let negado = false;
  try {
    await migracion.down(qi);
  } catch {
    negado = true;
  }
  exigir(negado, "El down no se negó con filas descartadas");
  await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: viejoCodigo.id } });
  console.log("✓ 2. Descarte: la cola vieja sí, el código de arrepentimiento no; down negado");

  // 3. SKIP LOCKED
  await apartarAjenas();
  const tanda = [];
  for (let i = 0; i < 10; i++) tanda.push((await encolar()).id);
  const t1 = await db.sequelize.transaction();
  let bloqueadas;
  try {
    bloqueadas = (
      await db.sequelize.query(
        "SELECT id FROM emails_pendientes WHERE id IN (:ids) ORDER BY id LIMIT 4 FOR UPDATE",
        { replacements: { ids: tanda }, transaction: t1, type: db.sequelize.QueryTypes.SELECT }
      )
    ).map((f) => String(f.id));

    const inicio = Date.now();
    const lote = soloMios(await repo.tomarLote(new Date(), 50, PRIORIDAD));
    const tardo = Date.now() - inicio;
    const tomados = lote.map((m) => String(m.id));

    exigir(tardo < 3000, `tomarLote esperó ${tardo} ms al bloqueo en vez de saltearlo`);
    exigir(
      tomados.every((id) => !bloqueadas.includes(id)),
      "tomarLote devolvió filas bloqueadas por otra transacción"
    );
    exigir(tomados.length === 6, `Se esperaban las 6 libres, tomó ${tomados.length}`);
    e = await leer(tomados);
    exigir(
      [...e.values()].every((f) => f.estado === "enviando" && f.intentos === 1 && f.tomadoEn),
      "Lo tomado no quedó en enviando con un intento y tomado_en"
    );
  } finally {
    await t1.rollback();
  }
  const segundo = soloMios(await repo.tomarLote(new Date(), 50, PRIORIDAD)).map((m) =>
    String(m.id)
  );
  exigir(
    segundo.length === 4 && segundo.every((id) => bloqueadas.includes(id)),
    "Al soltar el bloqueo, el segundo lote no trajo exactamente las 4 que faltaban"
  );
  console.log("✓ 3. SKIP LOCKED: saltea lo bloqueado sin esperar y nada sale dos veces");

  // 4. Prioridad
  await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
  await apartarAjenas();
  await encolar();
  const codigo = await encolar({
    tipo: "arrepentimiento_recibido",
    datos: { codigo: "ARR-K7Q2XM" },
  });
  const primero = soloMios(await repo.tomarLote(new Date(), 1, PRIORIDAD));
  exigir(
    primero.length === 1 && String(primero[0].id) === String(codigo.id),
    "El código de arrepentimiento no salió primero"
  );
  await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
  console.log("✓ 4. Prioridad: el código de arrepentimiento sale primero");

  // 5. Vuelta de punta a punta
  await apartarAjenas();
  const ok = await encolar();
  const pasajero = await encolar({ datos: { nombre: "Bea", total: "1.00" } });
  const roto = await encolar({ datos: { numero: "no-es-un-numero" } });
  const enviados = [];
  const transporte = {
    enviar: (m) => {
      enviados.push(m);
      return Promise.resolve(
        m.texto.includes("Bea")
          ? { ok: false, reintentar: true, codigo: "HTTP_503", cuotaDiaria: null }
          : { ok: true, reintentar: false, codigo: null, cuotaDiaria: null }
      );
    },
  };
  const config = leerConfigMail({
    NODE_ENV: "development",
    RESEND_API_KEY: "re_falsa",
    EMAIL_REMITENTE: "avisos@velua.test",
    EMAIL_DESTINO_PRUEBA: "prueba@velua.test",
    URL_WEB: "http://localhost:5173",
  });
  const silencio = { info: () => {}, warn: () => {}, error: () => {} };
  const enviador = new EnviadorEmails({
    emailRepository: repo,
    transporte,
    config,
    logger: silencio,
    // Un lote grande: si la API encoló mails ajenos, no le quitan el lugar a los de la prueba.
    limite: 1000,
  });
  await enviador.ejecutarVuelta();
  // Si la vuelta tomó alguna fila ajena (la API encoló algo), vuelve a la cola al final.
  for (const m of enviados) {
    const id = m.idempotencia.split("/")[1];
    if (!mios().has(id)) ajenasTomadas.set(id, 0);
  }
  e = await leer([ok.id, pasajero.id, roto.id]);
  exigir(
    e.get(String(ok.id)).estado === "enviado" && e.get(String(ok.id)).enviadoEn,
    "El ok no quedó enviado"
  );
  const p = e.get(String(pasajero.id));
  exigir(
    p.estado === "pendiente" &&
      p.ultimoError === "HTTP_503" &&
      new Date(p.enviarDesde) > new Date(),
    "El 503 no quedó pendiente con espera"
  );
  exigir(
    e.get(String(roto.id)).estado === "fallido" &&
      e.get(String(roto.id)).ultimoError === "NUMERO_INVALIDO",
    "El mail con datos rotos no quedó fallido con su código"
  );
  exigir(
    enviados.length >= 2 && enviados.every((m) => m.para === "prueba@velua.test"),
    "Algún mail no fue a EMAIL_DESTINO_PRUEBA"
  );
  exigir(
    enviados.every((m) => /^email\/\d+$/.test(m.idempotencia)),
    "Falta la clave de idempotencia"
  );
  await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
  console.log(
    "✓ 5. Vuelta completa: enviado, reintento con espera, fallido, todo al destino de prueba"
  );

  // 6. Colgados
  const hace20 = new Date(Date.now() - 20 * 60 * 1000);
  const colgado = await encolar({ estado: "enviando", tomadoEn: hace20, intentos: 1 });
  const agotado = await encolar({ estado: "enviando", tomadoEn: hace20, intentos: INTENTOS_MAX });
  const reciente = await encolar({ estado: "enviando", tomadoEn: new Date(), intentos: 1 });
  const lib = await repo.liberarColgados(new Date(Date.now() - 10 * 60 * 1000), INTENTOS_MAX);
  e = await leer([colgado.id, agotado.id, reciente.id]);
  exigir(
    lib.liberados >= 1 && lib.fallidos >= 1,
    `liberarColgados devolvió ${JSON.stringify(lib)}`
  );
  exigir(e.get(String(colgado.id)).estado === "pendiente", "El colgado no volvió a pendiente");
  exigir(
    e.get(String(agotado.id)).estado === "fallido",
    "El colgado sin intentos no quedó fallido"
  );
  exigir(e.get(String(reciente.id)).estado === "enviando", "Se liberó uno que no estaba colgado");
  console.log("✓ 6. Colgados: vuelven a la cola, o fallidos si agotaron los intentos");

  // 7. Marca tardía
  const primeraToma = { id: colgado.id, tomadoEn: hace20 };
  await repo.marcarEnviado(primeraToma, new Date());
  await repo.marcarFallido(primeraToma, "TARDE");
  e = await leer([colgado.id]);
  exigir(
    e.get(String(colgado.id)).estado === "pendiente",
    "Una marca tardía pisó un mail que ya no estaba en enviando"
  );
  // Otra vuelta lo toma de nuevo: una marca de la primera toma tampoco la pisa.
  await db.EmailPendiente.update(
    { estado: "enviado" },
    { where: { id: creados.filter((id) => String(id) !== String(colgado.id)) } }
  );
  await apartarAjenas();
  const segundaToma = soloMios(await repo.tomarLote(new Date(), 50, PRIORIDAD));
  exigir(
    segundaToma.length === 1 && String(segundaToma[0].id) === String(colgado.id),
    "La segunda toma no trajo el mail liberado"
  );
  await repo.marcarFallido(primeraToma, "TARDE");
  e = await leer([colgado.id]);
  exigir(
    e.get(String(colgado.id)).estado === "enviando",
    "Una marca de la primera toma pisó la segunda"
  );
  await repo.marcarEnviado(segundaToma[0], new Date());
  e = await leer([colgado.id]);
  exigir(e.get(String(colgado.id)).estado === "enviado", "La marca de la segunda toma no anduvo");
  console.log("✓ 7. Marca tardía: no pisa un mail liberado ni una toma posterior");
};

/**
 * @description Corre la prueba y limpia siempre, falle o no.
 * @returns {Promise<void>}
 */
const main = async () => {
  let fallo = null;
  try {
    await probar();
  } catch (error) {
    fallo = error;
  }
  try {
    await limpiar();
  } catch (error) {
    console.error(`\n✗ No se pudo limpiar: ${error.message}`);
    fallo ??= error;
  }
  await db.sequelize.close();

  if (fallo) {
    console.error(`\n✗ ${fallo instanceof FallaDePrueba ? fallo.message : fallo.stack}`);
    process.exitCode = 1;
    return;
  }
  console.log("\n✓ Todo en orden");
};

main();
