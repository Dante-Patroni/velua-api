/**
 * Prueba con MySQL real del enviador de mails (t11). No llama a Resend: el
 * transporte es falso y anota lo que le pidieron mandar.
 *
 * 1. La migración: estados nuevos (enviando, descartado), columna tomado_en, y
 *    `up` repetible.
 * 2. El descarte de la cola vieja: lo pendiente pasa a descartado, menos el código
 *    de arrepentimiento; lo enviado y lo fallido no se tocan. El `down` se niega
 *    con filas descartadas.
 * 3. SKIP LOCKED: con otra transacción que tiene filas bloqueadas, tomarLote las
 *    saltea en vez de esperarlas, y ninguna fila sale en dos lotes.
 * 4. Prioridad: el código de arrepentimiento sale primero aunque haya entrado último.
 * 5. Una vuelta de punta a punta con el transporte falso: enviado, reintento con
 *    espera, fallido, y todo a EMAIL_DESTINO_PRUEBA.
 * 6. Colgados: un `enviando` viejo vuelve a pendiente; si agotó los intentos, fallido.
 * 7. Una marca tardía no pisa lo que pasó después (exige `enviando`).
 *
 * Inserta sus propias filas y las borra al final. Ojo: el paso 2 corre el `up` de la
 * migración, que descarta todo lo que esté pendiente en la base local.
 *
 *   node scripts/probar-enviador.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del enviador de mails";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

/**
 * @description Corta la prueba si una condición no se cumple.
 * @param {boolean} condicion - Lo que tiene que ser cierto.
 * @param {string} mensaje - Qué falló.
 * @returns {void}
 */
const exigir = (condicion, mensaje) => {
  if (!condicion) fallar(mensaje);
};

// Corre una migración e inserta y borra filas: nunca contra una base real.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const migracion = require("../src/migrations/20261205000001-emails-enviador");
const SequelizeEmailRepository = require("../src/repositories/sequelize/SequelizeEmailRepository");
const { EnviadorEmails, INTENTOS_MAX, PRIORIDAD } = require("../src/jobs/enviadorEmails");
const { leerConfigMail } = require("../src/config/mail");

// Sin el SQL de cada consulta en la salida: se lee mejor qué paso pasó.
db.sequelize.options.logging = false;

const MARCA = `prueba-enviador-${Date.now()}`;
const creados = [];

/**
 * @description Inserta un mail de prueba en la bandeja.
 * @param {Object} [cambios] - Campos a cambiar.
 * @returns {Promise<Object>} La fila creada.
 */
const encolar = async (cambios = {}) => {
  const fila = await db.EmailPendiente.create({
    tipo: "pago_confirmado",
    destinatario: "clienta@ejemplo.test",
    datos: { numero: "VEL-TV89DE", nombre: "Ana", total: "8075.00", marca: MARCA },
    enviarDesde: new Date(Date.now() - 60 * 1000),
    ...cambios,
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
 * @description Deja fuera de juego las filas pendientes que no son de esta prueba,
 * para que no se mezclen en los lotes. Se marcan descartadas con un código propio.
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

const main = async () => {
  const qi = db.sequelize.getQueryInterface();
  const repo = new SequelizeEmailRepository(db);

  try {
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
      datos: { codigo: "ARR-K7Q2XM", nombre: "Ana", marca: MARCA },
    });
    const viejoAviso = await encolar({
      tipo: "arrepentimiento_aviso",
      destinatario: "duena@ejemplo.test",
      datos: { codigo: "ARR-K7Q2XM", email: "clienta@ejemplo.test", marca: MARCA },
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
    await db.EmailPendiente.update({ estado: "descartado" }, { where: { id: viejoCodigo.id } });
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
          `SELECT id FROM emails_pendientes WHERE id IN (:ids) ORDER BY id LIMIT 4 FOR UPDATE`,
          { replacements: { ids: tanda }, transaction: t1, type: db.sequelize.QueryTypes.SELECT }
        )
      ).map((f) => String(f.id));

      const inicio = Date.now();
      const lote = await repo.tomarLote(new Date(), 50, PRIORIDAD);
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
    const segundo = (await repo.tomarLote(new Date(), 50, PRIORIDAD)).map((m) => String(m.id));
    exigir(
      segundo.length === 4 && segundo.every((id) => bloqueadas.includes(id)),
      "Al soltar el bloqueo, el segundo lote no trajo exactamente las 4 que faltaban"
    );
    console.log("✓ 3. SKIP LOCKED: saltea lo bloqueado sin esperar y nada sale dos veces");

    // 4. Prioridad
    await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
    await encolar();
    const codigo = await encolar({
      tipo: "arrepentimiento_recibido",
      datos: { codigo: "ARR-K7Q2XM", nombre: "Ana", marca: MARCA },
    });
    const primero = await repo.tomarLote(new Date(), 1, PRIORIDAD);
    exigir(
      primero.length === 1 && String(primero[0].id) === String(codigo.id),
      "El código de arrepentimiento no salió primero"
    );
    await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
    console.log("✓ 4. Prioridad: el código de arrepentimiento sale primero");

    // 5. Vuelta de punta a punta
    const ok = await encolar();
    const pasajero = await encolar({
      datos: { numero: "VEL-TV89DE", nombre: "Bea", total: "1.00", marca: MARCA },
    });
    const roto = await encolar({ datos: { numero: "no-es-un-numero", marca: MARCA } });
    const enviados = [];
    const transporte = {
      enviar: (m) => {
        enviados.push(m);
        return Promise.resolve(
          m.texto.includes("Bea")
            ? { ok: false, reintentar: true, codigo: "HTTP_503" }
            : { ok: true, reintentar: false, codigo: null }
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
    });
    const r = await enviador.ejecutarVuelta();
    exigir(
      r.enviados === 1 && r.reintentos === 1 && r.fallidos === 1,
      `Resumen inesperado: ${JSON.stringify(r)}`
    );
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
      enviados.length === 2 && enviados.every((m) => m.para === "prueba@velua.test"),
      "Algún mail no fue a EMAIL_DESTINO_PRUEBA"
    );
    exigir(
      enviados.every((m) => m.idempotencia === `email/${m.idempotencia.split("/")[1]}`),
      "Falta la clave de idempotencia"
    );
    await db.EmailPendiente.update({ estado: "enviado" }, { where: { id: creados } });
    console.log(
      "✓ 5. Vuelta completa: enviado, reintento con espera, fallido, todo al destino de prueba"
    );

    // 6. Colgados
    const colgado = await encolar({
      estado: "enviando",
      tomadoEn: new Date(Date.now() - 20 * 60 * 1000),
      intentos: 1,
    });
    const agotado = await encolar({
      estado: "enviando",
      tomadoEn: new Date(Date.now() - 20 * 60 * 1000),
      intentos: INTENTOS_MAX,
    });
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
    await repo.marcarEnviado(colgado.id, new Date());
    await repo.marcarFallido(colgado.id, "TARDE");
    e = await leer([colgado.id]);
    exigir(
      e.get(String(colgado.id)).estado === "pendiente",
      "Una marca tardía pisó un mail que ya no estaba en enviando"
    );
    console.log("✓ 7. Marca tardía: sin estado enviando, no cambia nada");

    console.log("\n✓ Todo en orden");
  } finally {
    await db.EmailPendiente.destroy({ where: { id: creados } });
    await db.sequelize.query(
      "UPDATE emails_pendientes SET estado = 'pendiente', ultimo_error = NULL WHERE ultimo_error = 'APARTADO_POR_PRUEBA'"
    );
    await db.sequelize.close();
  }
};

main().catch((error) => fallar(error.stack));
