/**
 * D1 (claude/diseno-pedido-sets-panel.md): un pedido con algún ítem mal guardado no
 * avanza por **ninguna** transición. Se recorre la tabla TRANSICIONES_PREPARACION
 * completa (no una lista escrita a mano: si mañana se agrega un destino, queda
 * bloqueado solo) y las dos cancelaciones, la del panel y la del job.
 */
const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");
const { TRANSICIONES_PREPARACION } = require("../../src/services/transicionesPedido");

const AHORA = new Date("2026-12-20T15:00:00.000Z");
const ADMIN = 1;

const pedido = (cambios = {}) => ({
  id: 1,
  numero: "VEL-AAAAAA",
  clienteNombre: "Valentina",
  clienteEmail: "valentina@ejemplo.test",
  medioPago: "transferencia",
  metodoEntrega: "envio",
  estadoPago: "aprobado",
  estadoPedido: "nuevo",
  expiraEn: null,
  comprobanteInformadoEn: null,
  revisionPagoDesde: null,
  mpPreferenceId: null,
  ...cambios,
});

/** Ítems de cada caso, como los devuelve listarItems. */
const SANO = [{ id: 1, varianteId: 3, cantidad: 1, esCombo: false, componentes: [] }];
const SET_SANO = [
  {
    id: 2,
    varianteId: 9,
    cantidad: 2,
    esCombo: true,
    componentes: [{ varianteId: 3, cantidadPorSet: 2 }],
  },
];
const ROTOS = [
  [
    "un set sin nada elegido",
    [{ id: 1, varianteId: 9, cantidad: 1, esCombo: true, componentes: [] }],
  ],
  [
    "un ítem común con elegidos",
    [
      {
        id: 1,
        varianteId: 3,
        cantidad: 1,
        esCombo: false,
        componentes: [{ varianteId: 4, cantidadPorSet: 1 }],
      },
    ],
  ],
  [
    "esCombo que no es booleano",
    [{ id: 1, varianteId: 3, cantidad: 1, esCombo: 1, componentes: [] }],
  ],
  [
    "uno sano y uno roto",
    [...SANO, { id: 2, varianteId: 9, cantidad: 1, esCombo: true, componentes: [] }],
  ],
];

/**
 * @description Repositorio en memoria: un pedido y sus ítems.
 * @param {Object} p - Pedido.
 * @param {Object[]} items - Ítems.
 * @returns {Object} Repositorio falso con su estado.
 */
function crearRepositorio(p, items) {
  const estado = { pedido: { ...p }, eventos: [], emails: [], repuesto: [] };
  const tx = {
    bloquearPedido: jest.fn(async (id) => (id === estado.pedido.id ? { ...estado.pedido } : null)),
    listarItems: jest.fn(async () => items.map((i) => ({ ...i }))),
    reponerStock: jest.fn(async (varianteId, cantidad) =>
      estado.repuesto.push([varianteId, cantidad])
    ),
    actualizarEstados: jest.fn(async (_id, cambios) => Object.assign(estado.pedido, cambios)),
    guardarSeguimiento: jest.fn(async () => {}),
    registrarEvento: jest.fn(async (e) => estado.eventos.push(e)),
    encolarEmail: jest.fn(async (e) => estado.emails.push(e)),
  };
  return { estado, tx, transaccion: async (fn) => fn(tx) };
}

const servicio = (repo) => new PedidoEstadoService(repo, () => AHORA);

// Todos los avances de la tabla (cancelar tiene su propia ruta, abajo).
const AVANCES = Object.entries(TRANSICIONES_PREPARACION).flatMap(([desde, destinos]) =>
  destinos.filter((hacia) => hacia !== "cancelado").map((hacia) => [desde, hacia])
);

describe("D1: cambiarEstadoPreparacion con un pedido inconsistente", () => {
  test("la tabla tiene avances que probar (incluye enviado → entregado)", () => {
    expect(AVANCES.length).toBeGreaterThanOrEqual(3);
    expect(AVANCES).toContainEqual(["enviado", "entregado"]);
  });

  describe.each(ROTOS)("%s", (_caso, items) => {
    test.each(AVANCES)(
      "de %s a %s: 409 PEDIDO_INCONSISTENTE y nada cambia",
      async (desde, hacia) => {
        const repo = crearRepositorio(pedido({ estadoPedido: desde }), items);

        await expect(
          servicio(repo).cambiarEstadoPreparacion(1, {
            hacia,
            seguimiento: "AB123",
            usuarioId: ADMIN,
          })
        ).rejects.toThrow("PEDIDO_INCONSISTENTE");
        expect(repo.estado.pedido.estadoPedido).toBe(desde);
        expect(repo.estado.eventos).toHaveLength(0);
        expect(repo.estado.emails).toHaveLength(0);
      }
    );
  });

  test("decide con los ítems que lee en la transacción, después de bloquear el pedido", async () => {
    const repo = crearRepositorio(pedido(), ROTOS[0][1]);

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, { hacia: "en_preparacion", usuarioId: ADMIN })
    ).rejects.toThrow("PEDIDO_INCONSISTENTE");
    expect(repo.tx.listarItems).toHaveBeenCalledWith(1);
    expect(repo.tx.bloquearPedido.mock.invocationCallOrder[0]).toBeLessThan(
      repo.tx.listarItems.mock.invocationCallOrder[0]
    );
  });

  test("va antes de validar la transición: un salto inválido también dice PEDIDO_INCONSISTENTE", async () => {
    const repo = crearRepositorio(pedido({ estadoPedido: "nuevo" }), ROTOS[0][1]);

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, { hacia: "entregado", usuarioId: ADMIN })
    ).rejects.toThrow("PEDIDO_INCONSISTENTE");
  });

  test.each([
    ["un ítem común", SANO],
    ["un set con lo elegido", SET_SANO],
  ])("con %s, cada avance sigue funcionando (control positivo)", async (_caso, items) => {
    for (const [desde, hacia] of AVANCES) {
      const repo = crearRepositorio(pedido({ estadoPedido: desde }), items);
      const r = await servicio(repo).cambiarEstadoPreparacion(1, {
        hacia,
        seguimiento: "AB123",
        usuarioId: ADMIN,
      });
      expect(r.cambiado).toBe(true);
      expect(repo.estado.pedido.estadoPedido).toBe(hacia);
    }
  });
});

describe("D1: cancelar un pedido inconsistente", () => {
  const ESTADOS = Object.keys(TRANSICIONES_PREPARACION).filter((e) => e !== "cancelado");

  describe.each(ROTOS)("%s", (_caso, items) => {
    test.each(ESTADOS)("a mano, desde %s: PEDIDO_INCONSISTENTE y no repone nada", async (desde) => {
      const repo = crearRepositorio(
        pedido({ estadoPedido: desde, estadoPago: "pendiente" }),
        items
      );

      await expect(
        servicio(repo).cancelarManual(1, { motivo: "Pidió cancelar", usuarioId: ADMIN })
      ).rejects.toThrow("PEDIDO_INCONSISTENTE");
      expect(repo.estado.pedido.estadoPedido).toBe(desde);
      expect(repo.estado.repuesto).toEqual([]);
      expect(repo.estado.eventos).toHaveLength(0);
    });

    test("el job, al vencer: PEDIDO_INCONSISTENTE y no repone nada", async () => {
      const repo = crearRepositorio(
        pedido({ estadoPago: "pendiente", expiraEn: new Date(AHORA.getTime() - 1000) }),
        items
      );

      await expect(servicio(repo).cancelarVencido(1)).rejects.toThrow("PEDIDO_INCONSISTENTE");
      expect(repo.estado.pedido.estadoPedido).toBe("nuevo");
      expect(repo.estado.repuesto).toEqual([]);
    });
  });

  test("también con el pago aprobado: dice primero PEDIDO_INCONSISTENTE", async () => {
    const repo = crearRepositorio(pedido({ estadoPago: "aprobado" }), ROTOS[0][1]);

    await expect(
      servicio(repo).cancelarManual(1, { motivo: "Pidió cancelar", usuarioId: ADMIN })
    ).rejects.toThrow("PEDIDO_INCONSISTENTE");
  });

  test("un pedido sano se cancela y repone (control positivo)", async () => {
    const repo = crearRepositorio(pedido({ estadoPago: "pendiente" }), SET_SANO);

    const r = await servicio(repo).cancelarManual(1, {
      motivo: "Pidió cancelar",
      usuarioId: ADMIN,
    });

    expect(r.cancelado).toBe(true);
    expect(repo.estado.repuesto).toEqual([[3, 4]]);
  });
});
