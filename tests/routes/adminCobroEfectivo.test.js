/**
 * POST /admin/pedidos/:id/cobro-efectivo por HTTP: la ruta real con su validación y
 * su controlador, con el servicio simulado para ver qué recibe. El permiso
 * (PAGOS_CONFIRMAR) se prueba en el inventario de rutas (rutasPanel.test.js).
 */
jest.mock("../../src/models", () => ({}));
jest.mock("../../src/middlewares/proteger", () => ({
  proteger: () => (req, _res, next) => {
    req.usuario = { id: 42, rol: "admin" };
    next();
  },
}));
jest.mock("../../src/services/PedidoEstadoService", () => {
  const real = jest.requireActual("../../src/services/PedidoEstadoService");
  const registrarCobroEfectivo = jest.fn();
  return {
    PedidoEstadoService: jest.fn(() => ({ registrarCobroEfectivo })),
    registrarCobroEfectivo,
    avisoVencido: jest.fn(() => false),
    sinPuntosFinales: real.sinPuntosFinales,
    SEGUIMIENTO_VALIDO: real.SEGUIMIENTO_VALIDO,
    AVANCES_PREPARACION: real.AVANCES_PREPARACION,
  };
});

const express = require("express");
const { registrarCobroEfectivo } = require("../../src/services/PedidoEstadoService");
const { normalizarUnicode } = require("../../src/middlewares/normalizarUnicode");
const router = require("../../src/routes/adminPedidosRoutes");

let servidor;
let base;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(normalizarUnicode);
  app.use(router);
  await new Promise((listo) => {
    servidor = app.listen(0, "127.0.0.1", listo);
  });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

afterAll(() => new Promise((listo) => servidor.close(listo)));

beforeEach(() => registrarCobroEfectivo.mockReset());

/**
 * @description Registra el cobro del pedido 7 con el body dado.
 * @param {Object} cuerpo - Body.
 * @returns {Promise<Response>}
 */
const cobrar = (cuerpo) =>
  fetch(`${base}/admin/pedidos/7/cobro-efectivo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });

describe("POST /admin/pedidos/:id/cobro-efectivo", () => {
  test("pasa la confirmación, el total visto y el usuario de la sesión; ignora el resto", async () => {
    registrarCobroEfectivo.mockResolvedValue({ registrado: true, numero: "VEL-AAAAAA" });

    const respuesta = await cobrar({
      cobroConfirmado: true,
      totalVisto: "7650.00",
      usuarioId: 1,
      estadoPago: "aprobado",
      total: "1.00",
    });

    expect(respuesta.status).toBe(200);
    expect(registrarCobroEfectivo).toHaveBeenCalledWith(7, {
      usuarioId: 42,
      cobroConfirmado: true,
      totalVisto: "7650.00",
    });
  });

  test.each([
    ["sin cuerpo", {}],
    ["cobroConfirmado en texto", { cobroConfirmado: "true", totalVisto: "7650.00" }],
    ["cobroConfirmado en false", { cobroConfirmado: false, totalVisto: "7650.00" }],
    ["sin totalVisto", { cobroConfirmado: true }],
    ["totalVisto como número", { cobroConfirmado: true, totalVisto: 7650 }],
    ["totalVisto sin decimales", { cobroConfirmado: true, totalVisto: "7650" }],
    ["totalVisto en notación científica", { cobroConfirmado: true, totalVisto: "7.65e3" }],
  ])("%s: 400 y el servicio no se llama", async (_caso, cuerpo) => {
    const respuesta = await cobrar(cuerpo);

    expect(respuesta.status).toBe(400);
    expect(registrarCobroEfectivo).not.toHaveBeenCalled();
  });

  test.each([
    ["PEDIDO_NO_PAGABLE", 409],
    ["TOTAL_CAMBIO", 409],
    ["CONFLICTO_REINTENTABLE", 409],
    ["NO_ENCONTRADO", 404],
  ])("%s del servicio responde %i", async (codigo, status) => {
    registrarCobroEfectivo.mockRejectedValue(new Error(codigo));

    const respuesta = await cobrar({ cobroConfirmado: true, totalVisto: "7650.00" });

    expect(respuesta.status).toBe(status);
    expect((await respuesta.json()).error).toBe(codigo);
  });

  test("TOTAL_CAMBIO lleva el total actual en details", async () => {
    registrarCobroEfectivo.mockRejectedValue(
      Object.assign(new Error("TOTAL_CAMBIO"), { details: { totalActual: "8000.00" } })
    );

    const respuesta = await cobrar({ cobroConfirmado: true, totalVisto: "7650.00" });

    expect(await respuesta.json()).toEqual({
      error: "TOTAL_CAMBIO",
      details: { totalActual: "8000.00" },
    });
  });
});
