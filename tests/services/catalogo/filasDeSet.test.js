const { filasDeSet } = require("../../../src/services/catalogo/registroCambios");

/**
 * Registro de la configuración de un set (H8, C11): qué productos se pueden elegir y
 * cuántas unidades entran por el precio del set.
 */
const BASE = { productoId: 3, varianteId: 40, usuarioId: 7 };
const fila = (campo, valorAnterior, valorNuevo) => ({ ...BASE, campo, valorAnterior, valorNuevo });

describe("filasDeSet", () => {
  it("al crear el set: una fila por opción y las unidades de 0 al total", () => {
    const despues = [
      { cantidad: 2, opciones: [14, 12] },
      { cantidad: 1, opciones: [15] },
    ];

    expect(filasDeSet({ ...BASE, antes: [], despues })).toEqual([
      fila("combo_opcion", null, "12"),
      fila("combo_opcion", null, "14"),
      fila("combo_opcion", null, "15"),
      fila("combo_unidades", "0", "3"),
    ]);
  });

  it("agregar algo caro y sacar algo: una fila de entrada y una de salida", () => {
    const antes = [{ cantidad: 2, opciones: [12, 13] }];
    const despues = [{ cantidad: 2, opciones: [12, 99] }];

    expect(filasDeSet({ ...BASE, antes, despues })).toEqual([
      fila("combo_opcion", "13", null),
      fila("combo_opcion", null, "99"),
    ]);
  });

  it("3 por el precio de 2: cambia el total de unidades", () => {
    const antes = [{ cantidad: 2, opciones: [12] }];
    const despues = [{ cantidad: 3, opciones: [12] }];

    expect(filasDeSet({ ...BASE, antes, despues })).toEqual([fila("combo_unidades", "2", "3")]);
  });

  it("guardar lo mismo, o mover una opción de parte sin cambiar el total, no registra nada", () => {
    const antes = [
      { cantidad: 1, opciones: [12] },
      { cantidad: 1, opciones: [13] },
    ];
    const despues = [
      { cantidad: 1, opciones: [13] },
      { cantidad: 1, opciones: [12] },
    ];

    expect(filasDeSet({ ...BASE, antes, despues: antes })).toEqual([]);
    expect(filasDeSet({ ...BASE, antes, despues })).toEqual([]);
  });

  it("deja de ser set: salen todas las opciones y las unidades van a 0", () => {
    expect(filasDeSet({ ...BASE, antes: [{ cantidad: 2, opciones: [12] }], despues: [] })).toEqual([
      fila("combo_opcion", "12", null),
      fila("combo_unidades", "2", "0"),
    ]);
  });
});
