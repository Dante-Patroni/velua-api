const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");

/**
 * Avisos a la dueña desde los cambios de estado (t11 parte 2a). Cada aviso se
 * encola dentro de la transacción, solo si esta llamada escribió algo, y nunca
 * por lo que hizo ella desde el panel.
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
const avisos = (repo) => repo.estado.emails.filter((e) => e.destinatario === "duena@velua.test");

let antes;
beforeEach(() => {
  antes = { avisos: process.env.EMAIL_AVISOS, remitente: process.env.EMAIL_REMITENTE };
  process.env.EMAIL_AVISOS = "duena@velua.test";
  delete process.env.EMAIL_REMITENTE;
});
afterEach(() => {
  for (const [clave, valor] of [
    ["EMAIL_AVISOS", antes.avisos],
    ["EMAIL_REMITENTE", antes.remitente],
  ]) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

describe("aviso_pago_aprobado", () => {
  it.each(["webhook", "job", "cliente"])(
    "un pago aprobado con origen %s le avisa a la dueña, con lo mínimo",
    async (origen) => {
      const repo = crearRepositorio();

      await servicio(repo).registrarResultadoPago(1, {
        estado: "aprobado",
        pagoId: "123",
        metodo: "visa",
        origen,
      });

      expect(avisos(repo)).toEqual([
        {
          pedidoId: 1,
          tipo: "aviso_pago_aprobado",
          destinatario: "duena@velua.test",
          datos: { numero: "VEL-TV89DE", total: "8075.00", medioPago: "mercadopago" },
        },
      ]);
    }
  );

  it("el mismo pago repetido (dos webhooks) deja un solo aviso", async () => {
    const repo = crearRepositorio();
    const s = servicio(repo);
    const pago = { estado: "aprobado", pagoId: "123", metodo: "visa" };

    await Promise.all([s.registrarResultadoPago(1, pago), s.registrarResultadoPago(1, pago)]);

    expect(avisos(repo)).toHaveLength(1);
  });

  it("un pago rechazado no le avisa", async () => {
    const repo = crearRepositorio();

    await servicio(repo).registrarResultadoPago(1, { estado: "rechazado", pagoId: "124" });

    expect(avisos(repo)).toEqual([]);
  });

  it("la transferencia que confirma ella desde el panel no le avisa", async () => {
    const repo = crearRepositorio(pedido({ medioPago: "transferencia", expiraEn: enHoras(20) }));

    await servicio(repo).confirmarPagoTransferencia(1, {
      usuarioId: 1,
      verificadoEnBanco: true,
      numeroOperacion: "123456789",
    });

    expect(repo.estado.pedido.estadoPago).toBe("aprobado");
    expect(repo.estado.emails.map((e) => e.tipo)).toEqual(["pago_confirmado"]);
  });

  it("sin EMAIL_AVISOS, el pago se aprueba igual y la clienta recibe su mail", async () => {
    delete process.env.EMAIL_AVISOS;
    const repo = crearRepositorio();

    const r = await servicio(repo).registrarResultadoPago(1, { estado: "aprobado", pagoId: "123" });

    expect(r.cambiado).toBe(true);
    expect(repo.estado.emails.map((e) => e.tipo)).toEqual(["pago_confirmado"]);
  });

  it("si encolar el aviso falla, no queda nada: ni el pago aprobado ni el mail", async () => {
    const repo = crearRepositorio();
    repo.tx.encolarEmail.mockImplementation(async (e) => {
      if (e.tipo === "aviso_pago_aprobado") throw new Error("ERROR_DE_BASE");
      repo.estado.emails.push(e);
    });

    await expect(
      servicio(repo).registrarResultadoPago(1, { estado: "aprobado", pagoId: "123" })
    ).rejects.toThrow("ERROR_DE_BASE");

    expect(repo.estado.pedido.estadoPago).toBe("pendiente");
    expect(repo.estado.emails).toEqual([]);
  });
});

describe("aviso_transferencia_informada", () => {
  const transferencia = () =>
    pedido({ medioPago: "transferencia", expiraEn: enHoras(20), total: "25650.00" });

  it("el primer «ya transferí» de la clienta le avisa", async () => {
    const repo = crearRepositorio(transferencia());

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(avisos(repo)).toEqual([
      expect.objectContaining({
        tipo: "aviso_transferencia_informada",
        datos: { numero: "VEL-TV89DE", total: "25650.00", medioPago: "transferencia" },
      }),
    ]);
  });

  it("dos «ya transferí» seguidos dejan un solo aviso", async () => {
    const repo = crearRepositorio(transferencia());
    const s = servicio(repo);

    const [a, b] = await Promise.all([
      s.registrarAviso(1, { origen: "cliente" }),
      s.registrarAviso(1, { origen: "cliente" }),
    ]);

    expect([a.registrado, b.registrado].sort()).toEqual([false, true]);
    expect(avisos(repo)).toHaveLength(1);
  });

  it("el aviso que carga ella desde el panel no le avisa", async () => {
    const repo = crearRepositorio(transferencia());

    await servicio(repo).registrarAviso(1, { origen: "panel", usuarioId: 1 });

    expect(avisos(repo)).toEqual([]);
  });
});

describe("aviso_revision_pago", () => {
  it("marcarRevision le avisa una vez; dos llamadas simultáneas, un aviso", async () => {
    const repo = crearRepositorio();
    const s = servicio(repo);

    const [a, b] = await Promise.all([
      s.marcarRevision(1, { motivo: "PAGO_EN_CURSO_SIN_RESOLVER" }),
      s.marcarRevision(1, { motivo: "PAGO_EN_CURSO_SIN_RESOLVER" }),
    ]);

    expect([a.marcado, b.marcado].sort()).toEqual([false, true]);
    expect(repo.estado.eventos).toHaveLength(1);
    expect(avisos(repo)).toEqual([
      {
        pedidoId: 1,
        tipo: "aviso_revision_pago",
        destinatario: "duena@velua.test",
        datos: { numero: "VEL-TV89DE", total: "8075.00", causa: "revision" },
      },
    ]);
  });

  it("cobro duplicado: el primer pago ya aprobó el pedido y el aviso de revisión igual sale", async () => {
    // Como en la reconciliación y en el checkout: se aplica un pago y después se
    // marca la revisión. El pedido ya no vence, pero hay plata para devolver.
    const repo = crearRepositorio();
    const s = servicio(repo);

    await s.registrarResultadoPago(1, { estado: "aprobado", pagoId: "123", origen: "job" });
    await s.marcarRevision(1, { motivo: "PAGO_DUPLICADO (pagos 123, 456)" });

    expect(avisos(repo).map((e) => e.tipo)).toEqual(["aviso_pago_aprobado", "aviso_revision_pago"]);
  });

  it("otro motivo sobre el mismo pedido sí vuelve a avisar", async () => {
    const repo = crearRepositorio();
    const s = servicio(repo);

    await s.marcarRevision(1, { motivo: "MONTO_NO_COINCIDE" });
    await s.marcarRevision(1, { motivo: "PAGO_DUPLICADO (pagos 1, 2)" });

    expect(avisos(repo)).toHaveLength(2);
  });

  it("un pago aprobado sobre un pedido cancelado avisa una vez, aunque el webhook se repita", async () => {
    const repo = crearRepositorio(
      pedido({ estadoPago: "cancelado", estadoPedido: "cancelado", expiraEn: null })
    );
    const s = servicio(repo);
    const pago = { estado: "aprobado", pagoId: "999" };

    const r1 = await s.registrarResultadoPago(1, pago);
    const r2 = await s.registrarResultadoPago(1, pago);

    expect([r1.motivo, r2.motivo]).toEqual(["REQUIERE_REVISION", "REQUIERE_REVISION"]);
    expect(repo.estado.eventos).toHaveLength(1);
    expect(avisos(repo)).toEqual([
      expect.objectContaining({
        tipo: "aviso_revision_pago",
        datos: expect.objectContaining({ causa: "pago_sobre_cancelado" }),
      }),
    ]);
  });

  it("otro pago aprobado sobre un pedido aprobado (cobro duplicado) avisa una vez", async () => {
    const repo = crearRepositorio(
      pedido({ estadoPago: "aprobado", expiraEn: null, mpPaymentId: "123" })
    );
    const s = servicio(repo);
    const otro = { estado: "aprobado", pagoId: "456" };

    await s.registrarResultadoPago(1, otro);
    await s.registrarResultadoPago(1, otro);
    await s.registrarResultadoPago(1, { estado: "aprobado", pagoId: "123" });

    expect(repo.estado.eventos).toHaveLength(1);
    expect(avisos(repo)).toEqual([
      expect.objectContaining({ datos: expect.objectContaining({ causa: "cobro_duplicado" }) }),
    ]);
  });

  it("marcarRevisionPago avisa una vez por clave; un estado nuevo del mismo pago vuelve a avisar", async () => {
    const repo = crearRepositorio(pedido({ estadoPago: "aprobado", expiraEn: null }));
    const s = servicio(repo);
    const disputa = {
      pagoId: "123",
      estado: "in_mediation",
      detalle: "dispute",
      motivo: "DISPUTA",
    };

    await s.marcarRevisionPago(1, disputa);
    await s.marcarRevisionPago(1, disputa);
    await s.marcarRevisionPago(1, { ...disputa, estado: "charged_back", detalle: "reimbursed" });

    expect(avisos(repo).map((e) => e.datos.causa)).toEqual(["pago_en_duda", "pago_en_duda"]);
  });

  it("ningún aviso lleva datos de la clienta", async () => {
    const repo = crearRepositorio();
    const s = servicio(repo);

    await s.registrarResultadoPago(1, { estado: "aprobado", pagoId: "123" });
    await s.marcarRevision(1, { motivo: "X" });

    const todo = JSON.stringify(avisos(repo));
    for (const dato of ["Valentina", "valentina@", "3584000000"]) {
      expect(todo).not.toContain(dato);
    }
  });
});
