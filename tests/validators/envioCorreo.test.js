const express = require("express");
const { body } = require("express-validator");
const {
  validarCorreo,
  reglasCorreoEnCotizar,
  reglasCorreoEnPedido,
} = require("../../src/validators/envioCorreo");
const { manejarErroresValidacion } = require("../../src/middlewares/validacion");

describe("validarCorreo (forma de entrega.correo, T1)", () => {
  it.each([
    [{ tipo: "domicilio", provincia: "X", cp: "5000" }],
    [{ tipo: "sucursal", provincia: "B", sucursal: "B0123" }],
    [{ tipo: "domicilio", provincia: "V", cp: "9410" }],
  ])("acepta %p", (correo) => {
    expect(validarCorreo(correo)).toBe(true);
  });

  it.each([
    ["no es objeto", "X"],
    ["null", null],
    ["array", []],
    ["tipo desconocido", { tipo: "drone", provincia: "X", cp: "5000" }],
    ["provincia I (no existe)", { tipo: "domicilio", provincia: "I", cp: "5000" }],
    ["provincia en minúscula", { tipo: "domicilio", provincia: "x", cp: "5000" }],
    ["provincia por nombre", { tipo: "domicilio", provincia: "Córdoba", cp: "5000" }],
    ["CP de 3 dígitos", { tipo: "domicilio", provincia: "X", cp: "500" }],
    ["CP como número", { tipo: "domicilio", provincia: "X", cp: 5000 }],
    ["CPA", { tipo: "domicilio", provincia: "X", cp: "X5000ABC" }],
    ["un costo", { tipo: "domicilio", provincia: "X", cp: "5000", costo: "1" }],
    ["un precio", { tipo: "domicilio", provincia: "X", cp: "5000", precio: "1" }],
    ["sucursal a domicilio", { tipo: "domicilio", provincia: "X", cp: "5000", sucursal: "X1" }],
    ["CP en la sucursal (M1)", { tipo: "sucursal", provincia: "B", sucursal: "B0123", cp: "1900" }],
    ["sucursal vacía", { tipo: "sucursal", provincia: "B", sucursal: "" }],
    ["sucursal con espacios", { tipo: "sucursal", provincia: "B", sucursal: "B 01" }],
    ["sucursal con minúsculas", { tipo: "sucursal", provincia: "B", sucursal: "b0123" }],
    ["sucursal larga", { tipo: "sucursal", provincia: "B", sucursal: "B0123456789" }],
    ["__proto__ como tipo", { tipo: "__proto__", provincia: "B" }],
  ])("rechaza: %s", (_nombre, correo) => {
    expect(() => validarCorreo(correo)).toThrow();
  });
});

/** Servidores abiertos por los tests, para cerrarlos al final. */
const servidores = [];

/**
 * @description App mínima con las reglas de una ruta, escuchando en un puerto libre.
 * @param {Array} reglas - Reglas a montar.
 * @returns {(cuerpo: Object) => Promise<{status: number, body: Object}>} Manda un POST.
 */
const app = (reglas) => {
  const a = express();
  a.use(express.json());
  a.post("/", ...reglas, manejarErroresValidacion, (_req, res) =>
    res.status(200).json({ ok: true })
  );
  const servidor = a.listen(0, "127.0.0.1");
  servidores.push(servidor);
  return async (cuerpo) => {
    if (!servidor.listening) await new Promise((r) => servidor.once("listening", r));
    const { port } = servidor.address();
    const r = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
    return { status: r.status, body: await r.json() };
  };
};

afterAll(() => Promise.all(servidores.map((s) => new Promise((r) => s.close(r)))));

/**
 * @description Manda el cuerpo y exige el status.
 * @param {Function} cliente - Lo que devuelve `app`.
 * @param {Object} cuerpo - El cuerpo.
 * @param {number} status - El status esperado.
 * @returns {Promise<{status: number, body: Object}>} La respuesta.
 */
const esperar = async (cliente, cuerpo, status) => {
  const r = await cliente(cuerpo);
  expect(r.status).toBe(status);
  return r;
};

describe("reglas de POST /cotizar", () => {
  const cotizar = app(reglasCorreoEnCotizar());

  it("sin correo, pasa como hoy", async () => {
    await esperar(cotizar, { zonaEnvioId: 2 }, 200);
  });

  it("correo con zona: 400 (son dos formas de envío)", async () => {
    const r = await esperar(
      cotizar,
      { zonaEnvioId: 2, correo: { tipo: "domicilio", provincia: "X", cp: "5000" } },
      400
    );
    expect(r.body.details).toHaveProperty("correo");
  });

  it("correo con un costo: 400", async () => {
    await esperar(
      cotizar,
      { correo: { tipo: "domicilio", provincia: "X", cp: "5000", costo: "0.01" } },
      400
    );
  });
});

describe("reglas de POST /pedidos con metodo correo", () => {
  const pedidos = app([
    body("entrega.metodo").isIn(["envio", "retiro", "correo"]),
    ...reglasCorreoEnPedido(),
  ]);
  const domicilio = { tipo: "domicilio", provincia: "X", cp: "5000" };
  const sucursal = { tipo: "sucursal", provincia: "B", sucursal: "B0123" };
  const direccion = { calle: "San Martín", numero: "100", ciudad: "Córdoba" };

  it("a domicilio, con la dirección sin provincia ni CP: pasa", async () => {
    await esperar(pedidos, { entrega: { metodo: "correo", correo: domicilio, direccion } }, 200);
  });

  it("sin entrega.correo: 400", async () => {
    const r = await esperar(pedidos, { entrega: { metodo: "correo", direccion } }, 400);
    expect(r.body.details).toHaveProperty(["entrega.correo"]);
  });

  it.each([
    [
      "el CP en la dirección (dos lugares para el CP, T1)",
      { direccion: { ...direccion, cp: "5800" } },
      "entrega.direccion.cp",
    ],
    [
      "la provincia en la dirección",
      { direccion: { ...direccion, provincia: "Córdoba" } },
      "entrega.direccion.provincia",
    ],
    ["una zona", { direccion, zonaEnvioId: 1 }, "entrega.zonaEnvioId"],
  ])("con %s: 400", async (_nombre, extra, campo) => {
    const r = await esperar(
      pedidos,
      { entrega: { metodo: "correo", correo: domicilio, ...extra } },
      400
    );
    expect(r.body.details).toHaveProperty([campo]);
  });

  it("a sucursal con dirección: 400", async () => {
    const r = await esperar(
      pedidos,
      { entrega: { metodo: "correo", correo: sucursal, direccion } },
      400
    );
    expect(r.body.details).toHaveProperty(["entrega.direccion"]);
  });

  it("a sucursal sin dirección: pasa", async () => {
    await esperar(pedidos, { entrega: { metodo: "correo", correo: sucursal } }, 200);
  });

  it("entrega.correo con otro método: 400", async () => {
    const r = await esperar(
      pedidos,
      { entrega: { metodo: "envio", zonaEnvioId: 1, correo: domicilio } },
      400
    );
    expect(r.body.details).toHaveProperty(["entrega.correo"]);
  });

  it("un envío por zona con CP y provincia en la dirección sigue pasando", async () => {
    await esperar(
      pedidos,
      {
        entrega: {
          metodo: "envio",
          zonaEnvioId: 1,
          direccion: { ...direccion, cp: "5800", provincia: "Córdoba" },
        },
      },
      200
    );
  });
});
