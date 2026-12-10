const fs = require("fs");
const path = require("path");

const { cacheRevalidable } = require("../../src/middlewares/cacheRevalidable");

const SRC = path.join(__dirname, "../../src");

/**
 * @description Lista los .js de una carpeta, recursivamente.
 * @param {string} carpeta - Carpeta de partida.
 * @returns {string[]} Rutas relativas a src, con barras "/".
 */
const archivosJs = (carpeta) =>
  fs.readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(carpeta, e.name);
    if (e.isDirectory()) return archivosJs(ruta);
    return e.name.endsWith(".js") ? [path.relative(SRC, ruta).split(path.sep).join("/")] : [];
  });

/**
 * @description Archivos de src cuyo texto cumple una expresión.
 * @param {RegExp} patron - Qué buscar.
 * @returns {string[]} Rutas relativas a src, ordenadas.
 */
const archivosCon = (patron) =>
  archivosJs(SRC)
    .filter((archivo) => patron.test(fs.readFileSync(path.join(SRC, archivo), "utf8")))
    .sort();

describe("cacheRevalidable", () => {
  it("cambia el Cache-Control a no-cache y sigue", () => {
    const puestos = {};
    const res = { setHeader: (nombre, valor) => (puestos[nombre] = valor) };
    const next = jest.fn();

    cacheRevalidable({}, res, next);

    expect(puestos).toEqual({ "Cache-Control": "no-cache" });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

/**
 * Lista cerrada de las rutas GET que se pueden guardar en caché. Si alguien
 * agrega cacheRevalidable a otra ruta (por ejemplo, a la del pedido, que tiene
 * datos de la clienta) o se lo saca a una del catálogo, este test falla y obliga
 * a pensarlo.
 */
describe("rutas con caché revalidable", () => {
  // Cargar los routers trae los modelos: en Windows puede pasar los 5 s por defecto.
  const CARGA_DE_LA_APP = 30000;
  let rutasGet;

  beforeAll(() => {
    const app = require("../../src/app");
    rutasGet = [];
    const recorrer = (pila) => {
      for (const capa of pila) {
        if (capa.route && capa.route.methods.get) {
          rutasGet.push({
            ruta: capa.route.path,
            revalidable: capa.route.stack.some((paso) => paso.handle === cacheRevalidable),
          });
        } else if (capa.handle && capa.handle.stack) {
          recorrer(capa.handle.stack);
        }
      }
    };
    recorrer(app.router.stack);
  }, CARGA_DE_LA_APP);

  it("solo el catálogo público y las zonas de envío", () => {
    const revalidables = rutasGet
      .filter((r) => r.revalidable)
      .map((r) => r.ruta)
      .sort();
    expect(revalidables).toEqual(["/categorias", "/productos", "/productos/:slug", "/zonas-envio"]);
  });

  it("la página del pedido no se guarda en caché", () => {
    const pedido = rutasGet.find((r) => r.ruta === "/pedidos/:numero");
    expect(pedido).toBeDefined();
    expect(pedido.revalidable).toBe(false);
  });
});

/**
 * El test de rutas de arriba mira el stack de cada ruta. No ve dos caminos para
 * saltear el no-store: un router.use(cacheRevalidable) (queda en el stack del
 * router, no en el de la ruta) o un Cache-Control escrito a mano en un
 * controlador. Estos tests buscan en el código: cualquier archivo nuevo que
 * toque la caché tiene que agregarse acá, a propósito.
 */
describe("quién puede tocar la caché", () => {
  it("solo tres archivos de src escriben un Cache-Control", () => {
    expect(archivosCon(/cache-control/i)).toEqual([
      "middlewares/cacheRevalidable.js",
      "middlewares/crearAuthMiddleware.js",
      "middlewares/encabezadosSeguridad.js",
    ]);
  });

  it("cacheRevalidable solo se usa en las rutas del catálogo y de las zonas", () => {
    // encabezadosSeguridad.js lo nombra en su comentario.
    expect(archivosCon(/cacheRevalidable/)).toEqual([
      "middlewares/cacheRevalidable.js",
      "middlewares/encabezadosSeguridad.js",
      "routes/catalogoRoutes.js",
      "routes/cotizacionRoutes.js",
    ]);
  });

  it("cacheRevalidable nunca se monta para todo un router o toda la app", () => {
    expect(archivosCon(/\.use\(\s*cacheRevalidable/)).toEqual([]);
  });

  it("nadie cambia la caché con los encabezados viejos (Expires, Pragma)", () => {
    // El maxAge de res.cookie (duración de la sesión) no es caché: no se busca.
    expect(archivosCon(/["'](expires|pragma)["']/i)).toEqual([]);
  });
});
