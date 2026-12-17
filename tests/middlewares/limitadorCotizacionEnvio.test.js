const express = require("express");
const { limitadorCotizacionEnvio } = require("../../src/middlewares/rateLimitMiddleware");

/**
 * El limitador real, con una app mínima: la sesión se simula poniendo req.usuario,
 * como lo deja authMiddleware. Fuera de producción el tope es 1000, como el resto.
 */
const app = express();
app.use((req, _res, next) => {
  req.usuario = { id: Number(req.get("x-usuario")) };
  next();
});
app.post("/c", limitadorCotizacionEnvio, (_req, res) => res.status(200).json({ ok: true }));

let servidor;
let base;
beforeAll(async () => {
  await new Promise((resolver) => {
    servidor = app.listen(0, "127.0.0.1", resolver);
  });
  base = `http://127.0.0.1:${servidor.address().port}`;
});
afterAll(() => new Promise((resolver) => servidor.close(resolver)));

const pedir = (usuario, ip) =>
  fetch(`${base}/c`, {
    method: "POST",
    headers: { "x-usuario": String(usuario), "x-forwarded-for": ip },
  });

describe("limitador de la cotización de envío (X5)", () => {
  it("cuenta por usuario, no por IP: cambiar de IP no reinicia el contador", async () => {
    const r1 = await pedir(7, "1.1.1.1");
    const r2 = await pedir(7, "2.2.2.2");

    expect(r1.headers.get("ratelimit-remaining")).toBe("999");
    expect(r2.headers.get("ratelimit-remaining")).toBe("998");
  });

  it("cada usuario tiene su contador", async () => {
    const otro = await pedir(8, "1.1.1.1");
    expect(otro.headers.get("ratelimit-remaining")).toBe("999");
  });
});
