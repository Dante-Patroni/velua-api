const { Cotizador, AVISOS, TOPE_POR_VARIANTE, imagenPrincipal } = require("../../src/services/cotizador");

/**
 * Variante como la devuelve el repositorio, con su producto.
 */
const variante = (cambios = {}) => ({
  id: 1,
  nombre: "100 g",
  precio: "8500.00",
  // null: sin oferta. undefined sería «el repositorio no lo trajo» y corta la cotización.
  precioAnterior: null,
  stock: 20,
  activa: true,
  esSet: false,
  productoId: 1,
  producto: {
    id: 1,
    nombre: "Éclat Noir",
    slug: "eclat-noir",
    activo: true,
    disponibleDesde: null,
    categoriaVisible: true,
  },
  ...cambios,
});

const zona = (cambios = {}) => ({
  id: 1,
  nombre: "Provincia de Córdoba",
  costo: "6500.00",
  demoraTexto: "2 a 4 días hábiles",
  activa: true,
  ...cambios,
});

/**
 * Repositorio simulado a partir de las variantes y zonas que se le pasen.
 */
const repositorioCon = (variantes, zonas = []) => ({
  buscarVariantes: jest.fn(async (ids) => variantes.filter((v) => ids.includes(v.id))),
  buscarZonaEnvio: jest.fn(async (id) => zonas.find((z) => z.id === id) ?? null),
  listarZonasEnvio: jest.fn(async () => zonas),
});

describe("Cotizador", () => {
  describe("validación del carrito", () => {
    const servicio = new Cotizador(repositorioCon([variante()]));

    it("rechaza un carrito vacío", async () => {
      await expect(servicio.cotizar({ items: [] })).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza una cantidad de cero o negativa", async () => {
      await expect(servicio.cotizar({ items: [{ varianteId: 1, cantidad: 0 }] })).rejects.toThrow(
        "DATOS_INVALIDOS"
      );
      await expect(servicio.cotizar({ items: [{ varianteId: 1, cantidad: -3 }] })).rejects.toThrow(
        "DATOS_INVALIDOS"
      );
    });

    it("rechaza una cantidad con decimales", async () => {
      await expect(servicio.cotizar({ items: [{ varianteId: 1, cantidad: 2.5 }] })).rejects.toThrow(
        "DATOS_INVALIDOS"
      );
    });

    it("rechaza la misma variante dos veces", async () => {
      // Dos lineas de lo mismo darian un subtotal correcto pero un carrito confuso
      await expect(
        servicio.cotizar({
          items: [
            { varianteId: 1, cantidad: 1 },
            { varianteId: 1, cantidad: 2 },
          ],
        })
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("indica el índice del ítem que falla", async () => {
      // La clave va como arreglo: toHaveProperty leeria los corchetes como
      // acceso a un arreglo y buscaria en el lugar equivocado
      expect.assertions(1);

      await servicio
        .cotizar({
          items: [
            { varianteId: 1, cantidad: 1 },
            { varianteId: 2, cantidad: 0 },
          ],
        })
        .catch((e) => {
          expect(e.details).toHaveProperty(["items[1].cantidad"]);
        });
    });

    describe("productos próximamente", () => {
      const HOY = "2026-10-17";
      const conFecha = (fecha, cambios = {}) =>
        variante({ producto: { ...variante().producto, disponibleDesde: fecha }, ...cambios });
      const otra = variante({ id: 2, nombre: "200 g" });
      const items = [
        { varianteId: 1, cantidad: 1 },
        { varianteId: 2, cantidad: 1 },
      ];
      const cotizadorCon = (variantes, hoy = () => HOY) =>
        new Cotizador(repositorioCon(variantes), { hoy });

      it("quita el producto con fecha futura y avisa PROXIMAMENTE", async () => {
        const r = await cotizadorCon([conFecha("2026-11-05"), otra]).cotizar({ items });

        expect(r.items.map((i) => i.varianteId)).toEqual([2]);
        expect(r.avisos).toEqual([
          {
            varianteId: 1,
            motivo: AVISOS.PROXIMAMENTE,
            producto: "Éclat Noir",
            disponibleDesde: "2026-11-05",
          },
        ]);
      });

      it("rechaza el carrito si el único producto todavía no se vende", async () => {
        await expect(
          cotizadorCon([conFecha("2026-11-05")]).cotizar({
            items: [{ varianteId: 1, cantidad: 1 }],
          })
        ).rejects.toThrow("CARRITO_SIN_ITEMS_VALIDOS");
      });

      it("vende desde el mismo día de la fecha", async () => {
        const r = await cotizadorCon([conFecha(HOY), otra]).cotizar({ items });

        expect(r.items).toHaveLength(2);
        expect(r.avisos).toEqual([]);
      });

      it("avisa PROXIMAMENTE antes que SIN_STOCK", async () => {
        const r = await cotizadorCon([conFecha("2026-11-05", { stock: 0 }), otra]).cotizar({
          items,
        });

        expect(r.avisos.map((a) => a.motivo)).toEqual([AVISOS.PROXIMAMENTE]);
      });

      it("no vende si la fecha es inválida (falla segura)", async () => {
        const r = await cotizadorCon([conFecha("2026-02-31"), otra]).cotizar({ items });

        expect(r.avisos.map((a) => a.motivo)).toEqual([AVISOS.PROXIMAMENTE]);
      });

      it("rechaza la cotización si el repositorio no trajo la fecha", async () => {
        const sinCampo = variante({
          producto: { id: 1, nombre: "Éclat Noir", slug: "eclat-noir", activo: true },
        });

        await expect(cotizadorCon([sinCampo, otra]).cotizar({ items })).rejects.toThrow(
          "DATOS_DE_VENTA_INCOMPLETOS"
        );
      });

      it("calcula la fecha de hoy una sola vez por carrito", async () => {
        const hoy = jest.fn(() => HOY);

        await cotizadorCon([conFecha(HOY), otra], hoy).cotizar({ items });

        expect(hoy).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("el precio sale de la base, no del carrito", () => {
    it("ignora cualquier precio que venga en el ítem", async () => {
      // Si el precio viniera del cliente, cualquiera podria comprar a cero
      const servicio = new Cotizador(repositorioCon([variante({ precio: "8500.00" })]));

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 2, precio: "1.00", subtotal: "2.00" }],
      });

      expect(r.items[0].precioUnitario).toBe("8500.00");
      expect(r.totales.subtotal).toBe("17000.00");
    });
  });

  describe("subtotal", () => {
    it("suma precio por cantidad de cada línea", async () => {
      const servicio = new Cotizador(
        repositorioCon([
          variante({ id: 1, precio: "8500.00" }),
          variante({
            id: 2,
            precio: "5500.00",
            producto: {
              id: 2,
              nombre: "Velours",
              slug: "velours",
              activo: true,
              disponibleDesde: null,
              categoriaVisible: true,
            },
          }),
        ])
      );

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 3 },
          { varianteId: 2, cantidad: 2 },
        ],
      });

      expect(r.totales.subtotal).toBe("36500.00");
      expect(r.items[0].subtotal).toBe("25500.00");
      expect(r.items[1].subtotal).toBe("11000.00");
    });

    it("conserva los centavos sin error de punto flotante", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ precio: "333.33" })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 3 }] });

      expect(r.totales.subtotal).toBe("999.99");
    });
  });

  describe("descuento por medio de pago", () => {
    it("aplica el porcentaje configurado con transferencia", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        descuentoTransferencia: 10,
      });

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        medioPago: "transferencia",
      });

      expect(r.totales.ajusteMedioPago).toBe("850.00");
      expect(r.totales.total).toBe("7650.00");
    });

    it("no descuenta con otro medio de pago", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        descuentoTransferencia: 10,
      });

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        medioPago: "mercadopago",
      });

      expect(r.totales.ajusteMedioPago).toBe("0.00");
    });

    it("no descuenta si no se eligió medio de pago", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        descuentoTransferencia: 10,
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(r.totales.ajusteMedioPago).toBe("0.00");
    });

    it("no descuenta si el porcentaje no está configurado", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]));

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        medioPago: "transferencia",
      });

      expect(r.totales.ajusteMedioPago).toBe("0.00");
    });
  });

  /**
   * Premisa de Ofertas del PLAN, decidida con la dueña: un producto en oferta
   * tiene el mismo precio con cualquier medio de pago; el descuento por
   * transferencia o efectivo no se le suma.
   */
  describe("ofertas: el descuento por medio de pago no se suma", () => {
    const enOferta = (cambios = {}) =>
      variante({ id: 2, nombre: "Navidad", precio: "6000.00", precioAnterior: "8000.00", ...cambios });
    const TODO_HABILITADO = { mercadopago: true, transferencia: true, efectivo: true };
    const servicioCon = (variantes, zonas = []) =>
      new Cotizador(repositorioCon(variantes, zonas), {
        descuentoTransferencia: 10,
        descuentoEfectivo: 15,
        mediosDisponibles: TODO_HABILITADO,
      });

    it("un carrito solo con ofertas paga lo mismo con transferencia que con Mercado Pago", async () => {
      const r = await servicioCon([enOferta()]).cotizar({
        items: [{ varianteId: 2, cantidad: 2 }],
        medioPago: "transferencia",
      });

      expect(r.totales.ajusteMedioPago).toBe("0.00");
      expect(r.totales.total).toBe("12000.00");
      expect(r.mediosPago.transferencia.total).toBe(r.mediosPago.mercadopago.total);
    });

    it("en un carrito mixto, descuenta solo sobre lo que no está en oferta", async () => {
      const r = await servicioCon([variante(), enOferta()]).cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
        ],
        medioPago: "transferencia",
      });

      // 8500 sin oferta → 10 % = 850; los 6000 en oferta no descuentan.
      expect(r.totales.subtotal).toBe("14500.00");
      expect(r.totales.ajusteMedioPago).toBe("850.00");
      expect(r.totales.total).toBe("13650.00");
    });

    it("los totales de cada medio usan la misma regla (también el efectivo del panel)", async () => {
      const r = await servicioCon([variante(), enOferta()]).cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
        ],
        incluirEfectivo: true,
      });

      expect(r.mediosPago).toEqual({
        mercadopago: { disponible: true, total: "14500.00" },
        transferencia: { disponible: true, total: "13650.00" },
        efectivo: { disponible: true, total: "13225.00" },
      });
    });

    it.each([
      ["sin precio anterior", { precioAnterior: null }],
      ["con precio anterior igual al actual", { precioAnterior: "6000.00" }],
      ["con precio anterior menor al actual", { precioAnterior: "5000.00" }],
    ])("una variante %s no cuenta como oferta: descuenta", async (_caso, cambios) => {
      const r = await servicioCon([enOferta(cambios)]).cotizar({
        items: [{ varianteId: 2, cantidad: 1 }],
        medioPago: "transferencia",
      });

      expect(r.totales.ajusteMedioPago).toBe("600.00");
    });

    it("el envío gratis se decide sobre lo que efectivamente se paga", async () => {
      // Umbral 12000: con la oferta sin descuento, 12000 llega; si se descontara, no.
      const servicio = new Cotizador(
        repositorioCon([enOferta()], [zona({ id: 1, costo: "6500.00" })]),
        { descuentoTransferencia: 10, umbralEnvioGratis: "12000" }
      );

      const r = await servicio.cotizar({
        items: [{ varianteId: 2, cantidad: 2 }],
        zonaEnvioId: 1,
        medioPago: "transferencia",
      });

      expect(r.totales.costoEnvio).toBe("0.00");
      expect(r.totales.total).toBe("12000.00");
    });
  });

  describe("medios de pago disponibles", () => {
    const DOS_MEDIOS = { mercadopago: true, transferencia: true };

    it("sin configuración, informa los dos medios como no disponibles", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), { descuentoTransferencia: 10 });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(r.mediosPago).toEqual({
        mercadopago: { disponible: false, total: null },
        transferencia: { disponible: false, total: null },
      });
    });

    it("solo un true explícito habilita un medio", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        mediosDisponibles: { mercadopago: "true", transferencia: 1 },
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(r.mediosPago.mercadopago.disponible).toBe(false);
      expect(r.mediosPago.transferencia.disponible).toBe(false);
    });

    it("da el total de cada medio, sea cual sea el medio elegido", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        descuentoTransferencia: 10,
        mediosDisponibles: DOS_MEDIOS,
      });

      for (const medioPago of [undefined, "mercadopago", "transferencia"]) {
        const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], medioPago });

        expect(r.mediosPago).toEqual({
          mercadopago: { disponible: true, total: "8500.00" },
          transferencia: { disponible: true, total: "7650.00" },
        });
      }
    });

    it("cada medio lleva su propio envío: el descuento puede dejarlo sin envío gratis", async () => {
      // 8500 con Mercado Pago llega al umbral (envío gratis). Con transferencia
      // baja a 7650 y paga el envío: la diferencia no es solo el descuento.
      const repositorio = repositorioCon([variante()], [zona()]);
      const servicio = new Cotizador(repositorio, {
        descuentoTransferencia: 10,
        umbralEnvioGratis: "8000.00",
        mediosDisponibles: DOS_MEDIOS,
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], zonaEnvioId: 1 });

      expect(r.mediosPago.mercadopago.total).toBe("8500.00");
      expect(r.mediosPago.transferencia.total).toBe("14150.00");
      // La zona se busca una sola vez para todos los medios.
      expect(repositorio.buscarZonaEnvio).toHaveBeenCalledTimes(1);
    });

    it("el total del medio elegido coincide con el de totales", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]), {
        descuentoTransferencia: 10,
        mediosDisponibles: DOS_MEDIOS,
      });

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 2 }],
        zonaEnvioId: 1,
        medioPago: "transferencia",
      });

      expect(r.mediosPago.transferencia.total).toBe(r.totales.total);
    });

    it("un medio no disponible no trae total, aunque haya descuento configurado", async () => {
      const servicio = new Cotizador(repositorioCon([variante()]), {
        descuentoTransferencia: 10,
        mediosDisponibles: { mercadopago: true },
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(r.mediosPago.mercadopago).toEqual({ disponible: true, total: "8500.00" });
      expect(r.mediosPago.transferencia).toEqual({ disponible: false, total: null });
    });
  });

  // Venta en persona (t27). El efectivo existe solo en el panel: la tienda no lo
  // ve aunque esté configurado y habilitado. Lo único que lo suma es pedirlo con
  // incluirEfectivo: true, y eso lo hace solo la ruta del panel.
  describe("efectivo, solo para el panel", () => {
    const TODO_HABILITADO = { mercadopago: true, transferencia: true, efectivo: true };
    const configurado = (cambios = {}) =>
      new Cotizador(repositorioCon([variante()], [zona()]), {
        descuentoTransferencia: 10,
        descuentoEfectivo: 15,
        mediosDisponibles: TODO_HABILITADO,
        ...cambios,
      });

    it("una cotización pública nunca lo incluye, aunque esté configurado y habilitado", async () => {
      const r = await configurado().cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(Object.keys(r.mediosPago)).toEqual(["mercadopago", "transferencia"]);
    });

    it("solo un true explícito lo incluye", async () => {
      for (const incluirEfectivo of ["true", 1, {}, null, undefined, false]) {
        const r = await configurado().cotizar({
          items: [{ varianteId: 1, cantidad: 1 }],
          incluirEfectivo,
        });

        expect(r.mediosPago).not.toHaveProperty("efectivo");
      }
    });

    it("pedido desde el panel, suma el efectivo con su propio descuento", async () => {
      const r = await configurado().cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        incluirEfectivo: true,
      });

      expect(r.mediosPago).toEqual({
        mercadopago: { disponible: true, total: "8500.00" },
        transferencia: { disponible: true, total: "7650.00" },
        efectivo: { disponible: true, total: "7225.00" },
      });
    });

    it("elegido desde el panel, descuenta en los totales", async () => {
      const r = await configurado().cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        medioPago: "efectivo",
        incluirEfectivo: true,
      });

      expect(r.totales.ajusteMedioPago).toBe("1275.00");
      expect(r.totales.total).toBe("7225.00");
      expect(r.mediosPago.efectivo.total).toBe(r.totales.total);
    });

    it("elegido sin el pedido del panel, no descuenta", async () => {
      const r = await configurado().cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        medioPago: "efectivo",
      });

      expect(r.totales.ajusteMedioPago).toBe("0.00");
      expect(r.totales.total).toBe("8500.00");
    });

    it("deshabilitado, aparece como no disponible y sin total", async () => {
      const r = await configurado({
        mediosDisponibles: { mercadopago: true, transferencia: true },
      }).cotizar({ items: [{ varianteId: 1, cantidad: 1 }], incluirEfectivo: true });

      expect(r.mediosPago.efectivo).toEqual({ disponible: false, total: null });
    });

    it("lleva su propio envío: el descuento puede dejarlo sin envío gratis", async () => {
      const r = await configurado({ umbralEnvioGratis: "8000.00" }).cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        zonaEnvioId: 1,
        incluirEfectivo: true,
      });

      // 8500 llega al umbral; con 15 % baja a 7225 y paga los 6500 de envío.
      expect(r.mediosPago.mercadopago.total).toBe("8500.00");
      expect(r.mediosPago.efectivo.total).toBe("13725.00");
    });

    it("sin descuento configurado, el efectivo cuesta lo mismo que la lista", async () => {
      const r = await configurado({ descuentoEfectivo: undefined }).cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        incluirEfectivo: true,
      });

      expect(r.mediosPago.efectivo.total).toBe("8500.00");
    });
  });

  describe("envío", () => {
    it("sin zona, cotiza como retiro y no cobra envío", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

      expect(r.totales.costoEnvio).toBe("0.00");
      expect(r.envio.modo).toBe("retiro");
    });

    it("cobra la tarifa de la zona elegida", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]));

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        zonaEnvioId: 1,
      });

      expect(r.totales.costoEnvio).toBe("6500.00");
      expect(r.totales.total).toBe("15000.00");
      expect(r.envio.nombre).toBe("Provincia de Córdoba");
    });

    it("rechaza una zona que no existe", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]));

      await expect(
        servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], zonaEnvioId: 99 })
      ).rejects.toThrow("ZONA_INVALIDA");
    });

    it("no cobra envío al llegar al umbral", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]), {
        umbralEnvioGratis: "30000.00",
      });

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 4 }],
        zonaEnvioId: 1,
      });

      expect(r.totales.costoEnvio).toBe("0.00");
      expect(r.envio.gratis).toBe(true);
    });

    it("cobra envío si el descuento baja el monto por debajo del umbral", async () => {
      // Es la razon por la que el envio se calcula DESPUES de los descuentos:
      // si fuera antes, la marca regalaria el envio de un pedido que ya no llega
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]), {
        umbralEnvioGratis: "34000.00",
        descuentoTransferencia: 10,
      });

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 4 }],
        zonaEnvioId: 1,
        medioPago: "transferencia",
      });

      expect(r.totales.subtotal).toBe("34000.00");
      expect(r.totales.ajusteMedioPago).toBe("3400.00");
      expect(r.totales.costoEnvio).toBe("6500.00");
      expect(r.envio.gratis).toBe(false);
    });

    it("sin umbral configurado, el envío nunca es gratis", async () => {
      const servicio = new Cotizador(repositorioCon([variante()], [zona()]));

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 10 }],
        zonaEnvioId: 1,
      });

      expect(r.totales.costoEnvio).toBe("6500.00");
    });
  });

  describe("disponibilidad", () => {
    it("con detalle interno, avisa y saca una variante que no existe", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ id: 1 })]));

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 99, cantidad: 1 },
        ],
        detalleInterno: true,
      });

      expect(r.items).toHaveLength(1);
      expect(r.avisos).toEqual([{ varianteId: 99, motivo: AVISOS.VARIANTE_INEXISTENTE }]);
    });

    it("con detalle interno, avisa y saca una variante desactivada, con su nombre", async () => {
      const servicio = new Cotizador(
        repositorioCon([variante({ id: 1 }), variante({ id: 2, activa: false })])
      );

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
        ],
        detalleInterno: true,
      });

      expect(r.items).toHaveLength(1);
      expect(r.avisos).toEqual([
        { varianteId: 2, motivo: AVISOS.VARIANTE_INACTIVA, producto: "Éclat Noir" },
      ]);
    });

    it("con detalle interno, avisa y saca una variante de un producto despublicado", async () => {
      const servicio = new Cotizador(
        repositorioCon([
          variante({ id: 1 }),
          variante({
            id: 2,
            producto: { id: 2, nombre: "Velours", slug: "velours", activo: false },
          }),
        ])
      );

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
        ],
        detalleInterno: true,
      });

      expect(r.items).toHaveLength(1);
      expect(r.avisos).toEqual([
        { varianteId: 2, motivo: AVISOS.PRODUCTO_INACTIVO, producto: "Velours" },
      ]);
    });

    it("avisa y saca una variante sin stock", async () => {
      const servicio = new Cotizador(
        repositorioCon([variante({ id: 1 }), variante({ id: 2, stock: 0 })])
      );

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
        ],
      });

      expect(r.items).toHaveLength(1);
      expect(r.avisos[0].motivo).toBe(AVISOS.SIN_STOCK);
    });

    it("falla si no queda ningún ítem vendible", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ stock: 0 })]));

      await expect(servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] })).rejects.toThrow(
        "CARRITO_SIN_ITEMS_VALIDOS"
      );
    });
  });

  describe("límites de cantidad", () => {
    it("ajusta al stock disponible y avisa cuánto queda", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ stock: 3 })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 8 }] });

      expect(r.items[0].cantidad).toBe(3);
      expect(r.avisos[0].motivo).toBe(AVISOS.AJUSTADO_POR_STOCK);
      expect(r.avisos[0].pedida).toBe(8);
      expect(r.avisos[0].disponible).toBe(3);
    });

    it("avisa una sola vez cuando los dos límites recortan", async () => {
      // Pide 50, hay 12 y el tope es 10: dos avisos se contradirian entre si
      const servicio = new Cotizador(repositorioCon([variante({ stock: 12 })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 50 }] });

      expect(r.items[0].cantidad).toBe(10);
      expect(r.avisos).toHaveLength(1);
      expect(r.avisos[0].motivo).toBe(AVISOS.AJUSTADO_POR_TOPE);
    });

    it("ajusta al tope comercial aunque haya stock de sobra", async () => {
      // El stock es un hecho; el tope es una decision de la marca. Un pedido de
      // cincuenta unidades es mayorista y se habla por WhatsApp.
      const servicio = new Cotizador(repositorioCon([variante({ stock: 100 })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 50 }] });

      expect(r.items[0].cantidad).toBe(TOPE_POR_VARIANTE);
      expect(r.avisos[0].motivo).toBe(AVISOS.AJUSTADO_POR_TOPE);
      expect(r.avisos[0].maximo).toBe(TOPE_POR_VARIANTE);
    });

    it("el stock manda cuando es menor que el tope", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ stock: 4 })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 50 }] });

      expect(r.items[0].cantidad).toBe(4);
      expect(r.avisos[0].motivo).toBe(AVISOS.AJUSTADO_POR_STOCK);
    });

    it("el subtotal usa la cantidad ajustada, no la pedida", async () => {
      const servicio = new Cotizador(repositorioCon([variante({ stock: 2 })]));

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 9 }] });

      expect(r.totales.subtotal).toBe("17000.00");
    });
  });

  describe("cotizar no modifica nada", () => {
    it("no toca el stock de las variantes", async () => {
      const repositorio = repositorioCon([variante({ stock: 20 })]);
      const servicio = new Cotizador(repositorio);

      await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 5 }] });

      // El repositorio de cotizacion es de solo lectura: no expone escrituras
      expect(Object.keys(repositorio)).toEqual([
        "buscarVariantes",
        "buscarZonaEnvio",
        "listarZonasEnvio",
      ]);
    });

    it("busca todas las variantes en una sola consulta", async () => {
      const repositorio = repositorioCon([
        variante({ id: 1 }),
        variante({ id: 2 }),
        variante({ id: 3 }),
      ]);
      const servicio = new Cotizador(repositorio);

      await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 1 },
          { varianteId: 3, cantidad: 1 },
        ],
      });

      expect(repositorio.buscarVariantes).toHaveBeenCalledTimes(1);
      expect(repositorio.buscarVariantes).toHaveBeenCalledWith([1, 2, 3]);
    });
  });

  describe("listarZonasEnvio", () => {
    it("devuelve los costos como cadena", async () => {
      const servicio = new Cotizador(repositorioCon([], [zona()]));

      const zonas = await servicio.listarZonasEnvio();

      expect(zonas[0].costo).toBe("6500.00");
      expect(typeof zonas[0].costo).toBe("string");
    });

    it("no expone campos internos de la zona", async () => {
      const servicio = new Cotizador(repositorioCon([], [zona()]));

      const [z] = await servicio.listarZonasEnvio();

      expect(z).not.toHaveProperty("activa");
      expect(z).not.toHaveProperty("orden");
    });
  });

  describe("imagen de los ítems cotizados", () => {
  /**
   * @description Variante cuyo producto trae las imágenes dadas.
   * @param {Array<Object>} imagenes - Imágenes del producto, como las trae el repositorio.
   * @returns {Object} Variante con su producto y sus imágenes.
   */
  const conImagenes = (imagenes) => variante({ producto: { ...variante().producto, imagenes } });

  it("devuelve la imagen de menor orden aunque lleguen desordenadas", async () => {
    const servicio = new Cotizador(
      repositorioCon([
        conImagenes([
          { url: "https://res.cloudinary.com/velua/segunda.jpg", alt: "Segunda", orden: 1 },
          { url: "https://res.cloudinary.com/velua/principal.jpg", alt: "Principal", orden: 0 },
        ]),
      ])
    );

    const { items } = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

    expect(items[0].imagen).toEqual({
      url: "https://res.cloudinary.com/velua/principal.jpg",
      alt: "Principal",
    });
  });

  it("devuelve null si el producto no tiene fotos", async () => {
    const servicio = new Cotizador(repositorioCon([conImagenes([])]));

    const { items } = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

    expect(items[0].imagen).toBeNull();
  });

  it("devuelve null si las imágenes no vinieron en la consulta, como al crear pedidos", async () => {
    const servicio = new Cotizador(repositorioCon([variante()]));

    const { items } = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }] });

    expect(items[0].imagen).toBeNull();
  });

  it("no expone el orden ni deja alt sin definir", () => {
    const producto = { imagenes: [{ url: "https://res.cloudinary.com/velua/a.jpg", orden: 0 }] };

    expect(imagenPrincipal(producto)).toEqual({
      url: "https://res.cloudinary.com/velua/a.jpg",
      alt: null,
    });
  });

  it("no modifica el orden de las imágenes recibidas", () => {
    const producto = {
      imagenes: [
        { url: "https://res.cloudinary.com/velua/b.jpg", alt: "B", orden: 1 },
        { url: "https://res.cloudinary.com/velua/a.jpg", alt: "A", orden: 0 },
      ],
    };

    imagenPrincipal(producto);

    expect(producto.imagenes[0].orden).toBe(1);
  });
});
});

describe("Cotizador: avisos públicos (sin detalle interno)", () => {
  const SECRETO = "Lanzamiento de Invierno";
  const productoSecreto = (cambios) => ({
    id: 2,
    nombre: SECRETO,
    slug: "secreto",
    activo: true,
    disponibleDesde: null,
    categoriaVisible: true,
    ...cambios,
  });

  // Un mismo carrito (una variante vendible y otra que no), en los tres casos que
  // la tienda no tiene que poder distinguir.
  const escenarios = {
    "no existe": [variante({ id: 1 })],
    "variante inactiva": [
      variante({ id: 1 }),
      variante({ id: 2, activa: false, producto: productoSecreto() }),
    ],
    "producto despublicado": [
      variante({ id: 1 }),
      variante({ id: 2, producto: productoSecreto({ activo: false }) }),
    ],
    "categoría apagada": [
      variante({ id: 1 }),
      variante({ id: 2, producto: productoSecreto({ categoriaVisible: false }) }),
    ],
  };
  const carrito = [
    { varianteId: 1, cantidad: 1 },
    { varianteId: 2, cantidad: 1 },
  ];

  /**
   * @description Cotiza el carrito con las variantes del escenario.
   * @param {Object[]} variantes - Lo que devuelve el repositorio.
   * @param {Object} [opciones] - Opciones extra para cotizar.
   * @returns {Promise<Object>} La cotización.
   */
  const cotizar = (variantes, opciones = {}) =>
    new Cotizador(repositorioCon(variantes)).cotizar({ items: carrito, ...opciones });

  test.each(Object.keys(escenarios))(
    "%s: un solo aviso, VARIANTE_INACTIVA sin nombre",
    async (caso) => {
      const r = await cotizar(escenarios[caso]);

      expect(r.avisos).toEqual([{ varianteId: 2, motivo: AVISOS.VARIANTE_INACTIVA }]);
    }
  );

  // Si cualquier otra parte de la respuesta cambiara, seguiría habiendo un oráculo
  // aunque los avisos fueran iguales: se compara la respuesta entera.
  test("la respuesta completa es idéntica en todos los casos", async () => {
    const [noExiste, inactiva, despublicado, categoriaApagada] = await Promise.all(
      Object.values(escenarios).map((v) => cotizar(v))
    );

    expect(inactiva).toEqual(noExiste);
    expect(despublicado).toEqual(noExiste);
    expect(categoriaApagada).toEqual(noExiste);
  });

  test("el nombre del producto no aparece en ningún campo", async () => {
    for (const variantes of Object.values(escenarios)) {
      expect(JSON.stringify(await cotizar(variantes))).not.toContain(SECRETO);
    }
  });

  test.each(["true", 1, "si"])("detalleInterno %p no es true: avisos públicos", async (valor) => {
    const r = await cotizar(escenarios["variante inactiva"], { detalleInterno: valor });

    expect(r.avisos).toEqual([{ varianteId: 2, motivo: AVISOS.VARIANTE_INACTIVA }]);
  });

  test("con detalle interno, cada caso conserva su motivo y su nombre", async () => {
    const avisos = [];
    for (const variantes of Object.values(escenarios)) {
      avisos.push((await cotizar(variantes, { detalleInterno: true })).avisos[0]);
    }

    expect(avisos).toEqual([
      { varianteId: 2, motivo: AVISOS.VARIANTE_INEXISTENTE },
      { varianteId: 2, motivo: AVISOS.VARIANTE_INACTIVA, producto: SECRETO },
      { varianteId: 2, motivo: AVISOS.PRODUCTO_INACTIVO, producto: SECRETO },
      { varianteId: 2, motivo: AVISOS.CATEGORIA_INACTIVA, producto: SECRETO },
    ]);
  });
});

/**
 * La categoría apagada (o su padre) oculta el producto en el catálogo, así que
 * tampoco se vende. El cotizador pregunta por el único valor que habilita: si
 * comparara con `=== false`, un `0` de MySQL pasaría y la venta saldría.
 */
describe("categoría visible", () => {
  const otra = variante({ id: 2, nombre: "200 g" });
  const carrito = [
    { varianteId: 1, cantidad: 1 },
    { varianteId: 2, cantidad: 1 },
  ];
  const conCategoria = (valor) =>
    variante({ producto: { ...variante().producto, categoriaVisible: valor } });
  const cotizarCon = (valor, opciones = {}) =>
    new Cotizador(repositorioCon([conCategoria(valor), otra])).cotizar({
      items: carrito,
      ...opciones,
    });

  it("true: se vende", async () => {
    const r = await cotizarCon(true);

    expect(r.items.map((i) => i.varianteId)).toEqual([1, 2]);
    expect(r.avisos).toEqual([]);
  });

  it("false: sale del carrito con CATEGORIA_INACTIVA, con detalle interno", async () => {
    const r = await cotizarCon(false, { detalleInterno: true });

    expect(r.items.map((i) => i.varianteId)).toEqual([2]);
    expect(r.avisos).toEqual([
      { varianteId: 1, motivo: AVISOS.CATEGORIA_INACTIVA, producto: "Éclat Noir" },
    ]);
  });

  it("false sin detalle interno: el aviso genérico, sin nombre", async () => {
    const r = await cotizarCon(false);

    expect(r.avisos).toEqual([{ varianteId: 1, motivo: AVISOS.VARIANTE_INACTIVA }]);
  });

  it.each([
    ["0 (lo que devuelve MySQL)", 0],
    ["1", 1],
    ['"true"', "true"],
    ['"false"', "false"],
    ["null", null],
    ["undefined (el repositorio no lo trajo)", undefined],
  ])("%s no es un booleano: DATOS_DE_VENTA_INCOMPLETOS, no se vende", async (_caso, valor) => {
    await expect(cotizarCon(valor)).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
  });

  it("producto inactivo y categoría apagada: avisa por el producto", async () => {
    const v = variante({
      producto: { ...variante().producto, activo: false, categoriaVisible: false },
    });
    const r = await new Cotizador(repositorioCon([v, otra])).cotizar({
      items: carrito,
      detalleInterno: true,
    });

    expect(r.avisos[0].motivo).toBe(AVISOS.PRODUCTO_INACTIVO);
  });
});

/**
 * Los tests de arriba usan un repositorio simulado. Si un repositorio real dejara
 * de traer precio_anterior, toda variante parecería sin oferta y el descuento se
 * sumaría a las ofertas sin que nada falle. Los dos caminos que alimentan al
 * cotizador (cotizar y crear el pedido) lo tienen que pedir.
 */
describe("precio anterior que no llegó", () => {
  it("undefined corta la cotización: no se toma como «sin oferta»", async () => {
    const sinElDato = variante();
    delete sinElDato.precioAnterior;
    const servicio = new Cotizador(repositorioCon([sinElDato]), { descuentoTransferencia: 10 });

    await expect(
      servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], medioPago: "transferencia" })
    ).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
  });
});

describe("los repositorios traen el precio anterior", () => {
  const fs = require("fs");
  const path = require("path");
  const leer = (archivo) =>
    fs.readFileSync(path.join(__dirname, "../../src/repositories/sequelize", archivo), "utf8");

  it("el de cotización lo incluye en los atributos de la variante", () => {
    expect(leer("SequelizeCotizacionRepository.js")).toMatch(
      /attributes: \[[^\]]*"precioAnterior"[^\]]*"stock"/
    );
  });

  it("el del checkout lo incluye en la consulta con bloqueo", () => {
    expect(leer("SequelizePedidoRepository.js")).toMatch(
      /SELECT id, nombre, sku, precio, precio_anterior AS precioAnterior, stock/
    );
  });
});

/**
 * La regla «categoría visible» está escrita una sola vez, en condiciones.js. Si un
 * repositorio la reescribiera a mano, el catálogo y la venta podrían dejar de
 * coincidir. La prueba con MySQL real (scripts/probar-categoria-visible.js)
 * verifica que coinciden; esta, que todos usan la misma.
 */
describe("la regla de categoría visible está en un solo lugar", () => {
  const fs = require("fs");
  const path = require("path");
  const leer = (archivo) =>
    fs.readFileSync(path.join(__dirname, "../../src/repositories/sequelize", archivo), "utf8");

  it("la cotización la lee con sqlCategoriaVisibleDeProducto", () => {
    expect(leer("SequelizeCotizacionRepository.js")).toMatch(
      /literal\(sqlCategoriaVisibleDeProducto\("producto"\)\), "categoriaVisible"/
    );
  });

  it("el checkout la lee con sqlCategoriaVisibleDeProducto", () => {
    expect(leer("SequelizePedidoRepository.js")).toMatch(
      /\$\{sqlCategoriaVisibleDeProducto\("pr"\)\} AS categoriaVisible/
    );
  });

  it("los dos convierten con === 1", () => {
    expect(leer("SequelizeCotizacionRepository.js")).toMatch(/categoriaVisible === 1/);
    expect(leer("SequelizePedidoRepository.js")).toMatch(/categoriaVisible === 1/);
  });

  it("el catálogo usa categoriaVisible y no arma la regla a mano", () => {
    const catalogo = leer("SequelizeCatalogoRepository.js");

    expect(catalogo.match(/categoriaVisible\("(Categoria|categoria)"\)/g)).toHaveLength(3);
    expect(catalogo).not.toMatch(/activa: true, \[Op\.and\]/);
    expect(catalogo).not.toMatch(/padreActivo/);
  });
});

/**
 * H8-1: un set no se vende hasta que lleguen las elecciones (H8-2). Sin esto, un set
 * configurado en el panel saldría como un producto común, sin elegir nada.
 */
describe("esSet: un set no se vende sin elecciones (H8-1)", () => {
  const otra = variante({ id: 2 });
  const carrito = [
    { varianteId: 1, cantidad: 1 },
    { varianteId: 2, cantidad: 1 },
  ];
  const cotizarCon = (valor, opciones = {}) =>
    new Cotizador(repositorioCon([variante({ esSet: valor }), otra])).cotizar({
      items: carrito,
      ...opciones,
    });

  it("false: se vende", async () => {
    const r = await cotizarCon(false);

    expect(r.items.map((i) => i.varianteId)).toEqual([1, 2]);
  });

  it("true: sale del carrito con SET_SIN_ELECCION, con detalle interno", async () => {
    const r = await cotizarCon(true, { detalleInterno: true });

    expect(r.items.map((i) => i.varianteId)).toEqual([2]);
    expect(r.avisos).toEqual([
      { varianteId: 1, motivo: AVISOS.SET_SIN_ELECCION, producto: "Éclat Noir" },
    ]);
  });

  it("true sin detalle interno: el aviso genérico, sin nombre", async () => {
    const r = await cotizarCon(true);

    expect(r.avisos).toEqual([{ varianteId: 1, motivo: AVISOS.VARIANTE_INACTIVA }]);
  });

  it.each([
    ["0 (lo que devuelve MySQL)", 0],
    ["1", 1],
    ['"false"', "false"],
    ["null", null],
    ["undefined (el repositorio no lo trajo)", undefined],
  ])("%s no es un booleano: DATOS_DE_VENTA_INCOMPLETOS, no se vende", async (_caso, valor) => {
    await expect(cotizarCon(valor)).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
  });
});

describe("los repositorios traen esSet con la regla única (H8-1)", () => {
  const fs = require("fs");
  const path = require("path");
  const leer = (archivo) =>
    fs.readFileSync(path.join(__dirname, "../../src/repositories/sequelize", archivo), "utf8");

  it.each([
    "SequelizeCotizacionRepository.js",
    "SequelizePedidoRepository.js",
    "SequelizeEnvioRepository.js",
  ])(
    "%s usa sqlEsSet y convierte con booleanoDeMysql (falla cerrado)",
    (archivo) => {
      const fuente = leer(archivo);
      expect(fuente).toMatch(/sqlEsSet\("(Variante|v)"(, \{ bloquear: true \})?\)/);
      expect(fuente).toMatch(/booleanoDeMysql\([a-z.]*esSet\)/);
      expect(fuente).not.toMatch(/esSet === 1/);
    }
  );

  // Revisión del #137: en REPEATABLE READ, una lectura común del checkout ve la foto
  // de la transacción, que puede ser anterior al FOR UPDATE de las variantes (el cupo
  // de transferencia lee antes). El checkout lee esSet y las partes con FOR SHARE.
  // La prueba de comportamiento es scripts/probar-venta-sets.js, pasos 8 y 9.
  it("el checkout lee esSet y las partes de los sets con bloqueo; la cotización, sin", () => {
    const pedido = leer("SequelizePedidoRepository.js");
    expect(pedido).toMatch(/sqlEsSet\("v", \{ bloquear: true \}\)/);
    expect(pedido).not.toMatch(/sqlEsSet\("v"\)/);
    expect(pedido).toMatch(/leerPartesDeSets\([^)]*bloquear: true/);

    const cotizacion = leer("SequelizeCotizacionRepository.js");
    expect(cotizacion).not.toMatch(/bloquear/);
  });
});
