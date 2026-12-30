/**
 * Prueba con MySQL real de lo que el catálogo muestra de un set (H8-3,
 * claude/diseno-h8-3-mostrar-sets.md).
 *
 * El catálogo filtra lo vendible en SQL y el cotizador en JS: son dos reglas que
 * tienen que decir lo mismo (Y6). Este script las cruza con la base real:
 *
 * 1. **Y1 (C13):** la ficha del set muestra solo las opciones que se venden. No
 *    muestra una variante inactiva, un producto despublicado, una categoría oculta,
 *    un producto «próximamente» ni otro set.
 * 2. **Y6:** toda opción que muestra la ficha, el cotizador la acepta. Toda opción
 *    oculta, el cotizador la rechaza con COMPONENTE_NO_DISPONIBLE.
 * 3. **El borde de la fecha (A1):** con un día inyectado, un producto que sale ese
 *    día se muestra y se vende; uno que sale al día siguiente, no. Al día siguiente,
 *    los dos. El día es el mismo para las dos reglas y nunca sale de la base: si el
 *    catálogo usara CURDATE(), este paso falla, porque el día inyectado está lejos
 *    de la fecha real.
 * 4. **Y7:** la grilla muestra el set con stock si se puede armar, aunque su
 *    variante tenga stock 0, y sin stock cuando no alcanza.
 * 5. **Fotos de las opciones (claude/diseno-fotos-opciones-set.md):** cada opción
 *    vendible trae la primera foto de su producto según `orden` (desempate por `id`),
 *    solo con `url` y `alt`; sin fotos, null. Una opción oculta con foto no aparece,
 *    así que su foto tampoco (F1).
 *
 * Crea sus propias filas y las borra al terminar.
 *
 *   node scripts/probar-catalogo-sets.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del catálogo de sets";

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
const SequelizeCatalogoRepository = require("../src/repositories/sequelize/SequelizeCatalogoRepository");
const SequelizeCotizacionRepository = require("../src/repositories/sequelize/SequelizeCotizacionRepository");
const CatalogoService = require("../src/services/CatalogoService");
const { Cotizador, AVISOS } = require("../src/services/cotizador");

/** Días lejos de la fecha real: si alguna regla mirara el reloj de la base, se nota. */
const HOY = "2030-06-15";
const MANANA = "2030-06-16";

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
  const marca = `prueba-catalogo-sets-${Date.now()}`;
  const categorias = [];
  const productos = [];
  let fallo = null;

  try {
    /**
     * @description Crea una categoría.
     * @param {string} sufijo - Para el slug.
     * @param {boolean} activa - Si se ve.
     * @returns {Promise<Object>} La categoría.
     */
    const categoria = async (sufijo, activa) => {
      const c = await db.Categoria.create({
        nombre: `${sufijo} ${marca}`,
        slug: `${marca}-${sufijo}`,
        orden: 0,
        activa,
      });
      categorias.push(c);
      return c;
    };
    const visible = await categoria("visible", true);
    const oculta = await categoria("oculta", false);

    /**
     * @description Crea un producto con una variante.
     * @param {string} sufijo - Para el nombre y el slug.
     * @param {Object} [opciones] - Categoría, stock y lo que cambia.
     * @returns {Promise<Object>} La variante, con su producto.
     */
    const crear = async (
      sufijo,
      { cat = visible, stock = 3, activo = true, activa = true, desde = null } = {}
    ) => {
      const producto = await db.Producto.create({
        categoriaId: cat.id,
        nombre: `${sufijo} ${marca}`,
        slug: `${marca}-${sufijo.toLowerCase()}`,
        activo,
        destacado: false,
        disponibleDesde: desde,
      });
      productos.push(producto);
      const v = await db.Variante.create({
        productoId: producto.id,
        nombre: "100 g",
        precio: "1000.00",
        stock,
        activa,
      });
      return { v, producto };
    };

    const set = await crear("Set", { stock: 0 });
    // Un suelto en cada cotización: si el set sale del carrito, no queda vacío.
    const relleno = await crear("Z", { stock: 10 });
    const opciones = {
      vendible: await crear("A"),
      inactiva: await crear("B", { activa: false }),
      despublicado: await crear("C", { activo: false }),
      categoriaOculta: await crear("D", { cat: oculta }),
      manana: await crear("E", { desde: MANANA }),
      hoy: await crear("F", { desde: HOY }),
      otroSet: await crear("G"),
      sinStock: await crear("H", { stock: 0 }),
    };

    // La configuración se escribe a mano: el panel no deja configurar opciones que no
    // se venden (K7), pero pueden dejar de venderse después, y eso es lo que se prueba.
    const parte = async (setId, nombre, cantidad, orden, ids) => {
      await db.sequelize.query(
        "INSERT INTO combo_partes (combo_variante_id, nombre, cantidad, orden) VALUES (:setId, :nombre, :cantidad, :orden)",
        { replacements: { setId, nombre, cantidad, orden } }
      );
      const [[{ id }]] = await db.sequelize.query(
        "SELECT id FROM combo_partes WHERE combo_variante_id = :setId AND orden = :orden",
        { replacements: { setId, orden } }
      );
      for (const opcion of ids) {
        await db.sequelize.query(
          "INSERT INTO combo_opciones (parte_id, componente_variante_id) VALUES (:id, :opcion)",
          { replacements: { id, opcion } }
        );
      }
      return id;
    };
    // 5. Fotos: A con tres (la primera es la de orden 1 y menor id), F sin fotos, y C
    // (despublicado) con una foto que no tiene que salir en ningún lado.
    const foto = (productoId, nombre, orden) =>
      db.ImagenProducto.create({
        productoId,
        url: `https://res.cloudinary.com/prueba/image/upload/v1/${marca}/${nombre}.png`,
        alt: nombre === "a-sin-alt" ? null : `alt ${nombre}`,
        orden,
        publicId: `${marca}/${nombre}`,
      });
    await foto(opciones.vendible.producto.id, "a-orden-2", 2);
    await foto(opciones.vendible.producto.id, "a-orden-1-primera", 1);
    await foto(opciones.vendible.producto.id, "a-orden-1-segunda", 1);
    await foto(opciones.despublicado.producto.id, "c-oculto", 1);

    const parteId = await parte(
      set.v.id,
      "Jabones",
      1,
      1,
      Object.values(opciones).map((o) => o.v.id)
    );
    // G es un set (con A como opción): no puede ser opción de otro.
    await parte(opciones.otroSet.v.id, "Uno", 1, 1, [opciones.vendible.v.id]);

    const catalogoDe = (hoy) =>
      new CatalogoService(new SequelizeCatalogoRepository(db), { hoy: () => hoy });
    const cotizadorDe = (hoy) =>
      new Cotizador(new SequelizeCotizacionRepository(db), { hoy: () => hoy });

    /**
     * @description Qué muestra la ficha y qué acepta el cotizador, para cada opción.
     * @param {string} hoy - Día de negocio.
     * @returns {Promise<{mostradas: Set<number>, aceptadas: Set<number>, ficha: Object}>}
     */
    const cruzar = async (hoy) => {
      const ficha = await catalogoDe(hoy).obtenerProductoPorSlug(set.producto.slug);
      const [variante] = ficha.variantes;
      const mostradas = new Set(variante.partes[0].opciones.map((o) => o.varianteId));
      const aceptadas = new Set();
      for (const { v } of Object.values(opciones)) {
        const r = await cotizadorDe(hoy).cotizar({
          items: [
            { varianteId: set.v.id, cantidad: 1, elecciones: [{ parteId, componentes: [v.id] }] },
            { varianteId: relleno.v.id, cantidad: 1 },
          ],
          detalleInterno: true,
        });
        const motivos = r.avisos.map((a) => a.motivo);
        if (!motivos.includes(AVISOS.COMPONENTE_NO_DISPONIBLE)) aceptadas.add(v.id);
        exigir(
          motivos.every((m) => [AVISOS.COMPONENTE_NO_DISPONIBLE, AVISOS.SIN_STOCK].includes(m)),
          `cotizar con ${v.id}: un aviso inesperado ${JSON.stringify(r.avisos)}`
        );
      }
      return { mostradas, aceptadas, variante };
    };
    const ids = (...claves) => new Set(claves.map((k) => opciones[k].v.id));
    const iguales = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
    const nombres = (conjunto) =>
      Object.entries(opciones)
        .filter(([, o]) => conjunto.has(o.v.id))
        .map(([k]) => k)
        .join(", ");

    // 1 y 2. Lo que se muestra, y que muestra y cotizador coincidan.
    const hoy = await cruzar(HOY);
    exigir(
      iguales(hoy.mostradas, ids("vendible", "hoy", "sinStock")),
      `1: la ficha muestra ${nombres(hoy.mostradas)}`
    );
    console.log("✓ 1: la ficha muestra solo lo que se vende (C13)");
    exigir(
      iguales(hoy.mostradas, hoy.aceptadas),
      `2: la ficha muestra ${nombres(hoy.mostradas)} y el cotizador acepta ${nombres(hoy.aceptadas)}`
    );
    console.log("✓ 2: todo lo que la ficha muestra se vende, y lo que oculta no (Y6)");

    // 3. El borde de la fecha, en los dos días.
    exigir(
      !hoy.mostradas.has(opciones.manana.v.id) && hoy.mostradas.has(opciones.hoy.v.id),
      "3: el borde de la fecha no coincide hoy"
    );
    const manana = await cruzar(MANANA);
    exigir(
      iguales(manana.mostradas, ids("vendible", "hoy", "manana", "sinStock")) &&
        iguales(manana.mostradas, manana.aceptadas),
      `3: al día siguiente, la ficha muestra ${nombres(manana.mostradas)} y el cotizador acepta ${nombres(manana.aceptadas)}`
    );
    console.log(
      "✓ 3: el día que sale un producto, la ficha y el cotizador lo habilitan juntos; el día anterior, ninguno (A1)"
    );

    // 4. La grilla.
    const enGrilla = async () => {
      const { datos } = await catalogoDe(HOY).listarProductos({
        categoria: visible.slug,
        limite: 50,
      });
      return datos.find((p) => p.id === set.producto.id);
    };
    const conStock = await enGrilla();
    exigir(
      conStock?.hayStock === true,
      `4: la grilla muestra el set sin stock: ${JSON.stringify(conStock)}`
    );
    exigir(hoy.variante.hayStock === true, "4: la ficha muestra el set sin stock");
    await db.Variante.update(
      { stock: 0 },
      { where: { id: [opciones.vendible.v.id, opciones.hoy.v.id] } }
    );
    const sinStock = await enGrilla();
    exigir(
      sinStock?.hayStock === false,
      "4: la grilla muestra con stock un set que no se puede armar"
    );
    console.log(
      "✓ 4: la grilla muestra el set con stock si se puede armar, aunque el suyo sea 0 (Y7)"
    );

    // 5. Las fotos (de la ficha del día HOY, antes de cambiar stocks).
    const porId = new Map(hoy.variante.partes[0].opciones.map((o) => [o.varianteId, o]));
    const fotoA = porId.get(opciones.vendible.v.id)?.imagen;
    exigir(
      fotoA?.url?.endsWith(`/${marca}/a-orden-1-primera.png`),
      `5: la foto de A no es la primera por orden e id: ${JSON.stringify(fotoA)}`
    );
    exigir(
      JSON.stringify(Object.keys(fotoA).sort()) === JSON.stringify(["alt", "url"]),
      `5: la foto de A trae claves de más: ${JSON.stringify(fotoA)}`
    );
    exigir(
      porId.get(opciones.hoy.v.id)?.imagen === null,
      "5: una opción sin fotos tiene que traer imagen null"
    );
    exigir(
      !JSON.stringify(hoy.variante).includes("c-oculto"),
      "5: la foto de una opción oculta aparece en la ficha"
    );
    console.log(
      "✓ 5: cada opción trae la primera foto de su producto, solo url y alt; la de una oculta no sale (F1, F2)"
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
      }
      await db.ImagenProducto.destroy({ where: { productoId: ids } });
      await db.Variante.destroy({ where: { productoId: ids } });
      await db.Producto.destroy({ where: { id: ids } });
    }
    for (const c of categorias) await c.destroy();
    await db.sequelize.close();
  }

  if (fallo) fallar(fallo.message);
  console.log("\nEl catálogo muestra de un set lo mismo que el cotizador vende.");
})();
