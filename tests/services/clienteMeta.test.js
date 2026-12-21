const { ClienteMeta, TAMANO_MAXIMO_RESPUESTA } = require("../../src/services/clienteMeta");

// Token inventado con la forma esperada: no es una credencial real.
const TOKEN = "TOKENDEPRUEBA_inventado_0123456789";
const CONFIG = Object.freeze({
  urlEventos: "https://graph.facebook.com/v25.0/1000000000000001/events",
  token: TOKEN,
  codigoPrueba: null,
});
const EVENTO = Object.freeze({ event_name: "Purchase", event_id: "VEL-ABC234" });

/** Respuesta como la de fetch, con el cuerpo en un stream. */
const respuesta = (status, cuerpo, headers = {}) =>
  new Response(typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo), { status, headers });

const armar = (impl, config = CONFIG) => {
  const fetchImpl = jest.fn(impl);
  return { cliente: new ClienteMeta({ config, fetchImpl, timeoutMs: 50 }), fetchImpl };
};

describe("ClienteMeta", () => {
  it("manda un evento por llamada, con el token en el cuerpo y no en la URL (C4, C9)", async () => {
    const { cliente, fetchImpl } = armar(async () => respuesta(200, { events_received: 1 }));

    await expect(cliente.enviar(EVENTO)).resolves.toEqual({ ok: true });

    const [url, opciones] = fetchImpl.mock.calls[0];
    expect(url).toBe(CONFIG.urlEventos);
    expect(url).not.toContain(TOKEN);
    expect(opciones.method).toBe("POST");
    expect(opciones.redirect).toBe("error");
    const cuerpo = JSON.parse(opciones.body);
    expect(cuerpo).toEqual({ data: [EVENTO], access_token: TOKEN });
  });

  it("el token no es una propiedad pública del cliente", () => {
    const { cliente } = armar(async () => respuesta(200, {}));
    expect(JSON.stringify(cliente)).not.toContain(TOKEN);
    expect(Object.values(cliente)).not.toContain(TOKEN);
  });

  it("con código de prueba, lo agrega", async () => {
    const { cliente, fetchImpl } = armar(async () => respuesta(200, { events_received: 1 }), {
      ...CONFIG,
      codigoPrueba: "TEST12345",
    });
    await cliente.enviar(EVENTO);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).test_event_code).toBe("TEST12345");
  });

  it("200 sin el evento recibido no cuenta como enviado", async () => {
    const { cliente } = armar(async () => respuesta(200, { events_received: 0 }));
    await expect(cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ ok: false, codigo: "NO_RECIBIDO", reintentar: false })
    );
  });

  it.each([
    ["token inválido (190)", 400, { error: { code: 190 } }, "META_190"],
    ["sin permiso (200)", 403, { error: { code: 200 } }, "META_200"],
    ["401 sin cuerpo", 401, "", "HTTP_401"],
  ])("credencial: %s abre el interruptor (C11)", async (_caso, status, cuerpo, codigo) => {
    const { cliente } = armar(async () => respuesta(status, cuerpo));
    await expect(cliente.enviar(EVENTO)).resolves.toEqual({
      ok: false,
      codigo,
      reintentar: false,
      credencial: true,
    });
  });

  it.each([
    ["límite de llamadas (17)", 400, { error: { code: 17 } }, "META_17"],
    ["429", 429, "", "HTTP_429"],
    ["500", 500, "<html>", "HTTP_500"],
  ])("pasajero: %s se reintenta", async (_caso, status, cuerpo, codigo) => {
    const { cliente } = armar(async () => respuesta(status, cuerpo));
    await expect(cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ ok: false, codigo, reintentar: true, credencial: false })
    );
  });

  it("parámetro inválido (100): no se reintenta y no guarda el mensaje de Meta", async () => {
    const { cliente } = armar(async () =>
      respuesta(400, { error: { code: 100, message: "ana@example.com inválido", fbtrace_id: "X" } })
    );
    const r = await cliente.enviar(EVENTO);
    expect(r).toEqual({ ok: false, codigo: "META_100", reintentar: false, credencial: false });
    expect(JSON.stringify(r)).not.toContain("ana@example.com");
  });

  it("timeout y error de red se reintentan", async () => {
    const lento = armar(
      (_url, { signal }) =>
        new Promise((_ok, rechazar) =>
          signal.addEventListener("abort", () => rechazar(signal.reason))
        )
    );
    await expect(lento.cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ codigo: "TIMEOUT", reintentar: true })
    );
    const caido = armar(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(caido.cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ codigo: "RED", reintentar: true })
    );
  });

  it("una respuesta enorme se corta sin leerla entera (C11)", async () => {
    const grande = "x".repeat(TAMANO_MAXIMO_RESPUESTA + 10);
    const sinLargo = armar(async () => respuesta(200, grande));
    await expect(sinLargo.cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ codigo: "RESPUESTA_INVALIDA" })
    );
    const declarado = armar(async () =>
      respuesta(200, "{}", { "content-length": String(TAMANO_MAXIMO_RESPUESTA + 1) })
    );
    await expect(declarado.cliente.enviar(EVENTO)).resolves.toEqual(
      expect.objectContaining({ codigo: "RESPUESTA_INVALIDA" })
    );
  });
});
