const ProductoAdminService = require("../../src/services/ProductoAdminService");

/**
 * Peso como dato de precio y usuario obligatorio para el registro de cambios
 * (claude/diseno-permiso-precios.md, P4 y P5).
 */

const SESION = { usuarioId: 7 };

const variante = (cambios = {}) => ({
  id: 10,
  productoId: 1,
  nombre: "100 g",
  sku: "VEL-100",
  precio: "8500.00",
  precioAnterior: null,
  stock: 12,
  pesoGramos: 100,
  activa: 1,
  // Ya convertido por el repositorio (booleanoDeMysql).
  esSet: false,
  ...cambios,
});

const producto = () => ({
  id: 1,
  categoriaId: 4,
  nombre: "Éclat Noir",
  slug: "eclat-noir",
  activo: 1,
  destacado: 0,
  categoria: { id: 4, nombre: "Colección", slug: "coleccion", orden: 1 },
  variantes: [variante(), variante({ id: 11, sku: "VEL-60", nombre: "60 g" })],
  imagenes: [],
});

let repositorio;
let servicio;

beforeEach(() => {
  repositorio = {
    buscarPorId: jest.fn().mockResolvedValue(producto()),
    existeSlug: jest.fn().mockResolvedValue(false),
    existeCategoria: jest.fn().mockResolvedValue(true),
    categoriaTieneHijas: jest.fn().mockResolvedValue(false),
    existeSku: jest.fn().mockResolvedValue(false),
    crearConVariantes: jest.fn().mockResolvedValue({ id: 1 }),
    crearVariante: jest.fn().mockResolvedValue({ id: 12 }),
    actualizarVariante: jest.fn().mockResolvedValue(undefined),
    cambiarEstadoProducto: jest.fn().mockResolvedValue(undefined),
  };
  servicio = new ProductoAdminService(repositorio);
});

const nuevo = (pesoGramos) => ({
  categoriaId: 4,
  nombre: "Set",
  variantes: [{ nombre: "Único", precio: "15000", stock: 2, pesoGramos }],
});

describe("peso de la variante (P4)", () => {
  it.each([
    ["0", 0],
    ["negativo", -1],
    ["con decimales", 100.5],
    ["como texto", "100"],
    ["en notación científica (texto)", "1e3"],
    ["vacío como texto", ""],
    ["más de 5000", 5001],
    ["NaN", Number.NaN],
  ])("%s: DATOS_INVALIDOS al editar, sin escribir", async (_caso, peso) => {
    await expect(
      servicio.actualizarVariante(1, 10, { pesoGramos: peso }, SESION)
    ).rejects.toMatchObject({
      message: "DATOS_INVALIDOS",
      details: { pesoGramos: expect.any(String) },
    });
    expect(repositorio.actualizarVariante).not.toHaveBeenCalled();
  });

  it.each([
    ["0", 0],
    ["como texto", "450"],
  ])("%s: DATOS_INVALIDOS al crear, sin escribir", async (_caso, peso) => {
    await expect(servicio.crear(nuevo(peso), SESION)).rejects.toMatchObject({
      message: "DATOS_INVALIDOS",
      details: { "variantes[0].pesoGramos": expect.any(String) },
    });
    expect(repositorio.crearConVariantes).not.toHaveBeenCalled();
  });

  it.each([1, 450, 5000])("%i g es válido", async (peso) => {
    await servicio.actualizarVariante(1, 10, { pesoGramos: peso }, SESION);
    expect(repositorio.actualizarVariante).toHaveBeenCalledWith(10, { pesoGramos: peso }, 7);
  });

  it("null borra el peso", async () => {
    await servicio.actualizarVariante(1, 10, { pesoGramos: null }, SESION);
    expect(repositorio.actualizarVariante).toHaveBeenCalledWith(10, { pesoGramos: null }, 7);
  });

  it("al crear sin peso, queda null", async () => {
    await servicio.crear(nuevo(undefined), SESION);
    const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
    expect(variantes[0].pesoGramos).toBeNull();
  });
});

describe("usuario de la sesión (P5)", () => {
  it.each([
    ["crear", (s) => s.crear(nuevo(100), {})],
    ["agregarVariante", (s) => s.agregarVariante(1, { nombre: "X", precio: "1000", stock: 1 })],
    ["actualizarVariante", (s) => s.actualizarVariante(1, 10, { precio: "1" })],
    ["cambiarEstadoVariante", (s) => s.cambiarEstadoVariante(1, 11, false, {})],
    ["cambiarEstado", (s) => s.cambiarEstado(1, false)],
  ])("%s sin usuario no escribe nada", async (_metodo, llamar) => {
    await expect(llamar(servicio)).rejects.toThrow("falta el usuario");
    expect(repositorio.crearConVariantes).not.toHaveBeenCalled();
    expect(repositorio.crearVariante).not.toHaveBeenCalled();
    expect(repositorio.actualizarVariante).not.toHaveBeenCalled();
    expect(repositorio.cambiarEstadoProducto).not.toHaveBeenCalled();
  });

  it("el usuario llega al repositorio en cada escritura", async () => {
    await servicio.crear(nuevo(100), SESION);
    await servicio.agregarVariante(1, { nombre: "X", precio: "1000", stock: 1 }, SESION);
    await servicio.cambiarEstadoVariante(1, 11, false, SESION);
    await servicio.cambiarEstado(1, false, SESION);

    expect(repositorio.crearConVariantes.mock.calls[0][2]).toBe(7);
    expect(repositorio.crearVariante.mock.calls[0][2]).toBe(7);
    expect(repositorio.actualizarVariante).toHaveBeenCalledWith(11, { activa: false }, 7);
    expect(repositorio.cambiarEstadoProducto).toHaveBeenCalledWith(1, false, 7);
  });
});
