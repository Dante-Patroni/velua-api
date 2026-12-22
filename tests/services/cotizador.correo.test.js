const { Cotizador } = require("../../src/services/cotizador");

/**
 * El cotizador con envío por Correo (claude/diseno-e1-tienda-correo.md). El servicio
 * del Correo es simulado: acá se prueba qué paquete arma el cotizador, qué hace con la
 * respuesta y que nunca invente un precio.
 */

const variante = (cambios = {}) => ({
  id: 1,
  nombre: "100 g",
  precio: "8500.00",
  precioAnterior: null,
  stock: 20,
  activa: true,
  esSet: false,
  pesoGramos: 100,
  productoId: 1,
  producto: {
    id: 1,
    nombre: "Lavanda",
    slug: "lavanda",
    activo: true,
    disponibleDesde: null,
    categoriaVisible: true,
  },
  ...cambios,
});

const repositorioCon = (variantes) => ({
  buscarVariantes: jest.fn(async (ids) => variantes.filter((v) => ids.includes(v.id))),
  buscarZonaEnvio: jest.fn(async () => null),
  buscarPartesDeSets: jest.fn(async () => new Map()),
});

/** Servicio del Correo simulado: responde $5.754 o lo que se le pase. */
const envioCorreoCon = (respuesta) => ({
  cotizar: jest.fn(
    async ({ correo }) =>
      respuesta ?? {
        ok: true,
        cpDestino: correo.cp ?? "B1900ABC",
        precioCentavos: 575400,
        demoraMinDias: 2,
        demoraMaxDias: 5,
      }
  ),
});

const A_DOMICILIO = Object.freeze({ tipo: "domicilio", provincia: "X", cp: "5000" });
const items = (cantidad = 2) => [{ varianteId: 1, cantidad }];

describe("Cotizador con envío por Correo", () => {
  it("suma el precio del Correo y arma el detalle del envío", async () => {
    const envioCorreo = envioCorreoCon();
    const cotizador = new Cotizador(repositorioCon([variante()]), { envioCorreo });

    const r = await cotizador.cotizar({
      items: items(),
      correo: A_DOMICILIO,
      canalEnvio: "tienda",
    });

    expect(r.totales).toMatchObject({
      subtotal: "17000.00",
      costoEnvio: "5754.00",
      total: "22754.00",
    });
    expect(r.envio).toEqual({
      modo: "correo",
      tipo: "domicilio",
      provincia: "X",
      cp: "5000",
      sucursal: null,
      demoraMinDias: 2,
      demoraMaxDias: 5,
      gratis: false,
    });
    expect(envioCorreo.cotizar).toHaveBeenCalledWith({
      paquete: { caja: "chica", dimensiones: { alto: 5, ancho: 11, largo: 13, peso: 1000 } },
      correo: { tipo: "domicilio", provincia: "X", cp: "5000", sucursal: null },
      canal: "tienda",
    });
  });

  it("la respuesta pública no trae la precotización (solo la pide el checkout)", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]), {
      envioCorreo: envioCorreoCon(),
    });
    const r = await cotizador.cotizar({ items: items(), correo: A_DOMICILIO });
    expect(r).not.toHaveProperty("precotizacionEnvio");
    expect(Object.keys(r).sort()).toEqual(["avisos", "envio", "items", "mediosPago", "totales"]);
  });

  it("con incluirPrecotizacion, la trae con el paquete y el precio", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]), {
      envioCorreo: envioCorreoCon(),
    });
    const r = await cotizador.cotizar({
      items: items(),
      correo: A_DOMICILIO,
      incluirPrecotizacion: true,
    });
    expect(r.precotizacionEnvio).toMatchObject({
      tipo: "domicilio",
      cp: "5000",
      precioCentavos: 575400,
      paquete: { caja: "chica" },
    });
  });

  it.each([
    ["sin peso", variante({ pesoGramos: null }), 2, "PESO_INVALIDO"],
    ["peso 0", variante({ pesoGramos: 0 }), 2, "PESO_INVALIDO"],
  ])(
    "%s: ENVIO_NO_DISPONIBLE y no llama al Correo (nunca un peso supuesto)",
    async (_n, v, cantidad, motivo) => {
      const envioCorreo = envioCorreoCon();
      const cotizador = new Cotizador(repositorioCon([v]), { envioCorreo });

      await expect(
        cotizador.cotizar({ items: items(cantidad), correo: A_DOMICILIO })
      ).rejects.toMatchObject({
        message: "ENVIO_NO_DISPONIBLE",
        details: { motivo },
      });
      expect(envioCorreo.cotizar).not.toHaveBeenCalled();
    }
  );

  it("más de lo que entra en la caja grande: NO_ENTRA y no llama al Correo", async () => {
    const envioCorreo = envioCorreoCon();
    const otra = variante({
      id: 2,
      productoId: 2,
      producto: { ...variante().producto, id: 2, slug: "rosa" },
    });
    const cotizador = new Cotizador(repositorioCon([variante(), otra]), { envioCorreo });

    await expect(
      cotizador.cotizar({
        items: [
          { varianteId: 1, cantidad: 7 },
          { varianteId: 2, cantidad: 7 },
        ],
        correo: A_DOMICILIO,
      })
    ).rejects.toMatchObject({ message: "ENVIO_NO_DISPONIBLE", details: { motivo: "NO_ENTRA" } });
    expect(envioCorreo.cotizar).not.toHaveBeenCalled();
  });

  it("sin el servicio del Correo (apagado, o dentro de la transacción): DESHABILITADO", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]));
    await expect(cotizador.cotizar({ items: items(), correo: A_DOMICILIO })).rejects.toMatchObject({
      message: "ENVIO_NO_DISPONIBLE",
      details: { motivo: "DESHABILITADO" },
    });
  });

  it("si el Correo no cotiza: ENVIO_NO_DISPONIBLE con su motivo, nunca otra tarifa (D2, T5)", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]), {
      envioCorreo: envioCorreoCon({ ok: false, motivo: "CORREO_NO_DISPONIBLE" }),
    });
    await expect(cotizador.cotizar({ items: items(), correo: A_DOMICILIO })).rejects.toMatchObject({
      message: "ENVIO_NO_DISPONIBLE",
      details: { motivo: "CORREO_NO_DISPONIBLE" },
    });
  });

  it("una sucursal que no está en la lista: ENVIO_NO_DISPONIBLE con motivo SUCURSAL_INVALIDA", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]), {
      envioCorreo: envioCorreoCon({ ok: false, motivo: "SUCURSAL_INVALIDA" }),
    });
    await expect(
      cotizador.cotizar({
        items: items(),
        correo: { tipo: "sucursal", provincia: "B", sucursal: "Z9" },
      })
    ).rejects.toMatchObject({
      message: "ENVIO_NO_DISPONIBLE",
      details: { motivo: "SUCURSAL_INVALIDA" },
    });
  });

  it("un envío del checkout sin zona ni Correo se rechaza: nunca se cotiza como retiro", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]));
    await expect(cotizador.cotizar({ items: items(), metodoEntrega: "envio" })).rejects.toThrow(
      "ZONA_INVALIDA"
    );
  });

  it("la vista previa sin zona ni Correo sigue cotizando sin envío", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]));
    const r = await cotizador.cotizar({ items: items() });
    expect(r.totales.costoEnvio).toBe("0.00");
  });

  it("correo y zona juntos: DATOS_INVALIDOS", async () => {
    const cotizador = new Cotizador(repositorioCon([variante()]), {
      envioCorreo: envioCorreoCon(),
    });
    await expect(
      cotizador.cotizar({ items: items(), correo: A_DOMICILIO, zonaEnvioId: 2 })
    ).rejects.toThrow("DATOS_INVALIDOS");
  });

  describe("con la precotización (dentro de la transacción, C2)", () => {
    /** La precotización de 2 jabones a domicilio en el 5000. */
    const precotizar = async () =>
      (
        await new Cotizador(repositorioCon([variante()]), {
          envioCorreo: envioCorreoCon(),
        }).cotizar({
          items: items(),
          correo: A_DOMICILIO,
          incluirPrecotizacion: true,
        })
      ).precotizacionEnvio;

    it("mismo paquete y destino: usa ese precio sin llamar a nadie", async () => {
      const envioPrecotizado = await precotizar();
      const cotizador = new Cotizador(repositorioCon([variante()]));

      const r = await cotizador.cotizar({ items: items(), correo: A_DOMICILIO, envioPrecotizado });

      expect(r.totales.costoEnvio).toBe("5754.00");
    });

    it.each([
      ["otro CP", { items: items(), correo: { ...A_DOMICILIO, cp: "9410" } }],
      ["otra provincia", { items: items(), correo: { ...A_DOMICILIO, provincia: "V" } }],
      [
        "otro tipo",
        { items: items(), correo: { tipo: "sucursal", provincia: "X", sucursal: "X1" } },
      ],
      ["más unidades (otra caja)", { items: items(3), correo: A_DOMICILIO }],
    ])("%s: TOTAL_CAMBIO", async (_n, pedido) => {
      const envioPrecotizado = await precotizar();
      const cotizador = new Cotizador(repositorioCon([variante()]));
      await expect(cotizador.cotizar({ ...pedido, envioPrecotizado })).rejects.toThrow(
        "TOTAL_CAMBIO"
      );
    });

    it("otro peso en la base (cambió entre las dos lecturas): TOTAL_CAMBIO", async () => {
      const envioPrecotizado = await precotizar();
      const cotizador = new Cotizador(repositorioCon([variante({ pesoGramos: 600 })]));
      await expect(
        cotizador.cotizar({ items: items(), correo: A_DOMICILIO, envioPrecotizado })
      ).rejects.toThrow("TOTAL_CAMBIO");
    });
  });

  describe("envío gratis y medios de pago (D6)", () => {
    it("con el umbral alcanzado después del descuento, el envío es gratis solo en ese medio", async () => {
      // $17.000 con Mercado Pago llega a $16.000; con transferencia, 10 % menos,
      // $15.300, no llega y paga el Correo.
      const cotizador = new Cotizador(repositorioCon([variante()]), {
        envioCorreo: envioCorreoCon(),
        umbralEnvioGratis: "16000.00",
        descuentoTransferencia: 10,
        mediosDisponibles: { mercadopago: true, transferencia: true },
      });

      const r = await cotizador.cotizar({
        items: items(),
        correo: A_DOMICILIO,
        medioPago: "mercadopago",
      });

      expect(r.envio.gratis).toBe(true);
      expect(r.totales.total).toBe("17000.00");
      expect(r.mediosPago.mercadopago.total).toBe("17000.00");
      expect(r.mediosPago.transferencia.total).toBe("21054.00");
    });
  });
});
