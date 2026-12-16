const { leerConfigCorreo, URL_BASE } = require("../../src/config/correo");

/**
 * Valores inventados: no son la credencial del Correo ni tienen su forma. El usuario
 * y la contraseña son largos y raros a propósito, para poder buscarlos en los motivos.
 */
const PRODUCCION = Object.freeze({
  NODE_ENV: "production",
  CORREO_AMBIENTE: "produccion",
  CORREO_USUARIO: "usuario-inventado-7f3a",
  CORREO_PASSWORD: "clave-inventada-9c1e",
  CORREO_CUSTOMER_ID: "0000123456",
  CORREO_CP_ORIGEN: "5800",
});

describe("leerConfigCorreo", () => {
  it("sin CORREO_AMBIENTE, apagado y sin motivo de error", () => {
    const c = leerConfigCorreo({ NODE_ENV: "production" });

    expect(c.habilitado).toBe(false);
    expect(c.motivo).toBeNull();
    expect(c.urlBase).toBeNull();
  });

  it("apagado a propósito no exige ninguna otra variable", () => {
    expect(leerConfigCorreo({ CORREO_AMBIENTE: "apagado" })).toMatchObject({
      habilitado: false,
      motivo: null,
    });
  });

  it.each(["prueba", "apitest", "PRODUCCION", "produccion "])(
    "un ambiente que no existe (%j) queda apagado con motivo",
    (ambiente) => {
      const c = leerConfigCorreo({ ...PRODUCCION, CORREO_AMBIENTE: ambiente });
      // "produccion " con espacio se recorta y vale: el resto no.
      if (ambiente === "produccion ") {
        expect(c.habilitado).toBe(true);
        return;
      }
      expect(c.habilitado).toBe(false);
      expect(c.motivo).toMatch(/CORREO_AMBIENTE/);
    }
  );

  it.each(["development", "test", undefined, ""])(
    "fila 14: produccion con NODE_ENV=%j queda apagado (local nunca habla con el Correo)",
    (nodeEnv) => {
      const c = leerConfigCorreo({ ...PRODUCCION, NODE_ENV: nodeEnv });

      expect(c.habilitado).toBe(false);
      expect(c.motivo).toMatch(/NODE_ENV=production/);
      expect(c.usuario).toBeNull();
      expect(c.password).toBeNull();
    }
  );

  it("en producción y completo, habilitado con la URL fija de producción", () => {
    expect(leerConfigCorreo(PRODUCCION)).toEqual({
      habilitado: true,
      motivo: null,
      urlBase: "https://api.correoargentino.com.ar/micorreo/v1",
      usuario: "usuario-inventado-7f3a",
      password: "clave-inventada-9c1e",
      customerId: "0000123456",
      cpOrigen: "5800",
    });
  });

  it("la URL base es https y no sale de ninguna variable", () => {
    const c = leerConfigCorreo({ ...PRODUCCION, CORREO_URL: "https://otro.example" });

    expect(c.urlBase).toBe(URL_BASE.produccion);
    expect(c.urlBase.startsWith("https://")).toBe(true);
    expect(Object.isFrozen(URL_BASE)).toBe(true);
  });

  it.each([
    ["CORREO_USUARIO", "", /Falta CORREO_USUARIO/],
    ["CORREO_USUARIO", "con:dos-puntos", /CORREO_USUARIO no es válido/],
    ["CORREO_USUARIO", "con\nsalto", /CORREO_USUARIO no es válido/],
    ["CORREO_PASSWORD", "", /Falta CORREO_PASSWORD/],
    ["CORREO_PASSWORD", "con\r\nsalto", /CORREO_PASSWORD no es válido/],
    ["CORREO_CUSTOMER_ID", "", /CORREO_CUSTOMER_ID/],
    ["CORREO_CUSTOMER_ID", "12AB", /CORREO_CUSTOMER_ID/],
    ["CORREO_CP_ORIGEN", "580", /CORREO_CP_ORIGEN/],
    ["CORREO_CP_ORIGEN", "X5800ABC", /CORREO_CP_ORIGEN/],
  ])("%s = %j: apagado, con un motivo que nombra la variable", (variable, valor, motivo) => {
    const c = leerConfigCorreo({ ...PRODUCCION, [variable]: valor });

    expect(c.habilitado).toBe(false);
    expect(c.motivo).toMatch(motivo);
  });

  it("ningún motivo lleva el valor de la credencial", () => {
    const casos = [
      { ...PRODUCCION, NODE_ENV: "development" },
      { ...PRODUCCION, CORREO_CUSTOMER_ID: "x" },
      { ...PRODUCCION, CORREO_CP_ORIGEN: "x" },
      { ...PRODUCCION, CORREO_PASSWORD: "" },
    ];
    for (const env of casos) {
      const { motivo } = leerConfigCorreo(env);
      expect(motivo).not.toContain(PRODUCCION.CORREO_USUARIO);
      expect(motivo).not.toContain(PRODUCCION.CORREO_PASSWORD);
    }
  });

  it("la configuración queda congelada", () => {
    expect(Object.isFrozen(leerConfigCorreo(PRODUCCION))).toBe(true);
    expect(Object.isFrozen(leerConfigCorreo({}))).toBe(true);
  });
});
