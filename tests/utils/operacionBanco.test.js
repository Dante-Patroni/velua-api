const { normalizarOperacion } = require("../../src/utils/operacionBanco");

describe("normalizarOperacion", () => {
  test("espacios, guiones y puntos no cuentan: es el mismo número", () => {
    const formas = ["123-456", "123 456", "123456", "123.456", " 12-3.4 56 "];

    expect(new Set(formas.map(normalizarOperacion))).toEqual(new Set(["123456"]));
  });

  test("los ceros a la izquierda no cuentan: 000123 es 123", () => {
    expect(normalizarOperacion("000123")).toBe("123");
    expect(normalizarOperacion("0000-0123")).toBe("123");
    // Solo a la izquierda: los del medio y del final son parte del número.
    expect(normalizarOperacion("1000200")).toBe("1000200");
  });

  test("pasa las letras ASCII a mayúsculas", () => {
    expect(normalizarOperacion("ab12-cd34")).toBe("AB12CD34");
  });

  test.each([
    ["un dígito de ancho completo", "12３4"],
    ["solo dígitos de ancho completo", "１２３４"],
    ["una i sin punto (ı → I en mayúsculas)", "AB1ı"],
    ["una ese aguda (ß → SS en mayúsculas)", "AB1ß"],
    ["una A cirílica parecida", "АB12"],
    ["una O cirílica parecida", "1О23"],
    ["un dígito árabe", "12٣٤"],
    ["un espacio que no es ASCII", "123 456"],
    ["un guion que no es ASCII", "123‐456"],
    ["un carácter invisible", "123​456"],
    ["un guion bajo", "123_456"],
    ["una barra", "123/456"],
    ["un salto de línea", "123\n456"],
    ["un emoji", "1234😀"],
  ])("rechaza %s, no lo saca", (_caso, valor) => {
    expect(normalizarOperacion(valor)).toBeNull();
  });

  test("necesita de 4 a 40 caracteres después de sacar los separadores", () => {
    expect(normalizarOperacion("123")).toBeNull();
    expect(normalizarOperacion("1-2-3")).toBeNull();
    expect(normalizarOperacion("1234")).toBe("1234");
    expect(normalizarOperacion("9".repeat(40))).toBe("9".repeat(40));
    expect(normalizarOperacion("9".repeat(41))).toBeNull();
  });

  test("solo ceros no es un número", () => {
    expect(normalizarOperacion("0000")).toBeNull();
    expect(normalizarOperacion("0000-0000")).toBeNull();
  });

  test("después de sacar los ceros puede quedar más corto que 4: es válido", () => {
    expect(normalizarOperacion("0007")).toBe("7");
  });

  test.each([undefined, null, 123456, true, ["1234"], { a: 1 }, ""])(
    "con %j devuelve null",
    (valor) => {
      expect(normalizarOperacion(valor)).toBeNull();
    }
  );

  test("el resultado siempre entra en la columna: ASCII, mayúsculas, hasta 40", () => {
    const salidas = ["0012-3456 789", "ab.cd.ef.12", "9".repeat(40)].map(normalizarOperacion);

    for (const s of salidas) {
      expect(s).toMatch(/^[A-Z0-9]{1,40}$/);
    }
  });
});
