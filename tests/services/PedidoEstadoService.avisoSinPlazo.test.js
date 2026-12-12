const { PedidoEstadoService } = require("../../src/services/PedidoEstadoService");
const { plazosTransferencia } = require("../../src/config/transferencia");

/**
 * «Ya transferí» sobre un pedido sin plazo (revisión del mentor del 12/12, AT3).
 * Las ventas del panel no vencen: el aviso de la compradora no puede ponerles un
 * vencimiento, porque al pasar quedarían como «aviso vencido» y empujarían a
 * cancelar una venta ya entregada (y a reponer stock que no existe).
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

/** Venta del panel por transferencia, sin plazo. */
const ventaPanel = (cambios = {}) =>
  pedido({ canal: "panel", medioPago: "transferencia", expiraEn: null, ...cambios });

let antes;
beforeEach(() => {
  antes = process.env.EMAIL_AVISOS;
  process.env.EMAIL_AVISOS = "duena@velua.test";
});
afterEach(() => {
  if (antes === undefined) delete process.env.EMAIL_AVISOS;
  else process.env.EMAIL_AVISOS = antes;
});

describe("aviso sobre un pedido sin plazo", () => {
  it.each(["cliente", "panel"])(
    "con origen %s, el aviso se registra y el pedido sigue sin plazo",
    async (origen) => {
      const repo = crearRepositorio(ventaPanel());

      const r = await servicio(repo).registrarAviso(1, {
        origen,
        usuarioId: origen === "panel" ? 7 : null,
      });

      expect(r).toEqual({ registrado: true, numero: "VEL-TV89DE" });
      expect(repo.estado.pedido.comprobanteInformadoEn).toEqual(AHORA);
      expect(repo.estado.pedido.expiraEn).toBeNull();
      expect(repo.tx.guardarAviso).toHaveBeenCalledWith(1, AHORA, null);
    }
  );

  it("la dueña recibe el aviso de la compradora igual: le sirve para mirar el banco", async () => {
    const repo = crearRepositorio(ventaPanel());

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(repo.estado.emails.map((e) => e.tipo)).toEqual(["aviso_transferencia_informada"]);
  });

  it("mucho después del aviso no queda como aviso vencido ni vencido", async () => {
    const repo = crearRepositorio(ventaPanel());
    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    const despues = new PedidoEstadoService(repo, () => enHoras(24 * 365));
    const r = await despues.cancelarVencido(1);

    expect(r).toEqual(expect.objectContaining({ cancelado: false }));
    expect(repo.estado.pedido.estadoPedido).toBe("nuevo");
    expect(repo.estado.pedido.expiraEn).toBeNull();
  });
});

describe("aviso sobre un pedido de la tienda (sin cambios)", () => {
  it("extiende el plazo a PLAZO_AVISO_HORAS desde el aviso", async () => {
    const repo = crearRepositorio(pedido({ medioPago: "transferencia", expiraEn: enHoras(1) }));

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(repo.estado.pedido.expiraEn).toEqual(enHoras(plazosTransferencia.avisoHoras));
  });

  it("nunca acorta una reserva más larga que el plazo del aviso", async () => {
    const largo = enHoras(plazosTransferencia.avisoHoras + 5);
    const repo = crearRepositorio(pedido({ medioPago: "transferencia", expiraEn: largo }));

    await servicio(repo).registrarAviso(1, { origen: "cliente" });

    expect(repo.estado.pedido.expiraEn).toEqual(largo);
  });
});
