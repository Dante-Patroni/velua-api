const SequelizePedidoRepository = require("../../src/repositories/sequelize/SequelizePedidoRepository");

describe("SequelizePedidoRepository: cambiarMedioPago (en la transacción)", () => {
  it("escribe solo medio_pago, y limita el UPDATE a esa columna con fields", async () => {
    const update = jest.fn().mockResolvedValue([1]);
    const transaccion = { LOCK: { UPDATE: "UPDATE" } };
    const repo = new SequelizePedidoRepository({
      Pedido: { update },
      sequelize: { transaction: (trabajo) => trabajo(transaccion) },
    });

    await repo.transaccion((tx) => tx.cambiarMedioPago(7, "transferencia"));

    expect(update).toHaveBeenCalledWith(
      { medioPago: "transferencia" },
      { where: { id: 7 }, fields: ["medioPago"], transaction: transaccion }
    );
  });
});
