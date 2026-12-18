/**
 * Prueba con MySQL real de la configuración de sets (H8-1,
 * claude/diseno-h8-combos.md).
 *
 * Arma una categoría, un producto «set» y tres productos sueltos, y verifica:
 *
 * 1. Guardar una configuración: partes y listas en la base, y el registro de
 *    cambios (C11) con las opciones que entran y las unidades.
 * 2. Que lo guardado se ve igual al leerlo (GET del panel).
 * 3. **C12, un set no va adentro de otro:** agregar un set como opción, o convertir
 *    en set una variante que está en la lista de otro, se rechaza y no guarda nada.
 * 4. **C12 con carrera:** dos guardados simultáneos que, juntos, armarían un set
 *    dentro de otro (A ofrece X, y X pasa a ser set). Con el bloqueo por fila de
 *    variante, siempre gana uno solo; nunca quedan los dos. Se repite varias veces.
 * 5. **Un set sin elegir no se vende:** la cotización y el checkout leen `esSet`
 *    con la regla única, y el cotizador saca del carrito el set que llega sin
 *    elecciones (la venta con elecciones la prueba probar-venta-sets.js).
 * 6. Un producto que está en la lista de un set no se borra (PRODUCTO_EN_SET), y la
 *    base lo impide igual (RESTRICT).
 * 7. Guardar sin partes: la variante deja de ser set y se registra la salida. **W9:**
 *    como era la única presentación activa, queda inactiva y el producto se
 *    despublica, con las dos filas en el registro; la cotización ya no la vende.
 * 8. **W9 con otra presentación activa:** dejar de ser set desactiva solo esa
 *    variante; el producto sigue publicado con la otra.
 * 9. Partes vacías sobre una presentación que nunca fue set no desactiva nada.
 * 10. **Carrera W9:** otra transacción convierte la variante en set mientras esta la
 *    deja de ser: igual queda inactiva, y el registro muestra las partes borradas.
 *
 * Crea sus propias filas y las borra al terminar.
 *
 *   node scripts/probar-sets.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba de la configuración de sets";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea y borra filas del catálogo: nunca contra una base real.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizeComboRepository = require("../src/repositories/sequelize/SequelizeComboRepository");
const SequelizeCotizacionRepository = require("../src/repositories/sequelize/SequelizeCotizacionRepository");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const SequelizeProductoRepository = require("../src/repositories/sequelize/SequelizeProductoRepository");
const { ComboAdminService } = require("../src/services/catalogo/ComboAdminService");
const { Cotizador, AVISOS } = require("../src/services/cotizador");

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
 * @description Ejecuta y devuelve el código de error, o null si no falló.
 * @param {() => Promise<*>} fn - Lo que se ejecuta.
 * @returns {Promise<string|null>} El mensaje del error, o null.
 */
const errorDe = async (fn) => {
  try {
    await fn();
    return null;
  } catch (error) {
    return error.message;
  }
};

const RONDAS_CARRERA = 10;
const USUARIO = 1;

(async () => {
  const marca = `prueba-sets-${Date.now()}`;
  const productos = [];
  let categoria = null;
  let fallo = null;

  try {
    categoria = await db.Categoria.create({
      nombre: `Sets ${marca}`,
      slug: `${marca}-cat`,
      orden: 0,
      activa: true,
    });
    /**
     * @description Crea un producto con una variante que se vende.
     * @param {string} sufijo - Para el nombre y el slug.
     * @returns {Promise<Object>} La variante.
     */
    const crear = async (sufijo) => {
      const producto = await db.Producto.create({
        categoriaId: categoria.id,
        nombre: `${sufijo} ${marca}`,
        slug: `${marca}-${sufijo.toLowerCase()}`,
        activo: true,
        destacado: false,
      });
      productos.push(producto);
      return db.Variante.create({
        productoId: producto.id,
        nombre: "100 g",
        precio: "1000.00",
        stock: 5,
        activa: true,
      });
    };
    const set = await crear("Set");
    const otroSet = await crear("OtroSet");
    const [a, b, c] = [await crear("A"), await crear("B"), await crear("C")];

    const servicio = new ComboAdminService(new SequelizeComboRepository(db));
    const guardar = (variante, partes) =>
      servicio.reemplazar(variante.productoId, variante.id, partes, { usuarioId: USUARIO });
    /**
     * @description Deshace un set y lo deja otra vez a la venta, para seguir usándolo
     * en la prueba. Desde W9, dejar de ser set desactiva la variante (y despublica el
     * producto si era la única): sin esto, los pasos siguientes fallarían por «no se
     * vende» y no por lo que prueban.
     * @param {Object} variante - Variante del set.
     * @returns {Promise<void>}
     */
    const deshacer = async (variante) => {
      await guardar(variante, []);
      await db.Variante.update({ activa: true }, { where: { id: variante.id } });
      await db.Producto.update({ activo: true }, { where: { id: variante.productoId } });
    };
    const registro = (variante) =>
      db.CambioCatalogo.findAll({
        where: { varianteId: variante.id, campo: ["combo_opcion", "combo_unidades"] },
        order: [["id", "ASC"]],
        raw: true,
      });

    // 1 y 2. Guardar y leer.
    const guardado = await guardar(set, [
      { nombre: "Jabones", cantidad: 2, opciones: [b.id, a.id] },
      { nombre: "Extra", cantidad: 1, opciones: [c.id] },
    ]);
    exigir(guardado.esSet === true, "1: el set guardado no dice esSet");
    exigir(
      JSON.stringify(
        guardado.partes.map((p) => [p.nombre, p.cantidad, p.opciones.map((o) => o.varianteId)])
      ) ===
        JSON.stringify([
          ["Jabones", 2, [a.id, b.id].sort((x, y) => x - y)],
          ["Extra", 1, [c.id]],
        ]),
      `1: lo guardado no es lo pedido: ${JSON.stringify(guardado.partes)}`
    );
    const leido = await servicio.obtener(set.productoId, set.id);
    // El guardado suma qué más cambió (W9); lo demás tiene que ser igual a lo leído.
    const { varianteDesactivada, productoDespublicado, ...configuracion } = guardado;
    exigir(
      varianteDesactivada === false && productoDespublicado === false,
      `1: guardar un set no puede desactivar nada: ${JSON.stringify({ varianteDesactivada, productoDespublicado })}`
    );
    exigir(
      JSON.stringify(leido) === JSON.stringify(configuracion),
      "2: lo leído no coincide con lo guardado"
    );
    const filas = await registro(set);
    exigir(
      filas.filter((f) => f.campo === "combo_opcion" && f.valorAnterior === null).length === 3 &&
        filas.some(
          (f) => f.campo === "combo_unidades" && f.valorAnterior === "0" && f.valorNuevo === "3"
        ) &&
        filas.every((f) => f.usuarioId === USUARIO),
      `1: el registro no tiene las 3 opciones y las unidades: ${JSON.stringify(filas)}`
    );
    console.log("✓ 1 y 2: guarda partes y listas, se leen igual y quedan en el registro");

    // 3. C12 sin carrera.
    const partesAntes = JSON.stringify((await servicio.obtener(set.productoId, set.id)).partes);
    exigir(
      (await errorDe(() =>
        guardar(otroSet, [{ nombre: "Sets", cantidad: 1, opciones: [set.id] }])
      )) === "DATOS_INVALIDOS",
      "3: se aceptó un set como opción de otro set"
    );
    exigir(
      (await errorDe(() => guardar(a, [{ nombre: "Algo", cantidad: 1, opciones: [c.id] }]))) ===
        "DATOS_INVALIDOS",
      "3: se aceptó convertir en set una variante que está en la lista de otro set"
    );
    exigir(
      (await servicio.obtener(otroSet.productoId, otroSet.id)).esSet === false &&
        (await servicio.obtener(a.productoId, a.id)).esSet === false &&
        JSON.stringify((await servicio.obtener(set.productoId, set.id)).partes) === partesAntes,
      "3: un guardado rechazado dejó algo escrito"
    );
    console.log(
      "✓ 3: un set no entra en otro set, en ninguna de las dos direcciones, y el rechazo no escribe nada"
    );

    // 4. C12 con carrera. otroSet ofrece c, y en simultáneo c pasa a ser set.
    let ganoOfrecer = 0;
    let ganoConvertir = 0;
    await deshacer(set);
    for (let ronda = 0; ronda < RONDAS_CARRERA; ronda += 1) {
      const [ofrecer, convertir] = await Promise.all([
        errorDe(() => guardar(otroSet, [{ nombre: "Uno", cantidad: 1, opciones: [c.id] }])),
        errorDe(() => guardar(c, [{ nombre: "Uno", cantidad: 1, opciones: [a.id] }])),
      ]);
      const otroOfreceC = (await servicio.obtener(otroSet.productoId, otroSet.id)).esSet;
      const cEsSet = (await servicio.obtener(c.productoId, c.id)).esSet;
      exigir(
        !(otroOfreceC && cEsSet),
        `4, ronda ${ronda + 1}: quedaron los dos (un set dentro de otro): ${ofrecer} / ${convertir}`
      );
      exigir(
        (ofrecer === null) !== (convertir === null),
        `4, ronda ${ronda + 1}: tenía que ganar uno solo: ${ofrecer} / ${convertir}`
      );
      if (ofrecer === null) ganoOfrecer += 1;
      else ganoConvertir += 1;
      await deshacer(otroSet);
      await deshacer(c);
    }
    console.log(
      `✓ 4: en ${RONDAS_CARRERA} carreras ganó siempre uno solo (ofrecer ${ganoOfrecer}, convertir ${ganoConvertir}); nunca un set dentro de otro`
    );

    // 5. Un set sin elegir no se vende.
    await guardar(set, [{ nombre: "Jabones", cantidad: 2, opciones: [a.id, b.id] }]);
    const [deCotizacion] = await new SequelizeCotizacionRepository(db).buscarVariantes([set.id]);
    const deCheckout = await new SequelizePedidoRepository(db).transaccion(async (tx) => {
      const [v] = await tx.buscarVariantes([set.id, a.id]);
      const [suelta] = (await tx.buscarVariantes([a.id])) ?? [];
      return { set: v.esSet, suelta: suelta.esSet };
    });
    exigir(deCotizacion.esSet === true, `5: la cotización no ve el set (${deCotizacion.esSet})`);
    exigir(
      deCheckout.set === true && deCheckout.suelta === false,
      `5: el checkout no ve el set: ${JSON.stringify(deCheckout)}`
    );
    const cotizador = new Cotizador(new SequelizeCotizacionRepository(db));
    const items = [
      { varianteId: set.id, cantidad: 1 },
      { varianteId: a.id, cantidad: 1 },
    ];
    const publica = await cotizador.cotizar({ items });
    const interna = await cotizador.cotizar({ items, detalleInterno: true });
    exigir(
      JSON.stringify(publica.items.map((i) => i.varianteId)) === JSON.stringify([a.id]) &&
        JSON.stringify(publica.avisos) ===
          JSON.stringify([{ varianteId: set.id, motivo: AVISOS.VARIANTE_INACTIVA }]) &&
        interna.avisos[0]?.motivo === AVISOS.SET_SIN_ELECCION,
      `5: el cotizador no saca el set: ${JSON.stringify({ publica: publica.avisos, interna: interna.avisos })}`
    );
    console.log(
      "✓ 5: cotización y checkout ven el set con la regla única, y el cotizador lo saca (SET_SIN_ELECCION)"
    );

    // 6. Un producto en la lista de un set no se borra.
    const productoRepo = new SequelizeProductoRepository(db);
    exigir(
      (await productoRepo.estaEnUnSet(a.productoId)) === true,
      "6: estaEnUnSet no ve a A en la lista"
    );
    exigir(
      (await productoRepo.estaEnUnSet(c.productoId)) === false,
      "6: estaEnUnSet ve a C, que no está en la lista"
    );
    const restringe = await errorDe(() => productoRepo.borrar(a.productoId));
    exigir(
      restringe !== null && (await db.Variante.findByPk(a.id)) !== null,
      "6: la base dejó borrar un producto que está en un set"
    );
    console.log("✓ 6: un producto en la lista de un set no se borra (la base lo restringe igual)");

    // 7. Deja de ser set.
    const sinPartes = await guardar(set, []);
    const ultimas = (await registro(set)).slice(-3);
    exigir(sinPartes.esSet === false, "7: sin partes, sigue siendo set");
    exigir(
      sinPartes.varianteDesactivada === true && sinPartes.productoDespublicado === true,
      `7: la respuesta no dice qué pasó: ${JSON.stringify(sinPartes)}`
    );
    const [varianteDespues, productoDespues] = await Promise.all([
      db.Variante.findByPk(set.id, { raw: true }),
      db.Producto.findByPk(set.productoId, { raw: true }),
    ]);
    exigir(
      !varianteDespues.activa && !productoDespues.activo,
      `7: no se desactivó (variante ${varianteDespues.activa}, producto ${productoDespues.activo})`
    );
    const cascada = await db.CambioCatalogo.findAll({
      where: { productoId: set.productoId, campo: ["activa", "producto_activo"] },
      raw: true,
    });
    exigir(
      cascada.some(
        (f) => f.campo === "activa" && f.varianteId === set.id && f.valorNuevo === "false"
      ) && cascada.some((f) => f.campo === "producto_activo" && f.valorNuevo === "false"),
      `7: la cascada no quedó en el registro: ${JSON.stringify(cascada)}`
    );
    const despues = await new Cotizador(new SequelizeCotizacionRepository(db)).cotizar({
      items: [
        { varianteId: set.id, cantidad: 1 },
        { varianteId: a.id, cantidad: 1 },
      ],
    });
    exigir(
      despues.items.every((i) => i.varianteId !== set.id),
      "7: la cotización todavía vende la variante que dejó de ser set"
    );
    exigir(
      ultimas.some(
        (f) => f.campo === "combo_unidades" && f.valorAnterior === "2" && f.valorNuevo === "0"
      ),
      `7: el registro no muestra la salida: ${JSON.stringify(ultimas)}`
    );
    console.log(
      "✓ 7: sin partes deja de ser set; era la única: queda inactiva, el producto se despublica (registrado) y no se vende"
    );

    // 8. Con otra presentación activa, solo se desactiva la variante.
    const conOtra = await crear("ConOtra");
    const hermana = await db.Variante.create({
      productoId: conOtra.productoId,
      nombre: "200 g",
      precio: "1800.00",
      stock: 5,
      activa: true,
    });
    await guardar(conOtra, [{ nombre: "Uno", cantidad: 1, opciones: [a.id] }]);
    const quitada = await guardar(conOtra, []);
    const [v8, h8, p8] = await Promise.all([
      db.Variante.findByPk(conOtra.id, { raw: true }),
      db.Variante.findByPk(hermana.id, { raw: true }),
      db.Producto.findByPk(conOtra.productoId, { raw: true }),
    ]);
    exigir(
      quitada.varianteDesactivada === true &&
        quitada.productoDespublicado === false &&
        !v8.activa &&
        h8.activa &&
        p8.activo,
      `8: ${JSON.stringify({ quitada: [quitada.varianteDesactivada, quitada.productoDespublicado], v: v8.activa, h: h8.activa, p: p8.activo })}`
    );
    console.log(
      "✓ 8: con otra presentación activa, solo se desactiva la variante; el producto sigue publicado"
    );

    // 9. Partes vacías sobre algo que nunca fue set: no cambia nada.
    const comun = await guardar(b, []);
    const [b9, pb9] = await Promise.all([
      db.Variante.findByPk(b.id, { raw: true }),
      db.Producto.findByPk(b.productoId, { raw: true }),
    ]);
    exigir(
      comun.varianteDesactivada === false &&
        comun.productoDespublicado === false &&
        b9.activa &&
        pb9.activo,
      `9: desactivó algo que nunca fue set: ${JSON.stringify({ v: b9.activa, p: pb9.activo })}`
    );
    console.log("✓ 9: partes vacías sobre algo que nunca fue set no desactiva nada");

    // 10. Carrera: otra pestaña convierte X en set mientras esta lo deja de ser.
    // T2 (la otra) tiene X bloqueada; T1 (dejar de ser set) lee las hermanas, con eso
    // fija la foto de REPEATABLE READ, y espera. T2 guarda las partes y confirma. T1
    // tiene que ver esas partes (lectura bloqueante), borrarlas, registrarlas y
    // desactivar X: si las leyera de la foto, diría «nunca fue set» y X seguiría a la
    // venta con su stock dormido (W9).
    const x = await crear("Carrera");
    const t2 = await db.sequelize.transaction();
    await db.sequelize.query("SELECT id FROM variantes WHERE id = :id FOR UPDATE", {
      transaction: t2,
      replacements: { id: x.id },
    });
    const t1 = guardar(x, []).then(
      (r) => ({ r }),
      (e) => ({ e })
    );
    // T1 ya leyó las hermanas (fijó la foto) y espera el bloqueo de X.
    await new Promise((r) => setTimeout(r, 700));
    const [parteX] = await db.sequelize.query(
      "INSERT INTO combo_partes (combo_variante_id, nombre, cantidad, orden) VALUES (:id, 'Uno', 1, 0)",
      { type: db.sequelize.QueryTypes.INSERT, replacements: { id: x.id }, transaction: t2 }
    );
    await db.sequelize.query(
      "INSERT INTO combo_opciones (parte_id, componente_variante_id) VALUES (:parte, :opcion)",
      { replacements: { parte: parteX, opcion: a.id }, transaction: t2 }
    );
    await t2.commit();
    const { r: r10, e: e10 } = await t1;
    exigir(!e10, `10: falló: ${e10?.message}`);
    const [x10, px10, partesX] = await Promise.all([
      db.Variante.findByPk(x.id, { raw: true }),
      db.Producto.findByPk(x.productoId, { raw: true }),
      db.sequelize.query("SELECT id FROM combo_partes WHERE combo_variante_id = :id", {
        type: db.sequelize.QueryTypes.SELECT,
        replacements: { id: x.id },
      }),
    ]);
    const registroX = await registro(x);
    exigir(
      r10.varianteDesactivada === true &&
        r10.productoDespublicado === true &&
        !x10.activa &&
        !px10.activo &&
        partesX.length === 0,
      `10: X sigue a la venta: ${JSON.stringify({ r: [r10.varianteDesactivada, r10.productoDespublicado], v: x10.activa, p: px10.activo, partes: partesX.length })}`
    );
    exigir(
      registroX.some(
        (f) => f.campo === "combo_unidades" && f.valorAnterior === "1" && f.valorNuevo === "0"
      ),
      `10: el registro no muestra las partes de la otra pestaña: ${JSON.stringify(registroX)}`
    );
    console.log(
      "✓ 10: si otra pestaña lo convierte en set mientras tanto, igual lo deja inactivo y registra esas partes"
    );
  } catch (error) {
    fallo = error;
  } finally {
    const ids = productos.map((p) => p.id);
    if (ids.length > 0) {
      const variantes = (await db.Variante.findAll({ where: { productoId: ids }, raw: true })).map(
        (v) => v.id
      );
      if (variantes.length > 0) {
        await db.sequelize.query(
          "DELETE FROM combo_partes WHERE combo_variante_id IN (:variantes)",
          {
            replacements: { variantes },
          }
        );
        await db.CambioCatalogo.destroy({ where: { varianteId: variantes } });
      }
      // Las filas de producto (producto_activo) no tienen variante.
      await db.CambioCatalogo.destroy({ where: { productoId: ids } });
      await db.Variante.destroy({ where: { productoId: ids } });
      await db.Producto.destroy({ where: { id: ids } });
    }
    if (categoria) await categoria.destroy();
    await db.sequelize.close();
  }

  if (fallo) fallar(fallo.message);
  console.log("\nLa configuración de sets cumple C11 y C12, y un set sin elegir no se vende.");
})();
