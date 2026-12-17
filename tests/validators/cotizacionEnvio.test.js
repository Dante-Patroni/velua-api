const { validationResult, matchedData } = require("express-validator");
const { reglasCotizacionEnvio } = require("../../src/validators/cotizacionEnvio");

/**
 * @description Corre las reglas sobre una request falsa, como lo haría Express.
 * @param {Object} body - Cuerpo.
 * @returns {Promise<{errores: Object, datos: Object}>} Errores por campo y lo validado.
 */
const validar = async (body) => {
  const req = { body };
  for (const regla of reglasCotizacionEnvio) await regla.run(req);
  const errores = {};
  for (const e of validationResult(req).array()) errores[e.path ?? e.type] ??= e.msg;
  return { errores, datos: matchedData(req, { locations: ["body"] }) };
};

const VALIDO = Object.freeze({ items: [{ varianteId: 1, cantidad: 2 }], cp: "5800" });

describe("validarCotizacionEnvio", () => {
  it("un pedido válido pasa, y llega solo lo validado", async () => {
    const { errores, datos } = await validar({ ...VALIDO, cajaMinimaGrande: true });

    expect(errores).toEqual({});
    expect(datos).toEqual({
      items: [{ varianteId: 1, cantidad: 2 }],
      cp: "5800",
      cajaMinimaGrande: true,
    });
  });

  it("sin cajaMinimaGrande también pasa", async () => {
    expect((await validar(VALIDO)).errores).toEqual({});
  });

  it.each([
    ["un peso en el cuerpo", { ...VALIDO, peso: 1 }],
    ["una caja en el cuerpo", { ...VALIDO, caja: "chica" }],
    [
      "dimensiones en el cuerpo",
      { ...VALIDO, dimensiones: { alto: 1, ancho: 1, largo: 1, peso: 1 } },
    ],
    ["un peso en un ítem", { ...VALIDO, items: [{ varianteId: 1, cantidad: 1, pesoGramos: 1 }] }],
    ["un esSet en un ítem", { ...VALIDO, items: [{ varianteId: 1, cantidad: 1, esSet: false }] }],
    ["un precio", { ...VALIDO, costoEnvio: "0.00" }],
  ])("X2, lista blanca: %s es DATOS_INVALIDOS", async (_caso, body) => {
    expect(Object.keys((await validar(body)).errores)).not.toHaveLength(0);
  });

  it.each(["true", 1, 0, "false", null])(
    "cajaMinimaGrande = %j: DATOS_INVALIDOS (X4, estricto)",
    async (valor) => {
      const { errores } = await validar({ ...VALIDO, cajaMinimaGrande: valor });
      expect(errores.cajaMinimaGrande).toBeDefined();
    }
  );

  it.each([["580"], ["58000"], [5800], ["X5800ABC"], ["58 0"], [""], [undefined]])(
    "cp = %j: DATOS_INVALIDOS",
    async (cp) => {
      const { errores } = await validar({ ...VALIDO, cp });
      expect(errores.cp).toBeDefined();
    }
  );

  it.each([
    ["sin ítems", []],
    ["31 ítems", Array.from({ length: 31 }, (_, i) => ({ varianteId: i + 1, cantidad: 1 }))],
    ["cantidad 0", [{ varianteId: 1, cantidad: 0 }]],
    ["cantidad 1000", [{ varianteId: 1, cantidad: 1000 }]],
    ["variante como texto raro", [{ varianteId: "uno", cantidad: 1 }]],
  ])("ítems: %s es DATOS_INVALIDOS", async (_caso, items) => {
    expect(Object.keys((await validar({ ...VALIDO, items })).errores)).not.toHaveLength(0);
  });
});
