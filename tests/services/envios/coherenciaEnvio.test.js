const { exigirEnvioCoherente } = require("../../../src/services/envios/coherenciaEnvio");

describe("exigirEnvioCoherente (envío sin zona ya no quiere decir retiro)", () => {
  it.each([
    ["envío por zona", { metodoEntrega: "envio", zonaEnvioId: 2, envioOrigen: "zona" }],
    ["envío por Correo", { metodoEntrega: "envio", zonaEnvioId: null, envioOrigen: "correo" }],
    ["retiro", { metodoEntrega: "retiro", zonaEnvioId: null, envioOrigen: null }],
    [
      "en mano (panel)",
      { metodoEntrega: "en_mano", zonaEnvioId: undefined, envioOrigen: undefined },
    ],
  ])("acepta: %s", (_n, entrega) => {
    expect(() => exigirEnvioCoherente(entrega)).not.toThrow();
  });

  it.each([
    [
      "envío sin zona y sin origen (se leería como retiro gratis)",
      { metodoEntrega: "envio", zonaEnvioId: null, envioOrigen: null },
    ],
    [
      "envío sin zona con origen zona",
      { metodoEntrega: "envio", zonaEnvioId: null, envioOrigen: "zona" },
    ],
    [
      "envío con zona y origen correo",
      { metodoEntrega: "envio", zonaEnvioId: 2, envioOrigen: "correo" },
    ],
    ["envío con zona y sin origen", { metodoEntrega: "envio", zonaEnvioId: 2, envioOrigen: null }],
    [
      "envío con un origen desconocido",
      { metodoEntrega: "envio", zonaEnvioId: null, envioOrigen: "otro" },
    ],
    ["retiro con zona", { metodoEntrega: "retiro", zonaEnvioId: 1, envioOrigen: null }],
    [
      "retiro con origen correo",
      { metodoEntrega: "retiro", zonaEnvioId: null, envioOrigen: "correo" },
    ],
    [
      "en mano con origen zona",
      { metodoEntrega: "en_mano", zonaEnvioId: null, envioOrigen: "zona" },
    ],
    [
      "un método desconocido",
      { metodoEntrega: "correo", zonaEnvioId: null, envioOrigen: "correo" },
    ],
    ["sin método", { metodoEntrega: undefined, zonaEnvioId: null, envioOrigen: null }],
  ])("rechaza: %s", (_n, entrega) => {
    expect(() => exigirEnvioCoherente(entrega)).toThrow("ENVIO_INCOHERENTE");
  });
});
