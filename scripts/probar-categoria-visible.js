/**
 * Prueba con MySQL real de la regla «categoría visible» en el catálogo y en la
 * venta.
 *
 * Arma una categoría padre con una hija, y un producto con una variante en la
 * hija. Para cada combinación (las dos activas, hija apagada, padre apagado, las
 * dos apagadas) verifica que **coinciden** los tres lugares que leen la regla:
 *
 * - el catálogo: `obtenerProductoPorSlug` y `listarProductos` lo muestran o no;
 * - la cotización: `SequelizeCotizacionRepository.buscarVariantes` devuelve
 *   `producto.categoriaVisible` como booleano;
 * - el checkout: `SequelizePedidoTransaccion.buscarVariantes` (con `FOR UPDATE`)
 *   devuelve lo mismo.
 *
 * Y que el cotizador, con el repositorio real, saca el ítem cuando la categoría
 * no está visible: `CATEGORIA_INACTIVA` con detalle interno y `VARIANTE_INACTIVA`
 * sin nombre sin él.
 *
 * Crea sus propias filas y las borra al terminar.
 *
 *   node scripts/probar-categoria-visible.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba de la regla categoría visible";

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
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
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

const CASOS = [
  { nombre: "las dos activas", padre: true, hija: true, visible: true },
  { nombre: "hija apagada", padre: true, hija: false, visible: false },
  { nombre: "padre apagado, hija activa", padre: false, hija: true, visible: false },
  { nombre: "las dos apagadas", padre: false, hija: false, visible: false },
];

(async () => {
  const marca = `prueba-visible-${Date.now()}`;
  const creadas = { padre: null, hija: null, producto: null };
  let fallo = null;

  try {
    creadas.padre = await db.Categoria.create({
      nombre: `Padre ${marca}`,
      slug: `${marca}-padre`,
      orden: 0,
      activa: true,
    });
    creadas.hija = await db.Categoria.create({
      nombre: `Hija ${marca}`,
      slug: `${marca}-hija`,
      orden: 0,
      activa: true,
      padreId: creadas.padre.id,
    });
    creadas.producto = await db.Producto.create({
      categoriaId: creadas.hija.id,
      nombre: `Producto ${marca}`,
      slug: `${marca}-producto`,
      activo: true,
      destacado: false,
    });
    const variante = await db.Variante.create({
      productoId: creadas.producto.id,
      nombre: "100 g",
      precio: "1000.00",
      stock: 5,
      activa: true,
    });

    const catalogo = new SequelizeCatalogoRepository(db);
    const cotizacion = new SequelizeCotizacionRepository(db);
    const pedidos = new SequelizePedidoRepository(db);
    const cotizador = new Cotizador(cotizacion);
    // Un ítem que siempre se puede vender, para que el carrito no quede vacío
    // cuando el de la prueba sale.
    const candidatas = await db.Variante.findAll({
      where: {
        activa: true,
        stock: { [db.Sequelize.Op.gt]: 0 },
        id: { [db.Sequelize.Op.ne]: variante.id },
      },
      include: [
        { model: db.Producto, as: "producto", where: { activo: true, disponibleDesde: null } },
      ],
      order: [["id", "ASC"]],
      limit: 20,
    });
    const leidas = await cotizacion.buscarVariantes(candidatas.map((v) => v.id));
    const otra = leidas.find((v) => v.producto?.categoriaVisible === true);
    exigir(otra, "No hay otra variante vendible en la base para acompañar el carrito");

    for (const caso of CASOS) {
      await creadas.padre.update({ activa: caso.padre });
      await creadas.hija.update({ activa: caso.hija });

      const porSlug = await catalogo.obtenerProductoPorSlug(creadas.producto.slug);
      const listado = await catalogo.listarProductos({ q: marca, limite: 5 });
      const enCatalogo = porSlug !== null;
      exigir(
        enCatalogo === listado.filas.some((p) => p.id === creadas.producto.id),
        `${caso.nombre}: el detalle y el listado del catálogo no coinciden`
      );
      exigir(
        enCatalogo === caso.visible,
        `${caso.nombre}: el catálogo ${enCatalogo ? "lo muestra" : "lo oculta"}`
      );

      const [deCotizacion] = await cotizacion.buscarVariantes([variante.id]);
      const enCotizacion = deCotizacion.producto.categoriaVisible;
      exigir(
        typeof enCotizacion === "boolean",
        `${caso.nombre}: la cotización no devolvió un booleano (${enCotizacion})`
      );
      exigir(
        enCotizacion === enCatalogo,
        `${caso.nombre}: cotización (${enCotizacion}) y catálogo (${enCatalogo}) no coinciden`
      );

      const enCheckout = await pedidos.transaccion(async (tx) => {
        const [v] = await tx.buscarVariantes([variante.id]);
        return v.producto.categoriaVisible;
      });
      exigir(
        typeof enCheckout === "boolean",
        `${caso.nombre}: el checkout no devolvió un booleano (${enCheckout})`
      );
      exigir(
        enCheckout === enCatalogo,
        `${caso.nombre}: checkout (${enCheckout}) y catálogo (${enCatalogo}) no coinciden`
      );

      const items = [
        { varianteId: variante.id, cantidad: 1 },
        { varianteId: otra.id, cantidad: 1 },
      ];
      const publica = await cotizador.cotizar({ items });
      const interna = await cotizador.cotizar({ items, detalleInterno: true });
      const vende = publica.items.some((i) => i.varianteId === variante.id);
      exigir(
        vende === caso.visible,
        `${caso.nombre}: el cotizador ${vende ? "lo vende" : "no lo vende"}`
      );
      if (!caso.visible) {
        exigir(
          JSON.stringify(publica.avisos) ===
            JSON.stringify([{ varianteId: variante.id, motivo: AVISOS.VARIANTE_INACTIVA }]),
          `${caso.nombre}: sin sesión el aviso dice de más: ${JSON.stringify(publica.avisos)}`
        );
        exigir(
          interna.avisos.length === 1 &&
            interna.avisos[0].motivo === AVISOS.CATEGORIA_INACTIVA &&
            interna.avisos[0].producto === creadas.producto.nombre,
          `${caso.nombre}: con detalle interno el aviso no es CATEGORIA_INACTIVA: ${JSON.stringify(interna.avisos)}`
        );
      }

      console.log(
        `✓ ${caso.nombre}: catálogo, cotización y checkout dicen ${caso.visible ? "visible" : "oculto"}, y el cotizador ${caso.visible ? "lo vende" : "lo saca"}`
      );
    }
  } catch (error) {
    fallo = error;
  } finally {
    if (creadas.producto) {
      await db.Variante.destroy({ where: { productoId: creadas.producto.id } });
      await creadas.producto.destroy();
    }
    if (creadas.hija) await creadas.hija.destroy();
    if (creadas.padre) await creadas.padre.destroy();
    await db.sequelize.close();
  }

  if (fallo) fallar(fallo.message);
  console.log("\nLa regla «categoría visible» coincide en el catálogo y en la venta.");
})();
