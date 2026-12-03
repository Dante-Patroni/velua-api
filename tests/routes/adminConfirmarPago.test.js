/**
 * POST /admin/pedidos/:id/pago-confirmado por HTTP: la ruta real con su validación
 * y su controlador, detrás del mismo normalizarUnicode que la app, y el servicio
 * simulado para ver qué recibe. La sesión y el permiso (PAGOS_CONFIRMAR) se prueban
 * en el inventario de rutas (rutasPanel.test.js): acá la sesión simulada es la de
 * un admin.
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
  const confirmarPagoTransferencia = jest.fn();
  return {
    PedidoEstadoService: jest.fn(() => ({ confirmarPagoTransferencia })),
    confirmarPagoTransferencia,
    avisoVencido: jest.fn(() => false),
    sinPuntosFinales: real.sinPuntosFinales,
    SEGUIMIENTO_VALIDO: real.SEGUIMIENTO_VALIDO,
    AVANCES_PREPARACION: real.AVANCES_PREPARACION,
  };
});

const express = require("express");
const { confirmarPagoTransferencia } = require("../../src/services/PedidoEstadoService");
const { normalizarUnicode } = require("../../src/middlewares/normalizarUnicode");
const router = require("../../src/routes/adminPedidosRoutes");

const RUTA = "/admin/pedidos/7/pago-confirmado";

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

/**
 * @description Confirma el pago del pedido 7 con el body dado.
 * @param {Object} cuerpo - Body.
 * @returns {Promise<Response>}
 */
const confirmar = (cuerpo) =>
  fetch(`${base}${RUTA}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });

describe("POST /admin/pedidos/:id/pago-confirmado", () => {
  test("pasa el número tal cual y el usuario de la sesión, nunca del body", async () => {
    confirmarPagoTransferencia.mockResolvedValue({ confirmado: true, numero: "VEL-AAAAAA" });

    const respuesta = await confirmar({
      verificadoEnBanco: true,
      numeroOperacion: "0012-3456 789",
      usuarioId: 1,
    });

    expect(respuesta.status).toBe(200);
    expect(confirmarPagoTransferencia).toHaveBeenCalledWith(7, {
      usuarioId: 42,
      verificadoEnBanco: true,
      numeroOperacion: "0012-3456 789",
      pagoCompartido: undefined,
      pedidosVistos: undefined,
      sumaVista: undefined,
    });
  });

  test("pagoCompartido con su huella llega al servicio", async () => {
    confirmarPagoTransferencia.mockResolvedValue({
      confirmado: true,
      numero: "VEL-AAAAAA",
      compartidaCon: ["VEL-BBBBBB"],
    });

    const respuesta = await confirmar({
      verificadoEnBanco: true,
      numeroOperacion: "123456",
      pagoCompartido: true,
      pedidosVistos: [41],
      sumaVista: "31200.00",
    });

    expect(respuesta.status).toBe(200);
    expect(confirmarPagoTransferencia).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ pagoCompartido: true, pedidosVistos: [41], sumaVista: "31200.00" })
    );
  });

  const HUELLA = { pedidosVistos: [41], sumaVista: "31200.00" };

  test.each([
    ["sin huella", {}],
    ["sin pedidosVistos", { sumaVista: "31200.00" }],
    ["sin sumaVista", { pedidosVistos: [41] }],
    ["pedidosVistos vacío", { ...HUELLA, pedidosVistos: [] }],
    ["pedidosVistos que no es lista", { ...HUELLA, pedidosVistos: 41 }],
    ["un id como texto", { ...HUELLA, pedidosVistos: ["41"] }],
    ["un id 0", { ...HUELLA, pedidosVistos: [0] }],
    ["un id negativo", { ...HUELLA, pedidosVistos: [-1] }],
    ["un id decimal", { ...HUELLA, pedidosVistos: [4.5] }],
    ["un id de 2^53", { ...HUELLA, pedidosVistos: [2 ** 53] }],
    ["ids repetidos", { ...HUELLA, pedidosVistos: [41, 41] }],
    ["51 ids", { ...HUELLA, pedidosVistos: Array.from({ length: 51 }, (_, i) => i + 1) }],
    ["la suma como número", { ...HUELLA, sumaVista: 31200 }],
    ["la suma sin decimales", { ...HUELLA, sumaVista: "31200" }],
    ["la suma con separador de miles", { ...HUELLA, sumaVista: "31.200,00" }],
    ["la suma negativa", { ...HUELLA, sumaVista: "-31200.00" }],
  ])("con pagoCompartido y %s responde 400 y no confirma", async (_caso, huella) => {
    const respuesta = await confirmar({
      verificadoEnBanco: true,
      numeroOperacion: "123456",
      pagoCompartido: true,
      ...huella,
    });

    expect(respuesta.status).toBe(400);
    expect(confirmarPagoTransferencia).not.toHaveBeenCalled();
  });

  test.each([
    ["pedidosVistos", { pedidosVistos: [41] }],
    ["sumaVista", { sumaVista: "31200.00" }],
    ["la huella completa", HUELLA],
  ])("%s sin pagoCompartido responde 400 y no confirma", async (_caso, huella) => {
    const respuesta = await confirmar({
      verificadoEnBanco: true,
      numeroOperacion: "123456",
      ...huella,
    });

    expect(respuesta.status).toBe(400);
    expect(confirmarPagoTransferencia).not.toHaveBeenCalled();
  });

  test("GRUPO_CAMBIO responde 409 con el grupo actual", async () => {
    const details = {
      pedidos: [
        {
          id: 41,
          numero: "VEL-BBBBBB",
          total: "18500.00",
          estadoPago: "aprobado",
          estadoPedido: "nuevo",
        },
      ],
      sumaConEste: "31200.00",
    };
    confirmarPagoTransferencia.mockRejectedValue(
      Object.assign(new Error("GRUPO_CAMBIO"), { details })
    );

    const respuesta = await confirmar({
      verificadoEnBanco: true,
      numeroOperacion: "123456",
      pagoCompartido: true,
      ...HUELLA,
    });

    expect(respuesta.status).toBe(409);
    expect(await respuesta.json()).toEqual({ error: "GRUPO_CAMBIO", details });
  });

  test.each([false, "true", 1, null, {}])(
    "pagoCompartido %j responde 400 y no confirma",
    async (valor) => {
      const respuesta = await confirmar({
        verificadoEnBanco: true,
        numeroOperacion: "123456",
        pagoCompartido: valor,
      });

      expect(respuesta.status).toBe(400);
      expect(confirmarPagoTransferencia).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["sin número", {}],
    ["un número que no es texto", { numeroOperacion: 12345678 }],
    ["un número vacío", { numeroOperacion: "" }],
    ["un número corto", { numeroOperacion: "1-2-3" }],
    ["solo ceros", { numeroOperacion: "0000" }],
    ["más de 60 caracteres", { numeroOperacion: "1".repeat(61) }],
    ["41 caracteres sin separadores", { numeroOperacion: "1".repeat(41) }],
    // normalizarUnicode lleva a NFC, no a NFKC: los dígitos de ancho completo siguen
    // siendo otros caracteres y se rechazan.
    ["dígitos de ancho completo", { numeroOperacion: "１２３４５６" }],
    ["una letra cirílica parecida", { numeroOperacion: "АB123" }],
    ["una i sin punto", { numeroOperacion: "AB1ı" }],
    ["un salto de línea", { numeroOperacion: "1234\n5678" }],
    ["una lista", { numeroOperacion: ["12345"] }],
  ])("con %s responde 400 y no confirma", async (_caso, cambios) => {
    const respuesta = await confirmar({ verificadoEnBanco: true, ...cambios });

    expect(respuesta.status).toBe(400);
    const cuerpo = await respuesta.json();
    expect(cuerpo.error).toBe("DATOS_INVALIDOS");
    expect(confirmarPagoTransferencia).not.toHaveBeenCalled();
  });

  test("el número usado en otros pedidos: 409 OPERACION_YA_USADA con el grupo y la suma", async () => {
    const details = {
      pedidos: [
        {
          id: 2,
          numero: "VEL-BBBBBB",
          total: "18500.00",
          estadoPago: "aprobado",
          estadoPedido: "nuevo",
        },
      ],
      sumaConEste: "31200.50",
    };
    confirmarPagoTransferencia.mockRejectedValue(
      Object.assign(new Error("OPERACION_YA_USADA"), { details })
    );

    const respuesta = await confirmar({ verificadoEnBanco: true, numeroOperacion: "123456" });

    expect(respuesta.status).toBe(409);
    expect(await respuesta.json()).toEqual({ error: "OPERACION_YA_USADA", details });
  });

  test("dos deadlocks seguidos: 409 CONFLICTO_REINTENTABLE", async () => {
    confirmarPagoTransferencia.mockRejectedValue(new Error("CONFLICTO_REINTENTABLE"));

    const respuesta = await confirmar({ verificadoEnBanco: true, numeroOperacion: "123456" });

    expect(respuesta.status).toBe(409);
    expect(await respuesta.json()).toEqual({ error: "CONFLICTO_REINTENTABLE" });
  });
});
