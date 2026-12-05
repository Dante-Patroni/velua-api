const { leerConfigMail, esEmailSimple } = require("../../src/config/mail");

/** Entorno de desarrollo válido: con destino de prueba. */
const DESARROLLO = Object.freeze({
  NODE_ENV: "development",
  RESEND_API_KEY: "re_clave_de_prueba",
  EMAIL_REMITENTE: "avisos@velua.test",
  EMAIL_DESTINO_PRUEBA: "dante@ejemplo.test",
  URL_WEB: "http://localhost:5173",
});

/** Entorno de producción válido: sin destino de prueba, con https. */
const PRODUCCION = Object.freeze({
  NODE_ENV: "production",
  RESEND_API_KEY: "re_clave_de_prueba",
  EMAIL_REMITENTE: "avisos@velua.test",
  EMAIL_REMITENTE_NOMBRE: "Velua",
  EMAIL_RESPONDER_A: "tienda@ejemplo.test",
  URL_WEB: "https://velua.test/",
});

describe("leerConfigMail", () => {
  it("en desarrollo, habilitado y con todo mail a EMAIL_DESTINO_PRUEBA", () => {
    const c = leerConfigMail(DESARROLLO);

    expect(c).toEqual({
      habilitado: true,
      motivo: null,
      apiKey: "re_clave_de_prueba",
      remitente: "avisos@velua.test",
      responderA: null,
      destinoPrueba: "dante@ejemplo.test",
      urlWeb: "http://localhost:5173",
    });
    expect(Object.isFrozen(c)).toBe(true);
  });

  it("en producción, sin destino de prueba, con nombre del remitente y la barra final sacada", () => {
    const c = leerConfigMail(PRODUCCION);

    expect(c.habilitado).toBe(true);
    expect(c.destinoPrueba).toBeNull();
    expect(c.remitente).toBe("Velua <avisos@velua.test>");
    expect(c.responderA).toBe("tienda@ejemplo.test");
    expect(c.urlWeb).toBe("https://velua.test");
  });

  it.each([
    ["sin clave", { RESEND_API_KEY: "" }, "Falta RESEND_API_KEY"],
    [
      "clave con otro formato",
      { RESEND_API_KEY: "sk_live_123" },
      "RESEND_API_KEY no tiene el formato de una clave de Resend",
    ],
    [
      "clave con espacios",
      { RESEND_API_KEY: "re_abc def" },
      "RESEND_API_KEY no tiene el formato de una clave de Resend",
    ],
    ["sin remitente", { EMAIL_REMITENTE: "" }, "EMAIL_REMITENTE no es válido"],
    [
      "remitente con salto de línea",
      { EMAIL_REMITENTE: "a@velua.test\r\nBcc: x@y.test" },
      "EMAIL_REMITENTE no es válido",
    ],
    [
      "remitente con coma",
      { EMAIL_REMITENTE: "a@velua.test,b@velua.test" },
      "EMAIL_REMITENTE no es válido",
    ],
    [
      "nombre con <",
      { EMAIL_REMITENTE_NOMBRE: "Velua <x>" },
      "EMAIL_REMITENTE_NOMBRE no es válido",
    ],
    [
      "responder a inválido",
      { EMAIL_RESPONDER_A: "no-es-un-mail" },
      "EMAIL_RESPONDER_A no es válido",
    ],
    [
      "URL_WEB con ruta",
      { URL_WEB: "http://localhost:5173/admin" },
      "URL_WEB no es válida: tiene que ser solo el origen, sin ruta",
    ],
    [
      "URL_WEB vacía",
      { URL_WEB: "" },
      "URL_WEB no es válida: tiene que ser solo el origen, sin ruta",
    ],
    [
      "sin destino de prueba fuera de producción",
      { EMAIL_DESTINO_PRUEBA: "" },
      "Fuera de producción hace falta EMAIL_DESTINO_PRUEBA",
    ],
    [
      "destino de prueba inválido",
      { EMAIL_DESTINO_PRUEBA: "dante" },
      "Fuera de producción hace falta EMAIL_DESTINO_PRUEBA",
    ],
  ])("en desarrollo, %s: deshabilitado, con el motivo y sin el valor", (_caso, cambios, motivo) => {
    const c = leerConfigMail({ ...DESARROLLO, ...cambios });

    expect(c.habilitado).toBe(false);
    expect(c.motivo).toBe(motivo);
    expect(c.apiKey).toBeNull();
    for (const valor of Object.values(cambios).filter(Boolean)) {
      expect(c.motivo).not.toContain(valor);
    }
  });

  it.each([
    [
      "con destino de prueba",
      { EMAIL_DESTINO_PRUEBA: "dante@ejemplo.test" },
      "EMAIL_DESTINO_PRUEBA no puede estar cargada en producción",
    ],
    [
      "con URL_WEB http",
      { URL_WEB: "http://velua.test" },
      "URL_WEB tiene que ser https en producción",
    ],
  ])("en producción, %s: deshabilitado", (_caso, cambios, motivo) => {
    const c = leerConfigMail({ ...PRODUCCION, ...cambios });

    expect(c.habilitado).toBe(false);
    expect(c.motivo).toBe(motivo);
  });

  it("sin NODE_ENV cuenta como fuera de producción: pide destino de prueba", () => {
    const sinNada = { ...DESARROLLO };
    delete sinNada.NODE_ENV;
    delete sinNada.EMAIL_DESTINO_PRUEBA;

    expect(leerConfigMail(sinNada).motivo).toBe(
      "Fuera de producción hace falta EMAIL_DESTINO_PRUEBA"
    );
  });
});

describe("esEmailSimple", () => {
  it.each(["ana@ejemplo.test", "ana.ruiz+tienda@sub.ejemplo.com.ar"])("acepta %s", (email) => {
    expect(esEmailSimple(email)).toBe(true);
  });

  it.each([
    ["sin arroba", "ana.ejemplo.test"],
    ["con salto de línea", "ana@ejemplo.test\nBcc: x@y.test"],
    ["con espacio", "ana ruiz@ejemplo.test"],
    ["con <", "Ana <ana@ejemplo.test>"],
    ["dos direcciones", "a@ejemplo.test;b@ejemplo.test"],
    ["no es texto", 42],
  ])("rechaza %s", (_caso, email) => {
    expect(esEmailSimple(email)).toBe(false);
  });
});
