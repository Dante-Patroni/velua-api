const {
  validarConfiguracion,
  LIMITES_SET,
} = require("../../../src/services/catalogo/configuracionSet");

/** Una opción que se vende y no es un set. */
const vendible = Object.freeze({
  activa: true,
  productoActivo: true,
  categoriaVisible: true,
  esSet: false,
});

const COMBO = 40;
const componentes = (cambios = {}) =>
  new Map([12, 13, 14, 15].map((id) => [id, { ...vendible, ...(cambios[id] ?? {}) }]));

const validar = (partes, extra = {}) =>
  validarConfiguracion({
    comboVarianteId: COMBO,
    partes,
    componentes: componentes(),
    esOpcionDeOtroSet: false,
    ...extra,
  });

const parte = (cambios = {}) => ({
  nombre: "Jabones",
  cantidad: 2,
  opciones: [14, 12, 13],
  ...cambios,
});

const rechaza = (fn, mensaje) => {
  let error;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error?.message).toBe("DATOS_INVALIDOS");
  expect(error.details.partes).toMatch(mensaje);
};

describe("validarConfiguracion: lo que se guarda", () => {
  it("normaliza: nombre recortado, orden por posición y opciones ordenadas", () => {
    expect(
      validar([
        parte({ nombre: "  Jabones  " }),
        parte({ nombre: "Shampoo", cantidad: 1, opciones: [15] }),
      ])
    ).toEqual([
      { nombre: "Jabones", cantidad: 2, orden: 1, opciones: [12, 13, 14] },
      { nombre: "Shampoo", cantidad: 1, orden: 2, opciones: [15] },
    ]);
  });

  it("sin partes: la variante deja de ser set", () => {
    expect(validar([])).toEqual([]);
  });

  it("sin partes se acepta aunque esté en la lista de otro set (no es un set)", () => {
    expect(validar([], { esOpcionDeOtroSet: true })).toEqual([]);
  });

  it("se puede repetir lo elegido: la cantidad puede superar el largo de la lista", () => {
    expect(validar([parte({ cantidad: 3, opciones: [12] })])[0].cantidad).toBe(3);
  });
});

describe("validarConfiguracion: C12, un set no va adentro de otro", () => {
  it("una opción que es un set", () => {
    rechaza(
      () =>
        validarConfiguracion({
          comboVarianteId: COMBO,
          partes: [parte()],
          componentes: componentes({ 13: { esSet: true } }),
          esOpcionDeOtroSet: false,
        }),
      /un set no puede ir adentro de otro/
    );
  });

  it("una opción sin el dato esSet (no se supone que no lo es)", () => {
    rechaza(
      () =>
        validarConfiguracion({
          comboVarianteId: COMBO,
          partes: [parte()],
          componentes: componentes({ 13: { esSet: undefined } }),
          esOpcionDeOtroSet: false,
        }),
      /un set no puede ir adentro de otro/
    );
  });

  it("una variante que está en la lista de otro set no puede pasar a ser set", () => {
    rechaza(() => validar([parte()], { esOpcionDeOtroSet: true }), /está en la lista de otro set/);
  });

  it("el set como opción de sí mismo", () => {
    rechaza(() => validar([parte({ opciones: [12, COMBO] })]), /de sí mismo/);
  });
});

describe("validarConfiguracion: K7 y C6, solo lo que se vende hoy", () => {
  it.each([
    ["inactiva", { activa: false }],
    ["de un producto despublicado", { productoActivo: false }],
    ["de una categoría oculta", { categoriaVisible: false }],
    ["con activa como 1", { activa: 1 }],
  ])("una opción %s", (_caso, cambio) => {
    rechaza(
      () =>
        validarConfiguracion({
          comboVarianteId: COMBO,
          partes: [parte()],
          componentes: componentes({ 12: cambio }),
          esOpcionDeOtroSet: false,
        }),
      /no está a la venta/
    );
  });

  it("una opción que no existe", () => {
    rechaza(() => validar([parte({ opciones: [12, 999] })]), /no existe/);
  });
});

describe("validarConfiguracion: forma y topes (C17)", () => {
  it.each([
    ["una parte sin opciones (C17)", parte({ opciones: [] }), /de 1 a 50 productos/],
    [
      "más de 50 opciones",
      parte({ opciones: Array.from({ length: 51 }, (_, i) => i + 100) }),
      /de 1 a 50 productos/,
    ],
    ["una opción repetida", parte({ opciones: [12, 12] }), /repetido/],
    ["una opción no entera", parte({ opciones: [12, "13"] }), /inválido/],
    ["cantidad 0", parte({ cantidad: 0 }), /de 1 a 10/],
    ["cantidad 11", parte({ cantidad: 11 }), /de 1 a 10/],
    ["cantidad 2.5", parte({ cantidad: 2.5 }), /de 1 a 10/],
    ["cantidad como texto", parte({ cantidad: "2" }), /de 1 a 10/],
    ["nombre vacío", parte({ nombre: "   " }), /necesita un nombre/],
    ["nombre de 61 letras", parte({ nombre: "x".repeat(61) }), /necesita un nombre/],
    ["nombre con un salto de línea", parte({ nombre: "Jabones\nx" }), /necesita un nombre/],
    ["nombre que no es texto", parte({ nombre: 5 }), /necesita un nombre/],
  ])("%s", (_caso, p, mensaje) => {
    rechaza(() => validar([p]), mensaje);
  });

  it(`más de ${LIMITES_SET.partes} partes`, () => {
    rechaza(() => validar(Array.from({ length: 6 }, () => parte())), /hasta 5 partes/);
  });

  it("partes que no es una lista", () => {
    rechaza(() => validar({ nombre: "x" }), /hasta 5 partes/);
  });
});

describe("validarConfiguracion: el error dice qué opción falló (para marcarla en el panel)", () => {
  /** Lo que lanza validar, o null. */
  const errorDe = (fn) => {
    try {
      fn();
      return null;
    } catch (e) {
      return e;
    }
  };

  it.each([
    [
      "es otro set",
      { componentes: componentes({ 13: { esSet: true } }) },
      [12, 13],
      "13",
      "OPCION_ES_SET",
    ],
    ["es el set mismo", {}, [12, COMBO], String(COMBO), "OPCION_ES_EL_SET"],
    ["no existe", {}, [12, 999], "999", "OPCION_INEXISTENTE"],
    [
      "no se vende",
      { componentes: componentes({ 12: { activa: false } }) },
      [12, 13],
      "12",
      "OPCION_NO_SE_VENDE",
    ],
  ])(
    "una opción que %s: su id y el motivo, además del mensaje",
    (_caso, datos, opciones, id, motivo) => {
      const error = errorDe(() =>
        validarConfiguracion({
          comboVarianteId: COMBO,
          partes: [parte({ opciones })],
          componentes: datos.componentes ?? componentes(),
          esOpcionDeOtroSet: false,
        })
      );

      expect(error.message).toBe("DATOS_INVALIDOS");
      expect(error.details).toEqual({
        partes: expect.any(String),
        opcion: id,
        motivoOpcion: motivo,
      });
    }
  );

  it("un error que no es de una opción no nombra ninguna", () => {
    const error = errorDe(() => validar([parte({ opciones: [12, 12] })]));

    expect(Object.keys(error.details)).toEqual(["partes"]);
  });
});
