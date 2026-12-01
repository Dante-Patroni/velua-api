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

describe("procesarNotificacion", () => {
  it("consulta el pago y aprueba el pedido si todo coincide", async () => {
    const { servicio, procesadorPagos, pedidoRepository, pedidoEstadoService } = armar();

    const r = await servicio.procesarNotificacion(123);

    expect(procesadorPagos.obtenerPago).toHaveBeenCalledWith("123");
    expect(pedidoRepository.buscarPorNumero).toHaveBeenCalledWith("VEL-ABC234");
    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(7, {
      estado: "aprobado",
      pagoId: "123",
      metodo: "visa",
    });
    expect(r).toEqual({ procesado: true, numero: "VEL-ABC234" });
  });

  it("un pago rechazado pasa el pedido a rechazado", async () => {
    const { servicio, pedidoEstadoService } = armar({ elPago: pago({ estado: "rejected" }) });

    await servicio.procesarNotificacion("123");

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ estado: "rechazado" })
    );
  });

  it.each(["pending", "in_process", "authorized"])(
    "un pago %s (en curso) no mueve nada, ni busca el pedido",
    async (estado) => {
      const { servicio, pedidoRepository, pedidoEstadoService } = armar({
        elPago: pago({ estado }),
      });

      const r = await servicio.procesarNotificacion("123");

      expect(r).toEqual({ procesado: false, motivo: "SIN_RESULTADO" });
      expect(pedidoRepository.buscarPorNumero).not.toHaveBeenCalled();
      expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    }
  );

  it("si el pago no trae referencia o el pedido no existe, lo anota y no mueve nada", async () => {
    const { servicio, pedidoEstadoService, logger } = armar({ elPedido: null });

    const r = await servicio.procesarNotificacion("123");

    expect(r.motivo).toBe("PEDIDO_DESCONOCIDO");
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it("no toca un pedido de transferencia", async () => {
    const { servicio, pedidoEstadoService } = armar({
      elPedido: pedido({ medioPago: "transferencia" }),
    });

    const r = await servicio.procesarNotificacion("123");

    expect(r.motivo).toBe("MEDIO_INCORRECTO");
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
  });

  it.each([
    ["un monto menor", { monto: "1.00" }],
    ["otra moneda", { moneda: "USD" }],
  ])("no aprueba si el pago tiene %s", async (_caso, cambios) => {
    const { servicio, pedidoEstadoService, logger } = armar({ elPago: pago(cambios) });

    const r = await servicio.procesarNotificacion("123");

    expect(r.motivo).toBe("MONTO_NO_COINCIDE");
    expect(pedidoEstadoService.registrarResultadoPago).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("VEL-ABC234"));
  });

  it("un rechazo no necesita que coincida el monto", async () => {
    const { servicio, pedidoEstadoService } = armar({
      elPago: pago({ estado: "rejected", monto: "1.00" }),
    });

    await servicio.procesarNotificacion("123");

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalled();
  });

  it("devuelve el motivo si la máquina de estados no cambió nada", async () => {
    const { servicio } = armar({
      registro: { cambiado: false, numero: "VEL-ABC234", motivo: "YA_REGISTRADO" },
    });

    const r = await servicio.procesarNotificacion("123");

    expect(r).toEqual({ procesado: false, numero: "VEL-ABC234", motivo: "YA_REGISTRADO" });
  });

  it("anota en el log un pago aprobado sobre un pedido cerrado", async () => {
    const { servicio, logger } = armar({
      registro: { cambiado: false, numero: "VEL-ABC234", motivo: "REQUIERE_REVISION" },
    });

    await servicio.procesarNotificacion("123");

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("pedido cerrado"));
  });

  it("si Mercado Pago no responde, lanza el error para que el aviso se reintente", async () => {
    const { servicio } = armar();
    servicio.procesador.obtenerPago.mockRejectedValue(new Error("PROCESADOR_NO_DISPONIBLE"));

    await expect(servicio.procesarNotificacion("123")).rejects.toThrow("PROCESADOR_NO_DISPONIBLE");
  });
});

describe("aplicarPago", () => {
  it("aplica un pago ya consultado, sin volver a pedirlo al procesador", async () => {
    const procesadorPagos = { obtenerPago: jest.fn() };
    const pedidoRepository = {
      buscarPorNumero: jest.fn().mockResolvedValue({
        id: 22,
        numero: "VEL-UZQ4ZU",
        medioPago: "mercadopago",
        total: "8500.00",
        estadoPago: "pendiente",
        mpPaymentId: null,
      }),
    };
    const pedidoEstadoService = {
      registrarResultadoPago: jest.fn().mockResolvedValue({ cambiado: true }),
    };
    const servicio = new PagoWebhookService({
      procesadorPagos,
      pedidoRepository,
      pedidoEstadoService,
      logger: { error: jest.fn() },
    });

    const r = await servicio.aplicarPago({
      id: "182598690217",
      estado: "approved",
      detalle: "accredited",
      referencia: "VEL-UZQ4ZU",
      monto: "8500.00",
      moneda: "ARS",
      metodo: "account_money",
    });

    expect(r).toEqual({ procesado: true, numero: "VEL-UZQ4ZU" });
    expect(procesadorPagos.obtenerPago).not.toHaveBeenCalled();
    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(22, {
      estado: "aprobado",
      pagoId: "182598690217",
      metodo: "account_money",
    });
  });

  it("con origen job, se lo pasa al registro del resultado", async () => {
    const pedidoEstadoService = {
      registrarResultadoPago: jest.fn().mockResolvedValue({ cambiado: true }),
    };
    const servicio = new PagoWebhookService({
      procesadorPagos: {},
      pedidoRepository: {
        buscarPorNumero: jest.fn().mockResolvedValue({
          id: 22,
          numero: "VEL-UZQ4ZU",
          medioPago: "mercadopago",
          total: "8500.00",
          estadoPago: "pendiente",
          mpPaymentId: null,
        }),
      },
      pedidoEstadoService,
      logger: { error: jest.fn() },
    });

    await servicio.aplicarPago(
      {
        id: "1",
        estado: "approved",
        detalle: "accredited",
        referencia: "VEL-UZQ4ZU",
        monto: "8500.00",
        moneda: "ARS",
        metodo: "master",
      },
      { origen: "job" }
    );

    expect(pedidoEstadoService.registrarResultadoPago).toHaveBeenCalledWith(
      22,
      expect.objectContaining({ origen: "job" })
    );
  });

  it("un cobro duplicado queda en el log como error", async () => {
    const logger = { error: jest.fn() };
    const servicio = new PagoWebhookService({
      procesadorPagos: {},
      pedidoRepository: {
        buscarPorNumero: jest.fn().mockResolvedValue({
          id: 22,
          numero: "VEL-UZQ4ZU",
          medioPago: "mercadopago",
          total: "8500.00",
          estadoPago: "aprobado",
          mpPaymentId: "111",
        }),
      },
      pedidoEstadoService: {
        registrarResultadoPago: jest
          .fn()
          .mockResolvedValue({ cambiado: false, numero: "VEL-UZQ4ZU", motivo: "PAGO_DUPLICADO" }),
      },
      logger,
    });

    const r = await servicio.aplicarPago({
      id: "222",
      estado: "approved",
      detalle: "accredited",
      referencia: "VEL-UZQ4ZU",
      monto: "8500.00",
      moneda: "ARS",
      metodo: "master",
    });

    expect(r).toEqual({ procesado: false, numero: "VEL-UZQ4ZU", motivo: "PAGO_DUPLICADO" });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("cobro duplicado"));
  });
});
