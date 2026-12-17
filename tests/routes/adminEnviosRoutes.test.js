/**
 * La cotización de envío pasa por la sesión, el permiso y **después** su limitador
 * por usuario (X5): el limitador cuenta por req.usuario.id, que pone la sesión.
 */
// Sin base ni sesión: este test no depende del .env.
jest.mock("../../src/models", () => ({}));
jest.mock("../../src/middlewares/authMiddleware", () => ({ authMiddleware: jest.fn() }));

const { authMiddleware } = require("../../src/middlewares/authMiddleware");
const { permisoDe } = require("../../src/middlewares/crearProteger");
const { limitadorCotizacionEnvio } = require("../../src/middlewares/rateLimitMiddleware");
const router = require("../../src/routes/adminEnviosRoutes");

describe("adminEnviosRoutes", () => {
  const capas = router.stack.filter((c) => c.route);

  test("tiene una sola ruta: POST /admin/envios/cotizacion", () => {
    expect(capas.map((c) => [Object.keys(c.route.methods), c.route.path])).toEqual([
      [["post"], "/admin/envios/cotizacion"],
    ]);
  });

  test("sesión, permiso del admin y después el limitador por usuario", () => {
    const handlers = capas[0].route.stack.map((s) => s.handle);

    expect(handlers[0]).toBe(authMiddleware);
    expect(permisoDe(handlers[1])).toBe("VENTAS_REGISTRAR");
    expect(handlers[2]).toBe(limitadorCotizacionEnvio);
  });
});
