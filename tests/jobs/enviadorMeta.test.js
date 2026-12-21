const {
  EnviadorMeta,
  INTENTOS_MAX,
  VENCE_MS,
  COLGADO_MS,
  ESPERA_INTERRUPTOR_MS,
} = require("../../src/jobs/enviadorMeta");

const AHORA = new Date("2026-12-26T15:00:00.000Z");
const EMAIL = "ana@example.com";
const UA = "Mozilla/5.0";

const fila = (id, cambios = {}) => ({
  id,
  pedidoId: 100 + id,
  eventTime: new Date("2026-12-26T14:00:00.000Z"),
  intentos: 1,
  tomadoEn: AHORA,
  numero: `VEL-AAAA0${id}`,
  total: "17000.00",
  clienteEmail: EMAIL,
  userAgent: UA,
  ...cambios,
});

const armar = ({ lote = [], cliente = { enviar: jest.fn(async () => ({ ok: true })) } } = {}) => {
  const repositorio = {
    limpiarUserAgents: jest.fn().mockResolvedValue(0),
    marcarVencidos: jest.fn().mockResolvedValue(0),
    liberarColgados: jest.fn().mockResolvedValue({ liberados: 0, fallidos: 0 }),
    tomarLote: jest.fn().mockResolvedValue(lote),
    marcarEnviado: jest.fn().mockResolvedValue(),
    marcarReintento: jest.fn().mockResolvedValue(),
    marcarFallido: jest.fn().mockResolvedValue(),
    devolverSinIntento: jest.fn().mockResolvedValue(),
  };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  let ahora = AHORA;
  const enviador = new EnviadorMeta({ repositorio, cliente, logger, ahora: () => ahora });
  return {
    enviador,
    repositorio,
    cliente,
    logger,
    avanzar: (ms) => {
      ahora = new Date(ahora.getTime() + ms);
    },
  };
};

/** Todo lo que se escribió en el log, junto. */
const log = (logger) =>
  [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]
    .flat()
    .join("\n");

describe("EnviadorMeta", () => {
  it("cada vuelta limpia el user agent, vence lo viejo y libera colgados (C9, C12, C13)", async () => {
    const { enviador, repositorio } = armar();

    await enviador.ejecutarVuelta();

    expect(repositorio.limpiarUserAgents).toHaveBeenCalled();
    expect(repositorio.marcarVencidos).toHaveBeenCalledWith(new Date(AHORA.getTime() - VENCE_MS));
    expect(repositorio.liberarColgados).toHaveBeenCalledWith(
      new Date(AHORA.getTime() - COLGADO_MS),
      INTENTOS_MAX
    );
  });

  it("apagado (sin cliente): limpia y vence igual, pero no toma nada", async () => {
    const { enviador, repositorio } = armar({ cliente: null });
    repositorio.marcarVencidos.mockResolvedValue(2);

    const r = await enviador.ejecutarVuelta();

    expect(r.vencidos).toBe(2);
    expect(repositorio.limpiarUserAgents).toHaveBeenCalled();
    expect(repositorio.tomarLote).not.toHaveBeenCalled();
  });

  it("manda cada compra con su evento y la marca enviada", async () => {
    const { enviador, repositorio, cliente } = armar({ lote: [fila(1), fila(2)] });

    const r = await enviador.ejecutarVuelta();

    expect(r).toEqual(expect.objectContaining({ tomados: 2, enviados: 2 }));
    expect(cliente.enviar).toHaveBeenCalledTimes(2);
    expect(cliente.enviar.mock.calls[0][0]).toEqual(
      expect.objectContaining({ event_id: "VEL-AAAA01", event_name: "Purchase" })
    );
    expect(repositorio.marcarEnviado).toHaveBeenCalledTimes(2);
  });

  it("pasajero: reintenta con espera creciente; al agotar los intentos, fallido", async () => {
    const cliente = {
      enviar: jest.fn(async () => ({ ok: false, codigo: "HTTP_500", reintentar: true })),
    };
    const primera = armar({ lote: [fila(1, { intentos: 2 })], cliente });
    await primera.enviador.ejecutarVuelta();
    expect(primera.repositorio.marcarReintento).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "HTTP_500",
      new Date(AHORA.getTime() + 5 * 60 * 1000)
    );

    const ultima = armar({ lote: [fila(1, { intentos: INTENTOS_MAX })], cliente });
    await ultima.enviador.ejecutarVuelta();
    expect(ultima.repositorio.marcarFallido).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "HTTP_500"
    );
  });

  it("datos que no arman un evento: fallido sin llamar a Meta", async () => {
    const { enviador, repositorio, cliente } = armar({ lote: [fila(1, { userAgent: null })] });

    await enviador.ejecutarVuelta();

    expect(cliente.enviar).not.toHaveBeenCalled();
    expect(repositorio.marcarFallido).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      "DATOS_EVENTO_INVALIDOS"
    );
  });

  describe("interruptor (C11)", () => {
    const rechazado = () => ({
      enviar: jest.fn(async () => ({
        ok: false,
        codigo: "META_190",
        reintentar: false,
        credencial: true,
      })),
    });

    it("token rechazado: una llamada y un registro; el resto vuelve sin gastar intento", async () => {
      const { enviador, repositorio, cliente, logger } = armar({
        lote: [fila(1), fila(2), fila(3)],
        cliente: rechazado(),
      });

      await enviador.ejecutarVuelta();

      expect(cliente.enviar).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error.mock.calls[0][0]).toMatch(/META_190: token rechazado/);
      const hasta = new Date(AHORA.getTime() + ESPERA_INTERRUPTOR_MS);
      expect(repositorio.devolverSinIntento).toHaveBeenCalledTimes(3);
      expect(repositorio.devolverSinIntento).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        "META_190",
        hasta
      );
      expect(repositorio.marcarFallido).not.toHaveBeenCalled();
      expect(repositorio.marcarReintento).not.toHaveBeenCalled();
    });

    it("mientras está abierto no toma lotes; al vencer prueba de nuevo y no repite el aviso", async () => {
      const { enviador, repositorio, cliente, logger, avanzar } = armar({
        lote: [fila(1)],
        cliente: rechazado(),
      });
      await enviador.ejecutarVuelta();
      repositorio.tomarLote.mockClear();

      avanzar(60 * 1000);
      const r = await enviador.ejecutarVuelta();
      expect(r.cortado).toBe(true);
      expect(repositorio.tomarLote).not.toHaveBeenCalled();

      avanzar(ESPERA_INTERRUPTOR_MS);
      await enviador.ejecutarVuelta();
      expect(cliente.enviar).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it("cuando el token vuelve a andar, se cierra y lo avisa", async () => {
      const cliente = rechazado();
      const { enviador, logger, avanzar } = armar({ lote: [fila(1)], cliente });
      await enviador.ejecutarVuelta();

      cliente.enviar.mockResolvedValue({ ok: true });
      avanzar(ESPERA_INTERRUPTOR_MS + 1);
      await enviador.ejecutarVuelta();

      expect(enviador.cortadoHastaMs).toBe(0);
      expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/volvió a funcionar/));
    });
  });

  it("el log nunca tiene el mail, su hash ni el user agent (C4)", async () => {
    const cliente = {
      enviar: jest
        .fn()
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok: false, codigo: "HTTP_500", reintentar: true })
        .mockResolvedValueOnce({ ok: false, codigo: "META_100", reintentar: false }),
    };
    const { enviador, logger } = armar({ lote: [fila(1), fila(2), fila(3)], cliente });

    await enviador.ejecutarVuelta();

    const texto = log(logger);
    const hash = cliente.enviar.mock.calls[0][0].user_data.em[0];
    expect(texto).not.toContain(EMAIL);
    expect(texto).not.toContain(hash);
    expect(texto).not.toContain(UA);
  });

  it("una vuelta que falla al anotar no tira el proceso", async () => {
    const { enviador, repositorio } = armar({ lote: [fila(1)] });
    repositorio.marcarEnviado.mockRejectedValue(new Error("x"));

    await expect(enviador.ejecutarVuelta()).resolves.toEqual(
      expect.objectContaining({ errores: 1 })
    );
  });

  it("dos vueltas a la vez: la segunda se saltea", async () => {
    const { enviador } = armar();
    const [a, b] = await Promise.all([enviador.ejecutarVuelta(), enviador.ejecutarVuelta()]);
    expect([a.salteada, b.salteada]).toContain(true);
  });
});
