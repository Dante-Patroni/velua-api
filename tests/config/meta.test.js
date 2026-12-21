const { leerConfigMeta, VERSION_POR_DEFECTO } = require("../../src/config/meta");

// Valores inventados con la forma esperada: no son credenciales reales.
const TOKEN = "TOKENDEPRUEBA_inventado_0123456789";
const BASE = {
  NODE_ENV: "production",
  META_CAPI_AMBIENTE: "produccion",
  META_DATASET_ID: "1000000000000001",
  META_CAPI_TOKEN: TOKEN,
};

describe("configuración de la API de Conversiones (C7)", () => {
  it("apagada por defecto, sin motivo", () => {
    expect(leerConfigMeta({})).toEqual(
      expect.objectContaining({ habilitado: false, motivo: null, token: null })
    );
  });

  it("encendida en producción con todo: la URL usa la versión por defecto y el token no va en ella", () => {
    const c = leerConfigMeta(BASE);
    expect(c.habilitado).toBe(true);
    expect(c.urlEventos).toBe(
      `https://graph.facebook.com/${VERSION_POR_DEFECTO}/1000000000000001/events`
    );
    expect(c.urlEventos).not.toContain(TOKEN);
    expect(c.codigoPrueba).toBeNull();
    expect(Object.isFrozen(c)).toBe(true);
  });

  it("la versión de la Graph API es configuración", () => {
    expect(leerConfigMeta({ ...BASE, META_GRAPH_VERSION: "v26.0" }).urlEventos).toContain(
      "/v26.0/"
    );
  });

  it("fuera de producción no se enciende aunque tenga todo", () => {
    const c = leerConfigMeta({ ...BASE, NODE_ENV: "development" });
    expect(c.habilitado).toBe(false);
    expect(c.motivo).toMatch(/NODE_ENV=production/);
  });

  it.each([
    ["ambiente desconocido", { META_CAPI_AMBIENTE: "prueba" }, /META_CAPI_AMBIENTE/],
    ["sin dataset", { META_DATASET_ID: "" }, /META_DATASET_ID/],
    ["dataset con letras", { META_DATASET_ID: "12345abc6789" }, /META_DATASET_ID/],
    ["sin token", { META_CAPI_TOKEN: "" }, /Falta META_CAPI_TOKEN/],
    ["token con espacio", { META_CAPI_TOKEN: `${TOKEN} ` }, /META_CAPI_TOKEN no es válido/],
    ["token con salto", { META_CAPI_TOKEN: `${TOKEN}\n` }, /META_CAPI_TOKEN no es válido/],
    ["versión rara", { META_GRAPH_VERSION: "latest" }, /META_GRAPH_VERSION/],
    ["código de prueba raro", { META_TEST_EVENT_CODE: "TEST 1;" }, /META_TEST_EVENT_CODE/],
  ])("falla cerrado: %s", (_caso, cambios, motivo) => {
    const c = leerConfigMeta({ ...BASE, ...cambios });
    expect(c.habilitado).toBe(false);
    expect(c.motivo).toMatch(motivo);
    // El motivo nombra la variable, nunca el valor.
    expect(c.motivo).not.toContain(TOKEN);
  });

  it("con código de prueba, lo guarda", () => {
    expect(leerConfigMeta({ ...BASE, META_TEST_EVENT_CODE: "TEST12345" }).codigoPrueba).toBe(
      "TEST12345"
    );
  });
});
