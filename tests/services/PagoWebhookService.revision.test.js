/**
 * Webhook y reconciliación de Mercado Pago: qué hace cada estado según qué es el
 * pago para el pedido (threat model de pagos, filas 1 y 2; condiciones del mentor
 * del 01/12).
 */
const { PagoWebhookService } = require("../../src/services/PagoWebhookService");

const pago = (cambios = {}) => ({
  id: "123",
  estado: "approved",
  detalle: "accredited",
  referencia: "VEL-ABC234",
  monto: "17000.00",
  moneda: "ARS",
  metodo: "visa",
  ...cambios,
});

const pedido = (cambios = {}) => ({
  id: 7,
  numero: "VEL-ABC234",
  medioPago: "mercadopago",
  total: "17000.00",
  estadoPago: "pendiente",
  mpPaymentId: null,
  ...cambios,
});

const armar = ({
  elPago = pago(),
  elPedido = pedido(),
  registro = { cambiado: true, numero: "VEL-ABC234" },
} = {}) => {
  const procesadorPagos = { obtenerPago: jest.fn().mockResolvedValue(elPago) };
  const pedidoRepository = { buscarPorNumero: jest.fn().mockResolvedValue(elPedido) };
  const pedidoEstadoService = {
    registrarResultadoPago: jest.fn().mockResolvedValue(registro),
    marcarRevisionPago: jest.fn().mockResolvedValue({ marcado: true, numero: "VEL-ABC234" }),
    anotarPago: jest.fn().mockResolvedValue({ anotado: true, numero: "VEL-ABC234" }),
  };
  const logger = { error: jest.fn() };
  const servicio = new PagoWebhookService({
    procesadorPagos,
    pedidoRepository,
    pedidoEstadoService,
    logger,
  });
  return { servicio, procesadorPagos, pedidoRepository, pedidoEstadoService, logger };
};

/**
 * @description Aplica un pago a un pedido y devuelve qué hizo el servicio.
 * @param {Object} cambiosPago - Cambios sobre el pago por defecto.
 * @param {Object} [cambiosPedido] - Cambios sobre el pedido por defecto.
 * @returns {Promise<Object>} El resultado y los mocks.
 */
const aplicar = async (cambiosPago, cambiosPedido = {}) => {
  const piezas = armar({ elPago: pago(cambiosPago), elPedido: pedido(cambiosPedido) });
  const r = await piezas.servicio.aplicarPago(pago(cambiosPago));
  return { r, ...piezas };
};
const APROBADO_CON_RESPALDO = { estadoPago: "aprobado", mpPaymentId: "123" };

describe("el pago que respalda un pedido aprobado", () => {
  it("approved + accredited sigue el camino de siempre (YA_REGISTRADO)", async () => {
    const { pedidoEstadoService } = await aplicar({}, APROBADO_CON_RESPALDO);

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
  });

  it.each([
    ["refunded", "refunded"],
    ["approved", "partially_refunded"],
    ["charged_back", "settled"],
    ["in_mediation", "pending"],
    ["cancelled", "by_collector"],
    ["rejected", "cc_rejected_other_reason"],
    ["estado_futuro", null],
  ])("%s/%s: se revisa y bloquea", async (estado, detalle) => {
    const { r, pedidoEstadoService, logger } = await aplicar(
      { estado, detalle },
      APROBADO_CON_RESPALDO
    );

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(7, {
      pagoId: "123",
      estado,
      detalle: detalle ?? "sin_detalle",
      motivo: "CAMBIO_EL_PAGO_DEL_PEDIDO",
      origen: "webhook",
    });
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(r).toEqual({ procesado: false, numero: "VEL-ABC234", motivo: "REVISION_PAGO" });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("se bloquea la preparación"));
  });
});

describe("otro pago de un pedido aprobado (por ejemplo, el duplicado)", () => {
  const OTRO = { estadoPago: "aprobado", mpPaymentId: "999" };

  it.each(["refunded", "cancelled", "rejected"])(
    "%s (la dueña devolvió el duplicado): se anota y NO bloquea",
    async (estado) => {
      const { r, pedidoEstadoService } = await aplicar({ estado, detalle: "refunded" }, OTRO);

      expect(pedidoEstadoService.anotarPago).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ pagoId: "123", estado })
      );
      expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
      expect(r.motivo).toBe("ANOTADO");
    }
  );

  it.each([
    ["charged_back", "in_process"],
    ["in_mediation", "pending"],
    ["approved", "partially_refunded"],
    ["estado_futuro", null],
  ])("%s/%s: se revisa (una disputa sobre cualquier pago del pedido)", async (estado, detalle) => {
    const { pedidoEstadoService } = await aplicar({ estado, detalle }, OTRO);

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ motivo: "OTRO_PAGO_EN_DISPUTA_O_DESCONOCIDO" })
    );
  });

  it("approved + accredited: el camino del cobro duplicado de siempre", async () => {
    const { pedidoEstadoService } = await aplicar({}, OTRO);

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
  });
});

describe("un pedido sin un pago que lo respalde (pendiente o rechazado)", () => {
  it("regresión: approved + accredited lo aprueba", async () => {
    const { pedidoEstadoService } = await aplicar({});

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ estado: "aprobado" })
    );
  });

  it("approved + partially_refunded NUNCA lo aprueba: queda pendiente y en revisión", async () => {
    const { pedidoEstadoService } = await aplicar({
      estado: "approved",
      detalle: "partially_refunded",
    });

    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ detalle: "partially_refunded", motivo: "ESTADO_SIN_APROBAR" })
    );
  });

  it("approved sin detalle tampoco lo aprueba (falla cerrado)", async () => {
    const { pedidoEstadoService } = await aplicar({ estado: "approved", detalle: null });

    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalled();
  });

  it.each(["refunded", "charged_back", "in_mediation", "estado_futuro"])(
    "%s: se revisa",
    async (estado) => {
      const { pedidoEstadoService } = await aplicar({ estado, detalle: null });

      expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalled();
      expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    }
  );

  it("cancelled (un pago que nunca se cobró) se ignora", async () => {
    const { r, pedidoEstadoService } = await aplicar({ estado: "cancelled", detalle: "expired" });

    expect(r).toEqual({ procesado: false, numero: "VEL-ABC234", motivo: "SIN_RESULTADO" });
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.anotarPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
  });

  it("rejected lo rechaza, como siempre", async () => {
    const { pedidoEstadoService } = await aplicar(
      { estado: "rejected", detalle: "cc_rejected_other_reason" },
      { estadoPago: "rechazado" }
    );

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ estado: "rechazado" })
    );
  });
});

describe("un pedido cerrado", () => {
  it("un pago devuelto sobre un pedido cancelado se anota, sin marcar", async () => {
    const { pedidoEstadoService } = await aplicar(
      { estado: "refunded", detalle: "refunded" },
      { estadoPago: "cancelado" }
    );

    expect(pedidoEstadoService.anotarPago).toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
  });
});

describe("lo que viene de Mercado Pago no se copia tal cual", () => {
  it("un estado o un detalle con caracteres raros quedan como 'otro'", async () => {
    const { pedidoEstadoService } = await aplicar({ estado: "<script>", detalle: "a b; DROP" });

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ estado: "otro", detalle: "otro" })
    );
  });

  it("un id de pago raro queda como 'otro'", async () => {
    const { pedidoEstadoService } = await aplicar(
      { id: "123:refunded:x", estado: "refunded", detalle: "refunded" },
      { estadoPago: "aprobado", mpPaymentId: "123:refunded:x" }
    );

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ pagoId: "otro" })
    );
  });
});

it("un aviso atrasado usa el estado actual de la consulta, no el del aviso", async () => {
  // Llega el aviso de la disputa después del contracargo: la consulta a Mercado Pago
  // devuelve el estado de hoy (charged_back), el mismo que ya marcó el pedido.
  const { servicio, pedidoEstadoService } = armar({
    elPago: pago({ estado: "charged_back", detalle: "settled" }),
    elPedido: pedido(APROBADO_CON_RESPALDO),
  });

  await servicio.procesarNotificacion("123");
  await servicio.procesarNotificacion("123");

  const claves = pedidoEstadoService.marcarRevisionPago.mock.calls.map(
    ([, d]) => `${d.pagoId}:${d.estado}:${d.detalle}`
  );
  expect(claves).toEqual(["123:charged_back:settled", "123:charged_back:settled"]);
});

describe("un pago acreditado con otro monto (fila 15)", () => {
  it.each([
    ["un monto menor", { monto: "1.00" }, "cobró 1.00 ARS y el total es 17000.00 ARS"],
    ["otra moneda", { moneda: "USD" }, "cobró 17000.00 USD y el total es 17000.00 ARS"],
  ])("en un pedido pendiente, %s marca la revisión y no aprueba", async (_caso, cambios, texto) => {
    const { r, pedidoEstadoService } = await aplicar(cambios);

    expect(r).toEqual({ procesado: false, numero: "VEL-ABC234", motivo: "MONTO_NO_COINCIDE" });
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(7, {
      pagoId: "123",
      estado: "approved",
      detalle: "accredited",
      motivo: `MONTO_NO_COINCIDE: ${texto}`,
      origen: "webhook",
    });
  });

  it("en un pedido aprobado, otro pago con otro monto también se revisa (plata para devolver)", async () => {
    const { pedidoEstadoService } = await aplicar(
      { id: "456", monto: "500.00" },
      { estadoPago: "aprobado", mpPaymentId: "123" }
    );

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        pagoId: "456",
        motivo: expect.stringContaining("MONTO_NO_COINCIDE"),
      })
    );
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
  });

  it("en un pedido cancelado se anota en el historial, sin marcar", async () => {
    const { pedidoEstadoService } = await aplicar({ monto: "1.00" }, { estadoPago: "cancelado" });

    expect(pedidoEstadoService.anotarPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ pagoId: "123", estado: "approved" })
    );
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
  });

  it("un importe con formato raro no se copia al historial", async () => {
    const { pedidoEstadoService } = await aplicar({ monto: "1e9; DROP", moneda: "pesos" });

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        motivo: "MONTO_NO_COINCIDE: cobró otro otro y el total es 17000.00 ARS",
      })
    );
  });
});

describe("un pedido aprobado sin el pago que lo aprobó registrado", () => {
  const SIN_ID = { estadoPago: "aprobado", mpPaymentId: null };

  it.each([
    ["refunded", "refunded"],
    ["charged_back", "settled"],
    ["cancelled", "by_collector"],
  ])("%s se revisa, porque no se sabe si es el pago del pedido", async (estado, detalle) => {
    const { pedidoEstadoService } = await aplicar({ estado, detalle }, SIN_ID);

    expect(pedidoEstadoService.marcarRevisionPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ motivo: "APROBADO_SIN_PAGO_REGISTRADO" })
    );
    expect(pedidoEstadoService.anotarPago).not.toHaveBeenCalled();
  });

  it("un pago acreditado sigue el camino de siempre", async () => {
    const { pedidoEstadoService } = await aplicar({}, SIN_ID);

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalled();
    expect(pedidoEstadoService.marcarRevisionPago).not.toHaveBeenCalled();
  });
});

describe("el log no copia lo que manda Mercado Pago", () => {
  it("una referencia rara aparece como 'otro'", async () => {
    const { servicio, logger } = armar({
      elPago: pago({ referencia: "VEL-ABC234\nfalso" }),
      elPedido: null,
    });

    await servicio.procesarNotificacion("123");

    expect(logger.error).toHaveBeenCalledWith('[webhook] pago 123: no hay pedido "otro"');
  });

  it("un id de pago raro aparece como 'otro'", async () => {
    const { servicio, logger } = armar({
      elPago: pago({ id: "123\n[job] falso" }),
      elPedido: pedido({ medioPago: "transferencia" }),
    });

    await servicio.procesarNotificacion("123");

    expect(logger.error).toHaveBeenCalledWith(
      "[webhook] pago otro: VEL-ABC234 no es de Mercado Pago"
    );
  });
});
