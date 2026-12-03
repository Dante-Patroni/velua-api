const SequelizePedidoRepository = require("../../src/repositories/sequelize/SequelizePedidoRepository");

/**
 * @description Repositorio con los modelos simulados, dentro de una transacción falsa.
 * @param {Object} simulados - Pedido y sequelize.query simulados.
 * @returns {{repo: SequelizePedidoRepository, transaccion: Object}} El repositorio y
 *   la transacción que reciben las consultas.
 */
const armar = ({ Pedido = {}, query = jest.fn() } = {}) => {
  const transaccion = { LOCK: { UPDATE: "UPDATE" } };
  const repo = new SequelizePedidoRepository({
    Pedido,
    sequelize: { transaction: (trabajo) => trabajo(transaccion), query },
  });
  return { repo, transaccion };
};

describe("bloquearOperacionBanco", () => {
  it("crea o bloquea la fila en una sola sentencia, con el número como parámetro", async () => {
    const query = jest.fn().mockResolvedValue([]);
    const { repo, transaccion } = armar({ query });

    await repo.transaccion((tx) => tx.bloquearOperacionBanco("123456"));

    const [sql, opciones] = query.mock.calls[0];
    expect(sql).toMatch(/^INSERT INTO operaciones_banco \(operacion\) VALUES \(\?\)/);
    expect(sql).toMatch(/ON DUPLICATE KEY UPDATE operacion = operacion$/);
    expect(sql).not.toContain("123456");
    expect(opciones).toEqual({ replacements: ["123456"], transaction: transaccion });
  });
});

describe("bloquearGrupoOperacion", () => {
  it("lee con FOR UPDATE, por el número y en orden de id, solo lo que muestra el 409", async () => {
    const fila = {
      id: 2,
      numero: "VEL-BBBBBB",
      total: "18500.00",
      estadoPago: "aprobado",
      estadoPedido: "nuevo",
      revisionPagoDesde: null,
    };
    const findAll = jest.fn().mockResolvedValue([{ toJSON: () => fila }]);
    const { repo, transaccion } = armar({ Pedido: { findAll } });

    const r = await repo.transaccion((tx) => tx.bloquearGrupoOperacion("123456"));

    expect(r).toEqual([fila]);
    expect(findAll).toHaveBeenCalledWith({
      attributes: ["id", "numero", "total", "estadoPago", "estadoPedido", "revisionPagoDesde"],
      where: { operacionBanco: "123456" },
      order: [["id", "ASC"]],
      transaction: transaccion,
      lock: "UPDATE",
    });
  });
});

describe("guardarOperacionBanco", () => {
  it("guarda solo esa columna, en ese pedido y en la transacción", async () => {
    const update = jest.fn().mockResolvedValue([1]);
    const { repo, transaccion } = armar({ Pedido: { update } });

    await repo.transaccion((tx) => tx.guardarOperacionBanco(7, "123456"));

    expect(update).toHaveBeenCalledWith(
      { operacionBanco: "123456" },
      { where: { id: 7 }, transaction: transaccion }
    );
  });
});

describe("esBloqueoMutuo", () => {
  const { repo } = armar();

  it("reconoce el deadlock de InnoDB por su errno (1213)", () => {
    expect(repo.esBloqueoMutuo({ parent: { errno: 1213 } })).toBe(true);
  });

  it.each([
    ["un lock wait timeout (1205)", { parent: { errno: 1205 } }],
    ["un duplicado (1062)", { parent: { errno: 1062 } }],
    ["un error sin parent", new Error("ECONNRESET")],
    ["undefined", undefined],
  ])("no confunde %s con un deadlock", (_caso, error) => {
    expect(repo.esBloqueoMutuo(error)).toBe(false);
  });
});
