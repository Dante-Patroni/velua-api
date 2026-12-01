/**
 * POST /admin/pedidos/:id/revision-pago/resolucion por HTTP: la ruta real con su
 * validación y su controlador, y el servicio simulado para ver qué recibe. La
 * sesión y el permiso (PAGOS_CONFIRMAR) se prueban en el inventario de rutas
 * (rutasPanel.test.js): acá la sesión simulada es la de un admin.
 */
jest.mock("../../src/models", () => ({}));
jest.mock("../../src/middlewares/proteger", () => ({
  proteger: () => (req, _res, next) => {
    req.usuario = { id: 42, rol: "admin" };
    next();
  },
}));
jest.mock("../../src/services/PedidoEstadoService", () => {
  const resolverRevisionPago = jest.fn();
  const cambiarEstadoPreparacion = jest.fn();
  return {
    PedidoEstadoService: jest.fn(() => ({ resolverRevisionPago, cambiarEstadoPreparacion })),
    resolverRevisionPago,
    cambiarEstadoPreparacion,
    avisoVencido: jest.fn(() => false),
    sinPuntosFinales: jest.requireActual("../../src/services/PedidoEstadoService").sinPuntosFinales,
    SEGUIMIENTO_VALIDO: jest.requireActual("../../src/services/PedidoEstadoService")
      .SEGUIMIENTO_VALIDO,
    AVANCES_PREPARACION: jest.requireActual("../../src/services/PedidoEstadoService")
      .AVANCES_PREPARACION,
  };
});

const express = require("express");
const {
  resolverRevisionPago,
  cambiarEstadoPreparacion,
} = require("../../src/services/PedidoEstadoService");
const router = require("../../src/routes/adminPedidosRoutes");

const MOTIVO = "La devolución fue del pago duplicado";

let servidor;
let base;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise((listo) => {
    servidor = app.listen(0, "127.0.0.1", listo);
  });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

afterAll(() => new Promise((listo) => servidor.close(listo)));

/**
 * @description Manda un JSON a una ruta del panel.
 * @param {string} metodo - POST o PATCH.
 * @param {string} ruta - Ruta sin la base.
 * @param {Object} cuerpo - Body.
 * @returns {Promise<Response>}
 */
const enviar = (metodo, ruta, cuerpo) =>
  fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });

describe("POST /admin/pedidos/:id/revision-pago/resolucion", () => {
  test("resuelve con el motivo limpio y el usuario de la sesión, nunca del body", async () => {
    resolverRevisionPago.mockResolvedValue({ resuelto: true, numero: "VEL-AAAAAA" });

    const respuesta = await enviar("POST", "/admin/pedidos/7/revision-pago/resolucion", {
      motivo: `  ${MOTIVO}...  `,
      usuarioId: 1,
    });

    expect(respuesta.status).toBe(200);
    expect(await respuesta.json()).toEqual({ resuelto: true, numero: "VEL-AAAAAA" });
    expect(resolverRevisionPago).toHaveBeenCalledWith(7, { motivo: MOTIVO, usuarioId: 42 });
  });

  test.each([
    ["sin motivo", {}],
    ["un motivo corto", { motivo: "ok" }],
    ["un motivo de puntos", { motivo: "......." }],
    ["un motivo que no es texto", { motivo: 12345 }],
    ["un motivo de más de 500", { motivo: "a".repeat(501) }],
  ])("con %s responde 400 y no resuelve", async (_caso, cuerpo) => {
    const respuesta = await enviar("POST", "/admin/pedidos/7/revision-pago/resolucion", cuerpo);

    expect(respuesta.status).toBe(400);
    expect(resolverRevisionPago).not.toHaveBeenCalled();
  });

  test("con un id mal formado responde 400", async () => {
    const respuesta = await enviar("POST", "/admin/pedidos/abc/revision-pago/resolucion", {
      motivo: MOTIVO,
    });

    expect(respuesta.status).toBe(400);
    expect(resolverRevisionPago).not.toHaveBeenCalled();
  });

  test("un pedido que no existe: 404", async () => {
    resolverRevisionPago.mockRejectedValue(new Error("NO_ENCONTRADO"));

    const respuesta = await enviar("POST", "/admin/pedidos/7/revision-pago/resolucion", {
      motivo: MOTIVO,
    });

    expect(respuesta.status).toBe(404);
  });
});

describe("PATCH /admin/pedidos/:id/preparacion con una revisión pendiente", () => {
  test("REVISION_DE_PAGO_PENDIENTE responde 409", async () => {
    cambiarEstadoPreparacion.mockRejectedValue(new Error("REVISION_DE_PAGO_PENDIENTE"));

    const respuesta = await enviar("PATCH", "/admin/pedidos/7/preparacion", {
      estado: "en_preparacion",
    });

    expect(respuesta.status).toBe(409);
    expect(await respuesta.json()).toEqual({ error: "REVISION_DE_PAGO_PENDIENTE" });
  });
});
