const PedidoController = require("../../src/controllers/PedidoController");

/**
 * @description Response falsa de Express que registra status y json.
 * @returns {Object} Response simulada.
 */
const crearRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe("PedidoController.crear", () => {
  test("al servicio llegan los campos del checkout y, aparte, el User-Agent (del encabezado) y el consentimiento", async () => {
    const servicio = { crearPedido: jest.fn(async () => ({ numero: "VEL-ABC234" })) };
    const res = crearRes();
    const body = {
      items: [{ varianteId: 1, cantidad: 1 }],
      cliente: { nombre: "Ana" },
      entrega: { metodo: "retiro" },
      medioPago: "transferencia",
      totalEsperado: "100.00",
      notas: "",
      userAgent: "lo que diga el cuerpo no cuenta",
      consentimientoMeta: true,
      versionPrivacidad: "1",
    };
    const req = { body, get: jest.fn((h) => (h === "user-agent" ? "Mozilla/5.0" : undefined)) };

    await new PedidoController(servicio).crear(req, res);

    expect(servicio.crearPedido).toHaveBeenCalledWith(
      {
        items: body.items,
        cliente: body.cliente,
        entrega: body.entrega,
        medioPago: body.medioPago,
        totalEsperado: body.totalEsperado,
        notas: body.notas,
      },
      { userAgent: "Mozilla/5.0", consentimientoMeta: true, versionPrivacidad: "1" }
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
