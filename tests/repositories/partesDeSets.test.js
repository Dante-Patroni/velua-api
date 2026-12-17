const { leerPartesDeSets } = require("../../src/repositories/sequelize/partesDeSets");

/**
 * La lectura de la configuración de sets (H8-2). La regla que importa: en el
 * checkout lee con FOR SHARE (revisión del #137). La prueba con MySQL real, la que
 * demuestra por qué, es scripts/probar-venta-sets.js, paso 8.
 */
const conexion = (filas = []) => {
  const query = jest.fn(async () => filas);
  return { query, QueryTypes: { SELECT: "SELECT" } };
};
const TRANSACCION = Object.freeze({ id: "t" });

describe("leerPartesDeSets", () => {
  it("con bloquear lee con FOR SHARE, dentro de la transacción", async () => {
    const sequelize = conexion();
    await leerPartesDeSets(sequelize, [40], { transaction: TRANSACCION, bloquear: true });

    const [sql, opciones] = sequelize.query.mock.calls[0];
    expect(sql).toMatch(/FOR SHARE\s*$/);
    expect(opciones.transaction).toBe(TRANSACCION);
  });

  it("sin bloquear (la cotización) no bloquea", async () => {
    const sequelize = conexion();
    await leerPartesDeSets(sequelize, [40]);

    expect(sequelize.query.mock.calls[0][0]).not.toMatch(/FOR SHARE/);
  });

  it("bloquear sin transacción: OPCION_INVALIDA, sin consultar", async () => {
    const sequelize = conexion();
    await expect(leerPartesDeSets(sequelize, [40], { bloquear: true })).rejects.toThrow(
      "OPCION_INVALIDA"
    );
    expect(sequelize.query).not.toHaveBeenCalled();
  });

  it.each([["true"], [1], [null]])(
    "bloquear que no es booleano (%p): OPCION_INVALIDA",
    async (b) => {
      await expect(
        leerPartesDeSets(conexion(), [40], { transaction: TRANSACCION, bloquear: b })
      ).rejects.toThrow("OPCION_INVALIDA");
    }
  );

  it("arma las partes de cada set, en orden, con su lista", async () => {
    const sequelize = conexion([
      { id: 7, setId: 40, nombre: "Jabones", cantidad: 2, opcion: 12 },
      { id: 7, setId: 40, nombre: "Jabones", cantidad: 2, opcion: 13 },
      { id: 8, setId: 40, nombre: "Extra", cantidad: 1, opcion: 15 },
    ]);
    const porSet = await leerPartesDeSets(sequelize, [40]);

    expect(porSet.get(40)).toEqual([
      { id: 7, nombre: "Jabones", cantidad: 2, opciones: new Set([12, 13]) },
      { id: 8, nombre: "Extra", cantidad: 1, opciones: new Set([15]) },
    ]);
  });

  it("sin ids no consulta", async () => {
    const sequelize = conexion();
    expect(await leerPartesDeSets(sequelize, [])).toEqual(new Map());
    expect(sequelize.query).not.toHaveBeenCalled();
  });
});
