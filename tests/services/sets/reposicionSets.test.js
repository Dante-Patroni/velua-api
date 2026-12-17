const { reponerStockDelPedido } = require("../../../src/services/PedidoEstadoService");

/**
 * Reposición al cancelar con sets (H8-2, K1, C9): decide con `esCombo`, congelado
 * en el checkout, y nunca con la configuración actual del set.
 */
const txCon = (items) => ({
  listarItems: jest.fn(async () => items),
  reponerStock: jest.fn(async () => {}),
});

const llamadas = (tx) => tx.reponerStock.mock.calls;

describe("reponerStockDelPedido", () => {
  it("un ítem común repone su variante", async () => {
    const tx = txCon([{ varianteId: 9, cantidad: 2, esCombo: false, componentes: [] }]);
    await reponerStockDelPedido(tx, 1);
    expect(llamadas(tx)).toEqual([[9, 2]]);
  });

  it("un set repone lo elegido (sets × unidades por set) y nunca la variante del set", async () => {
    const tx = txCon([
      {
        varianteId: 40,
        cantidad: 3,
        esCombo: true,
        componentes: [
          { varianteId: 13, cantidadPorSet: 1 },
          { varianteId: 12, cantidadPorSet: 2 },
        ],
      },
    ]);
    await reponerStockDelPedido(tx, 1);
    expect(llamadas(tx)).toEqual([
      [12, 6],
      [13, 3],
    ]);
  });

  it("suma un producto suelto y el mismo dentro de un set, en orden de variante", async () => {
    const tx = txCon([
      { varianteId: 15, cantidad: 1, esCombo: false, componentes: [] },
      {
        varianteId: 40,
        cantidad: 2,
        esCombo: true,
        componentes: [{ varianteId: 15, cantidadPorSet: 1 }],
      },
      { varianteId: 3, cantidad: 4, esCombo: false, componentes: [] },
    ]);
    await reponerStockDelPedido(tx, 1);
    expect(llamadas(tx)).toEqual([
      [3, 4],
      [15, 3],
    ]);
  });

  it("un ítem cuya variante se borró no repone nada (como siempre)", async () => {
    const tx = txCon([{ varianteId: null, cantidad: 2, esCombo: false, componentes: [] }]);
    await reponerStockDelPedido(tx, 1);
    expect(llamadas(tx)).toEqual([]);
  });

  it.each([
    ["un set sin componentes", { varianteId: 40, cantidad: 1, esCombo: true, componentes: [] }],
    ["un set sin la lista de componentes", { varianteId: 40, cantidad: 1, esCombo: true }],
    ["esCombo que no llegó", { varianteId: 9, cantidad: 1 }],
    ["esCombo como 1", { varianteId: 9, cantidad: 1, esCombo: 1, componentes: [] }],
  ])("%s: PEDIDO_INCONSISTENTE y no repone nada", async (_caso, item) => {
    const tx = txCon([{ varianteId: 3, cantidad: 1, esCombo: false, componentes: [] }, item]);
    await expect(reponerStockDelPedido(tx, 1)).rejects.toThrow("PEDIDO_INCONSISTENTE");
    expect(llamadas(tx)).toEqual([]);
  });
});
