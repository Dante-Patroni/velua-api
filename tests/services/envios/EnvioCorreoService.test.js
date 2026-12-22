const {
  EnvioCorreoService,
  VIDA_TARIFA_MS,
  VIDA_SUCURSALES_MS,
  MAXIMO_TARIFAS,
} = require("../../../src/services/envios/EnvioCorreoService");

/**
 * El servicio con un cliente y un presupuesto simulados: sin red. El cliente real (con
 * su esquema y su servidor falso) se prueba en clienteMiCorreo.test.js.
 */

const AHORA = Date.parse("2026-12-22T15:00:00Z");

const PAQUETE = Object.freeze({
  caja: "chica",
  dimensiones: Object.freeze({ alto: 5, ancho: 11, largo: 13, peso: 1000 }),
});

/** Tarifa normalizada como la devuelve el cliente. */
const tarifa = (cambios = {}) => ({
  tipo: "D",
  producto: "CP",
  nombre: "Clasico",
  precioCentavos: 575400,
  demoraMinDias: 2,
  demoraMaxDias: 5,
  ...cambios,
});

const SUCURSALES = Object.freeze([
  {
    codigo: "B0123",
    nombre: "La Plata",
    calle: "Calle 7",
    numero: "100",
    localidad: "La Plata",
    provincia: "B",
    cp: "B1900ABC",
  },
]);

/** Arma el servicio con un cliente que responde lo que se le diga. */
const armar = ({
  cotizar = async () => ({
    ok: true,
    tarifas: [tarifa(), tarifa({ tipo: "S", precioCentavos: 498000 })],
    validoHastaMs: AHORA + 24 * 60 * 60 * 1000,
  }),
  sucursales = async () => ({ ok: true, sucursales: SUCURSALES }),
  tomar = () => true,
} = {}) => {
  const reloj = { ms: AHORA };
  const cliente = { cotizar: jest.fn(cotizar), sucursales: jest.fn(sucursales) };
  const presupuesto = { tomar: jest.fn(tomar) };
  const servicio = new EnvioCorreoService({ cliente, presupuesto, ahora: () => reloj.ms });
  return { servicio, cliente, presupuesto, reloj };
};

const A_DOMICILIO = Object.freeze({ tipo: "domicilio", provincia: "X", cp: "5000" });
const A_SUCURSAL = Object.freeze({ tipo: "sucursal", provincia: "B", sucursal: "B0123" });

describe("EnvioCorreoService.cotizar", () => {
  it("a domicilio: cotiza el CP de la clienta, tipo D, con el paquete armado", async () => {
    const { servicio, cliente, presupuesto } = armar();

    const r = await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });

    expect(r).toEqual({
      ok: true,
      cpDestino: "5000",
      precioCentavos: 575400,
      demoraMinDias: 2,
      demoraMaxDias: 5,
    });
    expect(cliente.cotizar).toHaveBeenCalledWith({
      cpDestino: "5000",
      tipo: "D",
      paquete: PAQUETE.dimensiones,
    });
    expect(presupuesto.tomar).toHaveBeenCalledWith("tienda");
  });

  it("a sucursal: el CP es el de la sucursal en la lista del Correo, nunca uno de la clienta (M1)", async () => {
    const { servicio, cliente } = armar({
      cotizar: async () => ({
        ok: true,
        tarifas: [tarifa({ tipo: "S", precioCentavos: 498000 })],
        validoHastaMs: AHORA + 60_000,
      }),
    });

    const r = await servicio.cotizar({
      paquete: PAQUETE,
      correo: { ...A_SUCURSAL, cp: "9410" },
      canal: "tienda",
    });

    expect(r).toMatchObject({ ok: true, cpDestino: "B1900ABC", precioCentavos: 498000 });
    expect(cliente.sucursales).toHaveBeenCalledWith({ provincia: "B" });
    expect(cliente.cotizar).toHaveBeenCalledWith(
      expect.objectContaining({ cpDestino: "B1900ABC", tipo: "S" })
    );
  });

  it("una sucursal que no está en la lista de su provincia no se cotiza (T3)", async () => {
    const { servicio, cliente } = armar();

    const r = await servicio.cotizar({
      paquete: PAQUETE,
      correo: { ...A_SUCURSAL, sucursal: "Z9999" },
      canal: "tienda",
    });

    expect(r).toEqual({ ok: false, motivo: "SUCURSAL_INVALIDA" });
    expect(cliente.cotizar).not.toHaveBeenCalled();
  });

  it("un tipo que no es domicilio ni sucursal no llama al Correo", async () => {
    const { servicio, cliente } = armar();
    const r = await servicio.cotizar({
      paquete: PAQUETE,
      correo: { tipo: "drone" },
      canal: "tienda",
    });
    expect(r).toEqual({ ok: false, motivo: "DATOS_INVALIDOS" });
    expect(cliente.cotizar).not.toHaveBeenCalled();
  });

  it("elige el Clásico del tipo pedido, nunca el Expreso ni el más barato (M2)", async () => {
    const { servicio } = armar({
      cotizar: async () => ({
        ok: true,
        tarifas: [tarifa({ producto: "EP", precioCentavos: 100 }), tarifa()],
        validoHastaMs: AHORA + 60_000,
      }),
    });
    const r = await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
    expect(r.precioCentavos).toBe(575400);
  });

  it("sin Clásico para ese tipo, SIN_TARIFA", async () => {
    const { servicio } = armar({
      cotizar: async () => ({
        ok: true,
        tarifas: [tarifa({ tipo: "S" })],
        validoHastaMs: AHORA + 60_000,
      }),
    });
    const r = await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
    expect(r).toEqual({ ok: false, motivo: "SIN_TARIFA" });
  });

  it.each([
    ["TIMEOUT", "CORREO_NO_DISPONIBLE"],
    ["CREDENCIAL_RECHAZADA", "CORREO_NO_DISPONIBLE"],
    ["RESPUESTA_INVALIDA", "CORREO_NO_DISPONIBLE"],
    ["HTTP_500", "CORREO_NO_DISPONIBLE"],
    ["DESHABILITADO", "DESHABILITADO"],
  ])("un error %p del cliente llega a la tienda como %p, sin detalle", async (codigo, motivo) => {
    const { servicio } = armar({ cotizar: async () => ({ ok: false, codigo }) });
    const r = await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
    expect(r).toEqual({ ok: false, motivo });
  });

  describe("caché (C4)", () => {
    it("la segunda vez sale de la caché: no llama ni gasta del presupuesto", async () => {
      const { servicio, cliente, presupuesto } = armar();
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });

      const r = await servicio.cotizar({
        paquete: PAQUETE,
        correo: A_DOMICILIO,
        canal: "checkout",
      });

      expect(r.precioCentavos).toBe(575400);
      expect(cliente.cotizar).toHaveBeenCalledTimes(1);
      expect(presupuesto.tomar).toHaveBeenCalledTimes(1);
    });

    it("otro CP, otro tipo u otro paquete no salen de la misma entrada", async () => {
      const { servicio, cliente } = armar();
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      await servicio.cotizar({
        paquete: PAQUETE,
        correo: { ...A_DOMICILIO, cp: "5001" },
        canal: "tienda",
      });
      await servicio.cotizar({
        paquete: { ...PAQUETE, dimensiones: { ...PAQUETE.dimensiones, peso: 1100 } },
        correo: A_DOMICILIO,
        canal: "tienda",
      });
      expect(cliente.cotizar).toHaveBeenCalledTimes(3);
    });

    it("un fallo no se guarda: la próxima vez vuelve a preguntar (T14)", async () => {
      let llamada = 0;
      const { servicio, cliente } = armar({
        cotizar: async () =>
          ++llamada === 1
            ? { ok: false, codigo: "TIMEOUT" }
            : { ok: true, tarifas: [tarifa()], validoHastaMs: AHORA + 60_000 },
      });

      expect(
        (await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" })).ok
      ).toBe(false);
      expect(
        (await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" })).ok
      ).toBe(true);
      expect(cliente.cotizar).toHaveBeenCalledTimes(2);
    });

    it("una respuesta sin Clásico tampoco se guarda", async () => {
      const { servicio, cliente } = armar({
        cotizar: async () => ({
          ok: true,
          tarifas: [tarifa({ tipo: "S" })],
          validoHastaMs: AHORA + 60_000,
        }),
      });
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(cliente.cotizar).toHaveBeenCalledTimes(2);
    });

    it("vence a las 6 horas aunque el Correo diga que vale más", async () => {
      const { servicio, cliente, reloj } = armar();
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });

      reloj.ms += VIDA_TARIFA_MS - 1;
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(cliente.cotizar).toHaveBeenCalledTimes(1);

      reloj.ms += 1;
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(cliente.cotizar).toHaveBeenCalledTimes(2);
    });

    it("vence con el validTo del Correo si es antes de las 6 horas", async () => {
      const { servicio, cliente, reloj } = armar({
        cotizar: async () => ({ ok: true, tarifas: [tarifa()], validoHastaMs: AHORA + 1000 }),
      });
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      reloj.ms += 1000;
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(cliente.cotizar).toHaveBeenCalledTimes(2);
    });

    it("una tarifa ya vencida al llegar se usa pero no se guarda", async () => {
      const { servicio, cliente } = armar({
        cotizar: async () => ({ ok: true, tarifas: [tarifa()], validoHastaMs: AHORA - 1 }),
      });
      expect(
        (await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" })).ok
      ).toBe(true);
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(cliente.cotizar).toHaveBeenCalledTimes(2);
    });

    it(`no guarda más de ${MAXIMO_TARIFAS} tarifas: la más vieja sale`, async () => {
      const { servicio } = armar();
      for (let i = 0; i <= MAXIMO_TARIFAS; i += 1) {
        const cp = String(1000 + i).padStart(4, "0");
        await servicio.cotizar({
          paquete: PAQUETE,
          correo: { ...A_DOMICILIO, cp },
          canal: "tienda",
        });
      }
      expect(servicio.tarifas.size).toBe(MAXIMO_TARIFAS);
      expect([...servicio.tarifas.keys()][0].startsWith("1001|")).toBe(true);
    });
  });

  describe("tope (C3)", () => {
    it("con el tope lleno no llama al Correo, y nunca da otra tarifa (T5)", async () => {
      const { servicio, cliente } = armar({ tomar: () => false });
      const r = await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      expect(r).toEqual({ ok: false, motivo: "CORREO_NO_DISPONIBLE" });
      expect(cliente.cotizar).not.toHaveBeenCalled();
    });

    it("lo que está en la caché sale aunque el tope esté lleno", async () => {
      let lleno = false;
      const { servicio } = armar({ tomar: () => !lleno });
      await servicio.cotizar({ paquete: PAQUETE, correo: A_DOMICILIO, canal: "tienda" });
      lleno = true;
      const r = await servicio.cotizar({
        paquete: PAQUETE,
        correo: A_DOMICILIO,
        canal: "checkout",
      });
      expect(r.ok).toBe(true);
    });
  });
});

describe("EnvioCorreoService.sucursales", () => {
  it("guarda la lista de una provincia 24 horas", async () => {
    const { servicio, cliente, reloj } = armar();
    await servicio.sucursales("B", "tienda");
    reloj.ms += VIDA_SUCURSALES_MS - 1;
    await servicio.sucursales("B", "tienda");
    expect(cliente.sucursales).toHaveBeenCalledTimes(1);
    reloj.ms += 1;
    await servicio.sucursales("B", "tienda");
    expect(cliente.sucursales).toHaveBeenCalledTimes(2);
  });

  it("un fallo no se guarda", async () => {
    let llamada = 0;
    const { servicio, cliente } = armar({
      sucursales: async () =>
        ++llamada === 1 ? { ok: false, codigo: "RED" } : { ok: true, sucursales: SUCURSALES },
    });
    expect(await servicio.sucursales("B", "tienda")).toEqual({
      ok: false,
      motivo: "CORREO_NO_DISPONIBLE",
    });
    expect((await servicio.sucursales("B", "tienda")).ok).toBe(true);
    expect(cliente.sucursales).toHaveBeenCalledTimes(2);
  });

  it("con el tope lleno no llama", async () => {
    const { servicio, cliente } = armar({ tomar: () => false });
    expect(await servicio.sucursales("B", "tienda")).toEqual({
      ok: false,
      motivo: "CORREO_NO_DISPONIBLE",
    });
    expect(cliente.sucursales).not.toHaveBeenCalled();
  });

  it("una provincia inválida para el cliente vuelve como DATOS_INVALIDOS", async () => {
    const { servicio } = armar({
      sucursales: async () => ({ ok: false, codigo: "DATOS_INVALIDOS" }),
    });
    expect(await servicio.sucursales("I", "tienda")).toEqual({
      ok: false,
      motivo: "DATOS_INVALIDOS",
    });
  });
});
