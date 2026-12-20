const {
  itemPublico,
  itemPanel,
  esItemInconsistente,
} = require("../../../src/services/sets/itemsDelPedido");

/**
 * Lo que se muestra de cada ítem del pedido (H8-3): seguimiento público y panel.
 */
const componente = (id, cambios = {}) => ({
  id,
  pedidoItemId: 1,
  parteNombre: "Jabones",
  varianteId: 12,
  nombreProducto: "Lavanda",
  nombreVariante: "100 g",
  cantidadPorSet: 1,
  ...cambios,
});

const item = (cambios = {}) => ({
  id: 1,
  varianteId: 40,
  nombreProducto: "Set Navidad",
  nombreVariante: "Set",
  sku: "SET-1",
  precioUnitario: "9000.00",
  cantidad: 1,
  subtotal: "9000.00",
  esCombo: true,
  componentes: [
    componente(21, { varianteId: 12, cantidadPorSet: 2 }),
    componente(22, { parteNombre: "Extra", varianteId: 15, nombreProducto: "Jabonera" }),
  ],
  ...cambios,
});

describe("itemPublico (seguimiento)", () => {
  it("un set trae lo elegido, congelado, sin ids ni sku (Y5)", () => {
    expect(itemPublico(item())).toEqual({
      producto: "Set Navidad",
      variante: "Set",
      cantidad: 1,
      precioUnitario: "9000.00",
      subtotal: "9000.00",
      esSet: true,
      componentes: [
        { parte: "Jabones", producto: "Lavanda", variante: "100 g", cantidadPorSet: 2 },
        { parte: "Extra", producto: "Jabonera", variante: "100 g", cantidadPorSet: 1 },
      ],
    });
  });

  it("claves exactas del ítem y del componente", () => {
    const r = itemPublico(item());
    expect(Object.keys(r).sort()).toEqual(
      [
        "cantidad",
        "componentes",
        "esSet",
        "precioUnitario",
        "producto",
        "subtotal",
        "variante",
      ].sort()
    );
    expect(Object.keys(r.componentes[0]).sort()).toEqual(
      ["cantidadPorSet", "parte", "producto", "variante"].sort()
    );
  });

  it("un ítem común: esSet false y sin componentes", () => {
    expect(itemPublico(item({ esCombo: false, componentes: [] }))).toMatchObject({
      esSet: false,
      componentes: [],
    });
  });

  it("A2: el orden es el de lo guardado (por id), aunque las filas lleguen desordenadas", () => {
    const desordenado = item({
      componentes: [componente(30, { parteNombre: "Extra" }), componente(29), componente(31)],
    });
    expect(itemPublico(desordenado).componentes.map((c) => c.parte)).toEqual([
      "Jabones",
      "Extra",
      "Jabones",
    ]);
  });
});

describe("itemPanel (detalle del panel)", () => {
  it("un set trae lo elegido con el id de cada producto, y no es inconsistente", () => {
    expect(itemPanel(item())).toEqual({
      producto: "Set Navidad",
      variante: "Set",
      sku: "SET-1",
      precioUnitario: "9000.00",
      cantidad: 1,
      subtotal: "9000.00",
      esSet: true,
      inconsistente: false,
      componentes: [
        {
          parte: "Jabones",
          varianteId: 12,
          producto: "Lavanda",
          variante: "100 g",
          cantidadPorSet: 2,
        },
        {
          parte: "Extra",
          varianteId: 15,
          producto: "Jabonera",
          variante: "100 g",
          cantidadPorSet: 1,
        },
      ],
    });
  });

  it.each([
    ["un set sin nada elegido", { esCombo: true, componentes: [] }, true],
    [
      "un set sin la lista (no vino del repositorio)",
      { esCombo: true, componentes: undefined },
      true,
    ],
    ["un ítem común con elegidos", { esCombo: false }, true],
    ["es_combo que no es booleano", { esCombo: 1 }, true],
    ["es_combo que no vino", { esCombo: undefined }, true],
    ["un ítem común sin elegidos", { esCombo: false, componentes: [] }, false],
  ])("Y10: %s: inconsistente %p, y se muestra igual", (_caso, cambios, esperado) => {
    const r = itemPanel(item(cambios));
    expect(r.inconsistente).toBe(esperado);
    expect(r.producto).toBe("Set Navidad");
  });

  it("es_combo no booleano no se muestra como set", () => {
    expect(itemPanel(item({ esCombo: 1 })).esSet).toBe(false);
    expect(itemPublico(item({ esCombo: 1 })).esSet).toBe(false);
  });
});

describe("esItemInconsistente: la regla de un ítem mal guardado (D1, D2)", () => {
  const elegido = { varianteId: 3, cantidadPorSet: 1 };
  it.each([
    ["común sin elegidos", { esCombo: false, componentes: [] }, false],
    ["set con lo elegido", { esCombo: true, componentes: [elegido] }, false],
    ["set sin nada elegido", { esCombo: true, componentes: [] }, true],
    ["común con elegidos", { esCombo: false, componentes: [elegido] }, true],
    ["set sin la lista de elegidos", { esCombo: true }, true],
    ["esCombo 1", { esCombo: 1, componentes: [elegido] }, true],
    ["esCombo null", { esCombo: null, componentes: [] }, true],
    ["esCombo ausente", { componentes: [] }, true],
    ["sin ítem", undefined, true],
  ])("%s → %s", (_caso, item, esperado) => {
    expect(esItemInconsistente(item)).toBe(esperado);
  });

  it("el detalle del panel usa la misma regla", () => {
    expect(itemPanel({ esCombo: true, componentes: [] }).inconsistente).toBe(true);
  });
});
