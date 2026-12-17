/**
 * Rutas del catálogo por HTTP: el usuario del registro sale de la sesión y el
 * peso se valida como número entero de 1 a 5000 (diseno-permiso-precios.md, P4 y
 * P5). Servicio simulado para ver qué recibe; los permisos se prueban en el
 * inventario de rutas (rutasPanel.test.js).
 */
jest.mock("../../src/models", () => ({}));
jest.mock("../../src/middlewares/proteger", () => ({
  proteger: () => (req, _res, next) => {
    // Con CATALOGO_EDITAR, como el admin real: si no, la excepción del operador (PR B)
    // cortaría antes de validar.
    req.usuario = { id: 42, rol: "admin", permisos: ["CATALOGO_EDITAR"] };
    next();
  },
}));
jest.mock("../../src/services/ProductoAdminService", () => {
  const metodos = {
    crear: jest.fn(),
    agregarVariante: jest.fn(),
    actualizarVariante: jest.fn(),
    cambiarEstadoVariante: jest.fn(),
    cambiarEstado: jest.fn(),
  };
  const Clase = jest.fn(() => metodos);
  Clase.metodos = metodos;
  return Clase;
});

const express = require("express");
const ProductoAdminService = require("../../src/services/ProductoAdminService");
const router = require("../../src/routes/adminProductosRoutes");

const { metodos } = ProductoAdminService;
let servidor;
let base;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(router);
  await new Promise((listo) => {
    servidor = app.listen(0, "127.0.0.1", listo);
  });
  base = `http://127.0.0.1:${servidor.address().port}`;
});

afterAll(() => new Promise((listo) => servidor.close(listo)));

beforeEach(() => {
  for (const m of Object.values(metodos)) {
    m.mockReset();
    m.mockResolvedValue({ id: 1 });
  }
});

const pedir = (metodo, ruta, cuerpo) =>
  fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });

const VARIANTE = { nombre: "100 g", precio: "8500", stock: 3 };

describe("el usuario del registro sale de la sesión", () => {
  test.each([
    ["crear", "POST", "/admin/productos", { categoriaId: 4, nombre: "X", variantes: [VARIANTE] }],
    ["agregarVariante", "POST", "/admin/productos/1/variantes", VARIANTE],
    ["actualizarVariante", "PATCH", "/admin/productos/1/variantes/10", { stock: 4 }],
    ["cambiarEstadoVariante", "PATCH", "/admin/productos/1/variantes/10/estado", { activa: false }],
    ["cambiarEstado", "PATCH", "/admin/productos/1/estado", { activo: false }],
  ])(
    "%s recibe { usuarioId: 42 } aunque el body traiga otro",
    async (metodo, verbo, ruta, cuerpo) => {
      const respuesta = await pedir(verbo, ruta, { ...cuerpo, usuarioId: 1 });

      expect(respuesta.status).toBeLessThan(300);
      const llamada = metodos[metodo].mock.calls[0];
      expect(llamada[llamada.length - 1]).toEqual({ usuarioId: 42 });
    }
  );
});

describe("peso (P4)", () => {
  test.each([
    ["0", 0],
    ["como texto", "100"],
    ["con decimales", 100.5],
    ["más de 5000", 5001],
  ])("%s en la edición: 400 y el servicio no se llama", async (_caso, peso) => {
    const respuesta = await pedir("PATCH", "/admin/productos/1/variantes/10", { pesoGramos: peso });

    expect(respuesta.status).toBe(400);
    expect(metodos.actualizarVariante).not.toHaveBeenCalled();
  });

  test("como texto en el alta de una variante: 400", async () => {
    const respuesta = await pedir("POST", "/admin/productos/1/variantes", {
      ...VARIANTE,
      pesoGramos: "450",
    });
    expect(respuesta.status).toBe(400);
    expect(metodos.agregarVariante).not.toHaveBeenCalled();
  });

  test.each([1, 5000, null])("%p es válido", async (peso) => {
    const respuesta = await pedir("PATCH", "/admin/productos/1/variantes/10", { pesoGramos: peso });
    expect(respuesta.status).toBe(200);
  });
});
