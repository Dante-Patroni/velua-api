const { normalizarElecciones, claveDeLinea } = require("../../../src/services/sets/elecciones");

describe("normalizarElecciones", () => {
  it("sin elecciones (línea común): null", () => {
    expect(normalizarElecciones(undefined)).toBeNull();
    expect(normalizarElecciones(null)).toBeNull();
  });

  it("ordena las partes y los componentes", () => {
    expect(
      normalizarElecciones([
        { parteId: 8, componentes: [15] },
        { parteId: 7, componentes: [14, 12, 12] },
      ])
    ).toEqual([
      { parteId: 7, componentes: [12, 12, 14] },
      { parteId: 8, componentes: [15] },
    ]);
  });

  it("no modifica lo recibido", () => {
    const recibido = [{ parteId: 7, componentes: [14, 12] }];
    normalizarElecciones(recibido);
    expect(recibido[0].componentes).toEqual([14, 12]);
  });

  it.each([
    ["una lista vacía", []],
    ["algo que no es lista", { parteId: 7 }],
    ["6 partes", Array.from({ length: 6 }, (_, i) => ({ parteId: i + 1, componentes: [1] }))],
    ["una parte que es una lista", [[7, [12]]]],
    ["un campo de más", [{ parteId: 7, componentes: [12], precio: 1 }]],
    ["sin componentes", [{ parteId: 7 }]],
    ["parteId como texto", [{ parteId: "7", componentes: [12] }]],
    ["parteId 0", [{ parteId: 0, componentes: [12] }]],
    [
      "parteId repetido",
      [
        { parteId: 7, componentes: [12] },
        { parteId: 7, componentes: [13] },
      ],
    ],
    ["componentes vacío", [{ parteId: 7, componentes: [] }]],
    ["11 componentes", [{ parteId: 7, componentes: Array(11).fill(12) }]],
    ["un componente como texto", [{ parteId: 7, componentes: ["12"] }]],
    ["un componente decimal", [{ parteId: 7, componentes: [12.5] }]],
    ["un componente negativo", [{ parteId: 7, componentes: [-12] }]],
  ])("%s: DATOS_INVALIDOS", (_caso, elecciones) => {
    expect(() => normalizarElecciones(elecciones)).toThrow("DATOS_INVALIDOS");
  });
});

describe("claveDeLinea (K6)", () => {
  it("la misma elección en otro orden da la misma clave", () => {
    const a = normalizarElecciones([
      { parteId: 8, componentes: [15] },
      { parteId: 7, componentes: [13, 12] },
    ]);
    const b = normalizarElecciones([
      { parteId: 7, componentes: [12, 13] },
      { parteId: 8, componentes: [15] },
    ]);
    expect(claveDeLinea(40, a)).toBe(claveDeLinea(40, b));
  });

  it("elecciones distintas, o una línea común, dan claves distintas", () => {
    const a = normalizarElecciones([{ parteId: 7, componentes: [12, 13] }]);
    const b = normalizarElecciones([{ parteId: 7, componentes: [12, 14] }]);
    expect(claveDeLinea(40, a)).not.toBe(claveDeLinea(40, b));
    expect(claveDeLinea(40, null)).toBe("40");
  });
});
