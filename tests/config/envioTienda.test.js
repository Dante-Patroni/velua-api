const { leerConfigEnvioTienda } = require("../../src/config/envioTienda");

describe("leerConfigEnvioTienda (D8)", () => {
  it.each([[{}], [{ ENVIO_CORREO_TIENDA: "" }], [{ ENVIO_CORREO_TIENDA: "apagado" }]])(
    "%p: apagado, sin motivo (es el valor por defecto)",
    (env) => {
      expect(leerConfigEnvioTienda(env)).toEqual({ encendido: false, motivo: null });
    }
  );

  it("encendido solo con «encendido»", () => {
    expect(leerConfigEnvioTienda({ ENVIO_CORREO_TIENDA: "encendido" })).toEqual({
      encendido: true,
      motivo: null,
    });
    expect(leerConfigEnvioTienda({ ENVIO_CORREO_TIENDA: " encendido " }).encendido).toBe(true);
  });

  it.each([["true"], ["1"], ["Encendido"], ["si"], ["produccion"]])(
    "%p no enciende: falla cerrado y el motivo nombra la variable, no el valor",
    (valor) => {
      const config = leerConfigEnvioTienda({ ENVIO_CORREO_TIENDA: valor });
      expect(config.encendido).toBe(false);
      expect(config.motivo).toContain("ENVIO_CORREO_TIENDA");
      expect(config.motivo).not.toContain(valor);
    }
  );
});
