/**
 * PATCH /admin/pedidos/:id/medio-pago por HTTP: la ruta real con su validación y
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
  const cambiarMedioPago = jest.fn();
  return {
    PedidoEstadoService: jest.fn(() => ({ cambiarMedioPago })),
    cambiarMedioPago,
    avisoVencido: jest.fn(() => false),
    sinPuntosFinales: real.sinPuntosFinales,
    SEGUIMIENTO_VALIDO: real.SEGUIMIENTO_VALIDO,
    AVANCES_PREPARACION: real.AVANCES_PREPARACION,
  };
});

const express = require("express");
const { cambiarMedioPago } = require("../../src/services/PedidoEstadoService");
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

beforeEach(() => cambiarMedioPago.mockReset());

/**
 * @description Cambia el medio del pedido 7 con el body dado.
 * @param {Object} cuerpo - Body.
 * @returns {Promise<Response>}
 */
const cambiar = (cuerpo) =>
  fetch(`${base}/admin/pedidos/7/medio-pago`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });

describe("PATCH /admin/pedidos/:id/medio-pago", () => {
  test("pasa el medio y el usuario de la sesión; ignora importes y usuario del body", async () => {
    cambiarMedioPago.mockResolvedValue({ cambiado: true, numero: "VEL-AAAAAA" });

    const respuesta = await cambiar({
      medioPago: "transferencia",
      usuarioId: 1,
      total: "1.00",
      ajustePago: "0",
    });

    expect(respuesta.status).toBe(200);
    expect(cambiarMedioPago).toHaveBeenCalledWith(7, {
      medioPago: "transferencia",
      confirmaSinPago: false,
      usuarioId: 42,
    });
  });

  test("confirmaSinPago true llega como true", async () => {
    cambiarMedioPago.mockResolvedValue({ cambiado: true, numero: "VEL-AAAAAA" });

    await cambiar({ medioPago: "efectivo", confirmaSinPago: true });

    expect(cambiarMedioPago).toHaveBeenCalledWith(7, {
      medioPago: "efectivo",
      confirmaSinPago: true,
      usuarioId: 42,
    });
  });

  test.each([
    ["sin medio", {}],
    ["Mercado Pago", { medioPago: "mercadopago" }],
    ["medio que no es texto", { medioPago: ["efectivo"] }],
    ["confirmaSinPago en texto", { medioPago: "efectivo", confirmaSinPago: "true" }],
  ])("%s: 400 y el servicio no se llama", async (_caso, cuerpo) => {
    const respuesta = await cambiar(cuerpo);

    expect(respuesta.status).toBe(400);
    expect(cambiarMedioPago).not.toHaveBeenCalled();
  });

  test.each([
    ["PEDIDO_NO_PAGABLE", 409],
    ["COMPROBANTE_INFORMADO", 409],
    ["MEDIO_PAGO_NO_DISPONIBLE", 503],
    ["NO_ENCONTRADO", 404],
  ])("%s del servicio responde %i", async (codigo, status) => {
    cambiarMedioPago.mockRejectedValue(new Error(codigo));

    const respuesta = await cambiar({ medioPago: "transferencia" });

    expect(respuesta.status).toBe(status);
    expect((await respuesta.json()).error).toBe(codigo);
  });
});
