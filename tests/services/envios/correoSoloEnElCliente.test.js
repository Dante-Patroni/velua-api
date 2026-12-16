const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "..", "src");
const CLIENTE = path.join("services", "envios", "clienteMiCorreo.js");
const CONFIG = path.join("config", "correo.js");

/**
 * @description Todos los archivos .js de una carpeta, recorriendo subcarpetas.
 * @param {string} carpeta - Carpeta de inicio.
 * @returns {string[]} Rutas relativas a src.
 */
const archivosJs = (carpeta) =>
  fs.readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(carpeta, e.name);
    if (e.isDirectory()) return archivosJs(ruta);
    return e.name.endsWith(".js") ? [path.relative(SRC, ruta)] : [];
  });

const leer = (relativa) => fs.readFileSync(path.join(SRC, relativa), "utf8");

describe("el Correo se habla solo desde el cliente (threat model de envíos, filas 11 a 13)", () => {
  test("el dominio del Correo aparece solo en config/correo.js", () => {
    // La URL base vive en un solo lugar: un segundo archivo que la tenga es un segundo
    // camino al Correo que no pasa por la lista cerrada de rutas ni por la validación.
    const conElDominio = archivosJs(SRC).filter((f) => leer(f).includes("correoargentino.com.ar"));

    expect(conElDominio).toEqual([CONFIG]);
  });

  test("el cliente no menciona las rutas que Velua no usa (M4, E3, E4)", () => {
    const fuente = leer(CLIENTE);

    for (const ruta of [
      "/users/validate",
      "/register",
      "/shipping",
      "/rates/calculate",
      "/rates/packages",
    ]) {
      expect(fuente).not.toContain(`"${ruta}`);
    }
  });

  test("el cliente no loguea: ni el token, ni los cuerpos, ni los mensajes del Correo", () => {
    const fuente = leer(CLIENTE);

    expect(fuente).not.toMatch(/console\.|logger|registrar\(/);
  });

  test("ningún otro archivo usa la credencial del Correo", () => {
    const conCredencial = archivosJs(SRC).filter((f) => /CORREO_(USUARIO|PASSWORD)/.test(leer(f)));

    expect(conCredencial).toEqual([CONFIG]);
  });
});
