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

  it("el aviso del corte es una línea con el código y la hora, sin la credencial", () => {
    const { avisarCorte } = require("../../../src/services/envios/clienteCompartido");

    avisarCorte({ codigo: "CREDENCIAL_RECHAZADA", hastaMs: Date.parse("2026-12-16T22:00:00Z") });

    expect(errorDeConsola).toHaveBeenCalledWith(
      "[correo] CREDENCIAL_RECHAZADA: sin cotizar con el Correo hasta 2026-12-16T22:00:00.000Z"
    );
  });
});
