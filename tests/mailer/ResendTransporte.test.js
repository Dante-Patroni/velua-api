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

    expect(r).toEqual({ ok: true, reintentar: false, codigo: null, cuotaDiaria: null });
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

    await expect(t.enviar(MAIL)).resolves.toEqual({
      ok: false,
      reintentar: true,
      codigo,
      cuotaDiaria: null,
    });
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
      cuotaDiaria: null,
    });
  });
});

describe("ResendTransporte.enviar con el cuerpo del error y la cuota", () => {
  /**
   * @description Un fetch falso con status, cuerpo JSON y encabezados.
   * @param {number} status - Status.
   * @param {*} cuerpo - Lo que devuelve json(); un Error hace que json() falle.
   * @param {Object} [encabezados] - Encabezados.
   * @returns {jest.Mock} El fetch.
   */
  const fetchCompleto = (status, cuerpo, encabezados = {}) =>
    jest.fn().mockResolvedValue({
      status,
      json: () => (cuerpo instanceof Error ? Promise.reject(cuerpo) : Promise.resolve(cuerpo)),
      headers: { get: (k) => encabezados[k.toLowerCase()] ?? null },
    });

  it.each([
    [429, "daily_quota_exceeded", true, "CUOTA_DIARIA"],
    [429, "monthly_quota_exceeded", true, "CUOTA_MENSUAL"],
    [409, "concurrent_idempotent_requests", true, "IDEMPOTENCIA_EN_CURSO"],
    [409, "invalid_idempotent_request", false, "IDEMPOTENCIA_DISTINTA"],
    [429, "rate_limit_exceeded", true, "HTTP_429"],
    [409, "otro_nombre", false, "HTTP_409"],
    [422, "constructor", false, "HTTP_422"],
  ])("%i con name %s → reintentar %s, %s", async (status, name, reintentar, codigo) => {
    const t = new ResendTransporte({
      apiKey: "re_clave",
      fetch: fetchCompleto(status, { name, message: "ana@ejemplo.test no existe" }),
    });

    const r = await t.enviar(MAIL);

    expect(r).toEqual({ ok: false, reintentar, codigo, cuotaDiaria: null });
    expect(JSON.stringify(r)).not.toContain("ana@");
  });

  it("si el cuerpo no es JSON, clasifica por el status", async () => {
    const t = new ResendTransporte({
      apiKey: "re_clave",
      fetch: fetchCompleto(503, new SyntaxError("x")),
    });

    await expect(t.enviar(MAIL)).resolves.toEqual(
      expect.objectContaining({ reintentar: true, codigo: "HTTP_503" })
    );
  });

  it.each([
    ["83", 83],
    ["0", 0],
    ["no-es-un-numero", null],
    ["-1", null],
  ])("con x-resend-daily-quota %s informa %s", async (valor, esperado) => {
    const t = new ResendTransporte({
      apiKey: "re_clave",
      fetch: fetchCompleto(200, {}, { "x-resend-daily-quota": valor }),
    });

    expect((await t.enviar(MAIL)).cuotaDiaria).toBe(esperado);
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
