const util = require("util");

describe("clienteCompartido", () => {
  let errorDeConsola;
  beforeEach(() => {
    jest.resetModules();
    errorDeConsola = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errorDeConsola.mockRestore());

  it("es uno solo para toda la API: el token y el corte se comparten", () => {
    const { obtenerClienteMiCorreo } = require("../../../src/services/envios/clienteCompartido");

    expect(obtenerClienteMiCorreo({})).toBe(obtenerClienteMiCorreo({}));
  });

  it("apagado por defecto: cotizar responde DESHABILITADO sin avisar nada", async () => {
    const { obtenerClienteMiCorreo } = require("../../../src/services/envios/clienteCompartido");

    const r = await obtenerClienteMiCorreo({}).cotizar({
      cpDestino: "5800",
      paquete: { alto: 9, ancho: 20, largo: 20, peso: 1000 },
    });

    expect(r).toEqual({ ok: false, codigo: "DESHABILITADO" });
    expect(errorDeConsola).not.toHaveBeenCalled();
  });

  it("mal configurado: avisa una vez con el nombre de la variable, nunca el valor", () => {
    const { obtenerClienteMiCorreo } = require("../../../src/services/envios/clienteCompartido");

    obtenerClienteMiCorreo({
      NODE_ENV: "production",
      CORREO_AMBIENTE: "produccion",
      CORREO_USUARIO: "usuario-inventado",
      CORREO_PASSWORD: "clave-inventada",
      CORREO_CUSTOMER_ID: "x",
    });
    obtenerClienteMiCorreo({});

    expect(errorDeConsola).toHaveBeenCalledTimes(1);
    const linea = util.format(...errorDeConsola.mock.calls[0]);
    expect(linea).toMatch(/CORREO_CUSTOMER_ID/);
    expect(linea).not.toMatch(/clave-inventada|usuario-inventado/);
  });

  it("el servicio de envío y el presupuesto también son uno solo (la caché y el tope se comparten)", () => {
    const m = require("../../../src/services/envios/clienteCompartido");

    expect(m.obtenerEnvioCorreoService({})).toBe(m.obtenerEnvioCorreoService({}));
    expect(m.obtenerPresupuestoCorreo()).toBe(m.obtenerPresupuestoCorreo());
    expect(m.obtenerEnvioCorreoService({}).presupuesto).toBe(m.obtenerPresupuestoCorreo());
    expect(m.obtenerEnvioCorreoService({}).cliente).toBe(m.obtenerClienteMiCorreo({}));
  });

  it("el cliente del panel gasta del canal panel, y con el tope lleno no llama (C3)", async () => {
    const m = require("../../../src/services/envios/clienteCompartido");
    const cotizar = jest.spyOn(m.obtenerClienteMiCorreo({}), "cotizar");
    const tomar = jest.spyOn(m.obtenerPresupuestoCorreo(), "tomar").mockReturnValueOnce(false);
    const pedido = { cpDestino: "5800", paquete: { alto: 9, ancho: 20, largo: 20, peso: 1000 } };

    expect(await m.obtenerClienteDelPanel({}).cotizar(pedido)).toEqual({
      ok: false,
      codigo: "TOPE_LLENO",
    });
    expect(cotizar).not.toHaveBeenCalled();
    expect(tomar).toHaveBeenLastCalledWith("panel");

    await m.obtenerClienteDelPanel({}).cotizar(pedido);
    expect(cotizar).toHaveBeenCalledWith(pedido);
  });

  it("el aviso del corte es una línea con el código y la hora, sin la credencial", () => {
    const { avisarCorte } = require("../../../src/services/envios/clienteCompartido");

    avisarCorte({ codigo: "CREDENCIAL_RECHAZADA", hastaMs: Date.parse("2026-12-16T22:00:00Z") });

    expect(errorDeConsola).toHaveBeenCalledWith(
      "[correo] CREDENCIAL_RECHAZADA: sin cotizar con el Correo hasta 2026-12-16T22:00:00.000Z"
    );
  });
});
