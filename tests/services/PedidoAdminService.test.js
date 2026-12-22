const { PedidoAdminService } = require("../../src/services/PedidoAdminService");

const CREADO = new Date("2026-10-20T23:20:24.000Z");
const AHORA = new Date("2026-10-25T12:00:00.000Z");
const HORA = 60 * 60 * 1000;

/** Servicio con el reloj fijo en AHORA. */
const servicio = (repositorio) => new PedidoAdminService(repositorio, () => AHORA);

/** Pedido tal como lo devuelve el repositorio, con ítems y eventos. */
const PEDIDO = {
  id: 7,
  numero: "VEL-ABC234",
  canal: "tienda",
  creadoEn: CREADO,
  clienteNombre: "Ana Pérez",
  clienteEmail: "ana@example.com",
  clienteTelefono: "3584000000",
  clienteDocumento: "30111222",
  metodoEntrega: "envio",
  zonaEnvioId: 2,
  zonaEnvio: { id: 2, nombre: "Río Cuarto" },
  direccionCalle: "Av. Colón",
  direccionNumero: "1250",
  direccionExtra: null,
  direccionCiudad: "Río Cuarto",
  direccionProvincia: "Córdoba",
  direccionCp: "5800",
  subtotal: "17000.00",
  descuentoCupon: "0.00",
  ajustePago: "1700.00",
  costoEnvio: "2000.00",
  total: "17300.00",
  estadoPago: "aprobado",
  estadoPedido: "nuevo",
  medioPago: "transferencia",
  mpPreferenceId: "pref-interna",
  mpPaymentId: null,
  mpMetodo: null,
  expiraEn: null,
  comprobanteInformadoEn: CREADO,
  seguimiento: null,
  notasCliente: "Tocar timbre",
  notasInternas: null,
  // Lo calcula la consulta del listado (sqlPedidoInconsistente): 0 o 1.
  inconsistente: 0,
  items: [
    {
      id: 1,
      varianteId: 3,
      nombreProducto: "Éclat Noir",
      nombreVariante: "100 g",
      sku: "EN-100",
      precioUnitario: "8500.00",
      cantidad: 2,
      subtotal: "17000.00",
      esCombo: false,
      componentes: [],
    },
  ],
  eventos: [
    {
      id: 1,
      campo: "pago",
      estadoAnterior: null,
      estadoNuevo: "pendiente",
      origen: "checkout",
      usuarioId: null,
      detalle: null,
      creadoEn: CREADO,
    },
  ],
};

/**
 * @description Repositorio falso con un solo pedido.
 * @returns {Object} Repositorio con listarParaPanel y buscarParaPanel.
 */
const crearRepositorio = () => ({
  listarParaPanel: jest.fn().mockResolvedValue({ filas: [PEDIDO], total: 1 }),
  buscarParaPanel: jest.fn().mockResolvedValue(PEDIDO),
});

describe("PedidoAdminService.listar", () => {
  it("usa página 1 y 20 por página si no se piden otros", async () => {
    const repositorio = crearRepositorio();

    const r = await servicio(repositorio).listar();

    expect(repositorio.listarParaPanel).toHaveBeenCalledWith({
      estadoPago: null,
      estadoPedido: null,
      avisoVencido: false,
      ahora: AHORA,
      pagina: 1,
      limite: 20,
    });
    expect(r.meta).toEqual({ pagina: 1, limite: 20, total: 1 });
  });

  it("pasa los filtros al repositorio", async () => {
    const repositorio = crearRepositorio();

    await servicio(repositorio).listar({
      estadoPago: "pendiente",
      estadoPedido: "nuevo",
      avisoVencido: true,
      pagina: 2,
      limite: 10,
    });

    expect(repositorio.listarParaPanel).toHaveBeenCalledWith({
      estadoPago: "pendiente",
      estadoPedido: "nuevo",
      avisoVencido: true,
      ahora: AHORA,
      pagina: 2,
      limite: 10,
    });
  });

  it("la lista muestra lo mínimo: sin mail, teléfono, documento ni dirección", async () => {
    const r = await servicio(crearRepositorio()).listar();

    expect(r.datos).toEqual([
      {
        id: 7,
        numero: "VEL-ABC234",
        canal: "tienda",
        creadoEn: CREADO,
        clienteNombre: "Ana Pérez",
        total: "17300.00",
        medioPago: "transferencia",
        estadoPago: "aprobado",
        estadoPedido: "nuevo",
        metodoEntrega: "envio",
        expiraEn: null,
        avisoVencido: false,
        revisionPagoDesde: null,
        inconsistente: false,
      },
    ]);
  });

  it("el filtro y el campo usan el mismo instante del reloj", async () => {
    const repositorio = crearRepositorio();
    const reloj = jest.fn().mockReturnValueOnce(AHORA).mockReturnValue(new Date(0));

    await new PedidoAdminService(repositorio, reloj).listar({ avisoVencido: true });

    expect(reloj).toHaveBeenCalledTimes(1);
    expect(repositorio.listarParaPanel.mock.calls[0][0].ahora).toBe(AHORA);
  });
});

describe("PedidoAdminService: avisoVencido en la fila y en el detalle", () => {
  /** Pedido por transferencia, pendiente, avisado y con el plazo del aviso vencido. */
  const avisadoVencido = (cambios = {}) => ({
    ...PEDIDO,
    estadoPago: "pendiente",
    estadoPedido: "nuevo",
    comprobanteInformadoEn: new Date(AHORA.getTime() - 73 * HORA),
    expiraEn: new Date(AHORA.getTime() - HORA),
    ...cambios,
  });

  /**
   * @description Lista y detalle de un solo pedido, con el reloj en AHORA.
   * @param {Object} pedido - Pedido del repositorio.
   * @returns {Promise<{fila: Object, detalle: Object}>}
   */
  const ver = async (pedido) => {
    const repositorio = {
      listarParaPanel: jest.fn().mockResolvedValue({ filas: [pedido], total: 1 }),
      buscarParaPanel: jest.fn().mockResolvedValue(pedido),
    };
    const { datos } = await servicio(repositorio).listar();
    return { fila: datos[0], detalle: await servicio(repositorio).detalle(pedido.id) };
  };

  it("avisado, sin confirmar y con el plazo vencido: true en la fila y en el detalle", async () => {
    const { fila, detalle } = await ver(avisadoVencido());

    expect(fila.avisoVencido).toBe(true);
    expect(detalle.avisoVencido).toBe(true);
  });

  it.each([
    ["confirmado (pago aprobado)", { estadoPago: "aprobado" }],
    ["cancelado", { estadoPago: "cancelado", estadoPedido: "cancelado" }],
    ["cancelado con el pago todavía pendiente", { estadoPedido: "cancelado" }],
    ["devuelto", { estadoPago: "devuelto" }],
  ])("%s, aunque tenga aviso y el plazo vencido: false", async (_caso, cambios) => {
    const { fila, detalle } = await ver(avisadoVencido(cambios));

    expect(fila.avisoVencido).toBe(false);
    expect(detalle.avisoVencido).toBe(false);
  });

  it.each(["tienda", "panel"])(
    "el canal (%s) llega en la fila y en el detalle: el panel decide con él qué botones mostrar",
    async (canal) => {
      const { fila, detalle } = await ver(avisadoVencido({ canal }));

      expect(fila.canal).toBe(canal);
      expect(detalle.canal).toBe(canal);
    }
  );

  it("una revisión de pago pendiente llega en la fila y en el detalle", async () => {
    const desde = new Date(AHORA.getTime() - HORA);
    const { fila, detalle } = await ver(avisadoVencido({ revisionPagoDesde: desde }));

    expect(fila.revisionPagoDesde).toEqual(desde);
    expect(detalle.revisionPagoDesde).toEqual(desde);
  });

  it("sin aviso, con el plazo vencido: false (ese lo cancela el job)", async () => {
    const { fila } = await ver(avisadoVencido({ comprobanteInformadoEn: null }));

    expect(fila.avisoVencido).toBe(false);
  });
});

describe("PedidoAdminService.detalle", () => {
  it("devuelve contacto, entrega, totales con descuentos, ítems y eventos", async () => {
    const r = await servicio(crearRepositorio()).detalle(7);

    expect(r.cliente).toEqual({
      nombre: "Ana Pérez",
      email: "ana@example.com",
      telefono: "3584000000",
      documento: "30111222",
    });
    expect(r.entrega).toEqual({
      metodo: "envio",
      zona: "Río Cuarto",
      correo: null,
      direccion: {
        calle: "Av. Colón",
        numero: "1250",
        extra: null,
        ciudad: "Río Cuarto",
        provincia: "Córdoba",
        cp: "5800",
      },
      seguimiento: null,
    });
    expect(r.totales).toEqual({
      subtotal: "17000.00",
      descuentoCupon: "0.00",
      ajusteMedioPago: "1700.00",
      costoEnvio: "2000.00",
      total: "17300.00",
    });
    expect(r.items).toHaveLength(1);
    expect(r.eventos).toHaveLength(1);
  });

  it("con retiro, la dirección es null", async () => {
    const repositorio = crearRepositorio();
    repositorio.buscarParaPanel.mockResolvedValue({
      ...PEDIDO,
      metodoEntrega: "retiro",
      zonaEnvioId: null,
      zonaEnvio: null,
      direccionCalle: null,
      direccionNumero: null,
      direccionCiudad: null,
      direccionProvincia: null,
      direccionCp: null,
    });

    const r = await servicio(repositorio).detalle(7);

    expect(r.entrega).toEqual({
      metodo: "retiro",
      zona: null,
      correo: null,
      direccion: null,
      seguimiento: null,
    });
  });

  it("un envío por Correo a sucursal trae el tipo y el código de la sucursal (D5)", async () => {
    const repositorio = crearRepositorio();
    repositorio.buscarParaPanel.mockResolvedValue({
      ...PEDIDO,
      metodoEntrega: "envio",
      zonaEnvioId: null,
      zonaEnvio: null,
      envioOrigen: "correo",
      envioTipo: "sucursal",
      envioSucursal: "B0123",
      direccionCalle: null,
      direccionNumero: null,
      direccionExtra: null,
      direccionCiudad: null,
      direccionProvincia: "B",
      direccionCp: "1900",
    });

    const r = await servicio(repositorio).detalle(7);

    expect(r.entrega.zona).toBeNull();
    expect(r.entrega.correo).toEqual({ tipo: "sucursal", sucursal: "B0123" });
    expect(r.entrega.direccion).toMatchObject({ calle: null, provincia: "B", cp: "1900" });
  });

  it("un envío por zona no trae datos del Correo aunque la fila tenga basura", async () => {
    const repositorio = crearRepositorio();
    repositorio.buscarParaPanel.mockResolvedValue({
      ...PEDIDO,
      envioOrigen: "zona",
      envioTipo: "x",
    });

    const r = await servicio(repositorio).detalle(7);

    expect(r.entrega.correo).toBeNull();
  });

  it("no expone datos internos del procesador de pagos", async () => {
    const r = await servicio(crearRepositorio()).detalle(7);

    expect(JSON.stringify(r)).not.toContain("pref-interna");
  });

  it("si no existe, lanza NO_ENCONTRADO", async () => {
    const repositorio = crearRepositorio();
    repositorio.buscarParaPanel.mockResolvedValue(null);

    await expect(servicio(repositorio).detalle(999)).rejects.toThrow("NO_ENCONTRADO");
  });
});

describe("PedidoAdminService: inconsistente en la fila y en el detalle (D2)", () => {
  /**
   * @description Fila y detalle de un pedido, con el reloj en AHORA.
   * @param {Object} pedido - Pedido del repositorio.
   * @returns {Promise<{fila: Object, detalle: Object}>}
   */
  const ver = async (pedido) => {
    const repositorio = {
      listarParaPanel: jest.fn().mockResolvedValue({ filas: [pedido], total: 1 }),
      buscarParaPanel: jest.fn().mockResolvedValue(pedido),
    };
    const { datos } = await servicio(repositorio).listar();
    return { fila: datos[0], detalle: await servicio(repositorio).detalle(pedido.id) };
  };

  it("la fila lee el 1 de la consulta", async () => {
    const { fila } = await ver({ ...PEDIDO, inconsistente: 1 });
    expect(fila.inconsistente).toBe(true);
  });

  it.each([[undefined], [null], ["0"], [false], [2]])(
    "la fila falla cerrado: %s se marca para revisar",
    async (valor) => {
      const { fila } = await ver({ ...PEDIDO, inconsistente: valor });
      expect(fila.inconsistente).toBe(true);
    }
  );

  it("el detalle decide con los ítems, no con la columna de la consulta", async () => {
    const roto = {
      ...PEDIDO,
      inconsistente: 0,
      items: [{ ...PEDIDO.items[0], esCombo: true, componentes: [] }],
    };
    const { detalle } = await ver(roto);
    expect(detalle.inconsistente).toBe(true);
    expect(detalle.items[0].inconsistente).toBe(true);

    const sano = await ver({ ...PEDIDO, inconsistente: 1 });
    expect(sano.detalle.inconsistente).toBe(false);
  });
});
