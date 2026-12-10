const { encabezadosSeguridad, ENCABEZADOS } = require("../../src/middlewares/encabezadosSeguridad");

describe("encabezadosSeguridad", () => {
  it("pone los seis encabezados y sigue", () => {
    const puestos = {};
    const res = { setHeader: (nombre, valor) => (puestos[nombre] = valor) };
    const next = jest.fn();

    encabezadosSeguridad({}, res, next);

    expect(puestos).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Strict-Transport-Security": "max-age=31536000",
      "Cache-Control": "no-store",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("la lista no se puede cambiar en tiempo de ejecución", () => {
    expect(Object.isFrozen(ENCABEZADOS)).toBe(true);
  });
});

/**
 * Prueba la app real por HTTP, no solo el middleware: si alguien saca el
 * app.use o lo mueve después de una ruta, estos tests fallan. Se usan rutas que
 * no tocan la base.
 */
describe("encabezados en la app", () => {
  let servidor;
  let base;

  // Cargar app.js entero puede pasar los 5 s por defecto en Windows con el disco
  // ocupado (mismo motivo que en documentacion.test.js).
  const CARGA_DE_LA_APP = 30000;

  beforeAll(async () => {
    const app = require("../../src/app");
    await new Promise((resolve) => {
      servidor = app.listen(0, "127.0.0.1", resolve);
    });
    base = `http://127.0.0.1:${servidor.address().port}`;
  }, CARGA_DE_LA_APP);

  afterAll(async () => {
    await new Promise((resolve) => servidor.close(resolve));
  });

  const esperarEncabezados = (respuesta) => {
    expect(respuesta.headers.get("x-powered-by")).toBeNull();
    expect(respuesta.headers.get("x-content-type-options")).toBe("nosniff");
    expect(respuesta.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(respuesta.headers.get("x-frame-options")).toBe("DENY");
    expect(respuesta.headers.get("referrer-policy")).toBe("no-referrer");
    expect(respuesta.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(respuesta.headers.get("cache-control")).toBe("no-store");
  };

  it("una ruta inexistente responde 404 con los encabezados y sin X-Powered-By", async () => {
    const respuesta = await fetch(`${base}/api/v1/no-existe`);
    expect(respuesta.status).toBe(404);
    esperarEncabezados(respuesta);
  });

  it("un JSON mal formado también lleva los encabezados", async () => {
    const respuesta = await fetch(`${base}/api/v1/cotizar`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{no es json",
    });
    expect(respuesta.status).toBe(400);
    esperarEncabezados(respuesta);
  });

  it("un preflight de CORS también lleva los encabezados", async () => {
    const respuesta = await fetch(`${base}/api/v1/cotizar`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://sitio-ajeno.example",
        "Access-Control-Request-Method": "POST",
      },
    });
    esperarEncabezados(respuesta);
  });
});
