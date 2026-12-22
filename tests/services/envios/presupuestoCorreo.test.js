const {
  PresupuestoCorreo,
  TECHOS,
  VENTANA_MS,
} = require("../../../src/services/envios/presupuestoCorreo");

/**
 * El tope de llamadas al Correo, repartido por canal (C3): la tienda no deja a la
 * dueña sin cotizar, y una compra real no compite con los bots.
 */
describe("PresupuestoCorreo", () => {
  /** Un presupuesto con el reloj quieto en `ms`. */
  const conReloj = () => {
    const reloj = { ms: 1_000_000 };
    return { reloj, presupuesto: new PresupuestoCorreo({ ahora: () => reloj.ms }) };
  };

  /** Toma n veces del canal y cuenta cuántas veces se pudo. */
  const tomar = (presupuesto, canal, n) =>
    Array.from({ length: n }, () => presupuesto.tomar(canal)).filter(Boolean).length;

  it("los techos son 40 la tienda, 50 el checkout y 60 el panel", () => {
    expect(TECHOS).toEqual({ tienda: 40, checkout: 50, panel: 60 });
  });

  it("la tienda llega a 40 por minuto y ahí para", () => {
    const { presupuesto } = conReloj();
    expect(tomar(presupuesto, "tienda", 100)).toBe(40);
  });

  it("con la tienda llena, el checkout todavía tiene 10 y el panel 20 (T13)", () => {
    const { presupuesto } = conReloj();
    tomar(presupuesto, "tienda", 100);
    expect(tomar(presupuesto, "checkout", 100)).toBe(10);
    expect(presupuesto.tomar("tienda")).toBe(false);
    expect(tomar(presupuesto, "panel", 100)).toBe(10);
  });

  it("los últimos 10 son solo del panel: ni la tienda ni el checkout los usan", () => {
    const { presupuesto } = conReloj();
    tomar(presupuesto, "checkout", 100);
    expect(presupuesto.tomar("tienda")).toBe(false);
    expect(presupuesto.tomar("checkout")).toBe(false);
    expect(tomar(presupuesto, "panel", 100)).toBe(10);
  });

  it("en el minuto siguiente vuelve a empezar", () => {
    const { reloj, presupuesto } = conReloj();
    tomar(presupuesto, "panel", 100);
    expect(presupuesto.tomar("panel")).toBe(false);
    reloj.ms += VENTANA_MS;
    expect(presupuesto.tomar("tienda")).toBe(true);
  });

  it("si el reloj va para atrás, empieza una ventana nueva en vez de trabarse", () => {
    const { reloj, presupuesto } = conReloj();
    tomar(presupuesto, "panel", 100);
    reloj.ms -= 5000;
    expect(presupuesto.tomar("panel")).toBe(true);
  });

  it.each([["otro"], [undefined], ["__proto__"], ["constructor"], [""]])(
    "un canal desconocido (%p) no cotiza nunca",
    (canal) => {
      const { presupuesto } = conReloj();
      expect(presupuesto.tomar(canal)).toBe(false);
      // Y no gasta: la tienda sigue teniendo sus 40.
      expect(tomar(presupuesto, "tienda", 100)).toBe(40);
    }
  );
});
