const { zonaCubreCp, normalizarCp, leerCps } = require("../../../src/services/envios/zonaPorCp");

const enMano = { costo: "0.00", cpsPermitidos: "5800,5805" };
const paga = { costo: "6500.00", cpsPermitidos: null };

describe("normalizarCp", () => {
  it.each([
    ["5800", "5800"],
    [" 5800 ", "5800"],
    ["x5800abc", "5800"],
    ["X5800ABC", "5800"],
  ])("%p → %p", (entrada, esperado) => {
    expect(normalizarCp(entrada)).toBe(esperado);
  });

  it.each([["580"], ["58000"], ["5800-1"], [""], [null], [undefined], [5800], ["X5800AB"]])(
    "%p no tiene forma de CP",
    (entrada) => {
      expect(normalizarCp(entrada)).toBeNull();
    }
  );
});

describe("leerCps", () => {
  it("sin lista: null o undefined", () => {
    expect(leerCps(null).sinLista).toBe(true);
    expect(leerCps(undefined).sinLista).toBe(true);
  });

  it("lee la lista con espacios", () => {
    expect([...leerCps(" 5800 , 5805").cps]).toEqual(["5800", "5805"]);
  });

  it.each([[""], ["5800,"], ["5800,58o5"], ["5800;5805"], [5800]])(
    "una lista mal escrita (%p) no cubre ningún CP",
    (texto) => {
      const r = leerCps(texto);
      expect(r.sinLista).toBe(false);
      expect(r.cps.size).toBe(0);
    }
  );
});

describe("zonaCubreCp (D9, C1)", () => {
  it("la zona con lista llega a sus CP", () => {
    expect(zonaCubreCp(enMano, "5800")).toBe(true);
    expect(zonaCubreCp(enMano, "X5805ABC")).toBe(true);
  });

  it("la zona con lista no llega a otro CP: la zona gratis con una dirección de Salta", () => {
    expect(zonaCubreCp(enMano, "4400")).toBe(false);
  });

  it("sin CP o con un CP sin forma, no llega", () => {
    expect(zonaCubreCp(enMano, undefined)).toBe(false);
    expect(zonaCubreCp(enMano, "Río Cuarto")).toBe(false);
  });

  it("una zona paga sin lista sigue llegando a todo el país", () => {
    expect(zonaCubreCp(paga, "4400")).toBe(true);
    expect(zonaCubreCp({ costo: "9800.00" }, "9410")).toBe(true);
  });

  it("una zona gratis sin lista no llega a ningún CP (falla cerrado)", () => {
    expect(zonaCubreCp({ costo: "0.00", cpsPermitidos: null }, "5800")).toBe(false);
    expect(zonaCubreCp({ costo: "0.00" }, "5800")).toBe(false);
  });

  it("un costo que no se puede leer cuenta como gratis", () => {
    expect(zonaCubreCp({ costo: "abc", cpsPermitidos: null }, "5800")).toBe(false);
  });

  it("una zona con la lista mal escrita no llega a ningún CP, aunque sea paga", () => {
    expect(zonaCubreCp({ costo: "6500.00", cpsPermitidos: "5800,x" }, "5800")).toBe(false);
  });

  it("sin zona, no llega", () => {
    expect(zonaCubreCp(null, "5800")).toBe(false);
  });
});
