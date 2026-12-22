const EnvioTiendaController = require("../../src/controllers/EnvioTiendaController");

jest.mock("express-validator", () => ({
  matchedData: jest.fn((req) => ({ provincia: req.query.provincia })),
}));

/** Response simulada de Express. */
const respuesta = () => {
  const res = { locals: {} };
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

const SUCURSAL = Object.freeze({
  codigo: "B0123",
  nombre: "La Plata",
  calle: "Calle 7",
  numero: "100",
  localidad: "La Plata",
  provincia: "B",
  cp: "B1900ABC",
});

describe("EnvioTiendaController.sucursales", () => {
  it("devuelve solo lo que la tienda muestra: sin CP ni provincia (T8)", async () => {
    const envioCorreo = { sucursales: jest.fn(async () => ({ ok: true, sucursales: [SUCURSAL] })) };
    const res = respuesta();

    await new EnvioTiendaController({ envioCorreo }).sucursales({ query: { provincia: "B" } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      datos: [
        {
          codigo: "B0123",
          nombre: "La Plata",
          calle: "Calle 7",
          numero: "100",
          localidad: "La Plata",
        },
      ],
    });
    expect(envioCorreo.sucursales).toHaveBeenCalledWith("B", "tienda");
  });

  it("apagado: 503 ENVIO_NO_DISPONIBLE con motivo DESHABILITADO", async () => {
    const res = respuesta();
    await new EnvioTiendaController({ envioCorreo: null }).sucursales(
      { query: { provincia: "B" } },
      res
    );
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: "ENVIO_NO_DISPONIBLE",
      details: { motivo: "DESHABILITADO" },
    });
  });

  it("si el Correo no responde: 503 con el motivo, sin texto del Correo", async () => {
    const envioCorreo = {
      sucursales: jest.fn(async () => ({ ok: false, motivo: "CORREO_NO_DISPONIBLE" })),
    };
    const res = respuesta();
    await new EnvioTiendaController({ envioCorreo }).sucursales({ query: { provincia: "B" } }, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: "ENVIO_NO_DISPONIBLE",
      details: { motivo: "CORREO_NO_DISPONIBLE" },
    });
  });
});
