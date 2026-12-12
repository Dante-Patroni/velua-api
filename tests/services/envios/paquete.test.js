const { calcularPaquete, pesoValido } = require("../../../src/services/envios/paquete");
const { CAJAS, LIMITES } = require("../../../src/config/paquetes");

/**
 * Cálculo del paquete (claude/threat-model-envios.md, filas 18, 19 y 26). Los
 * escenarios usan la configuración real (provisoria) de config/paquetes.js.
 */

const jabon = (cantidad = 1, pesoGramos = 100) => ({ cantidad, pesoGramos, esSet: false });
const set = (cantidad = 1, pesoGramos = 450) => ({ cantidad, pesoGramos, esSet: true });

describe("calcularPaquete: qué caja", () => {
  it.each([
    [1, "chica"],
    [2, "chica"],
    [3, "grande"],
    [12, "grande"],
  ])("%i jabones van en la caja %s", (cantidad, caja) => {
    expect(calcularPaquete([jabon(cantidad)])).toMatchObject({ aConfirmar: false, caja });
  });

  it("13 jabones no entran en una caja: a confirmar", () => {
    expect(calcularPaquete([jabon(13)])).toEqual({ aConfirmar: true, motivo: "NO_ENTRA" });
  });

  it("los jabones de varios ítems se suman", () => {
    expect(calcularPaquete([jabon(1), jabon(1)])).toMatchObject({ caja: "chica" });
    expect(calcularPaquete([jabon(2), jabon(1)])).toMatchObject({ caja: "grande" });
  });

  it("un set solo va en la caja grande, nunca en la chica", () => {
    expect(calcularPaquete([set()])).toMatchObject({ aConfirmar: false, caja: "grande" });
  });

  it("un set con hasta 4 jabones va en la grande", () => {
    expect(calcularPaquete([set(), jabon(4)])).toMatchObject({ caja: "grande" });
  });

  it("un set con 5 jabones no entra: a confirmar", () => {
    expect(calcularPaquete([set(), jabon(5)])).toEqual({ aConfirmar: true, motivo: "NO_ENTRA" });
  });

  it.each([
    ["dos sets en un ítem", [set(2)]],
    ["dos sets en dos ítems", [set(), set()]],
  ])("%s: a confirmar (un set por caja)", (_caso, items) => {
    expect(calcularPaquete(items)).toEqual({ aConfirmar: true, motivo: "NO_ENTRA" });
  });

  it.each([
    ["como texto", "true"],
    ["como número (consulta cruda de MySQL)", 1],
    ["sin campo (mapeo olvidado)", undefined],
    ["null", null],
  ])("esSet %s: DATOS_INVALIDOS, nunca jabón en caja chica", (_caso, esSet) => {
    expect(() => calcularPaquete([{ cantidad: 1, pesoGramos: 450, esSet }])).toThrow(
      "DATOS_INVALIDOS"
    );
  });
});

describe("calcularPaquete: medidas (fila 18)", () => {
  it("la caja chica de 12,5 cm se declara de 13: siempre hacia arriba", () => {
    expect(calcularPaquete([jabon()]).dimensiones).toMatchObject({ alto: 5, ancho: 11, largo: 13 });
  });

  it("las medidas son enteros, como pide la API", () => {
    const { dimensiones } = calcularPaquete([jabon(5)]);
    for (const lado of ["alto", "ancho", "largo", "peso"]) {
      expect(Number.isInteger(dimensiones[lado])).toBe(true);
    }
  });

  it("una medida de 20,1 cm se declara de 21, no de 20", () => {
    const cajas = {
      ...CAJAS,
      chica: { ...CAJAS.chica, medidasCm: { alto: 5, ancho: 11, largo: 20.1 } },
    };
    expect(calcularPaquete([jabon()], { cajas }).dimensiones.largo).toBe(21);
  });
});

describe("calcularPaquete: peso (filas 18 y 26)", () => {
  it("1 jabón: 100 + 40 de la caja, pero el mínimo es 1000 g", () => {
    expect(calcularPaquete([jabon()]).dimensiones.peso).toBe(1000);
  });

  it("12 jabones: 1200 + 120 de la caja grande = 1320 g (el peso real)", () => {
    expect(calcularPaquete([jabon(12)]).dimensiones.peso).toBe(1320);
  });

  it("usa el peso medido de cada variante, no 100 g supuestos", () => {
    // Set con Chandon pesado: 1100 g + 2 jabones de 120 g + caja de 120 g.
    const r = calcularPaquete([set(1, 1100), jabon(2, 120)]);
    expect(r.dimensiones.peso).toBe(1100 + 240 + 120);
  });

  it.each([
    ["vacío", null],
    ["sin campo", undefined],
    ["en 0", 0],
    ["negativo", -100],
    ["con decimales", 100.5],
    ["como texto", "100"],
    ["más de 5000 g", 5001],
    ["NaN", Number.NaN],
  ])("un peso %s en cualquier ítem: a confirmar, nunca un peso supuesto", (_caso, peso) => {
    expect(calcularPaquete([jabon(), { cantidad: 1, pesoGramos: peso, esSet: false }])).toEqual({
      aConfirmar: true,
      motivo: "PESO_INVALIDO",
    });
  });

  it("los bordes del rango son válidos: 1 g y 5000 g", () => {
    expect(pesoValido(1)).toBe(true);
    expect(pesoValido(5000)).toBe(true);
  });

  it("una caja con un lado de 151 cm excede los límites del Correo", () => {
    const cajas = {
      ...CAJAS,
      chica: { ...CAJAS.chica, medidasCm: { alto: 5, ancho: 11, largo: 151 } },
    };
    expect(calcularPaquete([jabon()], { cajas })).toEqual({
      aConfirmar: true,
      motivo: "EXCEDE_LIMITES",
    });
  });

  it("una caja de 100 + 100 + 101 cm excede la suma de lados", () => {
    const cajas = {
      ...CAJAS,
      chica: { ...CAJAS.chica, medidasCm: { alto: 100, ancho: 100, largo: 101 } },
    };
    expect(calcularPaquete([jabon()], { cajas })).toEqual({
      aConfirmar: true,
      motivo: "EXCEDE_LIMITES",
    });
  });

  it("los bordes de las medidas son válidos: 150 cm de lado y 300 cm de suma", () => {
    const cajas = {
      ...CAJAS,
      chica: { ...CAJAS.chica, medidasCm: { alto: 50, ancho: 100, largo: 150 } },
    };
    expect(calcularPaquete([jabon()], { cajas })).toMatchObject({ aConfirmar: false });
  });

  it("un paquete de más de 25 kg excede los límites del Correo", () => {
    const limites = { ...LIMITES, pesoVarianteMaximoGramos: 30000 };
    expect(calcularPaquete([set(1, 26000)], { limites })).toEqual({
      aConfirmar: true,
      motivo: "EXCEDE_LIMITES",
    });
  });
});

describe("calcularPaquete: entrada", () => {
  it.each([
    ["sin ítems", []],
    ["no es una lista", null],
    ["cantidad 0", [jabon(0)]],
    ["cantidad negativa", [jabon(-1)]],
    ["cantidad con decimales", [jabon(1.5)]],
    ["cantidad como texto", [{ cantidad: "2", pesoGramos: 100, esSet: false }]],
  ])("%s: DATOS_INVALIDOS", (_caso, items) => {
    expect(() => calcularPaquete(items)).toThrow("DATOS_INVALIDOS");
  });
});

describe("config/paquetes", () => {
  it("está congelada en todos los niveles", () => {
    expect(Object.isFrozen(CAJAS)).toBe(true);
    for (const caja of Object.values(CAJAS)) {
      expect(Object.isFrozen(caja)).toBe(true);
      expect(Object.isFrozen(caja.medidasCm)).toBe(true);
    }
    expect(Object.isFrozen(LIMITES)).toBe(true);
  });

  it("usa los límites más estrictos de los dos manuales: 25 kg y 150 cm", () => {
    expect(LIMITES.pesoMaximoGramos).toBe(25000);
    expect(LIMITES.ladoMaximoCm).toBe(150);
  });
});
