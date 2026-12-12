const {
  filasDeVariante,
  filasDeProducto,
} = require("../../../src/services/catalogo/registroCambios");

/**
 * Qué cambios del catálogo se registran (claude/diseno-permiso-precios.md, P5, P8 y
 * P9). Se compara ya normalizado: el precio en centavos y el peso como entero.
 */

const BASE = { productoId: 1, varianteId: 10, usuarioId: 7 };
const ANTES = { precio: "8500.00", precioAnterior: null, pesoGramos: 100, activa: 1, stock: 5 };

const filas = (cambios, antes = ANTES) => filasDeVariante({ ...BASE, antes, cambios });

describe("filasDeVariante: cambios", () => {
  it("un cambio de precio deja una fila con antes y después canónicos", () => {
    expect(filas({ precio: "7000" })).toEqual([
      { ...BASE, campo: "precio", valorAnterior: "8500.00", valorNuevo: "7000.00" },
    ]);
  });

  it.each([
    ["8500 contra 8500.00", { precio: "8500" }],
    ["8500,00 contra 8500.00", { precio: "8500,00" }],
    ["8500.0 contra 8500.00", { precio: "8500.0" }],
    ["el mismo peso", { pesoGramos: 100 }],
    ["el mismo estado (1 contra true)", { activa: true }],
    ["precio anterior null contra null", { precioAnterior: null }],
  ])("P9: %s no es un cambio: sin fila", (_caso, cambios) => {
    expect(filas(cambios)).toEqual([]);
  });

  it("poner y sacar el precio anterior deja fila", () => {
    expect(filas({ precioAnterior: "9900" })).toEqual([
      { ...BASE, campo: "precio_anterior", valorAnterior: null, valorNuevo: "9900.00" },
    ]);
    expect(filas({ precioAnterior: null }, { ...ANTES, precioAnterior: "9900.00" })).toEqual([
      { ...BASE, campo: "precio_anterior", valorAnterior: "9900.00", valorNuevo: null },
    ]);
  });

  it("un cambio de peso deja fila, también al borrarlo", () => {
    expect(filas({ pesoGramos: 450 })).toEqual([
      { ...BASE, campo: "peso_gramos", valorAnterior: "100", valorNuevo: "450" },
    ]);
    expect(filas({ pesoGramos: null })).toEqual([
      { ...BASE, campo: "peso_gramos", valorAnterior: "100", valorNuevo: null },
    ]);
  });

  it("P8: activar y desactivar dejan fila", () => {
    expect(filas({ activa: true }, { ...ANTES, activa: 0 })).toEqual([
      { ...BASE, campo: "activa", valorAnterior: "false", valorNuevo: "true" },
    ]);
    expect(filas({ activa: false })).toEqual([
      { ...BASE, campo: "activa", valorAnterior: "true", valorNuevo: "false" },
    ]);
  });

  it("nombre, sku y stock no se registran", () => {
    expect(filas({ nombre: "Otro", sku: "X", stock: 99 })).toEqual([]);
  });

  it("varios campos a la vez: una fila por cada uno que cambió", () => {
    const resultado = filas({ precio: "6000", precioAnterior: "8500", pesoGramos: 100 });
    expect(resultado.map((f) => f.campo)).toEqual(["precio", "precio_anterior"]);
  });
});

describe("filasDeVariante: alta", () => {
  it("registra precio, precio anterior y peso con antes null; no la activación", () => {
    const resultado = filas(
      { precio: "8500.00", precioAnterior: "9900.00", pesoGramos: 100, activa: true },
      null
    );
    expect(resultado).toEqual([
      { ...BASE, campo: "precio", valorAnterior: null, valorNuevo: "8500.00" },
      { ...BASE, campo: "precio_anterior", valorAnterior: null, valorNuevo: "9900.00" },
      { ...BASE, campo: "peso_gramos", valorAnterior: null, valorNuevo: "100" },
    ]);
  });

  it("un alta sin precio anterior ni peso registra solo el precio", () => {
    const resultado = filas({ precio: "8500.00", precioAnterior: null, pesoGramos: null }, null);
    expect(resultado.map((f) => f.campo)).toEqual(["precio"]);
  });
});

describe("filasDeProducto", () => {
  it("P8: reactivar un producto deja una fila sin variante", () => {
    expect(filasDeProducto({ productoId: 1, activoAntes: 0, activo: true, usuarioId: 7 })).toEqual([
      {
        productoId: 1,
        varianteId: null,
        campo: "producto_activo",
        valorAnterior: "false",
        valorNuevo: "true",
        usuarioId: 7,
      },
    ]);
  });

  it("el mismo estado no deja fila", () => {
    expect(filasDeProducto({ productoId: 1, activoAntes: 1, activo: true, usuarioId: 7 })).toEqual(
      []
    );
  });
});
