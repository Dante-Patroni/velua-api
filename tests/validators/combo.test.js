const { validationResult, matchedData } = require("express-validator");
const { reglasGuardarCombo } = require("../../src/validators/combo");

/**
 * @description Corre las reglas sobre una request falsa, como lo haría Express.
 * @param {Object} body - Cuerpo.
 * @returns {Promise<{errores: string[], datos: Object}>} Campos con error y lo validado.
 */
const validar = async (body) => {
  const req = { body, params: { id: "3", varianteId: "40" } };
  for (const regla of reglasGuardarCombo) await regla.run(req);
  return {
    errores: validationResult(req)
      .array()
      .map((e) => e.path ?? e.type),
    datos: matchedData(req, { locations: ["body"] }),
  };
};

const PARTE = Object.freeze({ nombre: "Jabones", cantidad: 2, opciones: [12, 13] });

describe("validarGuardarCombo", () => {
  it("una configuración válida pasa", async () => {
    const { errores, datos } = await validar({ partes: [PARTE] });

    expect(errores).toEqual([]);
    expect(datos).toEqual({ partes: [PARTE] });
  });

  it("partes vacío pasa: la variante deja de ser set", async () => {
    expect((await validar({ partes: [] })).errores).toEqual([]);
  });

  it.each([
    ["sin partes", {}],
    ["un precio en el cuerpo", { partes: [PARTE], precio: "1.00" }],
    ["un campo de más en la parte", { partes: [{ ...PARTE, precio: "1.00" }] }],
    ["un id en la parte", { partes: [{ ...PARTE, id: 7 }] }],
    ["6 partes", { partes: Array.from({ length: 6 }, () => PARTE) }],
    ["cantidad como texto", { partes: [{ ...PARTE, cantidad: "2" }] }],
    ["cantidad 2.5", { partes: [{ ...PARTE, cantidad: 2.5 }] }],
    ["cantidad 11", { partes: [{ ...PARTE, cantidad: 11 }] }],
    ["opciones vacías", { partes: [{ ...PARTE, opciones: [] }] }],
    ["una opción como texto", { partes: [{ ...PARTE, opciones: ["12"] }] }],
    ["una opción negativa", { partes: [{ ...PARTE, opciones: [-1] }] }],
    [
      "51 opciones",
      { partes: [{ ...PARTE, opciones: Array.from({ length: 51 }, (_, i) => i + 1) }] },
    ],
    ["nombre vacío", { partes: [{ ...PARTE, nombre: "   " }] }],
    ["nombre que no es texto", { partes: [{ ...PARTE, nombre: 5 }] }],
    ["una parte que es una lista", { partes: [[12, 13]] }],
  ])("%s: DATOS_INVALIDOS", async (_caso, body) => {
    expect((await validar(body)).errores).not.toHaveLength(0);
  });
});
