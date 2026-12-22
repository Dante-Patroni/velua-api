/**
 * Prueba con MySQL real del envío por Correo en el checkout de la tienda
 * (claude/diseno-e1-tienda-correo.md). El Correo es un servidor falso (fetch
 * inyectado en el cliente): nunca se llama al Correo desde una prueba.
 *
 * 1. A domicilio: el pedido se crea con el precio del Correo; en la base queda como un
 *    envío sin zona, con `envio_origen = correo`, el tipo, la provincia (letra) y el CP
 *    que se cotizaron (D5), y el stock baja. El peso sale de la base (`peso_gramos`,
 *    leído también dentro de la transacción).
 * 2. A sucursal: el CP que se cotiza es el de la sucursal en la lista del Correo (M1),
 *    y el pedido guarda su código. El detalle del panel lo muestra.
 * 3. Caché: el mismo carrito al mismo destino no vuelve a llamar a /rates (C4).
 * 4. C2: si el peso cambia entre la cotización y el bloqueo, TOTAL_CAMBIO, sin pedido
 *    y sin tocar el stock. Y el Correo nunca se llama con la transacción abierta.
 *
 * Crea y borra sus filas (categoría, producto, variante y pedidos), con una marca.
 *
 *   node scripts/probar-envio-correo.js
 *
 * Termina con código 1 si algo no se cumple, así puede correr en el CI.
 */
require("dotenv").config();

const { exigirEntornoDeDesarrollo, exigirBaseLocal } = require("../src/config/soloDesarrollo");

const NOMBRE = "Prueba del envío por Correo en el checkout";

/**
 * @description Corta la prueba con un mensaje y código de error.
 * @param {string} mensaje - Qué falló.
 * @returns {never}
 */
const fallar = (mensaje) => {
  console.error(`\n✗ ${mensaje}`);
  process.exit(1);
};

// Crea y borra pedidos y productos: nunca contra una base real.
try {
  exigirEntornoDeDesarrollo(NOMBRE);
  exigirBaseLocal(NOMBRE);
} catch (error) {
  fallar(error.message);
}

const db = require("../src/models");
const SequelizeCotizacionRepository = require("../src/repositories/sequelize/SequelizeCotizacionRepository");
const SequelizePedidoRepository = require("../src/repositories/sequelize/SequelizePedidoRepository");
const { CheckoutService } = require("../src/services/CheckoutService");
const { Cotizador } = require("../src/services/cotizador");
const { PedidoAdminService } = require("../src/services/PedidoAdminService");
const { ClienteMiCorreo } = require("../src/services/envios/clienteMiCorreo");
const { EnvioCorreoService } = require("../src/services/envios/EnvioCorreoService");
const { PresupuestoCorreo } = require("../src/services/envios/presupuestoCorreo");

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

/**
 * @description Respuesta de fetch con un cuerpo JSON.
 * @param {Object} cuerpo - Lo que responde.
 * @returns {Response} La respuesta.
 */
const json = (cuerpo) =>
  new Response(JSON.stringify(cuerpo), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/**
 * @description Servidor falso de MiCorreo: token, tarifas ($5.754 a domicilio y $4.980
 * a sucursal, Clásico) y una sucursal en la provincia B. Anota cada llamada.
 * @param {string[]} orden - Dónde anotar «correo» en cada llamada a /rates (C2).
 * @returns {{fetch: Function, llamadas: Object[]}} El fetch y el registro.
 */
const correoFalso = (orden) => {
  const llamadas = [];
  /**
   * @description El fetch falso: responde según la ruta y anota la llamada.
   * @param {string} url - URL pedida.
   * @param {Object} opciones - Opciones de fetch.
   * @returns {Promise<Response>} La respuesta.
   */
  const responder = (url, opciones) => {
    const ruta = new URL(url).pathname.replace("/micorreo/v1", "");
    const cuerpo = opciones.body ? JSON.parse(opciones.body) : null;
    llamadas.push({ ruta, cuerpo });
    if (ruta === "/token") {
      return json({ token: "aaa.bbb.ccc", expires: "2099-01-01 00:00:00" });
    }
    if (ruta === "/rates") {
      orden.push("correo");
      const tipo = cuerpo.deliveredType;
      return json({
        customerId: "0000000000",
        validTo: "2099-01-01T00:00:00.000-03:00",
        rates: [
          {
            deliveredType: tipo,
            productType: "CP",
            productName: "Clasico",
            price: tipo === "D" ? "5754.00" : "4980.00",
            deliveryTimeMin: "2",
            deliveryTimeMax: "5",
          },
        ],
      });
    }
    if (ruta === "/agencies") {
      return json([
        {
          code: "B0123",
          name: "La Plata Centro",
          status: "ACTIVE",
          services: { pickupAvailability: true },
          location: {
            address: {
              streetName: "Calle 7",
              streetNumber: "100",
              locality: "La Plata",
              provinceCode: "B",
              postalCode: "B1900ABC",
            },
          },
        },
      ]);
    }
    return new Response("", { status: 404 });
  };
  return { fetch: (url, opciones) => Promise.resolve(responder(url, opciones)), llamadas };
};

(async () => {
  const marca = `prueba-correo-${Date.now()}`;
  const pedidos = [];
  let categoria = null;
  let producto = null;
  let fallo = null;

  try {
    categoria = await db.Categoria.create({
      nombre: `Correo ${marca}`,
      slug: `${marca}-cat`,
      orden: 0,
      activa: true,
    });
    producto = await db.Producto.create({
      categoriaId: categoria.id,
      nombre: `Lavanda ${marca}`,
      slug: `${marca}-lavanda`,
      activo: true,
      destacado: false,
    });
    const variante = await db.Variante.create({
      productoId: producto.id,
      nombre: "100 g",
      precio: "8500.00",
      stock: 10,
      activa: true,
      pesoGramos: 100,
    });
    const stock = async () => (await db.Variante.findByPk(variante.id)).stock;

    const orden = [];
    const correo = correoFalso(orden);
    const cliente = new ClienteMiCorreo({
      config: {
        habilitado: true,
        urlBase: "https://correo-falso.invalid/micorreo/v1",
        customerId: "0000000000",
        cpOrigen: "5800",
        usuario: "usuario-de-prueba",
        password: "clave-de-prueba",
      },
      fetch: correo.fetch,
    });
    const envioCorreo = new EnvioCorreoService({ cliente, presupuesto: new PresupuestoCorreo() });
    const cotizadorPrevio = new Cotizador(new SequelizeCotizacionRepository(db), { envioCorreo });

    // El repositorio del pedido anota cuándo empieza cada transacción (C2).
    const repositorio = new SequelizePedidoRepository(db);
    const transaccion = repositorio.transaccion.bind(repositorio);
    repositorio.transaccion = (trabajo) => {
      orden.push("transaccion");
      return transaccion(trabajo);
    };
    /**
     * @description El checkout con el cotizador previo que se le pase.
     * @param {Object} previo - Cotizador previo.
     * @returns {CheckoutService} El servicio.
     */
    const checkout = (previo) =>
      new CheckoutService(
        repositorio,
        { envioCorreoTienda: true },
        undefined,
        null,
        { error: () => {} },
        {
          cotizadorPrevio: previo,
        }
      );

    /**
     * @description Pedido de 2 unidades con la entrega que se le pase.
     * @param {Object} entrega - La entrega.
     * @param {string} totalEsperado - El total que vio la clienta.
     * @returns {Object} La entrada del checkout.
     */
    const entrada = (entrega, totalEsperado) => ({
      items: [{ varianteId: variante.id, cantidad: 2 }],
      cliente: {
        nombre: "Prueba Correo",
        email: `${marca}@ejemplo.test`,
        telefono: "358 400-0000",
      },
      entrega,
      medioPago: "mercadopago",
      totalEsperado,
    });

    // 1. A domicilio
    const r1 = await checkout(cotizadorPrevio).crearPedido(
      entrada(
        {
          metodo: "correo",
          correo: { tipo: "domicilio", provincia: "X", cp: "5000" },
          direccion: { calle: "Av. Colón", numero: "1250", ciudad: "Córdoba" },
        },
        "22754.00"
      )
    );
    const [p1] = await db.sequelize.query(
      `SELECT id, metodo_entrega, zona_envio_id, envio_origen, envio_tipo, envio_sucursal,
              direccion_calle, direccion_provincia, direccion_cp, costo_envio, total
         FROM pedidos WHERE numero = :numero`,
      { replacements: { numero: r1.numero }, type: db.sequelize.QueryTypes.SELECT }
    );
    pedidos.push(p1.id);
    exigir(
      p1.metodo_entrega === "envio" &&
        p1.zona_envio_id === null &&
        p1.envio_origen === "correo" &&
        p1.envio_tipo === "domicilio" &&
        p1.envio_sucursal === null &&
        p1.direccion_calle === "Av. Colón" &&
        p1.direccion_provincia === "X" &&
        p1.direccion_cp === "5000" &&
        p1.costo_envio === "5754.00" &&
        p1.total === "22754.00",
      `1: el pedido quedó mal: ${JSON.stringify(p1)}`
    );
    exigir((await stock()) === 8, `1: el stock no bajó a 8 (${await stock()})`);
    const tarifa1 = correo.llamadas.find((l) => l.ruta === "/rates");
    exigir(
      tarifa1.cuerpo.postalCodeDestination === "5000" &&
        tarifa1.cuerpo.deliveredType === "D" &&
        tarifa1.cuerpo.dimensions.weight === 1000 &&
        tarifa1.cuerpo.dimensions.length === 13,
      `1: se cotizó otra cosa: ${JSON.stringify(tarifa1.cuerpo)}`
    );
    exigir(orden.join(",") === "correo,transaccion", `1/C2: orden ${orden.join(",")}`);
    console.log(
      "✓ 1: a domicilio, el pedido guarda el precio del Correo y cómo se cotizó; el stock baja"
    );
    console.log("✓ C2: el Correo se llamó antes de abrir la transacción, y no adentro");

    // 2. A sucursal
    orden.length = 0;
    const r2 = await checkout(cotizadorPrevio).crearPedido(
      entrada(
        { metodo: "correo", correo: { tipo: "sucursal", provincia: "B", sucursal: "B0123" } },
        "21980.00"
      )
    );
    const [p2] = await db.sequelize.query(
      `SELECT id, envio_tipo, envio_sucursal, direccion_calle, direccion_provincia, direccion_cp, costo_envio
         FROM pedidos WHERE numero = :numero`,
      { replacements: { numero: r2.numero }, type: db.sequelize.QueryTypes.SELECT }
    );
    pedidos.push(p2.id);
    exigir(
      p2.envio_tipo === "sucursal" &&
        p2.envio_sucursal === "B0123" &&
        p2.direccion_calle === null &&
        p2.direccion_provincia === "B" &&
        p2.direccion_cp === "1900" &&
        p2.costo_envio === "4980.00",
      `2: el pedido a sucursal quedó mal: ${JSON.stringify(p2)}`
    );
    const tarifa2 = correo.llamadas.filter((l) => l.ruta === "/rates").at(-1);
    exigir(
      tarifa2.cuerpo.postalCodeDestination === "B1900ABC" && tarifa2.cuerpo.deliveredType === "S",
      `2: no se cotizó el CP de la sucursal: ${JSON.stringify(tarifa2.cuerpo)}`
    );
    const detalle = await new PedidoAdminService(repositorio).detalle(p2.id);
    exigir(
      JSON.stringify(detalle.entrega.correo) ===
        JSON.stringify({ tipo: "sucursal", sucursal: "B0123" }) && detalle.entrega.zona === null,
      `2: el detalle del panel no muestra la sucursal: ${JSON.stringify(detalle.entrega)}`
    );
    console.log(
      "✓ 2: a sucursal, se cotiza el CP de la sucursal (M1) y el panel muestra su código"
    );

    // 3. Caché
    const antes = correo.llamadas.filter((l) => l.ruta === "/rates").length;
    const otra = await cotizadorPrevio.cotizar({
      items: [{ varianteId: variante.id, cantidad: 2 }],
      correo: { tipo: "domicilio", provincia: "X", cp: "5000" },
      canalEnvio: "tienda",
    });
    exigir(
      otra.totales.costoEnvio === "5754.00" &&
        correo.llamadas.filter((l) => l.ruta === "/rates").length === antes,
      "3: el mismo carrito al mismo destino volvió a llamar a /rates"
    );
    console.log("✓ 3: el mismo paquete al mismo destino sale de la caché, sin llamar al Correo");

    // 4. El peso cambia entre la cotización y el bloqueo
    const stockAntes = await stock();
    const pedidosAntes = await db.Pedido.count({
      where: { clienteEmail: `${marca}@ejemplo.test` },
    });
    const conCambio = {
      cotizar: async (pedido) => {
        const r = await cotizadorPrevio.cotizar(pedido);
        await db.Variante.update({ pesoGramos: 600 }, { where: { id: variante.id } });
        return r;
      },
    };
    const error4 = await errorDe(() =>
      checkout(conCambio).crearPedido(
        entrada(
          {
            metodo: "correo",
            correo: { tipo: "domicilio", provincia: "X", cp: "5000" },
            direccion: { calle: "Av. Colón", numero: "1250", ciudad: "Córdoba" },
          },
          "22754.00"
        )
      )
    );
    exigir(error4 === "TOTAL_CAMBIO", `4: con otro peso adentro no dio TOTAL_CAMBIO (${error4})`);
    exigir((await stock()) === stockAntes, "4: tocó el stock");
    exigir(
      (await db.Pedido.count({ where: { clienteEmail: `${marca}@ejemplo.test` } })) ===
        pedidosAntes,
      "4: creó un pedido"
    );
    console.log(
      "✓ 4: si el peso cambia entre la cotización y el bloqueo, TOTAL_CAMBIO sin pedido ni stock"
    );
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
      await db.sequelize.query("DELETE FROM pedido_items WHERE pedido_id IN (:pedidos)", {
        replacements: { pedidos },
      });
      await db.sequelize.query("DELETE FROM pedidos WHERE id IN (:pedidos)", {
        replacements: { pedidos },
      });
    }
    if (producto) {
      await db.Variante.destroy({ where: { productoId: producto.id } });
      await producto.destroy();
    }
    if (categoria) await categoria.destroy();
    await db.sequelize.close();
  }

  if (fallo) fallar(fallo.message);
  console.log("\nEl envío por Correo en el checkout cumple D1, D5, M1, C2 y C4 contra MySQL.");
})();
