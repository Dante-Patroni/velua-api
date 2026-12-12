/**
 * Prueba con MySQL real del registro de cambios del catálogo
 * (claude/diseno-permiso-precios.md, P5, P6, P8 y P9).
 *
 * 1. Dos cambios de precio a la vez sobre la misma variante dejan **dos** filas, y
 *    el «antes» de la segunda es el «después» de la primera (encadenados). Sin el
 *    bloqueo de la variante, las dos leerían el mismo «antes».
 * 2. Mandar el mismo precio escrito de otra forma ("8500" contra "8500.00") no
 *    deja fila (P9).
 * 3. Desactivar y reactivar un producto deja dos filas `producto_activo` (P8).
 *
 * Usa los servicios directo contra la base (sin la API). Deja el precio y el estado
 * como estaban; las filas del registro quedan (el registro solo crece).
 *
 *   node scripts/probar-registro-catalogo.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del registro de cambios del catálogo";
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

// Cambia precios: nunca contra una base real. Va antes de cargar los modelos.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizeProductoRepository = require("../src/repositories/sequelize/SequelizeProductoRepository");
const ProductoAdminService = require("../src/services/ProductoAdminService");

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
  const servicio = new ProductoAdminService(new SequelizeProductoRepository(db));

  const [admin] = await db.sequelize.query(
    "SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1",
    { type: db.sequelize.QueryTypes.SELECT }
  );
  if (!admin) fallar("No hay un usuario admin en la base");
  const sesion = { usuarioId: admin.id };

  const variante = await db.Variante.findOne({
    where: { activa: true, precioAnterior: null },
    order: [["id", "ASC"]],
  });
  if (!variante) fallar("No hay una variante activa sin precio anterior");
  const producto = await db.Producto.findByPk(variante.productoId);
  const precioOriginal = variante.precio;
  const activoOriginal = Boolean(producto.activo);

  const filasDe = (campo, desdeId) =>
    db.CambioCatalogo.findAll({
      where: { campo, id: { [db.Sequelize.Op.gt]: desdeId } },
      order: [["id", "ASC"]],
      raw: true,
    });
  const ultimoId = async () => (await db.CambioCatalogo.max("id")) ?? 0;

  try {
    // 1. Dos cambios de precio a la vez.
    for (let n = 1; n <= VUELTAS; n += 1) {
      const desde = await ultimoId();
      await Promise.all([
        servicio.actualizarVariante(producto.id, variante.id, { precio: "1111.00" }, sesion),
        servicio.actualizarVariante(producto.id, variante.id, { precio: "2222.00" }, sesion),
      ]);
      const filas = (await filasDe("precio", desde)).filter((f) => f.varianteId === variante.id);
      exigir(filas.length === 2, `Vuelta ${n}: ${filas.length} filas de precio (tienen que ser 2)`);
      exigir(
        filas[1].valorAnterior === filas[0].valorNuevo,
        `Vuelta ${n}: el «antes» de la segunda (${filas[1].valorAnterior}) no es el «después» ` +
          `de la primera (${filas[0].valorNuevo})`
      );
      await servicio.actualizarVariante(
        producto.id,
        variante.id,
        { precio: precioOriginal },
        sesion
      );
    }
    console.log(`✓ 1. ${VUELTAS} vueltas de dos cambios a la vez: dos filas encadenadas`);

    // 2. El mismo precio escrito de otra forma.
    const desde2 = await ultimoId();
    const sinCeros = String(Number(precioOriginal));
    await servicio.actualizarVariante(producto.id, variante.id, { precio: sinCeros }, sesion);
    const filas2 = await filasDe("precio", desde2);
    exigir(
      filas2.length === 0,
      `"${sinCeros}" contra "${precioOriginal}" dejó ${filas2.length} filas`
    );
    console.log(`✓ 2. "${sinCeros}" contra "${precioOriginal}": sin fila`);

    // 3. Desactivar y reactivar el producto.
    const desde3 = await ultimoId();
    await servicio.cambiarEstado(producto.id, !activoOriginal, sesion);
    await servicio.cambiarEstado(producto.id, activoOriginal, sesion);
    const filas3 = await filasDe("producto_activo", desde3);
    exigir(filas3.length === 2, `${filas3.length} filas de producto_activo (tienen que ser 2)`);
    exigir(
      filas3.every((f) => f.productoId === producto.id && f.varianteId === null),
      "Las filas de producto_activo no son del producto o tienen variante"
    );
    console.log("✓ 3. Desactivar y reactivar el producto: dos filas producto_activo");

    console.log("\n✓ Todo en orden");
  } catch (error) {
    fallar(error.message);
  } finally {
    await db.Variante.update({ precio: precioOriginal }, { where: { id: variante.id } });
    await db.Producto.update({ activo: activoOriginal }, { where: { id: producto.id } });
    await db.sequelize.close();
  }
})();
