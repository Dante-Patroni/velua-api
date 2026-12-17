const { CotizacionCorreoService } = require("../../../src/services/envios/CotizacionCorreoService");

/**
 * El servicio con un repositorio y un cliente simulados: sin base ni red. El cliente
 * real (y su servidor falso) se prueba en clienteMiCorreo.test.js; acá se prueba qué
 * se le pide y qué se hace con lo que devuelve.
 */

/** Variante como la devuelve SequelizeEnvioRepository.buscarPesos. */
const variante = (id, cambios = {}) => ({
  id,
  nombre: `Variante ${id}`,
  pesoGramos: 100,
  activa: true,
  esSet: false,
  producto: `Producto ${id}`,
  productoActivo: true,
  categoriaVisible: true,
  ...cambios,
});

const TARIFAS = Object.freeze([
  {
    tipo: "D",
    producto: "CP",
    nombre: "Clasico",
    precioCentavos: 575400,
    demoraMinDias: 2,
    demoraMaxDias: 5,
  },
  {
    tipo: "D",
    producto: "EP",
    nombre: "Expreso",
    precioCentavos: 632700,
    demoraMinDias: 1,
    demoraMaxDias: 3,
  },
  {
    tipo: "S",
    producto: "CP",
    nombre: "Clasico",
    precioCentavos: 498006,
    demoraMinDias: 2,
    demoraMaxDias: 5,
  },
]);
const VALIDO_HASTA = Date.parse("2026-12-17T18:00:00.000-03:00");

/**
 * @description Arma el servicio con dobles.
 * @param {Object[]} variantes - Lo que devuelve el repositorio.
 * @param {Object} [respuesta] - Lo que devuelve el cliente.
 */
const armar = (
  variantes,
  respuesta = { ok: true, tarifas: TARIFAS, validoHastaMs: VALIDO_HASTA }
) => {
  const repositorio = { buscarPesos: jest.fn(async () => variantes) };
  const cliente = { cotizar: jest.fn(async () => respuesta) };
  return { servicio: new CotizacionCorreoService({ repositorio, cliente }), repositorio, cliente };
};

describe("CotizacionCorreoService", () => {
  it("con peso cargado, arma el paquete con datos de la base y devuelve las dos tarifas Clásico", async () => {
    const { servicio, cliente, repositorio } = armar([
      variante(1),
      variante(2, { pesoGramos: 250 }),
    ]);

    const r = await servicio.cotizar({
      items: [
        { varianteId: 1, cantidad: 1 },
        { varianteId: 2, cantidad: 1 },
      ],
      cp: "1704",
    });

    expect(repositorio.buscarPesos).toHaveBeenCalledWith([1, 2]);
    // 2 jabones entran en la chica; 350 g + 40 g de caja, con el mínimo de 1 kg.
    expect(cliente.cotizar).toHaveBeenCalledWith({
      cpDestino: "1704",
      paquete: { alto: 5, ancho: 11, largo: 13, peso: 1000 },
    });
    expect(r).toEqual({
      disponible: true,
      motivo: null,
      paquete: { caja: "chica", pesoGramos: 1000, altoCm: 5, anchoCm: 11, largoCm: 13 },
      tarifas: {
        domicilio: { precio: "5754.00", demoraMinDias: 2, demoraMaxDias: 5 },
        sucursal: { precio: "4980.06", demoraMinDias: 2, demoraMaxDias: 5 },
      },
      validoHasta: "2026-12-17T21:00:00.000Z",
      avisos: [],
    });
  });

  it("el peso real se declara si pasa del kilo", async () => {
    const { servicio, cliente } = armar([variante(1, { pesoGramos: 900 })]);

    await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 2 }], cp: "1704" });

    // 1800 g + 40 g de la caja chica.
    expect(cliente.cotizar.mock.calls[0][0].paquete.peso).toBe(1840);
  });

  describe("sets (H8: esSet al #124, X4)", () => {
    it("un set va a la caja grande sin que nadie lo marque", async () => {
      const { servicio, cliente } = armar([variante(1, { esSet: true, pesoGramos: 800 })]);

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], cp: "1704" });

      expect(r.paquete.caja).toBe("grande");
      expect(cliente.cotizar.mock.calls[0][0].paquete).toMatchObject({
        alto: 9,
        ancho: 20,
        largo: 20,
      });
    });

    it("un set con jabones sueltos también va a la grande", async () => {
      const { servicio } = armar([variante(1, { esSet: true, pesoGramos: 800 }), variante(2)]);

      const r = await servicio.cotizar({
        items: [
          { varianteId: 1, cantidad: 1 },
          { varianteId: 2, cantidad: 2 },
        ],
        cp: "1704",
      });

      expect(r.paquete.caja).toBe("grande");
    });

    it.each([[undefined], [1], ["true"], [null]])(
      "esSet que no es booleano (%p): DATOS_DE_VENTA_INCOMPLETOS, sin llamar al Correo",
      async (valor) => {
        const { servicio, cliente } = armar([variante(1), variante(2, { esSet: valor })]);

        await expect(
          servicio.cotizar({
            items: [
              { varianteId: 1, cantidad: 1 },
              { varianteId: 2, cantidad: 1 },
            ],
            cp: "1704",
          })
        ).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
        expect(cliente.cotizar).not.toHaveBeenCalled();
      }
    );
  });

  describe("cajaMinimaGrande (X4)", () => {
    it("con true, un solo jabón va a la caja grande", async () => {
      const { servicio, cliente } = armar([variante(1)]);

      const r = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 1 }],
        cp: "1704",
        cajaMinimaGrande: true,
      });

      expect(r.paquete.caja).toBe("grande");
      expect(cliente.cotizar.mock.calls[0][0].paquete).toEqual({
        alto: 9,
        ancho: 20,
        largo: 20,
        peso: 1000,
      });
    });

    it.each([false, undefined])(
      "con %j, el mismo resultado que sin el campo (caja chica)",
      async (valor) => {
        const { servicio } = armar([variante(1)]);

        const r = await servicio.cotizar({
          items: [{ varianteId: 1, cantidad: 1 }],
          cp: "1704",
          cajaMinimaGrande: valor,
        });

        expect(r.paquete.caja).toBe("chica");
      }
    );

    it("solo sube: con true y 12 jabones sigue en la grande; con 13 no entra en ninguna", async () => {
      const { servicio } = armar([variante(1)]);

      const doce = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 12 }],
        cp: "1704",
        cajaMinimaGrande: true,
      });
      const trece = await servicio.cotizar({
        items: [{ varianteId: 1, cantidad: 13 }],
        cp: "1704",
        cajaMinimaGrande: true,
      });

      expect(doce.paquete.caja).toBe("grande");
      expect(trece).toMatchObject({ disponible: false, motivo: "NO_ENTRA" });
    });

    it.each(["true", 1, null, "false"])("%j no es un booleano: DATOS_INVALIDOS", async (valor) => {
      const { servicio, cliente } = armar([variante(1)]);

      await expect(
        servicio.cotizar({
          items: [{ varianteId: 1, cantidad: 1 }],
          cp: "1704",
          cajaMinimaGrande: valor,
        })
      ).rejects.toMatchObject({ message: "DATOS_INVALIDOS" });
      expect(cliente.cotizar).not.toHaveBeenCalled();
    });
  });

  describe("sin llamar al Correo (X3)", () => {
    it.each([null, 0])(
      "una variante con peso %j: PESO_INVALIDO, con el aviso de cuál",
      async (peso) => {
        const { servicio, cliente } = armar([variante(1), variante(2, { pesoGramos: peso })]);

        const r = await servicio.cotizar({
          items: [
            { varianteId: 1, cantidad: 1 },
            { varianteId: 2, cantidad: 1 },
          ],
          cp: "1704",
        });

        expect(r).toEqual({
          disponible: false,
          motivo: "PESO_INVALIDO",
          paquete: null,
          tarifas: null,
          validoHasta: null,
          avisos: [{ varianteId: 2, codigo: "SIN_PESO" }],
        });
        expect(cliente.cotizar).not.toHaveBeenCalled();
      }
    );

    it("un pedido que no entra en ninguna caja: NO_ENTRA", async () => {
      const { servicio, cliente } = armar([variante(1)]);

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 13 }], cp: "1704" });

      expect(r).toMatchObject({ disponible: false, motivo: "NO_ENTRA", paquete: null });
      expect(cliente.cotizar).not.toHaveBeenCalled();
    });
  });

  describe("variantes que no se venden (X6)", () => {
    it.each([
      ["inactiva", { activa: false }],
      ["de un producto inactivo", { productoActivo: false }],
      ["de una categoría apagada", { categoriaVisible: false }],
    ])("una variante %s se cotiza igual, con el aviso NO_SE_VENDE", async (_caso, cambio) => {
      const { servicio } = armar([variante(1, cambio)]);

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], cp: "1704" });

      expect(r.disponible).toBe(true);
      expect(r.avisos).toEqual([{ varianteId: 1, codigo: "NO_SE_VENDE" }]);
    });
  });

  describe("datos que no se aceptan", () => {
    it("una variante que no existe: DATOS_INVALIDOS, sin llamar al Correo", async () => {
      const { servicio, cliente } = armar([variante(1)]);

      await expect(
        servicio.cotizar({
          items: [
            { varianteId: 1, cantidad: 1 },
            { varianteId: 99, cantidad: 1 },
          ],
          cp: "1704",
        })
      ).rejects.toMatchObject({ message: "DATOS_INVALIDOS" });
      expect(cliente.cotizar).not.toHaveBeenCalled();
    });

    it("la misma variante dos veces: DATOS_INVALIDOS (se suma la cantidad en un solo ítem)", async () => {
      const { servicio, repositorio } = armar([variante(1)]);

      await expect(
        servicio.cotizar({
          items: [
            { varianteId: 1, cantidad: 1 },
            { varianteId: 1, cantidad: 1 },
          ],
          cp: "1704",
        })
      ).rejects.toMatchObject({ message: "DATOS_INVALIDOS" });
      expect(repositorio.buscarPesos).not.toHaveBeenCalled();
    });

    it.each([[[]], [undefined]])("sin ítems (%j): DATOS_INVALIDOS", async (items) => {
      const { servicio } = armar([]);
      await expect(servicio.cotizar({ items, cp: "1704" })).rejects.toMatchObject({
        message: "DATOS_INVALIDOS",
      });
    });
  });

  describe("cuando el Correo no cotiza (X7, X8)", () => {
    it.each(["DESHABILITADO", "CREDENCIAL_RECHAZADA", "TIMEOUT", "RESPUESTA_INVALIDA", "HTTP_500"])(
      "%s: disponible false con el código, el paquete calculado y nunca un precio",
      async (codigo) => {
        const { servicio } = armar([variante(1)], { ok: false, codigo });

        const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], cp: "1704" });

        expect(r).toEqual({
          disponible: false,
          motivo: codigo,
          paquete: { caja: "chica", pesoGramos: 1000, altoCm: 5, anchoCm: 11, largoCm: 13 },
          tarifas: null,
          validoHasta: null,
          avisos: [],
        });
      }
    );

    it("si no vino ningún Clásico: SIN_TARIFA, aunque haya Expreso", async () => {
      const soloExpreso = TARIFAS.filter((t) => t.producto === "EP");
      const { servicio } = armar([variante(1)], {
        ok: true,
        tarifas: soloExpreso,
        validoHastaMs: VALIDO_HASTA,
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], cp: "1704" });

      expect(r).toMatchObject({ disponible: false, motivo: "SIN_TARIFA", tarifas: null });
    });

    it("con solo una de las dos entregas, la otra va en null", async () => {
      const soloDomicilio = TARIFAS.filter((t) => t.tipo === "D");
      const { servicio } = armar([variante(1)], {
        ok: true,
        tarifas: soloDomicilio,
        validoHastaMs: VALIDO_HASTA,
      });

      const r = await servicio.cotizar({ items: [{ varianteId: 1, cantidad: 1 }], cp: "1704" });

      expect(r.disponible).toBe(true);
      expect(r.tarifas.sucursal).toBeNull();
      expect(r.tarifas.domicilio.precio).toBe("5754.00");
    });
  });
});
