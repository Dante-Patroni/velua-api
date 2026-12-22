const { manejarErrorHttp, MOTIVOS_DEL_PEDIDO } = require("../../src/middlewares/errorMapper");

/**
 * ENVIO_NO_DISPONIBLE: 503 cuando falla el Correo o la configuración, 422 cuando el
 * motivo es del pedido (revisión del mentor del PR 2). Así nadie genera 5xx a voluntad
 * con una sucursal inventada.
 */

/** Response simulada de Express. */
const respuesta = () => {
  const res = { locals: {} };
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

/** El error como lo lanzan el cotizador y el controlador de sucursales. */
const envioNoDisponible = (motivo) =>
  Object.assign(new Error("ENVIO_NO_DISPONIBLE"), { details: { motivo } });

describe("manejarErrorHttp con ENVIO_NO_DISPONIBLE", () => {
  it.each([
    ["DESHABILITADO"],
    ["CORREO_NO_DISPONIBLE"],
    ["SIN_TARIFA"],
    ["TOPE_LLENO"],
    ["ALGO_NUEVO"],
  ])("%p (del Correo o de la configuración, o desconocido): 503", (motivo) => {
    const res = respuesta();
    manejarErrorHttp(envioNoDisponible(motivo), res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ error: "ENVIO_NO_DISPONIBLE", details: { motivo } });
  });

  it.each([
    ["PESO_INVALIDO"],
    ["NO_ENTRA"],
    ["EXCEDE_LIMITES"],
    ["SUCURSAL_INVALIDA"],
    ["DATOS_INVALIDOS"],
  ])("%p (del pedido): 422, con el mismo motivo", (motivo) => {
    const res = respuesta();
    manejarErrorHttp(envioNoDisponible(motivo), res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({ error: "ENVIO_NO_DISPONIBLE", details: { motivo } });
  });

  it("sin detalle, 503", () => {
    const res = respuesta();
    manejarErrorHttp(new Error("ENVIO_NO_DISPONIBLE"), res);
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it("el 422 es solo para ENVIO_NO_DISPONIBLE: otro error con el mismo motivo no cambia", () => {
    const res = respuesta();
    manejarErrorHttp(
      Object.assign(new Error("MEDIO_PAGO_NO_DISPONIBLE"), { details: { motivo: "NO_ENTRA" } }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it("la lista de motivos del pedido no se puede cambiar en ejecución", () => {
    expect(() => MOTIVOS_DEL_PEDIDO.push("CORREO_NO_DISPONIBLE")).toThrow(TypeError);
  });
});
