const SequelizePedidoRepository = require("../../src/repositories/sequelize/SequelizePedidoRepository");

/**
 * @description Error como el que tira Sequelize ante un índice único repetido.
 * @param {string} indice - Nombre del índice en el mensaje.
 * @param {number} [errno=1062] - Número de error de MySQL.
 * @returns {Error} El error, con su `parent` del driver.
 */
const unicoRepetido = (indice, errno = 1062) => {
  const error = new Error("Validation error");
  error.name = "SequelizeUniqueConstraintError";
  error.parent = {
    errno,
    code: "ER_DUP_ENTRY",
    sqlMessage: `Duplicate entry 'x' for key '${indice}'`,
  };
  return error;
};

/**
 * @description Repositorio con Pedido.update y Pedido.findOne simulados, dentro de
 * una transacción falsa.
 * @param {Object} pedido - Métodos simulados del modelo.
 * @returns {SequelizePedidoRepository} El repositorio.
 */
const armar = (pedido) =>
  new SequelizePedidoRepository({
    Pedido: pedido,
    sequelize: { transaction: (trabajo) => trabajo({}) },
  });

describe("guardarOperacionBanco y el índice único", () => {
  it.each(["pedidos.ux_pedidos_operacion_banco", "ux_pedidos_operacion_banco"])(
    "un 1062 sobre %s se traduce a OPERACION_YA_USADA",
    async (indice) => {
      const repo = armar({ update: jest.fn().mockRejectedValue(unicoRepetido(indice)) });

      await expect(repo.transaccion((tx) => tx.guardarOperacionBanco(1, "123456"))).rejects.toThrow(
        "OPERACION_YA_USADA"
      );
    }
  );

  it.each(["pedidos.numero", "ux_pedidos_clave_venta", "PRIMARY"])(
    "un 1062 sobre otro índice (%s) sigue tal cual",
    async (indice) => {
      const original = unicoRepetido(indice);
      const repo = armar({ update: jest.fn().mockRejectedValue(original) });

      await expect(repo.transaccion((tx) => tx.guardarOperacionBanco(1, "123456"))).rejects.toBe(
        original
      );
    }
  );

  it("otro errno con el nombre del índice en el mensaje sigue tal cual", async () => {
    const original = unicoRepetido("ux_pedidos_operacion_banco", 1406);
    const repo = armar({ update: jest.fn().mockRejectedValue(original) });

    await expect(repo.transaccion((tx) => tx.guardarOperacionBanco(1, "123456"))).rejects.toBe(
      original
    );
  });

  it("un error sin parent (por ejemplo, de conexión) sigue tal cual", async () => {
    const original = new Error("ECONNRESET");
    const repo = armar({ update: jest.fn().mockRejectedValue(original) });

    await expect(repo.transaccion((tx) => tx.guardarOperacionBanco(1, "123456"))).rejects.toBe(
      original
    );
  });

  it("guarda solo esa columna, en ese pedido y en la transacción", async () => {
    const update = jest.fn().mockResolvedValue([1]);
    const transaccion = {};
    const repo = new SequelizePedidoRepository({
      Pedido: { update },
      sequelize: { transaction: (trabajo) => trabajo(transaccion) },
    });

    await repo.transaccion((tx) => tx.guardarOperacionBanco(7, "123456"));

    expect(update).toHaveBeenCalledWith(
      { operacionBanco: "123456" },
      { where: { id: 7 }, transaction: transaccion }
    );
  });
});

describe("buscarPorOperacionBanco", () => {
  it("devuelve solo el id y el número del pedido que lo usa", async () => {
    const findOne = jest
      .fn()
      .mockResolvedValue({ toJSON: () => ({ id: 2, numero: "VEL-BBBBBB" }) });
    const repo = armar({ findOne });

    const r = await repo.transaccion((tx) => tx.buscarPorOperacionBanco("123456"));

    expect(r).toEqual({ id: 2, numero: "VEL-BBBBBB" });
    expect(findOne).toHaveBeenCalledWith(
      expect.objectContaining({ attributes: ["id", "numero"], where: { operacionBanco: "123456" } })
    );
  });

  it("sin pedido, null", async () => {
    const repo = armar({ findOne: jest.fn().mockResolvedValue(null) });

    await expect(
      repo.transaccion((tx) => tx.buscarPorOperacionBanco("123456"))
    ).resolves.toBeNull();
  });
});
