const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");

/**
 * Cambiar el medio de pago de una venta en persona sin cobrar (revisión del mentor
 * del 12/12, R2). Cambia solo el medio: el total se acordó en persona y no se
 * recalcula nunca.
 */

const AHORA = new Date("2026-12-06T15:00:00.000Z");
const enHoras = (h) => new Date(AHORA.getTime() + h * 60 * 60 * 1000);

const pedido = (cambios = {}) => ({
  id: 1,
  numero: "VEL-TV89DE",
  estadoPago: "pendiente",
  estadoPedido: "nuevo",
  medioPago: "mercadopago",
  total: "8075.00",
  clienteEmail: "valentina@ejemplo.test",
  clienteNombre: "Valentina",
  clienteTelefono: "3584000000",
  expiraEn: enHoras(1),
  comprobanteInformadoEn: null,
  mpPaymentId: null,
  revisionPagoClave: null,
  revisionPagoDesde: null,
  ...cambios,
});

/**
 * Repositorio en memoria. Las transacciones corren de a una, como con el
 * FOR UPDATE de la base: dos llamadas "simultáneas" se serializan.
 */
const crearRepositorio = (inicial = pedido()) => {
  const estado = { pedido: structuredClone(inicial), eventos: [], emails: [] };
  const tx = {
    bloquearPedido: jest.fn(async (id) =>
      id === estado.pedido.id ? structuredClone(estado.pedido) : null
    ),
    actualizarEstados: jest.fn(async (_id, cambios) => Object.assign(estado.pedido, cambios)),
    guardarDatosPago: jest.fn(async (_id, datos) => Object.assign(estado.pedido, datos)),
    cambiarMedioPago: jest.fn(async (_id, medioPago) =>
      Object.assign(estado.pedido, { medioPago })
    ),
    guardarAviso: jest.fn(async (_id, fecha, expiraEn) =>
      Object.assign(estado.pedido, { comprobanteInformadoEn: fecha, expiraEn })
    ),
    guardarRevisionPago: jest.fn(async (_id, { desde, clave }) =>
      Object.assign(estado.pedido, { revisionPagoDesde: desde, revisionPagoClave: clave })
    ),
    registrarEvento: jest.fn(async (e) => estado.eventos.push(e)),
    existeEvento: jest.fn(async (id, detalle) =>
      estado.eventos.some((e) => e.pedidoId === id && e.detalle === detalle)
    ),
    encolarEmail: jest.fn(async (e) => estado.emails.push(e)),
    bloquearOperacionBanco: jest.fn(async () => {}),
    bloquearGrupoOperacion: jest.fn(async () => []),
    guardarOperacionBanco: jest.fn(async () => {}),
  };
  let cola = Promise.resolve();
  return {
    estado,
    tx,
    esBloqueoMutuo: () => false,
    transaccion: jest.fn((trabajo) => {
      const turno = cola.then(async () => {
        const copia = structuredClone(estado);
        try {
          return await trabajo(tx);
        } catch (error) {
          Object.assign(estado, copia);
          throw error;
        }
      });
      cola = turno.catch(() => {});
      return turno;
    }),
  };
};

const TODOS = { efectivo: true, transferencia: true };
const servicio = (repo, medios = TODOS) => new PedidoEstadoService(repo, () => AHORA, medios);

/** Venta del panel en efectivo, sin cobrar. */
const venta = (cambios = {}) =>
  pedido({
    canal: "panel",
    medioPago: "efectivo",
    expiraEn: null,
    subtotal: "8500.00",
    ajustePago: "-850.00",
    total: "7650.00",
    ...cambios,
  });

const IMPORTES = ["subtotal", "descuentoCupon", "ajustePago", "costoEnvio", "total"];

describe("cambiarMedioPago", () => {
  it("efectivo → transferencia: cambia el medio y deja un evento con el total sin cambios", async () => {
    const repo = crearRepositorio(venta());

    const r = await servicio(repo).cambiarMedioPago(1, {
      medioPago: "transferencia",
      usuarioId: 7,
    });

    expect(r).toEqual({ cambiado: true, numero: "VEL-TV89DE" });
    expect(repo.estado.pedido.medioPago).toBe("transferencia");
    expect(repo.estado.eventos).toEqual([
      {
        pedidoId: 1,
        campo: "pago",
        estadoAnterior: "pendiente",
        estadoNuevo: "pendiente",
        origen: "panel",
        usuarioId: 7,
        detalle:
          "Medio de pago: efectivo → transferencia. Total sin cambios: $ 7650.00 (precio acordado en la venta).",
      },
    ]);
  });

  it("invariante: escribe solo el medio, nunca un importe ni un estado", async () => {
    const repo = crearRepositorio(venta());
    const antes = structuredClone(repo.estado.pedido);

    await servicio(repo).cambiarMedioPago(1, { medioPago: "transferencia", usuarioId: 7 });

    expect(repo.tx.cambiarMedioPago).toHaveBeenCalledTimes(1);
    expect(repo.tx.cambiarMedioPago).toHaveBeenCalledWith(1, "transferencia");
    expect(repo.tx.actualizarEstados).not.toHaveBeenCalled();
    expect(repo.tx.guardarDatosPago).not.toHaveBeenCalled();
    expect(repo.tx.guardarAviso).not.toHaveBeenCalled();
    for (const campo of IMPORTES) {
      expect(repo.estado.pedido[campo]).toEqual(antes[campo]);
    }
    expect(repo.estado.pedido.expiraEn).toBeNull();
    expect(repo.estado.emails).toEqual([]);
  });

  it("transferencia con aviso → efectivo: sin confirmaSinPago no cambia nada", async () => {
    const repo = crearRepositorio(
      venta({ medioPago: "transferencia", comprobanteInformadoEn: AHORA })
    );

    await expect(
      servicio(repo).cambiarMedioPago(1, { medioPago: "efectivo", usuarioId: 7 })
    ).rejects.toThrow("COMPROBANTE_INFORMADO");
    expect(repo.estado.pedido.medioPago).toBe("transferencia");
    expect(repo.estado.eventos).toEqual([]);
  });

  it("transferencia con aviso → efectivo: con confirmaSinPago cambia y lo deja escrito", async () => {
    const repo = crearRepositorio(
      venta({ medioPago: "transferencia", comprobanteInformadoEn: AHORA })
    );

    await servicio(repo).cambiarMedioPago(1, {
      medioPago: "efectivo",
      confirmaSinPago: true,
      usuarioId: 7,
    });

    expect(repo.estado.pedido.medioPago).toBe("efectivo");
    expect(repo.estado.eventos[0].detalle).toContain(
      "Había un aviso de transferencia: se confirmó que el dinero no llegó."
    );
  });

  it("efectivo con un aviso viejo → transferencia: no pide confirmaSinPago ni escribe que no llegó", async () => {
    // La venta estaba en transferencia, hubo aviso, la vendedora no vio la plata y
    // la pasó a efectivo. Al otro día la plata aparece y la vuelve a transferencia
    // para confirmarla: no tiene que afirmar otra vez que el dinero no llegó.
    const repo = crearRepositorio(venta({ medioPago: "efectivo", comprobanteInformadoEn: AHORA }));

    const r = await servicio(repo).cambiarMedioPago(1, {
      medioPago: "transferencia",
      usuarioId: 7,
    });

    expect(r).toEqual({ cambiado: true, numero: "VEL-TV89DE" });
    expect(repo.estado.pedido.medioPago).toBe("transferencia");
    expect(repo.estado.eventos[0].detalle).not.toContain("no llegó");
  });

  it.each([
    ["un pedido de la tienda", { canal: "tienda", medioPago: "transferencia" }],
    ["un pedido de Mercado Pago", { canal: "tienda", medioPago: "mercadopago" }],
    ["una venta del panel ya cobrada", { estadoPago: "aprobado" }],
    ["una venta cancelada", { estadoPago: "cancelado", estadoPedido: "cancelado" }],
    ["una venta pendiente pero cancelada", { estadoPedido: "cancelado" }],
    ["un pago rechazado", { estadoPago: "rechazado" }],
  ])("%s: PEDIDO_NO_PAGABLE, sin escribir nada", async (_caso, cambios) => {
    const repo = crearRepositorio(venta(cambios));

    await expect(
      servicio(repo).cambiarMedioPago(1, { medioPago: "transferencia", usuarioId: 7 })
    ).rejects.toThrow("PEDIDO_NO_PAGABLE");
    expect(repo.tx.cambiarMedioPago).not.toHaveBeenCalled();
    expect(repo.estado.eventos).toEqual([]);
  });

  it("el medio que ya tiene: no escribe ni deja evento", async () => {
    const repo = crearRepositorio(venta());

    const r = await servicio(repo).cambiarMedioPago(1, { medioPago: "efectivo", usuarioId: 7 });

    expect(r).toEqual({ cambiado: false, numero: "VEL-TV89DE", motivo: "MISMO_MEDIO" });
    expect(repo.tx.cambiarMedioPago).not.toHaveBeenCalled();
    expect(repo.estado.eventos).toEqual([]);
  });

  it.each(["mercadopago", "Efectivo", "", undefined, null])(
    "medio %p: DATOS_INVALIDOS antes de abrir la transacción",
    async (medioPago) => {
      const repo = crearRepositorio(venta());

      await expect(servicio(repo).cambiarMedioPago(1, { medioPago, usuarioId: 7 })).rejects.toThrow(
        "DATOS_INVALIDOS"
      );
      expect(repo.transaccion).not.toHaveBeenCalled();
    }
  );

  it("un medio deshabilitado en el panel: MEDIO_PAGO_NO_DISPONIBLE", async () => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo, { efectivo: true, transferencia: false }).cambiarMedioPago(1, {
        medioPago: "transferencia",
        usuarioId: 7,
      })
    ).rejects.toThrow("MEDIO_PAGO_NO_DISPONIBLE");
    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  it("sin usuario de la sesión no hace nada", async () => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo).cambiarMedioPago(1, { medioPago: "transferencia" })
    ).rejects.toThrow("falta el usuario");
    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  it("un id que no existe: NO_ENCONTRADO", async () => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo).cambiarMedioPago(99, { medioPago: "transferencia", usuarioId: 7 })
    ).rejects.toThrow("NO_ENCONTRADO");
  });

  it("dos cambios simultáneos al mismo medio: uno cambia y el otro no escribe", async () => {
    const repo = crearRepositorio(venta());
    const s = servicio(repo);

    const resultados = await Promise.all([
      s.cambiarMedioPago(1, { medioPago: "transferencia", usuarioId: 7 }),
      s.cambiarMedioPago(1, { medioPago: "transferencia", usuarioId: 7 }),
    ]);

    expect(resultados.map((r) => r.cambiado).sort()).toEqual([false, true]);
    expect(repo.estado.eventos).toHaveLength(1);
  });
});
