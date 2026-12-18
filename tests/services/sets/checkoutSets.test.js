const { CheckoutService } = require("../../../src/services/CheckoutService");

/**
 * El checkout con sets (H8-2): descuenta lo elegido y nunca el set (K8, C14), en un
 * solo orden de variante, y congela lo elegido en el pedido (K1).
 */
const AHORA = new Date("2026-12-17T15:00:00.000Z");

const variante = (id, cambios = {}) => ({
  id,
  nombre: "100 g",
  sku: `SKU-${id}`,
  precio: "1000.00",
  precioAnterior: null,
  stock: 5,
  activa: true,
  esSet: false,
  productoId: id,
  producto: {
    id,
    nombre: `Producto ${id}`,
    slug: `p-${id}`,
    activo: true,
    disponibleDesde: null,
    categoriaVisible: true,
  },
  ...cambios,
});

const PARTES = new Map([
  [
    40,
    [
      { id: 7, nombre: "Jabones", cantidad: 2, opciones: new Set([12, 13]) },
      { id: 8, nombre: "Extra", cantidad: 1, opciones: new Set([15]) },
    ],
  ],
]);

const crearRepositorio = () => {
  const estado = {
    variantes: [
      variante(40, { precio: "9000.00", stock: 0, esSet: true }),
      variante(12),
      variante(13),
      variante(15),
    ],
    items: [],
    pedidos: [],
  };
  const tx = {
    buscarVariantes: jest.fn(async (ids) =>
      estado.variantes.filter((v) => ids.includes(v.id)).map((v) => structuredClone(v))
    ),
    buscarPartesDeSets: jest.fn(async () => PARTES),
    buscarZonaEnvio: jest.fn(async () => null),
    listarZonasEnvio: jest.fn(async () => []),
    descontarStock: jest.fn(async (id, cantidad) => {
      const v = estado.variantes.find((x) => x.id === id);
      if (!v || v.stock < cantidad) throw new Error("STOCK_INSUFICIENTE");
      v.stock -= cantidad;
    }),
    existeNumero: jest.fn(async () => false),
    crearPedido: jest.fn(async (datos) => {
      const pedido = { id: 1, ...datos };
      estado.pedidos.push(pedido);
      return pedido;
    }),
    crearItems: jest.fn(async (items) => estado.items.push(...items)),
    registrarEvento: jest.fn(async () => {}),
    encolarEmail: jest.fn(async () => {}),
    tomarCupoTransferencia: jest.fn(async () => {}),
    contarTransferenciasSinPagar: jest.fn(async () => 0),
  };
  return { estado, tx, transaccion: jest.fn(async (trabajo) => trabajo(tx)) };
};

const entrada = (items, totalEsperado) => ({
  items,
  cliente: { nombre: "Lucía", email: "lucia@ejemplo.test", telefono: "358 412-3344" },
  entrega: { metodo: "retiro" },
  medioPago: "mercadopago",
  totalEsperado,
});

const ELIGE = [
  { parteId: 7, componentes: [12, 12] },
  { parteId: 8, componentes: [15] },
];

describe("checkout con sets", () => {
  it("descuenta lo elegido (2 sets: 4 del 12 y 2 del 15) y nunca el set, en orden de variante", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);

    await servicio.crearPedido(
      entrada([{ varianteId: 40, cantidad: 2, elecciones: ELIGE }], "18000.00")
    );

    expect(repo.tx.descontarStock.mock.calls).toEqual([
      [12, 4],
      [15, 2],
    ]);
    expect(repo.estado.variantes.find((v) => v.id === 40).stock).toBe(0);
  });

  it("suma un suelto y el mismo producto dentro del set en un solo descuento", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);

    await servicio.crearPedido(
      entrada(
        [
          { varianteId: 15, cantidad: 1 },
          { varianteId: 40, cantidad: 1, elecciones: ELIGE },
        ],
        "10000.00"
      )
    );

    expect(repo.tx.descontarStock.mock.calls).toEqual([
      [12, 2],
      [15, 2],
    ]);
  });

  it("H8-3: el mail de la clienta lleva lo elegido debajo del set; el ítem común, como antes", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);

    await servicio.crearPedido(
      entrada(
        [
          { varianteId: 15, cantidad: 1 },
          { varianteId: 40, cantidad: 1, elecciones: ELIGE },
        ],
        "10000.00"
      )
    );

    const mail = repo.tx.encolarEmail.mock.calls
      .map(([m]) => m)
      .find((m) => m.tipo === "pedido_recibido");
    const [suelto, set] = mail.datos.items;
    expect(suelto).not.toHaveProperty("componentes");
    expect(set.componentes).toEqual([
      { parte: "Jabones", producto: "Producto 12", variante: "100 g", cantidadPorSet: 2 },
      { parte: "Extra", producto: "Producto 15", variante: "100 g", cantidadPorSet: 1 },
    ]);
  });

  it("congela lo elegido en el ítem del set (K1); el ítem común va con esCombo false", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);

    await servicio.crearPedido(
      entrada(
        [
          { varianteId: 13, cantidad: 1 },
          { varianteId: 40, cantidad: 1, elecciones: ELIGE },
        ],
        "10000.00"
      )
    );

    const [comun, set] = [...repo.estado.items].sort((a, b) => a.varianteId - b.varianteId);
    expect(comun).toMatchObject({ varianteId: 13, esCombo: false });
    expect(comun).not.toHaveProperty("componentes");
    expect(set).toMatchObject({
      varianteId: 40,
      esCombo: true,
      precioUnitario: "9000.00",
      cantidad: 1,
    });
    expect(set.componentes).toEqual([
      {
        parteNombre: "Jabones",
        varianteId: 12,
        nombreProducto: "Producto 12",
        nombreVariante: "100 g",
        cantidadPorSet: 2,
      },
      {
        parteNombre: "Extra",
        varianteId: 15,
        nombreProducto: "Producto 15",
        nombreVariante: "100 g",
        cantidadPorSet: 1,
      },
    ]);
  });

  it("una elección que no corresponde no crea nada: CARRITO_DESACTUALIZADO", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);
    const mala = [
      { parteId: 7, componentes: [12, 15] },
      { parteId: 8, componentes: [15] },
    ];

    await expect(
      servicio.crearPedido(
        entrada(
          [
            { varianteId: 13, cantidad: 1 },
            { varianteId: 40, cantidad: 1, elecciones: mala },
          ],
          "10000.00"
        )
      )
    ).rejects.toThrow("CARRITO_DESACTUALIZADO");
    expect(repo.tx.descontarStock).not.toHaveBeenCalled();
    expect(repo.estado.pedidos).toHaveLength(0);
  });

  it("lee la configuración del set dentro de la transacción, después de bloquear las variantes", async () => {
    const repo = crearRepositorio();
    const servicio = new CheckoutService(repo, {}, () => AHORA);

    await servicio.crearPedido(
      entrada([{ varianteId: 40, cantidad: 1, elecciones: ELIGE }], "9000.00")
    );

    const orden = (fn) => fn.mock.invocationCallOrder[0];
    expect(orden(repo.tx.buscarVariantes)).toBeLessThan(orden(repo.tx.buscarPartesDeSets));
  });
});
