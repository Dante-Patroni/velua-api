/**
 * El filtro avisoVencido del listado de pedidos del panel, por HTTP: la ruta real
 * con su validación y su controlador, y el servicio simulado para ver qué recibe.
 * La sesión y los permisos se prueban en el inventario de rutas (rutasPanel.test.js):
 * acá se dejan pasar.
 */
// Sin base ni sesión: los modelos cargan el .env y la sesión exige JWT_SECRET.
jest.mock("../../src/models", () => ({}));
jest.mock("../../src/middlewares/proteger", () => ({
  proteger: () => (_req, _res, next) => next(),
}));
jest.mock("../../src/services/PedidoAdminService", () => {
  const listar = jest.fn();
  return { PedidoAdminService: jest.fn(() => ({ listar })), listar };
});

const express = require("express");
const { listar } = require("../../src/services/PedidoAdminService");
const router = require("../../src/routes/adminPedidosRoutes");

let servidor;
let base;

beforeAll(async () => {
  const app = express();
  app.use(router);
  await new Promise((listo) => {
    servidor = app.listen(0, "127.0.0.1", listo);
  });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

afterAll(() => new Promise((listo) => servidor.close(listo)));

beforeEach(() => {
  listar.mockResolvedValue({ datos: [], meta: { pagina: 1, limite: 20, total: 0 } });
});

/**
 * @description Pide el listado con la query dada.
 * @param {string} query - Query string, sin el "?".
 * @returns {Promise<Response>}
 */
const pedirListado = (query) => fetch(`${base}/admin/pedidos?${query}`);

describe("GET /admin/pedidos?avisoVencido", () => {
  test("con true, el servicio recibe el filtro encendido", async () => {
    const respuesta = await pedirListado("avisoVencido=true");

    expect(respuesta.status).toBe(200);
    expect(listar).toHaveBeenCalledWith(expect.objectContaining({ avisoVencido: true }));
  });

  test("sin el parámetro, el filtro queda apagado", async () => {
    const respuesta = await pedirListado("pagina=1");

    expect(respuesta.status).toBe(200);
    expect(listar).toHaveBeenCalledWith(expect.objectContaining({ avisoVencido: false }));
  });

  test("se combina con los otros filtros", async () => {
    await pedirListado("avisoVencido=true&estadoPago=rechazado");

    expect(listar).toHaveBeenCalledWith(
      expect.objectContaining({ avisoVencido: true, estadoPago: "rechazado" })
    );
  });

  test.each(["false", "1", "TRUE", "", "true ", "si"])(
    'con "%s" responde 400 y no consulta',
    async (valor) => {
      const respuesta = await pedirListado(`avisoVencido=${encodeURIComponent(valor)}`);

      expect(respuesta.status).toBe(400);
      expect(listar).not.toHaveBeenCalled();
    }
  );

  test("repetido responde 400 (no se apaga en silencio)", async () => {
    const respuesta = await pedirListado("avisoVencido=true&avisoVencido=true");

    expect(respuesta.status).toBe(400);
    expect(listar).not.toHaveBeenCalled();
  });
});
