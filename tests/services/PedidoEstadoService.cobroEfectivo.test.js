const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");

/**
 * Registrar el cobro en efectivo de una venta en persona pendiente
 * (claude/diseno-cobro-venta-en-persona.md, aprobado con cambios el 12/12). Las
 * filas AT del mentor van en el nombre de cada caso.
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

const servicio = (repo) => new PedidoEstadoService(repo, () => AHORA);

/** Venta del panel en efectivo, sin cobrar. */
const venta = (cambios = {}) =>
  pedido({ canal: "panel", medioPago: "efectivo", expiraEn: null, total: "7650.00", ...cambios });

const COBRO = { usuarioId: 7, cobroConfirmado: true, totalVisto: "7650.00" };

let antes;
beforeEach(() => {
  antes = process.env.EMAIL_AVISOS;
  process.env.EMAIL_AVISOS = "duena@velua.test";
});
afterEach(() => {
  if (antes === undefined) delete process.env.EMAIL_AVISOS;
  else process.env.EMAIL_AVISOS = antes;
});

describe("registrarCobroEfectivo", () => {
  it("aprueba el pago, deja el evento con el usuario y el total del servidor, y encola el mail", async () => {
    const repo = crearRepositorio(venta());

    const r = await servicio(repo).registrarCobroEfectivo(1, COBRO);

    expect(r).toEqual({ registrado: true, numero: "VEL-TV89DE" });
    expect(repo.estado.pedido.estadoPago).toBe("aprobado");
    expect(repo.estado.eventos).toEqual([
      {
        pedidoId: 1,
        campo: "pago",
        estadoAnterior: "pendiente",
        estadoNuevo: "aprobado",
        origen: "panel",
        usuarioId: 7,
        detalle: "Cobro en efectivo de $ 7650.00 registrado desde el panel.",
      },
    ]);
    expect(repo.estado.emails.map((e) => [e.tipo, e.destinatario])).toEqual([
      ["pago_confirmado", "valentina@ejemplo.test"],
    ]);
  });

  it("sin email de la compradora, aprueba igual y no encola nada", async () => {
    const repo = crearRepositorio(venta({ clienteEmail: null }));

    await servicio(repo).registrarCobroEfectivo(1, COBRO);

    expect(repo.estado.pedido.estadoPago).toBe("aprobado");
    expect(repo.estado.emails).toEqual([]);
  });

  it("a la dueña no se le avisa lo que hizo ella", async () => {
    const repo = crearRepositorio(venta());

    await servicio(repo).registrarCobroEfectivo(1, COBRO);

    expect(repo.estado.emails.some((e) => e.destinatario === "duena@velua.test")).toBe(false);
  });

  it.each([
    ["AT2: un pedido de la tienda en efectivo", { canal: "tienda" }],
    ["AT2: una transferencia del panel", { medioPago: "transferencia" }],
    ["AT2: un pedido de Mercado Pago", { canal: "tienda", medioPago: "mercadopago" }],
    ["AT9: una venta cancelada", { estadoPago: "cancelado", estadoPedido: "cancelado" }],
    ["AT9: pendiente pero cancelada", { estadoPedido: "cancelado" }],
    // Casi inalcanzable (rechazado viene de Mercado Pago), pero sin este caso la
    // condición de estado podía desaparecer sin que nada falle (revisión del #123).
    ["un pago rechazado sin cancelar", { estadoPago: "rechazado" }],
  ])("%s: PEDIDO_NO_PAGABLE, sin escribir nada", async (_caso, cambios) => {
    const repo = crearRepositorio(venta(cambios));

    await expect(servicio(repo).registrarCobroEfectivo(1, COBRO)).rejects.toThrow(
      "PEDIDO_NO_PAGABLE"
    );
    expect(repo.tx.actualizarEstados).not.toHaveBeenCalled();
    expect(repo.estado.eventos).toEqual([]);
    expect(repo.estado.emails).toEqual([]);
  });

  it("AT8: ya cobrada, responde YA_COBRADO sin evento ni mail", async () => {
    const repo = crearRepositorio(venta({ estadoPago: "aprobado" }));

    const r = await servicio(repo).registrarCobroEfectivo(1, COBRO);

    expect(r).toEqual({ registrado: false, numero: "VEL-TV89DE", motivo: "YA_COBRADO" });
    expect(repo.estado.eventos).toEqual([]);
    expect(repo.estado.emails).toEqual([]);
  });

  it("AT8: dos cobros simultáneos dejan un solo evento y un solo mail", async () => {
    const repo = crearRepositorio(venta());
    const s = servicio(repo);

    const resultados = await Promise.all([
      s.registrarCobroEfectivo(1, COBRO),
      s.registrarCobroEfectivo(1, COBRO),
    ]);

    expect(resultados.map((r) => r.registrado).sort()).toEqual([false, true]);
    expect(repo.estado.eventos).toHaveLength(1);
    expect(repo.estado.emails).toHaveLength(1);
  });

  it("AT10: un total que no es el del pedido: TOTAL_CAMBIO con el total actual, sin aprobar", async () => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo).registrarCobroEfectivo(1, { ...COBRO, totalVisto: "7650.01" })
    ).rejects.toMatchObject({ message: "TOTAL_CAMBIO", details: { totalActual: "7650.00" } });
    expect(repo.estado.pedido.estadoPago).toBe("pendiente");
    expect(repo.estado.eventos).toEqual([]);
  });

  it.each([
    ["cobroConfirmado en texto", { cobroConfirmado: "true" }],
    ["sin cobroConfirmado", { cobroConfirmado: undefined }],
    ["totalVisto como número", { totalVisto: 7650 }],
    ["totalVisto sin decimales", { totalVisto: "7650" }],
    ["totalVisto en notación científica", { totalVisto: "7.65e3" }],
    ["totalVisto con espacios", { totalVisto: " 7650.00" }],
  ])("AT11: %s: DATOS_INVALIDOS antes de abrir la transacción", async (_caso, cambios) => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo).registrarCobroEfectivo(1, { ...COBRO, ...cambios })
    ).rejects.toThrow("DATOS_INVALIDOS");
    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  it("AT1/AT11: sin usuario de la sesión no hace nada", async () => {
    const repo = crearRepositorio(venta());

    await expect(
      servicio(repo).registrarCobroEfectivo(1, { ...COBRO, usuarioId: undefined })
    ).rejects.toThrow("falta el usuario");
    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  it("un id que no existe: NO_ENCONTRADO", async () => {
    const repo = crearRepositorio(venta());

    await expect(servicio(repo).registrarCobroEfectivo(99, COBRO)).rejects.toThrow("NO_ENCONTRADO");
  });
});
