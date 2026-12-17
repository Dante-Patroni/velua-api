/**
 * Prueba con MySQL real de la venta de sets (H8-2, claude/diseno-h8-combos.md).
 *
 * Arma un set «Elegí 2 jabones (A o B) + 1 extra (C)» con stock 0 propio, y verifica:
 *
 * 1. **Cotizar:** el set cobra su precio y devuelve lo elegido.
 * 2. **Vender (K8, C14):** el checkout descuenta lo elegido y nunca el set.
 * 3. **Congelar (K1):** el ítem queda con `es_combo` y una fila por producto elegido.
 * 4. **C10:** cambiar la configuración del set después no cambia el pedido.
 * 5. **Cancelar (K1, C9):** la cancelación manual repone lo elegido, nunca el set.
 * 6. **Pedido corrupto:** un ítem `es_combo` sin componentes corta la cancelación y
 *    no cambia nada.
 * 7. **Carrera (C7):** 8 compras simultáneas de sets y sueltos que comparten un
 *    producto con poco stock: nunca se vende de más, el stock no queda negativo y no
 *    hay deadlocks (todas bloquean en orden de variante).
 * 8. **Lista vieja (revisión del #137):** la dueña saca una opción mientras un
 *    checkout por transferencia espera el bloqueo del set: el checkout ve la lista
 *    nueva y no vende la opción que ya no está.
 * 9. **Set nuevo (revisión del #137):** la dueña convierte una variante en set
 *    mientras alguien la paga como producto común: no se vende como común.
 *
 * 8 y 9 fallan si el checkout lee esSet o las partes sin FOR SHARE: en REPEATABLE
 * READ, el conteo del cupo de transferencia fija la foto antes del bloqueo.
 *
 * Crea sus propias filas y las borra al terminar.
 *
 *   node scripts/probar-venta-sets.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba de la venta de sets";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea y borra filas del catálogo y de pedidos: nunca contra una base real.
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
const { ComboAdminService } = require("../src/services/catalogo/ComboAdminService");
const { Cotizador } = require("../src/services/cotizador");
const { CheckoutService } = require("../src/services/CheckoutService");
const { PedidoEstadoService } = require("../src/services/PedidoEstadoService");

const CONFIG = Object.freeze({
  umbralEnvioGratis: null,
  descuentoTransferencia: 0,
  mediosDisponibles: Object.freeze({ mercadopago: true, transferencia: true }),
});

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
 * @description Ejecuta y devuelve el mensaje de error, o null si no falló.
 * @param {() => Promise<*>} fn - Lo que se ejecuta.
 * @returns {Promise<string|null>} El mensaje, o null.
 */
const errorDe = async (fn) => {
  try {
    await fn();
    return null;
  } catch (error) {
    return error.message;
  }
};

(async () => {
  const marca = `prueba-venta-sets-${Date.now()}`;
  const productos = [];
  const pedidos = [];
  let categoria = null;
  let fallo = null;

  try {
    const [admin] = await db.sequelize.query(
      "SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1",
      { type: db.sequelize.QueryTypes.SELECT }
    );
    exigir(admin, "No hay un usuario admin en la base");

    categoria = await db.Categoria.create({
      nombre: `Sets ${marca}`,
      slug: `${marca}-cat`,
      orden: 0,
      activa: true,
    });
    /**
     * @description Crea un producto con una variante que se vende.
     * @param {string} sufijo - Para el nombre y el slug.
     * @param {Object} variante - Precio y stock.
     * @returns {Promise<Object>} La variante.
     */
    const crear = async (sufijo, { precio = "1000.00", stock }) => {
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
        precio,
        stock,
        activa: true,
      });
    };
    const set = await crear("Set", { precio: "9000.00", stock: 0 });
    const a = await crear("A", { stock: 10 });
    const b = await crear("B", { stock: 10 });
    const c = await crear("C", { stock: 10 });

    const combos = new ComboAdminService(new SequelizeComboRepository(db));
    const configurar = (opcionesJabones) =>
      combos.reemplazar(
        set.productoId,
        set.id,
        [
          { nombre: "Jabones", cantidad: 2, opciones: opcionesJabones },
          { nombre: "Extra", cantidad: 1, opciones: [c.id] },
        ],
        { usuarioId: admin.id }
      );
    const config = await configurar([a.id, b.id]);
    const [jabones, extra] = config.partes;
    const elegir = (dos) => [
      { parteId: jabones.id, componentes: dos },
      { parteId: extra.id, componentes: [c.id] },
    ];

    const repositorio = new SequelizePedidoRepository(db);
    // Sin procesador de pagos: el pedido se crea igual y el aviso de que no hay link
    // de pago no hace falta en la salida de la prueba.
    const silencio = { error: () => {}, warn: () => {}, info: () => {} };
    const checkout = new CheckoutService(repositorio, CONFIG, () => new Date(), null, silencio);
    const cotizador = new Cotizador(new SequelizeCotizacionRepository(db), CONFIG);
    const estados = new PedidoEstadoService(repositorio, () => new Date());
    const stock = async (v) => (await db.Variante.findByPk(v.id)).stock;
    /**
     * @description Compra con retiro y Mercado Pago, con el total que da el cotizador.
     * @param {Array<Object>} items - Carrito.
     * @param {string} etiqueta - Para distinguir a la compradora.
     * @returns {Promise<Object>} El pedido.
     */
    const comprar = async (items, etiqueta) => {
      const { totales } = await cotizador.cotizar({ items, medioPago: "mercadopago" });
      const pedido = await checkout.crearPedido({
        items,
        cliente: {
          nombre: `Prueba ${etiqueta}`,
          email: `sets-${etiqueta}@ejemplo.test`,
          telefono: "358 400-0000",
        },
        entrega: { metodo: "retiro" },
        medioPago: "mercadopago",
        totalEsperado: totales.total,
      });
      // La respuesta pública no trae el id: se busca por el número.
      const [{ id }] = await db.sequelize.query("SELECT id FROM pedidos WHERE numero = :numero", {
        type: db.sequelize.QueryTypes.SELECT,
        replacements: { numero: pedido.numero },
      });
      pedidos.push(id);
      return { ...pedido, pedidoId: id };
    };

    // 1. Cotizar.
    const linea = { varianteId: set.id, cantidad: 2, elecciones: elegir([a.id, a.id]) };
    const cotizado = await cotizador.cotizar({ items: [linea] });
    exigir(
      cotizado.items[0].precioUnitario === "9000.00" && cotizado.items[0].componentes.length === 2,
      `1: la cotización no cobra el set con lo elegido: ${JSON.stringify(cotizado.items)}`
    );
    console.log("✓ 1: la cotización cobra el precio del set y devuelve lo elegido");

    // 2 y 3. Vender y congelar.
    const pedido = await comprar([linea], "uno");
    exigir(
      (await stock(a)) === 6 && (await stock(c)) === 8 && (await stock(b)) === 10,
      `2: no descontó lo elegido (A ${await stock(a)}, B ${await stock(b)}, C ${await stock(c)})`
    );
    exigir((await stock(set)) === 0, `2: tocó el stock del set (${await stock(set)})`);
    const [item] = await db.sequelize.query(
      "SELECT id, es_combo AS esCombo FROM pedido_items WHERE pedido_id = :id",
      { type: db.sequelize.QueryTypes.SELECT, replacements: { id: pedido.pedidoId } }
    );
    const congelados = await db.PedidoItemComponente.findAll({
      where: { pedidoItemId: item.id },
      order: [["varianteId", "ASC"]],
      raw: true,
    });
    exigir(
      item.esCombo === 1 &&
        congelados.length === 2 &&
        congelados[0].varianteId === a.id &&
        congelados[0].cantidadPorSet === 2 &&
        congelados[0].parteNombre === "Jabones" &&
        congelados[1].varianteId === c.id,
      `3: lo elegido no quedó congelado: ${JSON.stringify({ item, congelados })}`
    );
    console.log("✓ 2 y 3: descuenta lo elegido (nunca el set) y lo congela en el pedido");

    // 4. Cambiar el set después no cambia el pedido.
    await configurar([b.id]);
    const despues = await db.PedidoItemComponente.findAll({
      where: { pedidoItemId: item.id },
      order: [["varianteId", "ASC"]],
      raw: true,
    });
    exigir(
      JSON.stringify(despues) === JSON.stringify(congelados),
      "4: el pedido cambió con el set"
    );
    console.log("✓ 4: cambiar el set no cambia lo que dice el pedido");

    // 5. Cancelar repone lo elegido, nunca el set.
    await estados.cancelarManual(pedido.pedidoId, { motivo: "Prueba", usuarioId: admin.id });
    exigir(
      (await stock(a)) === 10 && (await stock(c)) === 10 && (await stock(set)) === 0,
      `5: la cancelación no repuso bien (A ${await stock(a)}, C ${await stock(c)}, set ${await stock(set)})`
    );
    console.log("✓ 5: cancelar repone lo elegido aunque el set haya cambiado, y nunca el set");

    // 6. Pedido corrupto: un set sin componentes.
    await configurar([a.id, b.id]);
    const [jab2, ext2] = (await combos.obtener(set.productoId, set.id)).partes;
    const corrupto = await comprar(
      [
        {
          varianteId: set.id,
          cantidad: 1,
          elecciones: [
            { parteId: jab2.id, componentes: [b.id, b.id] },
            { parteId: ext2.id, componentes: [c.id] },
          ],
        },
      ],
      "corrupto"
    );
    await db.sequelize.query(
      `DELETE pic FROM pedido_item_componentes pic
         JOIN pedido_items pi ON pi.id = pic.pedido_item_id
        WHERE pi.pedido_id = :id`,
      { replacements: { id: corrupto.pedidoId } }
    );
    const antesB = await stock(b);
    const errorCorrupto = await errorDe(() =>
      estados.cancelarManual(corrupto.pedidoId, { motivo: "Prueba", usuarioId: admin.id })
    );
    const [{ estadoPedido }] = await db.sequelize.query(
      "SELECT estado_pedido AS estadoPedido FROM pedidos WHERE id = :id",
      { type: db.sequelize.QueryTypes.SELECT, replacements: { id: corrupto.pedidoId } }
    );
    exigir(
      errorCorrupto === "PEDIDO_INCONSISTENTE" &&
        estadoPedido !== "cancelado" &&
        (await stock(b)) === antesB &&
        (await stock(set)) === 0,
      `6: un set sin componentes no cortó la cancelación: ${errorCorrupto}, ${estadoPedido}`
    );
    console.log("✓ 6: un set sin componentes corta la cancelación y no cambia nada");

    // 7. Carrera: A con 3 unidades. Sets que llevan 2 de A, y sueltos de A, a la vez.
    await a.update({ stock: 3 });
    const items = (i) =>
      i % 2 === 0
        ? [
            {
              varianteId: set.id,
              cantidad: 1,
              elecciones: [
                { parteId: jab2.id, componentes: [a.id, a.id] },
                { parteId: ext2.id, componentes: [c.id] },
              ],
            },
          ]
        : [{ varianteId: a.id, cantidad: 1 }];
    const resultados = await Promise.all(
      Array.from({ length: 8 }, (_, i) => errorDe(() => comprar(items(i), `carrera-${i}`)))
    );
    const vendidos = resultados.reduce(
      (total, error, i) => (error === null ? total + (i % 2 === 0 ? 2 : 1) : total),
      0
    );
    const deadlocks = resultados.filter((e) => e && /deadlock/i.test(e));
    exigir(deadlocks.length === 0, `7: hubo deadlocks: ${deadlocks.join(" | ")}`);
    exigir(vendidos <= 3, `7: se vendieron ${vendidos} unidades de A con 3 en stock`);
    exigir(
      (await stock(a)) === 3 - vendidos,
      `7: el stock de A (${await stock(a)}) no cierra con lo vendido (${vendidos})`
    );
    exigir(
      (await stock(a)) >= 0 && (await stock(set)) === 0,
      "7: stock negativo o el set se descontó"
    );
    console.log(
      `✓ 7: 8 compras simultáneas, ${resultados.filter((e) => e === null).length} vendidas (${vendidos} de 3 unidades de A); sin sobreventa ni deadlocks`
    );

    // 8 y 9. La lectura de la configuración tiene que estar al día después de esperar
    // el bloqueo (revisión del #137). En el checkout por transferencia, el conteo del
    // cupo es la primera lectura común: en REPEATABLE READ fija la foto **antes** del
    // FOR UPDATE de las variantes. Una configuración que cambia mientras el checkout
    // espera no aparece en esa foto; solo una lectura bloqueante ve el último commit.
    const checkoutTransferencia = new CheckoutService(
      repositorio,
      { ...CONFIG, transferenciaHabilitada: true, transferenciaPendientesMax: 1000 },
      () => new Date(),
      null,
      silencio
    );
    /**
     * @description Un checkout por transferencia que espera el bloqueo de `bloqueada`
     * mientras otra transacción hace `cambio` y confirma.
     * @param {Object} bloqueada - La variante que bloquea la otra transacción.
     * @param {Array<Object>} items - Carrito.
     * @param {string} etiqueta - Para distinguir a la compradora.
     * @param {(t: Object) => Promise<void>} cambio - Lo que hace la otra transacción.
     * @returns {Promise<string|null>} El error del checkout, o null si vendió.
     */
    const comprarMientrasCambia = async (bloqueada, items, etiqueta, cambio) => {
      // El total se cotiza antes, fuera de la carrera.
      const { totales } = await cotizador.cotizar({ items, medioPago: "transferencia" });
      const otra = await db.sequelize.transaction();
      await db.sequelize.query("SELECT id FROM variantes WHERE id = :id FOR UPDATE", {
        transaction: otra,
        replacements: { id: bloqueada.id },
      });
      const compra = errorDe(async () => {
        const pedido = await checkoutTransferencia.crearPedido({
          items,
          cliente: {
            nombre: `Prueba ${etiqueta}`,
            email: `sets-${etiqueta}@ejemplo.test`,
            telefono: "358 400-0000",
          },
          entrega: { metodo: "retiro" },
          medioPago: "transferencia",
          totalEsperado: totales.total,
        });
        const [{ id }] = await db.sequelize.query("SELECT id FROM pedidos WHERE numero = :n", {
          type: db.sequelize.QueryTypes.SELECT,
          replacements: { n: pedido.numero },
        });
        pedidos.push(id);
      });
      // El checkout ya tomó el cupo, contó (fijó la foto) y espera la variante.
      await new Promise((r) => setTimeout(r, 700));
      await cambio(otra);
      await otra.commit();
      return compra;
    };

    // 8. La dueña saca B de la lista mientras alguien paga un set con B.
    await configurar([a.id, b.id]);
    const [jab3, ext3] = (await combos.obtener(set.productoId, set.id)).partes;
    await a.update({ stock: 10 });
    const antesB8 = await stock(b);
    const error8 = await comprarMientrasCambia(
      set,
      [
        {
          varianteId: set.id,
          cantidad: 1,
          elecciones: [
            { parteId: jab3.id, componentes: [b.id, b.id] },
            { parteId: ext3.id, componentes: [c.id] },
          ],
        },
      ],
      "lista-vieja",
      (otra) =>
        db.sequelize.query(
          "DELETE FROM combo_opciones WHERE parte_id = :parte AND componente_variante_id = :b",
          { transaction: otra, replacements: { parte: jab3.id, b: b.id } }
        )
    );
    exigir(
      error8 !== null && (await stock(b)) === antesB8,
      `8: vendió B con la lista vieja (error ${error8}, B ${antesB8} → ${await stock(b)})`
    );
    console.log(
      `✓ 8: sacar una opción mientras alguien paga: el checkout ve la lista nueva (${error8})`
    );

    // 9. La dueña convierte D en set mientras alguien lo paga como producto común.
    const d = await crear("D", { stock: 10 });
    const error9 = await comprarMientrasCambia(
      d,
      [{ varianteId: d.id, cantidad: 1 }],
      "set-nuevo",
      async (otra) => {
        await db.sequelize.query(
          "INSERT INTO combo_partes (combo_variante_id, nombre, cantidad, orden) VALUES (:d, 'Jabones', 1, 1)",
          { transaction: otra, replacements: { d: d.id } }
        );
        await db.sequelize.query(
          `INSERT INTO combo_opciones (parte_id, componente_variante_id)
             SELECT id, :a FROM combo_partes WHERE combo_variante_id = :d`,
          { transaction: otra, replacements: { a: a.id, d: d.id } }
        );
      }
    );
    exigir(
      error9 !== null && (await stock(d)) === 10,
      `9: vendió como común una variante que ya es set (error ${error9}, D ${await stock(d)})`
    );
    console.log(`✓ 9: convertir en set mientras alguien paga: no se vende como común (${error9})`);
  } catch (error) {
    fallo = error;
  } finally {
    if (pedidos.length > 0) {
      await db.sequelize.query("DELETE FROM emails_pendientes WHERE pedido_id IN (:pedidos)", {
        replacements: { pedidos },
      });
      await db.sequelize.query("DELETE FROM pedido_eventos WHERE pedido_id IN (:pedidos)", {
        replacements: { pedidos },
      });
      await db.sequelize.query("DELETE FROM pedidos WHERE id IN (:pedidos)", {
        replacements: { pedidos },
      });
    }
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
      await db.Variante.destroy({ where: { productoId: ids } });
      await db.Producto.destroy({ where: { id: ids } });
    }
    if (categoria) await categoria.destroy();
    await db.sequelize.close();
  }

  if (fallo) fallar(fallo.message);
  console.log("\nLa venta de sets descuenta lo elegido, lo congela, lo repone y no vende de más.");
})();
