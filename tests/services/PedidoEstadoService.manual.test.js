const {
  PedidoEstadoService,
  sinPuntosFinales,
  PLAZO_AVISO_HORAS,
} = require("../../src/services/PedidoEstadoService");

const AHORA = new Date("2026-10-07T15:00:00.000Z");
const ADMIN = 1;
const MOTIVO = "La clienta pidió cancelar por WhatsApp";

const pedido = (cambios = {}) => ({
  id: 1,
  numero: "VEL-AAAAAA",
  clienteNombre: "Valentina",
  clienteEmail: "valentina@ejemplo.test",
  medioPago: "mercadopago",
  metodoEntrega: "envio",
  estadoPago: "aprobado",
  estadoPedido: "nuevo",
  comprobanteInformadoEn: null,
  ...cambios,
});

/**
 * @description Repositorio en memoria. La transacción copia el estado y lo
 * restaura si algo falla, como un ROLLBACK.
 * @param {Object} [datos] - Estado inicial.
 * @param {Object[]} [datos.pedidos] - Pedidos.
 * @param {Object[]} [datos.items] - Ítems con pedidoId, varianteId y cantidad.
 * @param {Object} [datos.stock] - Stock por varianteId.
 * @returns {Object} Repositorio falso con su estado y su transacción.
 */
function crearRepositorio({ pedidos = [pedido()], items = [], stock = {} } = {}) {
  let estado = {
    pedidos: pedidos.map((p) => ({ ...p })),
    items: items.map((i) => ({ ...i })),
    stock: { ...stock },
    eventos: [],
    emails: [],
    operaciones: [],
  };
  const buscar = (id) => estado.pedidos.find((p) => p.id === id);

  const tx = {
    bloquearPedido: jest.fn(async (id) => {
      const p = buscar(id);
      return p ? { ...p } : null;
    }),
    listarItems: jest.fn(async (pedidoId) =>
      estado.items
        .filter((i) => i.pedidoId === pedidoId)
        .map(({ varianteId, cantidad, esCombo = false, componentes = [] }) => ({
          varianteId,
          cantidad,
          esCombo,
          componentes,
        })),
    ),
    reponerStock: jest.fn(async (varianteId, cantidad) => {
      estado.stock[varianteId] = (estado.stock[varianteId] ?? 0) + cantidad;
    }),
    actualizarEstados: jest.fn(async (id, cambios) => {
      Object.assign(buscar(id), cambios);
    }),
    guardarSeguimiento: jest.fn(async (id, seguimiento) => {
      buscar(id).seguimiento = seguimiento;
    }),
    guardarAviso: jest.fn(async (id, fecha, expiraEn) => {
      Object.assign(buscar(id), { comprobanteInformadoEn: fecha, expiraEn });
    }),
    guardarDatosPago: jest.fn(async (id, datos) => {
      Object.assign(buscar(id), datos);
    }),
    registrarEvento: jest.fn(async (evento) => {
      estado.eventos.push(evento);
    }),
    encolarEmail: jest.fn(async (email) => {
      estado.emails.push(email);
    }),
    // Crea la fila de la operación si no existe (como el INSERT … ON DUPLICATE KEY).
    bloquearOperacionBanco: jest.fn(async (operacion) => {
      if (!estado.operaciones.includes(operacion)) estado.operaciones.push(operacion);
    }),
    bloquearGrupoOperacion: jest.fn(async (operacion) =>
      estado.pedidos
        .filter((x) => x.operacionBanco === operacion)
        .sort((a, b) => a.id - b.id)
        .map(({ id, numero, total, estadoPago, estadoPedido, revisionPagoDesde }) => ({
          id,
          numero,
          total,
          estadoPago,
          estadoPedido,
          revisionPagoDesde: revisionPagoDesde ?? null,
        }))
    ),
    // Como la clave foránea: el número tiene que estar en operaciones.
    guardarOperacionBanco: jest.fn(async (id, operacion) => {
      if (!estado.operaciones.includes(operacion)) throw new Error("FK operaciones_banco");
      buscar(id).operacionBanco = operacion;
    }),
  };

  return {
    get estado() {
      return estado;
    },
    tx,
    esBloqueoMutuo: jest.fn((error) => error?.parent?.errno === 1213),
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

describe("cambiarEstadoPreparacion", () => {
  test("pasa a en preparación con el pago aprobado y registra quién lo hizo", async () => {
    const repo = crearRepositorio();

    const r = await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "en_preparacion",
      usuarioId: ADMIN,
    });

    expect(r).toEqual({ cambiado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0].estadoPedido).toBe("en_preparacion");
    expect(repo.estado.eventos).toEqual([
      expect.objectContaining({
        campo: "preparacion",
        estadoAnterior: "nuevo",
        estadoNuevo: "en_preparacion",
        origen: "panel",
        usuarioId: ADMIN,
      }),
    ]);
    expect(repo.estado.emails).toEqual([]);
  });

  test("no prepara un pedido sin pago aprobado", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPago: "pendiente" })] });

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, { hacia: "en_preparacion", usuarioId: ADMIN }),
    ).rejects.toThrow("PAGO_NO_APROBADO");

    expect(repo.estado.pedidos[0].estadoPedido).toBe("nuevo");
    expect(repo.estado.eventos).toEqual([]);
  });

  test("despacha un envío con seguimiento, lo guarda y encola el mail", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPedido: "en_preparacion" })] });

    await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "enviado",
      seguimiento: "AB123456789AR",
      usuarioId: ADMIN,
    });

    expect(repo.estado.pedidos[0]).toMatchObject({
      estadoPedido: "enviado",
      seguimiento: "AB123456789AR",
    });
    expect(repo.estado.eventos[0].detalle).toContain("AB123456789AR");
    expect(repo.estado.emails).toEqual([
      expect.objectContaining({
        tipo: "pedido_enviado",
        destinatario: "valentina@ejemplo.test",
        datos: expect.objectContaining({ seguimiento: "AB123456789AR" }),
      }),
    ]);
  });

  test("sin email, despacha igual y no encola ningún mail", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ estadoPedido: "en_preparacion", clienteEmail: null })],
    });

    await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "enviado",
      seguimiento: "AB123456789AR",
      usuarioId: ADMIN,
    });

    expect(repo.estado.pedidos[0]).toMatchObject({
      estadoPedido: "enviado",
      seguimiento: "AB123456789AR",
    });
    expect(repo.estado.eventos).toHaveLength(1);
    expect(repo.estado.emails).toEqual([]);
  });

  test("no despacha un envío sin seguimiento", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPedido: "en_preparacion" })] });

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, { hacia: "enviado", usuarioId: ADMIN }),
    ).rejects.toThrow("SEGUIMIENTO_REQUERIDO");

    expect(repo.estado.pedidos[0].estadoPedido).toBe("en_preparacion");
    expect(repo.estado.emails).toEqual([]);
  });

  test("un retiro pasa a enviado sin seguimiento", async () => {
    const repo = crearRepositorio({
      pedidos: [pedido({ estadoPedido: "en_preparacion", metodoEntrega: "retiro" })],
    });

    await servicio(repo).cambiarEstadoPreparacion(1, { hacia: "enviado", usuarioId: ADMIN });

    expect(repo.estado.pedidos[0].estadoPedido).toBe("enviado");
    expect(repo.tx.guardarSeguimiento).not.toHaveBeenCalled();
    expect(repo.estado.emails[0].datos.seguimiento).toBeNull();
  });

  test("marca entregado un pedido enviado, sin mail", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPedido: "enviado" })] });

    await servicio(repo).cambiarEstadoPreparacion(1, { hacia: "entregado", usuarioId: ADMIN });

    expect(repo.estado.pedidos[0].estadoPedido).toBe("entregado");
    expect(repo.estado.emails).toEqual([]);
  });

  test("no salta estados: de nuevo a enviado es inválido", async () => {
    const repo = crearRepositorio();

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, {
        hacia: "enviado",
        seguimiento: "AB123456789AR",
        usuarioId: ADMIN,
      }),
    ).rejects.toThrow("TRANSICION_INVALIDA");

    expect(repo.estado.pedidos[0].estadoPedido).toBe("nuevo");
  });

  test("rechaza destinos fuera de la lista sin abrir la transacción", async () => {
    const repo = crearRepositorio();

    for (const hacia of ["cancelado", "nuevo", "__proto__", "toString"]) {
      await expect(
        servicio(repo).cambiarEstadoPreparacion(1, { hacia, usuarioId: ADMIN }),
      ).rejects.toThrow("TRANSICION_INVALIDA");
    }

    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  test("repetir el estado actual no hace nada", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPedido: "en_preparacion" })] });

    const r = await servicio(repo).cambiarEstadoPreparacion(1, {
      hacia: "en_preparacion",
      usuarioId: ADMIN,
    });

    expect(r).toEqual({ cambiado: false, numero: "VEL-AAAAAA", motivo: "YA_REGISTRADO" });
    expect(repo.estado.eventos).toEqual([]);
  });

  test("un pedido inexistente da NO_ENCONTRADO", async () => {
    const repo = crearRepositorio({ pedidos: [] });

    await expect(
      servicio(repo).cambiarEstadoPreparacion(99, { hacia: "en_preparacion", usuarioId: ADMIN }),
    ).rejects.toThrow("NO_ENCONTRADO");
  });

  test("si falla encolar el mail, no queda despachado ni con seguimiento", async () => {
    const repo = crearRepositorio({ pedidos: [pedido({ estadoPedido: "en_preparacion" })] });
    repo.tx.encolarEmail.mockRejectedValueOnce(new Error("COLA_CAIDA"));

    await expect(
      servicio(repo).cambiarEstadoPreparacion(1, {
        hacia: "enviado",
        seguimiento: "AB123456789AR",
        usuarioId: ADMIN,
      }),
    ).rejects.toThrow("COLA_CAIDA");

    expect(repo.estado.pedidos[0].estadoPedido).toBe("en_preparacion");
    expect(repo.estado.pedidos[0].seguimiento).toBeUndefined();
    expect(repo.estado.eventos).toEqual([]);
  });
});

describe("cancelarManual", () => {
  const sinPagar = (cambios = {}) =>
    crearRepositorio({
      pedidos: [pedido({ estadoPago: "pendiente", ...cambios })],
      items: [
        { pedidoId: 1, varianteId: 7, cantidad: 2 },
        { pedidoId: 1, varianteId: 3, cantidad: 1 },
      ],
      stock: { 3: 5, 7: 0 },
    });

  test("cancela un pedido pendiente, repone en orden y registra el motivo", async () => {
    const repo = sinPagar();

    const r = await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(r).toEqual({ cancelado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.stock).toEqual({ 3: 6, 7: 2 });
    expect(repo.tx.reponerStock.mock.calls.map(([v]) => v)).toEqual([3, 7]);
    expect(repo.estado.pedidos[0]).toMatchObject({
      estadoPago: "cancelado",
      estadoPedido: "cancelado",
    });
    expect(repo.estado.eventos).toHaveLength(2);
    for (const evento of repo.estado.eventos) {
      expect(evento).toMatchObject({ origen: "panel", usuarioId: ADMIN, estadoNuevo: "cancelado" });
    }
    expect(repo.estado.eventos[0].detalle).toContain(MOTIVO);
  });

  test("el motivo interno no viaja en el mail a la clienta", async () => {
    const repo = sinPagar();

    await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(repo.estado.emails).toHaveLength(1);
    expect(repo.estado.emails[0]).toMatchObject({
      tipo: "pedido_cancelado",
      datos: expect.objectContaining({ motivo: "tienda" }),
    });
    expect(JSON.stringify(repo.estado.emails[0])).not.toContain(MOTIVO);
  });

  test("sin email, cancela igual, repone el stock y no encola ningún mail", async () => {
    const repo = sinPagar({ clienteEmail: null });

    const r = await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(r).toEqual({ cancelado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.stock).toEqual({ 3: 6, 7: 2 });
    expect(repo.estado.eventos).toHaveLength(2);
    expect(repo.estado.emails).toEqual([]);
  });

  test("también cancela un pedido con el pago rechazado", async () => {
    const repo = sinPagar({ estadoPago: "rechazado" });

    const r = await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(r.cancelado).toBe(true);
  });

  test("no cancela un pedido pagado: primero va la devolución", async () => {
    const repo = sinPagar({ estadoPago: "aprobado" });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("PEDIDO_PAGADO");

    expect(repo.tx.reponerStock).not.toHaveBeenCalled();
    expect(repo.estado.pedidos[0].estadoPago).toBe("aprobado");
  });

  test("con comprobante informado, exige confirmar que el dinero no llegó", async () => {
    const repo = sinPagar({ medioPago: "transferencia", comprobanteInformadoEn: AHORA });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("COMPROBANTE_INFORMADO");

    expect(repo.estado.stock).toEqual({ 3: 5, 7: 0 });
    expect(repo.estado.pedidos[0].estadoPago).toBe("pendiente");
  });

  test("con comprobante informado y la confirmación, cancela y lo deja anotado", async () => {
    const repo = sinPagar({ medioPago: "transferencia", comprobanteInformadoEn: AHORA });

    await servicio(repo).cancelarManual(1, {
      motivo: MOTIVO,
      confirmaSinPago: true,
      usuarioId: ADMIN,
    });

    expect(repo.estado.pedidos[0].estadoPago).toBe("cancelado");
    expect(repo.estado.eventos[0].detalle).toContain("se confirmó que el dinero no llegó");
  });

  test("sin motivo no cancela ni abre la transacción", async () => {
    const repo = sinPagar();

    for (const motivo of ["", "   ", undefined, null, ".....", " ... "]) {
      await expect(
        servicio(repo).cancelarManual(1, { motivo, usuarioId: ADMIN }),
      ).rejects.toThrow("DATOS_INVALIDOS");
    }

    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  test("cancelar dos veces repone una sola vez", async () => {
    const repo = sinPagar();

    await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });
    const segunda = await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(segunda).toEqual({ cancelado: false, numero: "VEL-AAAAAA", motivo: "YA_CANCELADO" });
    expect(repo.estado.stock).toEqual({ 3: 6, 7: 2 });
    expect(repo.estado.emails).toHaveLength(1);
  });

  test("no cancela un pedido devuelto", async () => {
    const repo = sinPagar({ estadoPago: "devuelto", estadoPedido: "cancelado" });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("TRANSICION_INVALIDA");
  });

  test("no cancela un pedido sin pagar que ya no está en nuevo (dato inconsistente)", async () => {
    const repo = sinPagar({ estadoPedido: "en_preparacion" });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("TRANSICION_INVALIDA");

    expect(repo.tx.reponerStock).not.toHaveBeenCalled();
  });

  test("si falla encolar el mail, no repone stock ni cancela", async () => {
    const repo = sinPagar();
    repo.tx.encolarEmail.mockRejectedValueOnce(new Error("COLA_CAIDA"));

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("COLA_CAIDA");

    expect(repo.estado.stock).toEqual({ 3: 5, 7: 0 });
    expect(repo.estado.pedidos[0].estadoPago).toBe("pendiente");
    expect(repo.estado.eventos).toEqual([]);
  });


  test("no cancela un pedido con link de Mercado Pago", async () => {
    const repo = sinPagar({ mpPreferenceId: "pref-123", expiraEn: new Date("2026-10-07T15:30:00.000Z") });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("PAGO_EN_CURSO");

    expect(repo.tx.reponerStock).not.toHaveBeenCalled();
  });

  test("tampoco con la reserva vencida: puede haber un pago en proceso", async () => {
    const repo = sinPagar({ mpPreferenceId: "pref-123", expiraEn: new Date("2026-10-07T14:00:00.000Z") });

    await expect(
      servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN }),
    ).rejects.toThrow("PAGO_EN_CURSO");

    expect(repo.estado.pedidos[0].estadoPago).toBe("pendiente");
  });

  test("cancela un pedido de Mercado Pago que nunca tuvo link", async () => {
    const repo = sinPagar({ mpPreferenceId: null });

    const r = await servicio(repo).cancelarManual(1, { motivo: MOTIVO, usuarioId: ADMIN });

    expect(r.cancelado).toBe(true);
  });

  test.each(["Pidió cancelar.", "Pidió cancelar ...", "Pidió cancelar . . ."])(
    "un motivo como %j no queda con dos puntos",
    async (motivo) => {
      const repo = sinPagar();

      await servicio(repo).cancelarManual(1, { motivo, usuarioId: ADMIN });

      expect(repo.estado.eventos[0].detalle).toContain("Motivo: Pidió cancelar.");
      expect(repo.estado.eventos[0].detalle).not.toContain("..");
    },
  );
});

describe("registrarAviso", () => {
  const HORA = 60 * 60 * 1000;
  /** Pedido por transferencia, pendiente y con la reserva vigente. */
  const porTransferencia = (cambios = {}) =>
    pedido({
      medioPago: "transferencia",
      estadoPago: "pendiente",
      expiraEn: new Date(AHORA.getTime() + HORA),
      ...cambios,
    });
  const VENCIDO = { expiraEn: new Date(AHORA.getTime() - HORA) };

  test.each(["pendiente", "rechazado"])(
    "la clienta avisa con el pago %s: guarda la fecha y un evento",
    async (estadoPago) => {
      const repo = crearRepositorio({ pedidos: [porTransferencia({ estadoPago })] });

      const r = await servicio(repo).registrarAviso(1, { origen: "cliente" });

      expect(r).toEqual({ registrado: true, numero: "VEL-AAAAAA" });
      expect(repo.estado.pedidos[0].comprobanteInformadoEn).toEqual(AHORA);
      expect(repo.estado.pedidos[0].estadoPago).toBe(estadoPago);
      expect(repo.estado.eventos).toEqual([
        {
          pedidoId: 1,
          campo: "aviso",
          estadoAnterior: null,
          estadoNuevo: "comprobante_informado",
          origen: "cliente",
          usuarioId: null,
        },
      ]);
    }
  );

  test("bloquea el pedido antes de decidir", async () => {
    const repo = crearRepositorio({ pedidos: [porTransferencia()] });

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(repo.tx.bloquearPedido).toHaveBeenCalledWith(1);
    expect(repo.tx.bloquearPedido.mock.invocationCallOrder[0]).toBeLessThan(
      repo.tx.guardarAviso.mock.invocationCallOrder[0]
    );
  });

  test.each([
    ["vigente", {}],
    ["vencido", VENCIDO],
  ])("un segundo aviso con la reserva %s no escribe nada", async (_caso, cambios) => {
    const avisado = porTransferencia({ comprobanteInformadoEn: AHORA, ...cambios });
    const repo = crearRepositorio({ pedidos: [avisado] });

    const r = await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(r).toEqual({ registrado: false, numero: "VEL-AAAAAA", motivo: "YA_INFORMADO" });
    expect(repo.tx.guardarAviso).not.toHaveBeenCalled();
    expect(repo.estado.eventos).toHaveLength(0);
    // El plazo se extiende una sola vez: el segundo aviso no lo vuelve a mover.
    expect(repo.estado.pedidos[0].expiraEn).toEqual(avisado.expiraEn);
  });

  test("el plazo es de 24 horas por defecto (TRANSFERENCIA_AVISO_HORAS sin cargar)", () => {
    expect(PLAZO_AVISO_HORAS).toBe(24);
  });

  test.each([
    ["la clienta", { origen: "cliente" }],
    ["la dueña", { origen: "panel", usuarioId: ADMIN }],
  ])("el aviso de %s extiende el plazo a 24 horas desde el aviso", async (_caso, aviso) => {
    const repo = crearRepositorio({ pedidos: [porTransferencia()] });

    await servicio(repo).registrarAviso(1, aviso);

    expect(repo.estado.pedidos[0].expiraEn).toEqual(new Date(AHORA.getTime() + 24 * HORA));
    expect(repo.tx.guardarAviso).toHaveBeenCalledWith(
      1,
      AHORA,
      new Date(AHORA.getTime() + 24 * HORA)
    );
  });

  test("si el plazo que ya tenía es mayor, el aviso no lo acorta", async () => {
    const largo = new Date(AHORA.getTime() + 100 * HORA);
    const repo = crearRepositorio({ pedidos: [porTransferencia({ expiraEn: largo })] });

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(repo.estado.pedidos[0].expiraEn).toEqual(largo);
  });

  test("la clienta avisa 1 ms antes del vencimiento: vale", async () => {
    const repo = crearRepositorio({
      pedidos: [porTransferencia({ expiraEn: new Date(AHORA.getTime() + 1) })],
    });

    const r = await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(r.registrado).toBe(true);
  });

  test("la clienta avisa justo en el vencimiento: ya es tarde, no revive el pedido", async () => {
    const repo = crearRepositorio({ pedidos: [porTransferencia({ expiraEn: AHORA })] });

    await expect(servicio(repo).registrarAviso(1, { origen: "cliente" })).rejects.toThrow(
      "PEDIDO_VENCIDO"
    );
    // La transacción se deshizo (el estado vuelve copiado como JSON): sin plazo nuevo.
    expect(new Date(repo.estado.pedidos[0].expiraEn)).toEqual(AHORA);
    expect(repo.estado.pedidos[0].comprobanteInformadoEn).toBeNull();
  });

  test("la clienta no puede avisar con la reserva vencida", async () => {
    const repo = crearRepositorio({ pedidos: [porTransferencia(VENCIDO)] });

    await expect(servicio(repo).registrarAviso(1, { origen: "cliente" })).rejects.toThrow(
      "PEDIDO_VENCIDO"
    );
    expect(repo.estado.pedidos[0].comprobanteInformadoEn).toBeNull();
    expect(new Date(repo.estado.pedidos[0].expiraEn)).toEqual(VENCIDO.expiraEn);
    expect(repo.estado.eventos).toHaveLength(0);
  });

  test("la dueña sí puede avisar un pedido vencido, y queda su usuario", async () => {
    const repo = crearRepositorio({ pedidos: [porTransferencia(VENCIDO)] });

    const r = await servicio(repo).registrarAviso(1, { origen: "panel", usuarioId: ADMIN });

    expect(r.registrado).toBe(true);
    expect(repo.estado.eventos[0]).toMatchObject({ origen: "panel", usuarioId: ADMIN });
    // Decisión de la dueña: el plazo nuevo corre desde su aviso.
    expect(repo.estado.pedidos[0].expiraEn).toEqual(new Date(AHORA.getTime() + 24 * HORA));
  });

  test.each([
    ["con Mercado Pago", { medioPago: "mercadopago" }, "PEDIDO_NO_PAGABLE"],
    ["con el pago aprobado", { estadoPago: "aprobado" }, "PEDIDO_YA_PAGADO"],
    ["cancelado", { estadoPago: "cancelado", estadoPedido: "cancelado" }, "PEDIDO_NO_PAGABLE"],
    ["devuelto", { estadoPago: "devuelto" }, "PEDIDO_NO_PAGABLE"],
  ])("%s responde %s sin escribir nada", async (_caso, cambios, codigo) => {
    const repo = crearRepositorio({ pedidos: [porTransferencia(cambios)] });

    await expect(
      servicio(repo).registrarAviso(1, { origen: "panel", usuarioId: ADMIN })
    ).rejects.toThrow(codigo);
    expect(repo.tx.guardarAviso).not.toHaveBeenCalled();
    expect(repo.estado.eventos).toHaveLength(0);
  });

  test("un pedido inexistente es NO_ENCONTRADO", async () => {
    const repo = crearRepositorio({ pedidos: [] });

    await expect(servicio(repo).registrarAviso(9, { origen: "cliente" })).rejects.toThrow(
      "NO_ENCONTRADO"
    );
  });

  test("con origen cliente, el usuario siempre queda null", async () => {
    const repo = crearRepositorio({ pedidos: [porTransferencia()] });

    await servicio(repo).registrarAviso(1, { origen: "cliente", usuarioId: 99 });

    expect(repo.estado.eventos[0].usuarioId).toBeNull();
  });

  test.each([
    ["el panel sin usuario", { origen: "panel" }],
    ["un origen desconocido", { origen: "job" }],
  ])("%s ni abre la transacción", async (_caso, aviso) => {
    const repo = crearRepositorio({ pedidos: [porTransferencia()] });

    await expect(servicio(repo).registrarAviso(1, aviso)).rejects.toThrow("registrarAviso");
    expect(repo.transaccion).not.toHaveBeenCalled();
  });
});

describe("confirmarPagoTransferencia", () => {
  const HORA = 60 * 60 * 1000;
  /** Pedido por transferencia, pendiente, avisado y con la reserva vigente. */
  const avisado = (cambios = {}) =>
    pedido({
      medioPago: "transferencia",
      estadoPago: "pendiente",
      expiraEn: new Date(AHORA.getTime() + HORA),
      comprobanteInformadoEn: AHORA,
      ...cambios,
    });
  const confirmar = (repo, datos = {}) =>
    servicio(repo).confirmarPagoTransferencia(1, {
      usuarioId: ADMIN,
      verificadoEnBanco: true,
      numeroOperacion: "0012-3456 789",
      ...datos,
    });

  test("sin email, aprueba igual, deja de vencer y no encola ningún mail", async () => {
    const repo = crearRepositorio({ pedidos: [avisado({ clienteEmail: null })] });

    const r = await confirmar(repo);

    expect(r).toEqual({ confirmado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "aprobado", expiraEn: null });
    expect(repo.estado.eventos).toHaveLength(1);
    expect(repo.estado.emails).toEqual([]);
  });

  test("con el pago pendiente, lo aprueba, deja de vencer y encola el mail", async () => {
    const repo = crearRepositorio({ pedidos: [avisado()] });

    const r = await confirmar(repo);

    expect(r).toEqual({ confirmado: true, numero: "VEL-AAAAAA" });
    expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "aprobado", expiraEn: null });
    expect(repo.estado.eventos).toEqual([
      expect.objectContaining({
        campo: "pago",
        estadoAnterior: "pendiente",
        estadoNuevo: "aprobado",
        origen: "panel",
        usuarioId: ADMIN,
      }),
    ]);
    expect(repo.estado.eventos[0].detalle).not.toContain("Sin aviso");
    expect(repo.estado.emails).toEqual([
      expect.objectContaining({ tipo: "pago_confirmado", destinatario: "valentina@ejemplo.test" }),
    ]);
  });

  test("no guarda datos de Mercado Pago: solo termina el vencimiento", async () => {
    const repo = crearRepositorio({ pedidos: [avisado()] });

    await confirmar(repo);

    expect(repo.tx.guardarDatosPago).toHaveBeenCalledWith(1, { expiraEn: null });
  });

  test("con el pago rechazado también se puede confirmar", async () => {
    const repo = crearRepositorio({ pedidos: [avisado({ estadoPago: "rechazado" })] });

    await expect(confirmar(repo)).resolves.toMatchObject({ confirmado: true });
  });

  test("sin aviso previo de la clienta, confirma y lo anota en el historial", async () => {
    const repo = crearRepositorio({ pedidos: [avisado({ comprobanteInformadoEn: null })] });

    await confirmar(repo);

    expect(repo.estado.eventos[0].detalle).toContain("Sin aviso previo de la clienta");
  });

  test("con la reserva vencida, mientras no esté cancelado, se puede confirmar", async () => {
    const vencido = avisado({ expiraEn: new Date(AHORA.getTime() - HORA) });
    const repo = crearRepositorio({ pedidos: [vencido] });

    await expect(confirmar(repo)).resolves.toMatchObject({ confirmado: true });
  });

  test("si ya estaba aprobado, responde YA_CONFIRMADO sin escribir nada", async () => {
    const repo = crearRepositorio({ pedidos: [avisado({ estadoPago: "aprobado" })] });

    const r = await confirmar(repo);

    expect(r).toEqual({ confirmado: false, numero: "VEL-AAAAAA", motivo: "YA_CONFIRMADO" });
    expect(repo.estado.eventos).toHaveLength(0);
    expect(repo.estado.emails).toHaveLength(0);
  });

  test.each([
    ["con Mercado Pago", { medioPago: "mercadopago", estadoPago: "pendiente" }],
    ["cancelado", { estadoPago: "cancelado", estadoPedido: "cancelado" }],
    ["devuelto", { estadoPago: "devuelto" }],
  ])("%s responde PEDIDO_NO_PAGABLE sin escribir nada", async (_caso, cambios) => {
    const repo = crearRepositorio({ pedidos: [avisado(cambios)] });

    await expect(confirmar(repo)).rejects.toThrow("PEDIDO_NO_PAGABLE");
    expect(repo.estado.eventos).toHaveLength(0);
    expect(repo.estado.emails).toHaveLength(0);
  });

  test("un pedido inexistente es NO_ENCONTRADO", async () => {
    const repo = crearRepositorio({ pedidos: [] });

    await expect(confirmar(repo)).rejects.toThrow("NO_ENCONTRADO");
  });

  test.each([false, "true", 1, undefined])(
    "sin verificadoEnBanco exactamente true (%j) no abre la transacción",
    async (valor) => {
      const repo = crearRepositorio({ pedidos: [avisado()] });

      await expect(confirmar(repo, { verificadoEnBanco: valor })).rejects.toThrow(
        "DATOS_INVALIDOS"
      );
      expect(repo.transaccion).not.toHaveBeenCalled();
    }
  );

  test("sin usuario de la sesión no abre la transacción", async () => {
    const repo = crearRepositorio({ pedidos: [avisado()] });

    await expect(confirmar(repo, { usuarioId: undefined })).rejects.toThrow(
      "confirmarPagoTransferencia"
    );
    expect(repo.transaccion).not.toHaveBeenCalled();
  });

  describe("número de operación del banco", () => {
    /** Otro pedido, ya aprobado con el número 123456789. */
    const yaConfirmado = (cambios = {}) =>
      pedido({
        id: 2,
        numero: "VEL-BBBBBB",
        medioPago: "transferencia",
        estadoPago: "aprobado",
        total: "18500.00",
        operacionBanco: "123456789",
        ...cambios,
      });
    const conGrupo = (...otros) => {
      const repo = crearRepositorio({ pedidos: [avisado({ total: "12700.50" }), ...otros] });
      repo.estado.operaciones.push("123456789");
      return repo;
    };
    /** Lo que vio la dueña en el 409 del grupo {B}: B (18500.00) + este (12700.50). */
    const compartir = { pagoCompartido: true, pedidosVistos: [2], sumaVista: "31200.50" };

    test("guarda el número normalizado, crea su operación y lo anota en el historial", async () => {
      const repo = crearRepositorio({ pedidos: [avisado()] });

      await confirmar(repo);

      expect(repo.estado.operaciones).toEqual(["123456789"]);
      expect(repo.estado.pedidos[0].operacionBanco).toBe("123456789");
      expect(repo.estado.eventos[0].detalle).toContain("(operación 123456789)");
    });

    test("bloquea en orden: la operación, después el grupo, después el pedido", async () => {
      const repo = crearRepositorio({ pedidos: [avisado()] });

      await confirmar(repo);

      const orden = [
        repo.tx.bloquearOperacionBanco,
        repo.tx.bloquearGrupoOperacion,
        repo.tx.bloquearPedido,
      ].map((fn) => fn.mock.invocationCallOrder[0]);
      expect(orden).toEqual([...orden].sort((a, b) => a - b));
      expect(repo.tx.bloquearGrupoOperacion).toHaveBeenCalledWith("123456789");
    });

    test.each([undefined, null, 123456, "", "12", "１２３４５", "12_34", "AB\nCD"])(
      "con %j responde DATOS_INVALIDOS y no abre la transacción",
      async (valor) => {
        const repo = crearRepositorio({ pedidos: [avisado()] });

        const error = await confirmar(repo, { numeroOperacion: valor }).catch((e) => e);

        expect(error.message).toBe("DATOS_INVALIDOS");
        expect(error.details).toEqual({ numeroOperacion: expect.any(String) });
        expect(repo.transaccion).not.toHaveBeenCalled();
      }
    );

    test.each([false, "true", 1, null])(
      "pagoCompartido %j: DATOS_INVALIDOS sin abrir la transacción",
      async (valor) => {
        const repo = crearRepositorio({ pedidos: [avisado()] });

        const error = await confirmar(repo, { pagoCompartido: valor }).catch((e) => e);

        expect(error.message).toBe("DATOS_INVALIDOS");
        expect(error.details).toEqual({ pagoCompartido: expect.any(String) });
        expect(repo.transaccion).not.toHaveBeenCalled();
      }
    );

    test("un número que usa otro pedido, sin pagoCompartido: 409 con el grupo y la suma, sin escribir nada", async () => {
      const repo = conGrupo(yaConfirmado());

      // Escrito distinto (ceros, separadores): es el mismo número.
      const error = await confirmar(repo, { numeroOperacion: "000123.456.789" }).catch((e) => e);

      expect(error.message).toBe("OPERACION_YA_USADA");
      expect(error.details).toEqual({
        pedidos: [
          {
            id: 2,
            numero: "VEL-BBBBBB",
            total: "18500.00",
            estadoPago: "aprobado",
            estadoPedido: "nuevo",
          },
        ],
        sumaConEste: "31200.50",
      });
      expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
      expect(repo.estado.pedidos[0].operacionBanco).toBeUndefined();
      expect(repo.estado.eventos).toHaveLength(0);
      expect(repo.estado.emails).toHaveLength(0);
    });

    test("un número nuevo que termina en 409 no deja su operación: el error deshace la transacción", async () => {
      const repo = crearRepositorio({ pedidos: [avisado({ medioPago: "mercadopago" })] });

      await expect(confirmar(repo)).rejects.toThrow("PEDIDO_NO_PAGABLE");
      expect(repo.estado.operaciones).toEqual([]);
    });

    test("con pagoCompartido: confirma y deja un evento en cada pedido del grupo, con el usuario", async () => {
      const repo = conGrupo(yaConfirmado());

      const r = await confirmar(repo, compartir);

      expect(r).toEqual({ confirmado: true, numero: "VEL-AAAAAA", compartidaCon: ["VEL-BBBBBB"] });
      expect(repo.estado.pedidos[0]).toMatchObject({
        estadoPago: "aprobado",
        operacionBanco: "123456789",
      });
      expect(repo.estado.eventos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pedidoId: 1,
            usuarioId: ADMIN,
            detalle: expect.stringContaining("Compartida con VEL-BBBBBB."),
          }),
          expect.objectContaining({
            pedidoId: 2,
            usuarioId: ADMIN,
            origen: "panel",
            estadoAnterior: "aprobado",
            estadoNuevo: "aprobado",
            detalle: "Transferencia compartida con VEL-AAAAAA (operación 123456789).",
          }),
        ])
      );
    });

    test("un tercer pedido vuelve a pasar por el 409, con los dos anteriores y la suma de los tres", async () => {
      const repo = conGrupo(
        yaConfirmado(),
        yaConfirmado({ id: 3, numero: "VEL-CCCCCC", total: "1000.00" })
      );

      const error = await confirmar(repo).catch((e) => e);

      expect(error.message).toBe("OPERACION_YA_USADA");
      expect(error.details.pedidos.map((p) => p.numero)).toEqual(["VEL-BBBBBB", "VEL-CCCCCC"]);
      // Con el id, para que el panel enlace a cada pedido.
      expect(error.details.pedidos.map((p) => p.id)).toEqual([2, 3]);
      expect(error.details.sumaConEste).toBe("32200.50");
    });

    test("un pedido devuelto del grupo aparece, pero no suma", async () => {
      const repo = conGrupo(yaConfirmado({ estadoPago: "devuelto" }));

      const error = await confirmar(repo).catch((e) => e);

      expect(error.details.pedidos[0]).toMatchObject({
        numero: "VEL-BBBBBB",
        estadoPago: "devuelto",
      });
      expect(error.details.sumaConEste).toBe("12700.50");
    });

    test("un pedido del grupo con revisión pendiente bloquea, aunque venga pagoCompartido", async () => {
      const repo = conGrupo(yaConfirmado({ revisionPagoDesde: AHORA }));

      const error = await confirmar(repo, compartir).catch((e) => e);

      expect(error.message).toBe("REVISION_DE_PAGO_PENDIENTE");
      expect(error.details).toEqual({ pedido: "VEL-BBBBBB" });
      expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
      expect(repo.estado.eventos).toHaveLength(0);
    });

    test("pagoCompartido con el grupo vacío es GRUPO_CAMBIO: la dueña vio un grupo y ya no está", async () => {
      const repo = crearRepositorio({ pedidos: [avisado({ total: "12700.50" })] });

      const error = await confirmar(repo, compartir).catch((e) => e);

      expect(error.message).toBe("GRUPO_CAMBIO");
      expect(error.details).toEqual({ pedidos: [], sumaConEste: "12700.50" });
      expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
      expect(repo.estado.pedidos[0].operacionBanco).toBeUndefined();
      expect(repo.estado.eventos).toHaveLength(0);
      // La operación nueva tampoco queda: el error deshace la transacción.
      expect(repo.estado.operaciones).toEqual([]);
    });

    describe("huella del grupo (TOCTOU)", () => {
      /** B (id 2) ya confirmado; C (id 3) también, con el mismo número. */
      const yaConfirmadoC = (cambios = {}) =>
        yaConfirmado({ id: 3, numero: "VEL-CCCCCC", total: "1000.00", ...cambios });

      test("la huella igual confirma; el orden de los id no importa", async () => {
        const repo = conGrupo(yaConfirmado(), yaConfirmadoC());

        const r = await confirmar(repo, {
          pagoCompartido: true,
          pedidosVistos: [3, 2],
          sumaVista: "32200.50",
        });

        expect(r).toMatchObject({ confirmado: true, compartidaCon: ["VEL-BBBBBB", "VEL-CCCCCC"] });
      });

      test("la suma se compara en centavos: 032200.50 es la misma suma", async () => {
        const repo = conGrupo(yaConfirmado(), yaConfirmadoC());

        const r = await confirmar(repo, {
          pagoCompartido: true,
          pedidosVistos: [2, 3],
          sumaVista: "032200.50",
        });

        expect(r.confirmado).toBe(true);
      });

      test.each([
        ["se sumó un pedido (vio solo B)", [2], "31200.50"],
        ["se fue un pedido (vio B, C y otro)", [2, 3, 9], "32200.50"],
        ["otro pedido con la misma suma", [9, 3], "32200.50"],
      ])("%s: GRUPO_CAMBIO con el grupo actual, sin escribir nada", async (_caso, ids, suma) => {
        const repo = conGrupo(yaConfirmado(), yaConfirmadoC());

        const error = await confirmar(repo, {
          pagoCompartido: true,
          pedidosVistos: ids,
          sumaVista: suma,
        }).catch((e) => e);

        expect(error.message).toBe("GRUPO_CAMBIO");
        expect(error.details.pedidos.map((p) => p.id)).toEqual([2, 3]);
        expect(error.details.sumaConEste).toBe("32200.50");
        expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
        expect(repo.estado.pedidos[0].operacionBanco).toBeUndefined();
        expect(repo.estado.eventos).toHaveLength(0);
      });

      test("el mismo grupo con un pedido que pasó a devuelto (la suma cambió): GRUPO_CAMBIO", async () => {
        const repo = conGrupo(yaConfirmado(), yaConfirmadoC({ estadoPago: "devuelto" }));

        // Vio B y C aprobados: 18500 + 1000 + 12700.50
        const error = await confirmar(repo, {
          pagoCompartido: true,
          pedidosVistos: [2, 3],
          sumaVista: "32200.50",
        }).catch((e) => e);

        expect(error.message).toBe("GRUPO_CAMBIO");
        expect(error.details.sumaConEste).toBe("31200.50");
      });

      test("se sumó un pedido devuelto (la suma no cambió, los id sí): GRUPO_CAMBIO", async () => {
        const repo = conGrupo(yaConfirmado(), yaConfirmadoC({ estadoPago: "devuelto" }));

        // Vio solo B: 18500 + 12700.50. C devuelto no suma, así que la suma es igual.
        const error = await confirmar(repo, compartir).catch((e) => e);

        expect(error.message).toBe("GRUPO_CAMBIO");
        expect(error.details.pedidos.map((p) => p.id)).toEqual([2, 3]);
        expect(error.details.sumaConEste).toBe("31200.50");
        expect(repo.estado.pedidos[0].operacionBanco).toBeUndefined();
        expect(repo.estado.eventos).toHaveLength(0);
      });

      test.each([
        ["sin huella", {}],
        ["sin pedidosVistos", { sumaVista: "31200.50" }],
        ["sin sumaVista", { pedidosVistos: [2] }],
        ["pedidosVistos vacío", { pedidosVistos: [], sumaVista: "31200.50" }],
        ["un id como texto", { pedidosVistos: ["2"], sumaVista: "31200.50" }],
        ["un id de 2^53", { pedidosVistos: [2 ** 53], sumaVista: "31200.50" }],
        ["un id repetido", { pedidosVistos: [2, 2], sumaVista: "31200.50" }],
        ["la suma como número", { pedidosVistos: [2], sumaVista: 31200.5 }],
      ])(
        "con pagoCompartido y %s: DATOS_INVALIDOS sin abrir la transacción",
        async (_c, huella) => {
          const repo = conGrupo(yaConfirmado());

          const error = await confirmar(repo, { pagoCompartido: true, ...huella }).catch((e) => e);

          expect(error.message).toBe("DATOS_INVALIDOS");
          expect(repo.transaccion).not.toHaveBeenCalled();
        }
      );

      test("la huella sin pagoCompartido: DATOS_INVALIDOS sin abrir la transacción", async () => {
        const repo = conGrupo(yaConfirmado());

        const error = await confirmar(repo, { pedidosVistos: [2], sumaVista: "31200.50" }).catch(
          (e) => e
        );

        expect(error.message).toBe("DATOS_INVALIDOS");
        expect(repo.transaccion).not.toHaveBeenCalled();
      });
    });

    test("el doble clic sigue siendo YA_CONFIRMADO y no deja la operación nueva", async () => {
      const repo = crearRepositorio({
        pedidos: [avisado({ estadoPago: "aprobado", operacionBanco: "999999" })],
      });
      repo.estado.operaciones.push("999999");

      const r = await confirmar(repo, compartir);

      expect(r).toEqual({ confirmado: false, numero: "VEL-AAAAAA", motivo: "YA_CONFIRMADO" });
      expect(repo.estado.operaciones).toEqual(["999999"]);
      expect(repo.tx.guardarOperacionBanco).not.toHaveBeenCalled();
      expect(repo.estado.eventos).toHaveLength(0);
    });

    test("repetir una confirmación compartida no duplica eventos en el grupo", async () => {
      const repo = conGrupo(yaConfirmado());
      await confirmar(repo, compartir);
      const eventos = repo.estado.eventos.length;

      const r = await confirmar(repo, compartir);

      expect(r.motivo).toBe("YA_CONFIRMADO");
      expect(repo.estado.eventos).toHaveLength(eventos);
    });

    test("un deadlock se reintenta una vez; el segundo intento confirma", async () => {
      const repo = crearRepositorio({ pedidos: [avisado()] });
      const deadlock = Object.assign(new Error("Deadlock found"), { parent: { errno: 1213 } });
      repo.tx.bloquearGrupoOperacion.mockRejectedValueOnce(deadlock);

      const r = await confirmar(repo);

      expect(r).toEqual({ confirmado: true, numero: "VEL-AAAAAA" });
      expect(repo.transaccion).toHaveBeenCalledTimes(2);
      expect(repo.estado.eventos).toHaveLength(1);
    });

    test("dos deadlocks seguidos: CONFLICTO_REINTENTABLE y nada escrito", async () => {
      const repo = crearRepositorio({ pedidos: [avisado()] });
      const deadlock = Object.assign(new Error("Deadlock found"), { parent: { errno: 1213 } });
      repo.tx.bloquearGrupoOperacion.mockRejectedValue(deadlock);

      await expect(confirmar(repo)).rejects.toThrow("CONFLICTO_REINTENTABLE");
      expect(repo.transaccion).toHaveBeenCalledTimes(2);
      expect(repo.estado.operaciones).toEqual([]);
      expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
    });

    test("otro error de la base no se reintenta", async () => {
      const repo = crearRepositorio({ pedidos: [avisado()] });
      repo.tx.bloquearGrupoOperacion.mockRejectedValueOnce(
        Object.assign(new Error("Lock wait timeout"), { parent: { errno: 1205 } })
      );

      await expect(confirmar(repo)).rejects.toThrow("Lock wait timeout");
      expect(repo.transaccion).toHaveBeenCalledTimes(1);
    });

    test("si falla el evento de otro pedido del grupo, no queda nada: ni la aprobación ni el número", async () => {
      const repo = conGrupo(yaConfirmado());
      repo.tx.registrarEvento.mockImplementation(async (evento) => {
        if (evento.pedidoId === 2) throw new Error("falla el evento");
        repo.estado.eventos.push(evento);
      });

      await expect(confirmar(repo, compartir)).rejects.toThrow("falla el evento");
      expect(repo.estado.pedidos[0]).toMatchObject({ estadoPago: "pendiente" });
      expect(repo.estado.pedidos[0].operacionBanco).toBeUndefined();
      expect(repo.estado.eventos).toHaveLength(0);
    });

    test("un pedido que no se puede pagar no guarda el número", async () => {
      const repo = crearRepositorio({ pedidos: [avisado({ medioPago: "mercadopago" })] });

      await expect(confirmar(repo)).rejects.toThrow("PEDIDO_NO_PAGABLE");
      expect(repo.tx.guardarOperacionBanco).not.toHaveBeenCalled();
    });

    test("el aviso de la clienta no pide ni guarda número de operación", async () => {
      const repo = crearRepositorio({
        pedidos: [
          avisado({ comprobanteInformadoEn: null, expiraEn: new Date(AHORA.getTime() + HORA) }),
        ],
      });

      await expect(servicio(repo).registrarAviso(1, { origen: "cliente" })).resolves.toMatchObject({
        registrado: true,
      });
      expect(repo.tx.bloquearOperacionBanco).not.toHaveBeenCalled();
      expect(repo.tx.guardarOperacionBanco).not.toHaveBeenCalled();
    });
  });
});

describe("sinPuntosFinales", () => {
  test("saca los puntos y espacios del final", () => {
    expect(sinPuntosFinales("Pidió cancelar.")).toBe("Pidió cancelar");
    expect(sinPuntosFinales("Pidió cancelar ...")).toBe("Pidió cancelar");
    expect(sinPuntosFinales(".....")).toBe("");
    expect(sinPuntosFinales("")).toBe("");
  });

  test("no toca los puntos del medio", () => {
    expect(sinPuntosFinales("Pidió cancelar. Llamó de nuevo")).toBe("Pidió cancelar. Llamó de nuevo");
  });

  test("es lineal: las tiradas enormes de puntos no la frenan (ReDoS)", () => {
    for (const entrada of [`${".".repeat(200_000)}x`, ".".repeat(200_000)]) {
      const inicio = performance.now();
      sinPuntosFinales(entrada);
      expect(performance.now() - inicio).toBeLessThan(100);
    }
  });
});