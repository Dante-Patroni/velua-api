const { Cotizador, AVISOS, TOPE_POR_VARIANTE } = require("../../../src/services/cotizador");

/**
 * El cotizador con sets (H8-2, claude/diseno-h8-combos.md), con un repositorio
 * simulado. Un set: «Navidad», id 40, $9000, con una parte «Jabones» (id 7, elegí 2
 * entre 12, 13 y 14) y otra «Extra» (id 8, elegí 1 entre 15).
 */

const producto = (id, cambios = {}) => ({
  id,
  nombre: `Producto ${id}`,
  slug: `p-${id}`,
  activo: true,
  disponibleDesde: null,
  categoriaVisible: true,
  ...cambios,
});

const variante = (id, cambios = {}, cambiosProducto = {}) => ({
  id,
  nombre: "100 g",
  precio: "1000.00",
  precioAnterior: null,
  stock: 5,
  activa: true,
  esSet: false,
  productoId: id,
  producto: producto(id, cambiosProducto),
  ...cambios,
});

const SET = 40;
const PARTES = new Map([
  [
    SET,
    [
      { id: 7, nombre: "Jabones", cantidad: 2, opciones: new Set([12, 13, 14]) },
      { id: 8, nombre: "Extra", cantidad: 1, opciones: new Set([15]) },
    ],
  ],
]);

const base = () => [
  variante(SET, { precio: "9000.00", stock: 0, esSet: true }, { nombre: "Navidad" }),
  variante(12),
  variante(13),
  variante(14),
  variante(15),
  variante(99), // un suelto que no está en la lista
];

const repositorioCon = (variantes = base(), partes = PARTES) => ({
  buscarVariantes: jest.fn(async (ids) => variantes.filter((v) => ids.includes(v.id))),
  buscarPartesDeSets: jest.fn(
    async (ids) => new Map([...partes].filter(([id]) => ids.includes(id)))
  ),
  buscarZonaEnvio: jest.fn(async () => null),
  listarZonasEnvio: jest.fn(async () => []),
});

const ELIGE = Object.freeze([
  { parteId: 7, componentes: [12, 13] },
  { parteId: 8, componentes: [15] },
]);
const lineaSet = (cambios = {}) => ({
  varianteId: SET,
  cantidad: 1,
  elecciones: ELIGE,
  ...cambios,
});

const cotizar = (items, { variantes, partes, detalleInterno = true } = {}) => {
  const repo = repositorioCon(variantes, partes);
  return { repo, promesa: new Cotizador(repo).cotizar({ items, detalleInterno }) };
};

describe("Cotizador con sets: se vende con lo elegido", () => {
  it("cobra el precio del set y devuelve lo elegido, normalizado, con qué va adentro", async () => {
    const { promesa } = cotizar([
      lineaSet({
        elecciones: [
          { parteId: 8, componentes: [15] },
          { parteId: 7, componentes: [13, 12] },
        ],
      }),
    ]);
    const r = await promesa;

    expect(r.avisos).toEqual([]);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ varianteId: SET, precioUnitario: "9000.00", cantidad: 1 });
    expect(r.items[0].elecciones).toEqual([
      { parteId: 7, componentes: [12, 13] },
      { parteId: 8, componentes: [15] },
    ]);
    expect(r.items[0].componentes).toEqual([
      {
        parteNombre: "Jabones",
        varianteId: 12,
        producto: "Producto 12",
        variante: "100 g",
        cantidadPorSet: 1,
      },
      {
        parteNombre: "Jabones",
        varianteId: 13,
        producto: "Producto 13",
        variante: "100 g",
        cantidadPorSet: 1,
      },
      {
        parteNombre: "Extra",
        varianteId: 15,
        producto: "Producto 15",
        variante: "100 g",
        cantidadPorSet: 1,
      },
    ]);
  });

  it("se puede repetir lo elegido (2 jabones iguales)", async () => {
    const r = await cotizar([
      lineaSet({
        elecciones: [
          { parteId: 7, componentes: [12, 12] },
          { parteId: 8, componentes: [15] },
        ],
      }),
    ]).promesa;

    expect(r.items[0].componentes[0]).toMatchObject({ varianteId: 12, cantidadPorSet: 2 });
  });

  it("lee todas las variantes (líneas y elegidas) en una sola lectura (C7)", async () => {
    const { repo, promesa } = cotizar([lineaSet(), { varianteId: 99, cantidad: 1 }]);
    await promesa;

    expect(repo.buscarVariantes).toHaveBeenCalledTimes(1);
    expect([...repo.buscarVariantes.mock.calls[0][0]].sort((a, b) => a - b)).toEqual([
      12, 13, 15, 40, 99,
    ]);
  });

  it("C14 y K8: el set con stock 0 se vende si lo elegido tiene stock", async () => {
    const r = await cotizar([lineaSet()]).promesa;
    expect(r.items).toHaveLength(1);
  });

  it("los ítems comunes no cambian: sin elecciones ni componentes en la respuesta", async () => {
    const r = await cotizar([{ varianteId: 99, cantidad: 1 }]).promesa;
    expect(r.items[0]).not.toHaveProperty("elecciones");
    expect(r.items[0]).not.toHaveProperty("componentes");
  });
});

describe("Cotizador con sets: lo elegido tiene que ser lo que el set permite", () => {
  const conAviso = async (items, opciones) => {
    const r = await cotizar([...items, { varianteId: 99, cantidad: 1 }], opciones).promesa;
    expect(r.items.map((i) => i.varianteId)).toEqual([99]);
    return r.avisos;
  };

  it.each([
    [
      "C1: un producto que no está en la lista",
      [
        { parteId: 7, componentes: [12, 99] },
        { parteId: 8, componentes: [15] },
      ],
    ],
    [
      "C15: un producto de la otra parte",
      [
        { parteId: 7, componentes: [12, 15] },
        { parteId: 8, componentes: [15] },
      ],
    ],
    [
      "C2: menos de lo que la parte pide",
      [
        { parteId: 7, componentes: [12] },
        { parteId: 8, componentes: [15] },
      ],
    ],
    [
      "C2: más de lo que la parte pide (3 por el precio de 2)",
      [
        { parteId: 7, componentes: [12, 13, 14] },
        { parteId: 8, componentes: [15] },
      ],
    ],
    ["C4: falta una parte", [{ parteId: 7, componentes: [12, 13] }]],
    [
      "C4: una parte que no es de este set",
      [
        { parteId: 7, componentes: [12, 13] },
        { parteId: 9, componentes: [15] },
      ],
    ],
    [
      "C4: todas las partes y además una de otro set (revisión del #137)",
      [
        { parteId: 7, componentes: [12, 13] },
        { parteId: 8, componentes: [15] },
        { parteId: 9, componentes: [15] },
      ],
    ],
    [
      "C1: el set mismo como elegido",
      [
        { parteId: 7, componentes: [12, 40] },
        { parteId: 8, componentes: [15] },
      ],
    ],
  ])("%s: ELECCION_INVALIDA y la línea sale", async (_caso, elecciones) => {
    expect(await conAviso([lineaSet({ elecciones })])).toEqual([
      { varianteId: SET, motivo: AVISOS.ELECCION_INVALIDA, producto: "Navidad" },
    ]);
  });

  it("C4: elecciones en una variante común: ELECCION_INVALIDA", async () => {
    const r = await cotizar([
      { varianteId: 12, cantidad: 1, elecciones: ELIGE },
      { varianteId: 99, cantidad: 1 },
    ]).promesa;
    expect(r.avisos).toEqual([
      { varianteId: 12, motivo: AVISOS.ELECCION_INVALIDA, producto: "Producto 12" },
    ]);
  });

  it("un set sin elecciones sigue saliendo con SET_SIN_ELECCION", async () => {
    expect(await conAviso([{ varianteId: SET, cantidad: 1 }])).toEqual([
      { varianteId: SET, motivo: AVISOS.SET_SIN_ELECCION, producto: "Navidad" },
    ]);
  });

  it("un set cuya configuración ya no existe (carrito viejo): ELECCION_INVALIDA", async () => {
    expect(await conAviso([lineaSet()], { partes: new Map() })).toEqual([
      { varianteId: SET, motivo: AVISOS.ELECCION_INVALIDA, producto: "Navidad" },
    ]);
  });

  it.each([
    ["C5: componente como texto", [{ parteId: 7, componentes: ["12", 13] }]],
    [
      "C5: parteId repetido",
      [
        { parteId: 7, componentes: [12] },
        { parteId: 7, componentes: [13] },
      ],
    ],
    ["C5: un campo de más", [{ parteId: 7, componentes: [12, 13], precio: 1 }]],
    ["C5: más de 10 en una parte", [{ parteId: 7, componentes: Array(11).fill(12) }]],
    ["C5: una lista vacía", []],
    ["C5: no es una lista", { parteId: 7 }],
  ])("%s: DATOS_INVALIDOS", async (_caso, elecciones) => {
    await expect(cotizar([lineaSet({ elecciones })]).promesa).rejects.toThrow("DATOS_INVALIDOS");
  });
});

describe("Cotizador con sets: lo elegido se tiene que poder vender (C6, C12)", () => {
  const conComponente = (cambios, cambiosProducto = {}) =>
    base().map((v) => (v.id === 13 ? variante(13, cambios, cambiosProducto) : v));

  it.each([
    ["de un producto despublicado", {}, { activo: false }],
    ["inactivo", { activa: false }, {}],
    ["de una categoría oculta", {}, { categoriaVisible: false }],
    ["próximamente", {}, { disponibleDesde: "2099-01-01" }],
    ["que es un set (C12)", { esSet: true }, {}],
  ])("un elegido %s: COMPONENTE_NO_DISPONIBLE", async (_caso, cambios, cambiosProducto) => {
    const r = await cotizar([lineaSet(), { varianteId: 99, cantidad: 1 }], {
      variantes: conComponente(cambios, cambiosProducto),
    }).promesa;
    expect(r.avisos).toEqual([
      { varianteId: SET, motivo: AVISOS.COMPONENTE_NO_DISPONIBLE, producto: "Navidad" },
    ]);
  });

  it("K8: un set en su propia lista no se vende ni se descuenta a sí mismo (revisión del #137)", async () => {
    // La configuración lo impide (H8-1); acá el repositorio falso lo trae igual.
    const consigo = new Map([
      [
        SET,
        [
          { id: 7, nombre: "Jabones", cantidad: 2, opciones: new Set([12, SET]) },
          { id: 8, nombre: "Extra", cantidad: 1, opciones: new Set([15]) },
        ],
      ],
    ]);
    const elecciones = [
      { parteId: 7, componentes: [12, SET] },
      { parteId: 8, componentes: [15] },
    ];
    const r = await cotizar([lineaSet({ elecciones }), { varianteId: 99, cantidad: 1 }], {
      partes: consigo,
    }).promesa;
    expect(r.items.map((i) => i.varianteId)).toEqual([99]);
    expect(r.avisos).toEqual([
      { varianteId: SET, motivo: AVISOS.COMPONENTE_NO_DISPONIBLE, producto: "Navidad" },
    ]);
  });

  it("sin sesión, un elegido que no se vende da ELECCION_INVALIDA: no distingue qué está oculto (revisión del #137)", async () => {
    const oculto = conComponente({}, { activo: false });
    const r = await cotizar([lineaSet(), { varianteId: 99, cantidad: 1 }], {
      variantes: oculto,
      detalleInterno: false,
    }).promesa;
    const fuera = await cotizar(
      [
        lineaSet({
          elecciones: [
            { parteId: 7, componentes: [12, 99] },
            { parteId: 8, componentes: [15] },
          ],
        }),
        { varianteId: 99, cantidad: 1 },
      ],
      { detalleInterno: false }
    ).promesa;
    expect(r.avisos).toEqual([
      { varianteId: SET, motivo: AVISOS.ELECCION_INVALIDA, producto: "Navidad" },
    ]);
    expect(r.avisos).toEqual(fuera.avisos);
  });

  it("un elegido que no existe: COMPONENTE_NO_DISPONIBLE", async () => {
    const r = await cotizar([lineaSet(), { varianteId: 99, cantidad: 1 }], {
      variantes: base().filter((v) => v.id !== 13),
    }).promesa;
    expect(r.avisos[0].motivo).toBe(AVISOS.COMPONENTE_NO_DISPONIBLE);
  });

  it.each([
    ["esSet", { esSet: 0 }, {}],
    ["la categoría", {}, { categoriaVisible: 1 }],
    ["la fecha", {}, { disponibleDesde: undefined }],
  ])(
    "un dato de un elegido que no llegó bien (%s): DATOS_DE_VENTA_INCOMPLETOS",
    async (_c, cambios, cambiosProducto) => {
      await expect(
        cotizar([lineaSet()], { variantes: conComponente(cambios, cambiosProducto) }).promesa
      ).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
    }
  );
});

describe("Cotizador con sets: stock y topes sumados en todo el carrito (C3, C8, K6)", () => {
  const conStock = (stocks) =>
    base().map((v) => (stocks[v.id] !== undefined ? { ...v, stock: stocks[v.id] } : v));

  it("C3: repetir más allá del stock ajusta la cantidad de sets", async () => {
    // Cada set lleva 2 del 12; con 5 alcanza para 2 sets.
    const r = await cotizar([
      lineaSet({
        cantidad: 3,
        elecciones: [
          { parteId: 7, componentes: [12, 12] },
          { parteId: 8, componentes: [15] },
        ],
      }),
    ]).promesa;
    expect(r.items[0].cantidad).toBe(2);
    expect(r.avisos).toEqual([
      {
        varianteId: SET,
        motivo: AVISOS.AJUSTADO_POR_STOCK,
        producto: "Navidad",
        pedida: 3,
        disponible: 2,
      },
    ]);
  });

  it("sin stock de un elegido: SIN_STOCK y la línea sale", async () => {
    const r = await cotizar([lineaSet(), { varianteId: 99, cantidad: 1 }], {
      variantes: conStock({ 15: 0 }),
    }).promesa;
    expect(r.avisos).toEqual([{ varianteId: SET, motivo: AVISOS.SIN_STOCK, producto: "Navidad" }]);
  });

  it("el stock se reparte: un suelto después de un set ve lo que quedó", async () => {
    // 12 tiene 5: el set usa 2 (2 sets × 1), el suelto pide 5 y le quedan 3.
    const r = await cotizar([lineaSet({ cantidad: 2 }), { varianteId: 12, cantidad: 5 }]).promesa;
    const suelto = r.items.find((i) => i.varianteId === 12);
    expect(suelto.cantidad).toBe(3);
    expect(r.avisos).toContainEqual({
      varianteId: 12,
      motivo: AVISOS.AJUSTADO_POR_STOCK,
      producto: "Producto 12",
      pedida: 5,
      disponible: 3,
    });
  });

  it("C8: el tope cuenta las unidades sueltas más las de los sets", async () => {
    const r = await cotizar([{ varianteId: 15, cantidad: 8 }, lineaSet({ cantidad: 5 })], {
      variantes: conStock({ 12: 50, 13: 50, 15: 50 }),
    }).promesa;
    // 15: 8 sueltos; el tope deja 2 más, o sea 2 sets.
    expect(r.items.find((i) => i.varianteId === SET).cantidad).toBe(TOPE_POR_VARIANTE - 8);
    expect(r.avisos).toContainEqual({
      varianteId: SET,
      motivo: AVISOS.AJUSTADO_POR_TOPE,
      producto: "Navidad",
      pedida: 5,
      maximo: TOPE_POR_VARIANTE,
    });
  });

  it("K6: el tope del set se suma en todas sus líneas", async () => {
    const otra = [
      { parteId: 7, componentes: [13, 14] },
      { parteId: 8, componentes: [15] },
    ];
    const r = await cotizar(
      [
        lineaSet({
          cantidad: 6,
          elecciones: [
            { parteId: 7, componentes: [12, 14] },
            { parteId: 8, componentes: [15] },
          ],
        }),
        lineaSet({ cantidad: 6, elecciones: otra }),
      ],
      { variantes: conStock({ 12: 50, 13: 50, 14: 50, 15: 50 }) }
    ).promesa;
    // 15 va en los dos: con el tope de 10 por producto, 6 + 4.
    expect(r.items.map((i) => i.cantidad)).toEqual([6, 4]);
  });

  it("K6: el tope del set vale aunque cada producto elegido esté por debajo del suyo", async () => {
    const unaParte = new Map([
      [SET, [{ id: 7, nombre: "Jabones", cantidad: 1, opciones: new Set([12, 13]) }]],
    ]);
    const r = await cotizar(
      [
        lineaSet({ cantidad: 6, elecciones: [{ parteId: 7, componentes: [12] }] }),
        lineaSet({ cantidad: 6, elecciones: [{ parteId: 7, componentes: [13] }] }),
      ],
      { variantes: conStock({ 12: 50, 13: 50 }), partes: unaParte }
    ).promesa;
    // 12 y 13 van en 6 cada uno (por debajo de 10), pero el set suma 12: el segundo, 4.
    expect(r.items.map((i) => i.cantidad)).toEqual([6, 4]);
    expect(r.avisos).toContainEqual({
      varianteId: SET,
      motivo: AVISOS.AJUSTADO_POR_TOPE,
      producto: "Navidad",
      pedida: 6,
      maximo: TOPE_POR_VARIANTE,
    });
  });

  it("K6: dos líneas del mismo set con la misma elección (en otro orden) son la misma línea: DATOS_INVALIDOS", async () => {
    const mismaEnOtroOrden = [
      { parteId: 8, componentes: [15] },
      { parteId: 7, componentes: [13, 12] },
    ];
    await expect(
      cotizar([lineaSet(), lineaSet({ elecciones: mismaEnOtroOrden })]).promesa
    ).rejects.toThrow("DATOS_INVALIDOS");
  });

  it("K6: dos líneas del mismo set con elecciones distintas valen", async () => {
    const otra = [
      { parteId: 7, componentes: [13, 14] },
      { parteId: 8, componentes: [15] },
    ];
    const r = await cotizar([lineaSet(), lineaSet({ elecciones: otra })]).promesa;
    expect(r.items).toHaveLength(2);
  });
});
