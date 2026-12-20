/**
 * Revisión de pago (threat model de pagos, filas 1 y 2): la marca, su evento, la
 * idempotencia, el bloqueo de la preparación y la resolución desde el panel.
 */
const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");
const { TRANSICIONES_PREPARACION } = require("../../src/services/transicionesPedido");

const AHORA = new Date("2026-12-01T15:00:00.000Z");
const ANTES = new Date("2026-11-30T10:00:00.000Z");
const ADMIN = 1;
const MOTIVO = "La devolución fue del pago duplicado; el del pedido sigue acreditado";

const pedido = (cambios = {}) => ({
  id: 1,
  numero: "VEL-AAAAAA",
  clienteNombre: "Valentina",
  clienteEmail: "valentina@ejemplo.test",
  medioPago: "mercadopago",
  metodoEntrega: "envio",
  estadoPago: "aprobado",
  estadoPedido: "nuevo",
  mpPaymentId: "111",
  expiraEn: null,
  comprobanteInformadoEn: null,
  revisionPagoDesde: null,
  revisionPagoClave: null,
  ...cambios,
});

const DEVUELTO = {
  pagoId: "111",
  estado: "refunded",
  detalle: "refunded",
  motivo: "CAMBIO_EL_PAGO_DEL_PEDIDO",
};

/**
 * @description Repositorio en memoria con transacción que deshace todo si algo
 * falla, como un ROLLBACK.
 * @param {Object} [opciones] - Estado inicial y fallas a simular.
 * @param {Object[]} [opciones.pedidos] - Pedidos.
 * @param {boolean} [opciones.fallaEvento] - Si registrarEvento lanza.
 * @returns {Object} Repositorio falso.
 */
function crearRepositorio({ pedidos = [pedido()], fallaEvento = false } = {}) {
  let estado = { pedidos: pedidos.map((p) => ({ ...p })), eventos: [], emails: [] };
  const buscar = (id) => estado.pedidos.find((p) => p.id === id);

  const tx = {
    bloquearPedido: jest.fn(async (id) => {
      const p = buscar(id);
      return p ? { ...p } : null;
    }),
    // Un ítem común bien guardado: estos tests no son sobre la consistencia (D1).
    listarItems: jest.fn(async () => [
      { id: 1, varianteId: 3, cantidad: 1, esCombo: false, componentes: [] },
    ]),
    guardarRevisionPago: jest.fn(async (id, { desde, clave }) => {
      Object.assign(buscar(id), { revisionPagoDesde: desde, revisionPagoClave: clave });
    }),
    guardarDatosPago: jest.fn(async (id, datos) => {
      Object.assign(buscar(id), datos);
    }),
    actualizarEstados: jest.fn(async (id, cambios) => {
      Object.assign(buscar(id), cambios);
    }),
    guardarSeguimiento: jest.fn(async (id, seguimiento) => {
      buscar(id).seguimiento = seguimiento;
    }),
    existeEvento: jest.fn(async (pedidoId, detalle) =>
      estado.eventos.some((e) => e.pedidoId === pedidoId && e.detalle === detalle)
    ),
    registrarEvento: jest.fn(async (evento) => {
      if (fallaEvento) throw new Error("FALLA_BITACORA");
      estado.eventos.push(evento);
    }),
    encolarEmail: jest.fn(async (email) => {
      estado.emails.push(email);
    }),
  };

  return {
    get estado() {
      return estado;
    },
    tx,
    transaccion: jest.fn(async (fn) => {
      const copia = JSON.parse(JSON.stringify(estado));
      try {
        return await fn(tx);
      } catch (error) {
        estado = copia;
        throw error;
      }
    }),
  };
}

const servicio = (repo) => new PedidoEstadoService(repo, () => AHORA);

describe("marcarRevisionPago", () => {
  test("marca el pedido y deja el evento con el pago, el estado y el detalle", async () => {
    const repo = crearRepositorio();

    const r = await servicio(repo).marcarRevisionPago(1, { ...DEVUELTO, origen: "webhook" });

    expect(r).toEqual({ marcado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0]).toMatchObject({
      revisionPagoDesde: AHORA,
      revisionPagoClave: "111:refunded:refunded",
    });
    expect(repo.estado.eventos).toHaveLength(1);
    expect(repo.estado.eventos[0]).toMatchObject({ campo: "pago", origen: "webhook" });
    expect(repo.estado.eventos[0].detalle).toContain("pago 111 refunded/refunded");
  });

  test("marca y evento en la misma transacción: si falla el evento, no queda la marca", async () => {
    const repo = crearRepositorio({ fallaEvento: true });

    await expect(servicio(repo).marcarRevisionPago(1, DEVUELTO)).rejects.toThrow("FALLA_BITACORA");

    expect(repo.estado.pedidos[0].revisionPagoDesde).toBeNull();
    expect(repo.estado.pedidos[0].revisionPagoClave).toBeNull();
  });

  test("el mismo aviso repetido no escribe nada", async () => {
    const repo = crearRepositorio();
    await servicio(repo).marcarRevisionPago(1, DEVUELTO);

    const r = await servicio(repo).marcarRevisionPago(1, DEVUELTO);

    expect(r).toEqual({ marcado: false, numero: "VEL-AAAAAA", motivo: "YA_MARCADO" });
    expect(repo.estado.eventos).toHaveLength(1);
  });

  test("ni siquiera después de que la dueña resolvió la revisión", async () => {
    const repo = crearRepositorio();
    await servicio(repo).marcarRevisionPago(1, DEVUELTO);
    await servicio(repo).resolverRevisionPago(1, { motivo: MOTIVO, usuarioId: ADMIN });

    const r = await servicio(repo).marcarRevisionPago(1, DEVUELTO);

    expect(r.motivo).toBe("YA_MARCADO");
    expect(repo.estado.pedidos[0].revisionPagoDesde).toBeNull();
  });

  test("un estado nuevo del mismo pago vuelve a marcar, y conserva desde cuándo", async () => {
    const repo = crearRepositorio({
      pedidos: [
        pedido({ revisionPagoDesde: ANTES, revisionPagoClave: "111:in_mediation:pending" }),
      ],
    });

    const r = await servicio(repo).marcarRevisionPago(1, {
      pagoId: "111",
      estado: "charged_back",
      detalle: "settled",
      motivo: "CAMBIO_EL_PAGO_DEL_PEDIDO",
    });

    expect(r.marcado).toBe(true);
    expect(repo.estado.pedidos[0]).toMatchObject({
      revisionPagoDesde: ANTES,
      revisionPagoClave: "111:charged_back:settled",
    });
  });

  test("un pedido pendiente marcado deja de vencer (el stock queda apartado hasta decidir)", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ estadoPago: "pendiente", mpPaymentId: null, expiraEn: AHORA })],
    });

    await servicio(repo).marcarRevisionPago(1, {
      pagoId: "222",
      estado: "approved",
      detalle: "partially_refunded",
      motivo: "ESTADO_SIN_APROBAR",
    });

    expect(repo.estado.pedidos[0].expiraEn).toBeNull();
    // Marcar no aprueba: el pago sigue pendiente.
    expect(repo.estado.pedidos[0].estadoPago).toBe("pendiente");
  });

  test("nunca cambia el estado del pago ni del pedido", async () => {
    const repo = crearRepositorio();

    await servicio(repo).marcarRevisionPago(1, DEVUELTO);

    expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "aprobado", estadoPedido: "nuevo" });
    expect(repo.tx.actualizarEstados).not.toHaveBeenCalled();
  });

  test("un pedido que no existe no se marca", async () => {
    const repo = crearRepositorio({ pedidos: [] });

    const r = await servicio(repo).marcarRevisionPago(1, DEVUELTO);

    expect(r).toEqual({ marcado: false, motivo: "NO_EXISTE" });
  });
});

describe("anotarPago", () => {
  test("anota el cambio de otro pago sin marcar el pedido", async () => {
    const repo = crearRepositorio();

    const r = await servicio(repo).anotarPago(1, {
      pagoId: "222",
      estado: "refunded",
      detalle: "refunded",
    });

    expect(r).toEqual({ anotado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0].revisionPagoDesde).toBeNull();
    expect(repo.estado.eventos[0].detalle).toContain("no bloquea");
  });

  test("el mismo aviso no se anota dos veces", async () => {
    const repo = crearRepositorio();
    const datos = { pagoId: "222", estado: "refunded", detalle: "refunded" };
    await servicio(repo).anotarPago(1, datos);

    const r = await servicio(repo).anotarPago(1, datos);

    expect(r.motivo).toBe("YA_ANOTADO");
    expect(repo.estado.eventos).toHaveLength(1);
  });
});

describe("cambiarEstadoPreparacion con una revisión de pago pendiente", () => {
  // Todas las transiciones de la tabla, no una lista escrita a mano: si mañana se
  // agrega una (por ejemplo, "listo para retirar"), queda bloqueada sola.
  const TRANSICIONES = Object.entries(TRANSICIONES_PREPARACION).flatMap(([desde, destinos]) =>
    destinos.filter((hacia) => hacia !== "cancelado").map((hacia) => [desde, hacia])
  );

  test("la tabla tiene transiciones que probar", () => {
    expect(TRANSICIONES.length).toBeGreaterThanOrEqual(3);
  });

  test.each(TRANSICIONES)("de %s a %s: 409 REVISION_DE_PAGO_PENDIENTE", async (desde, hacia) => {
    const repo = crearRepositorio({
      pedidos: [pedido({ estadoPedido: desde, revisionPagoDesde: ANTES })],
    });

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, { hacia, seguimiento: "AB123", usuarioId: ADMIN })
    ).rejects.toThrow("REVISION_DE_PAGO_PENDIENTE");
    expect(repo.estado.pedidos[0].estadoPedido).toBe(desde);
    expect(repo.estado.eventos).toHaveLength(0);
  });

  test("sin la marca, la misma transición avanza (control positivo)", async () => {
    const repo = crearRepositorio();

    const r = await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "en_preparacion",
      usuarioId: ADMIN,
    });

    expect(r.cambiado).toBe(true);
  });

  test("después de resolver la revisión, avanza", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ revisionPagoDesde: ANTES })] });
    await servicio(repo).resolverRevisionPago(1, { motivo: MOTIVO, usuarioId: ADMIN });

    const r = await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "en_preparacion",
      usuarioId: ADMIN,
    });

    expect(r.cambiado).toBe(true);
  });
});

describe("resolverRevisionPago", () => {
  test("saca la marca, deja el evento con el usuario y el motivo, y conserva la clave", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ revisionPagoDesde: ANTES, revisionPagoClave: "111:refunded:refunded" })],
    });

    const r = await servicio(repo).resolverRevisionPago(1, {
      motivo: `${MOTIVO}...`,
      usuarioId: ADMIN,
    });

    expect(r).toEqual({ resuelto: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0]).toMatchObject({
      revisionPagoDesde: null,
      revisionPagoClave: "111:refunded:refunded",
    });
    expect(repo.estado.eventos[0]).toMatchObject({ origen: "panel", usuarioId: ADMIN });
    expect(repo.estado.eventos[0].detalle).toBe(
      `Revisión de pago resuelta, se puede preparar. Motivo: ${MOTIVO}.`
    );
  });

  test("no cambia el estado del pago", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ estadoPago: "pendiente", revisionPagoDesde: ANTES })],
    });

    await servicio(repo).resolverRevisionPago(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(repo.estado.pedidos[0].estadoPago).toBe("pendiente");
    expect(repo.tx.actualizarEstados).not.toHaveBeenCalled();
  });

  test("sin una revisión pendiente, no escribe nada", async () => {
    const repo = crearRepositorio();

    const r = await servicio(repo).resolverRevisionPago(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(r).toEqual({ resuelto: false, numero: "VEL-AAAAAA", motivo: "SIN_REVISION" });
    expect(repo.estado.eventos).toHaveLength(0);
  });

  test.each(["", "   ", "....", null])("sin motivo (%p): DATOS_INVALIDOS", async (motivo) => {
    const repo = crearRepositorio({ pedidos: [pedido({ revisionPagoDesde: ANTES })] });

    await expect(
      servicio(repo).resolverRevisionPago(1, { motivo, usuarioId: ADMIN })
    ).rejects.toThrow("DATOS_INVALIDOS");
    expect(repo.estado.pedidos[0].revisionPagoDesde).toEqual(ANTES);
  });

  test("si falla el evento, la marca sigue puesta", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ revisionPagoDesde: ANTES })],
      fallaEvento: true,
    });

    await expect(
      servicio(repo).resolverRevisionPago(1, { motivo: MOTIVO, usuarioId: ADMIN })
    ).rejects.toThrow("FALLA_BITACORA");
    expect(new Date(repo.estado.pedidos[0].revisionPagoDesde)).toEqual(ANTES);
  });
});
