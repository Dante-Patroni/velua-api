const { cacheRevalidable } = require("../../src/middlewares/cacheRevalidable");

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
