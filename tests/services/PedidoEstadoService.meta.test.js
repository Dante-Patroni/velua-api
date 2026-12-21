const fs = require("node:fs");
const path = require("node:path");
const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");

const AHORA = new Date("2026-12-26T15:00:00.000Z");
const ENCENDIDO = Object.freeze({ habilitado: true });
const APAGADO = Object.freeze({ habilitado: false });

const pedido = (cambios = {}) => ({
  id: 7,
  numero: "VEL-ABC234",
  canal: "tienda",
  consentimientoMeta: true,
  estadoPago: "pendiente",
  estadoPedido: "nuevo",
  medioPago: "mercadopago",
  total: "17000.00",
  clienteEmail: "ana@example.com",
  clienteNombre: "Ana",
  userAgent: "Mozilla/5.0",
  expiraEn: new Date("2026-12-26T16:00:00.000Z"),
  ...cambios,
});

const APROBADO = { estado: "aprobado", pagoId: "123", metodo: "visa" };

const armar = (p = pedido(), meta = ENCENDIDO) => {
  const tx = {
    bloquearPedido: jest.fn().mockResolvedValue(p),
    actualizarEstados: jest.fn().mockResolvedValue(),
    guardarDatosPago: jest.fn().mockResolvedValue(),
    registrarEvento: jest.fn().mockResolvedValue(),
    existeEvento: jest.fn().mockResolvedValue(false),
    encolarEmail: jest.fn().mockResolvedValue(),
    encolarEventoMeta: jest.fn().mockResolvedValue(),
  };
  const repositorio = { transaccion: jest.fn((trabajo) => trabajo(tx)) };
  const servicio = new PedidoEstadoService(repositorio, () => AHORA, undefined, meta);
  return { servicio, tx };
};

describe("la aprobación encola la compra para Meta", () => {
  it("pago aprobado de la tienda: una fila con la hora de la aprobación, en la misma transacción", async () => {
    const { servicio, tx } = armar();

    const r = await servicio.registrarResultadoPago(7, APROBADO);

    expect(r.cambiado).toBe(true);
    expect(tx.encolarEventoMeta).toHaveBeenCalledTimes(1);
    expect(tx.encolarEventoMeta).toHaveBeenCalledWith({
      pedidoId: 7,
      eventTime: AHORA,
      proximoIntento: AHORA,
    });
  });

  it("si encolar falla, falla toda la aprobación y el procesador vuelve a avisar (sin pago sin evento)", async () => {
    const { servicio, tx } = armar();
    tx.encolarEventoMeta.mockRejectedValue(new Error("ERROR_DE_BASE"));

    await expect(servicio.registrarResultadoPago(7, APROBADO)).rejects.toThrow("ERROR_DE_BASE");
  });

  it("apagada: aprueba igual y no encola", async () => {
    const { servicio, tx } = armar(pedido(), APAGADO);

    const r = await servicio.registrarResultadoPago(7, APROBADO);

    expect(r.cambiado).toBe(true);
    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });

  it("sin consentimiento en el pedido: aprueba igual y no encola (C16)", async () => {
    const { servicio, tx } = armar(pedido({ consentimientoMeta: false }));

    const r = await servicio.registrarResultadoPago(7, APROBADO);

    expect(r.cambiado).toBe(true);
    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });

  it("el mismo aviso aprobado dos veces no encola de nuevo (C5)", async () => {
    const { servicio, tx } = armar(pedido({ estadoPago: "aprobado" }));

    await servicio.registrarResultadoPago(7, APROBADO);

    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });

  it("un rechazo no encola", async () => {
    const { servicio, tx } = armar();

    await servicio.registrarResultadoPago(7, { estado: "rechazado", pagoId: "9", metodo: "visa" });

    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });

  it("sin el parámetro, toma la configuración del proceso: apagada fuera de producción", async () => {
    const tx = {
      bloquearPedido: jest.fn().mockResolvedValue(pedido()),
      actualizarEstados: jest.fn(),
      guardarDatosPago: jest.fn(),
      registrarEvento: jest.fn(),
      existeEvento: jest.fn().mockResolvedValue(false),
      encolarEmail: jest.fn(),
      encolarEventoMeta: jest.fn(),
    };
    const servicio = new PedidoEstadoService({ transaccion: (t) => t(tx) }, () => AHORA);

    await servicio.registrarResultadoPago(7, APROBADO);

    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });
});

describe("estructura (C1, C3)", () => {
  const src = path.join(__dirname, "../../src");
  const leer = (archivo) => fs.readFileSync(path.join(src, archivo), "utf8");

  it("el servicio de estados nunca habla con Meta: solo encola", () => {
    const codigo = leer("services/PedidoEstadoService.js");
    expect(codigo).not.toMatch(/clienteMeta|ClienteMeta|fetch\(/);
  });

  it("toda aprobación pasa por un solo encolado, adentro de #aplicarAprobacion", () => {
    const codigo = leer("services/PedidoEstadoService.js");
    const llamadas = codigo.match(/encolarEventoMeta\(/g) ?? [];
    expect(llamadas).toHaveLength(1);
    const inicio = codigo.indexOf("async #aplicarAprobacion(");
    const fin = codigo.indexOf("\n  }\n", inicio);
    expect(codigo.indexOf("encolarEventoMeta(", inicio)).toBeLessThan(fin);
    expect(codigo.indexOf("encolarEventoMeta(", inicio)).toBeGreaterThan(inicio);
  });

  it("ningún servicio llama a tx.encolarEventoMeta salvo eventosMeta.js (la única puerta)", () => {
    const dir = path.join(src, "services");
    const archivos = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".js"));
    const conLlamada = archivos.filter((f) =>
      /tx\.encolarEventoMeta\(/.test(fs.readFileSync(path.join(dir, f), "utf8"))
    );
    expect(conLlamada).toEqual(["eventosMeta.js"]);
  });
});
