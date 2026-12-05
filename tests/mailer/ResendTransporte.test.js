const { ResendTransporte, clasificar } = require("../../src/mailer/ResendTransporte");

const MAIL = Object.freeze({
  de: "Velua <avisos@velua.test>",
  para: "ana@ejemplo.test",
  responderA: "tienda@ejemplo.test",
  asunto: "Confirmamos tu pago",
  html: "<p>Hola</p>",
  texto: "Hola",
  idempotencia: "email/41",
});

/**
 * @description Un fetch falso que responde con un status.
 * @param {number} status - Status de la respuesta.
 * @returns {jest.Mock} El fetch.
 */
const fetchCon = (status) => jest.fn().mockResolvedValue({ status });

describe("ResendTransporte.enviar", () => {
  it("manda un POST con la clave, la idempotencia, el User-Agent y el cuerpo", async () => {
    const fetch = fetchCon(200);
    const t = new ResendTransporte({ apiKey: "re_clave", fetch });

    const r = await t.enviar(MAIL);

    expect(r).toEqual({ ok: true, reintentar: false, codigo: null });
    const [url, opciones] = fetch.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(opciones.method).toBe("POST");
    expect(opciones.headers).toEqual(
      expect.objectContaining({
        Authorization: "Bearer re_clave",
        "Idempotency-Key": "email/41",
        "User-Agent": "velua-api",
      })
    );
    expect(opciones.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(opciones.body)).toEqual({
      from: "Velua <avisos@velua.test>",
      to: ["ana@ejemplo.test"],
      subject: "Confirmamos tu pago",
      html: "<p>Hola</p>",
      text: "Hola",
      reply_to: "tienda@ejemplo.test",
    });
  });

  it("sin responderA no manda reply_to", async () => {
    const fetch = fetchCon(200);

    await new ResendTransporte({ apiKey: "re_clave", fetch }).enviar({ ...MAIL, responderA: null });

    expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("reply_to");
  });

  it.each([
    ["timeout", Object.assign(new Error("timeout"), { name: "TimeoutError" }), "TIMEOUT"],
    ["corte de red", new TypeError("fetch failed"), "RED"],
  ])("%s: no lanza, pide reintentar", async (_caso, error, codigo) => {
    const t = new ResendTransporte({
      apiKey: "re_clave",
      fetch: jest.fn().mockRejectedValue(error),
    });

    await expect(t.enviar(MAIL)).resolves.toEqual({ ok: false, reintentar: true, codigo });
  });

  it("corta de verdad por timeout (AbortSignal)", async () => {
    const fetch = jest.fn(
      (_url, { signal }) =>
        new Promise((_ok, falla) => signal.addEventListener("abort", () => falla(signal.reason)))
    );
    const t = new ResendTransporte({ apiKey: "re_clave", fetch, timeoutMs: 20 });

    await expect(t.enviar(MAIL)).resolves.toEqual({
      ok: false,
      reintentar: true,
      codigo: "TIMEOUT",
    });
  });
});

describe("clasificar", () => {
  it.each([
    [200, true, false, null],
    [202, true, false, null],
    [429, false, true, "HTTP_429"],
    [500, false, true, "HTTP_500"],
    [503, false, true, "HTTP_503"],
    [400, false, false, "HTTP_400"],
    [401, false, false, "HTTP_401"],
    [403, false, false, "HTTP_403"],
    [409, false, false, "HTTP_409"],
    [422, false, false, "HTTP_422"],
  ])("%i → ok %s, reintentar %s, %s", (status, ok, reintentar, codigo) => {
    expect(clasificar(status)).toEqual({ ok, reintentar, codigo });
  });
});
