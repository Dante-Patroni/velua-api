const CatalogoService = require("../../../src/services/CatalogoService");

/**
 * El catálogo con sets (H8-3, claude/diseno-h8-3-mostrar-sets.md), con un repositorio
 * simulado. Lo que se vende y lo que se oculta lo filtra el repositorio (Y1, probado con
 * MySQL en scripts/probar-catalogo-sets.js); acá, qué hace el servicio con eso.
 */
const HOY = "2026-12-17";
const SET = 40;

const variante = (id, cambios = {}) => ({
  id,
  nombre: "100 g",
  sku: null,
  precio: "1000.00",
  precioAnterior: null,
  stock: 5,
  ...cambios,
});

const producto = (variantes) => ({
  id: 1,
  nombre: "Set Navidad",
  slug: "set-navidad",
  descripcionCorta: null,
  descripcion: null,
  ingredientes: null,
  modoUso: null,
  destacado: false,
  disponibleDesde: null,
  categoria: { id: 3, nombre: "Sets", slug: "sets", descripcion: null, imagenUrl: null },
  variantes,
  imagenes: [],
});

const FOTO_12 = {
  url: "https://res.cloudinary.com/demo/image/upload/v1/velua/12.png",
  alt: "Jabón 12",
};
const opcion = (id, stock, imagen = id === 12 ? FOTO_12 : null) => ({
  id,
  producto: `Jabón ${id}`,
  variante: "100 g",
  stock,
  imagen,
});

/** Elegí 2 jabones entre 12 y 13, y 1 extra (15). */
const partes = ({ s12 = 5, s13 = 5, s15 = 5 } = {}) => [
  { id: 7, nombre: "Jabones", cantidad: 2, opciones: [opcion(12, s12), opcion(13, s13)] },
  { id: 8, nombre: "Extra", cantidad: 1, opciones: [opcion(15, s15)] },
];

const armar = (filas, sets = new Map([[SET, partes()]])) => {
  const repositorio = {
    listarProductos: jest.fn(async () => ({ filas, total: filas.length })),
    obtenerProductoPorSlug: jest.fn(async () => filas[0]),
    buscarSetsPublicos: jest.fn(async () => sets),
  };
  return { repositorio, servicio: new CatalogoService(repositorio, { hoy: () => HOY }) };
};

describe("Catálogo con sets: la ficha", () => {
  it("el set trae sus partes y opciones, y hay stock si se puede armar aunque el suyo sea 0 (K8)", async () => {
    const { servicio, repositorio } = armar([producto([variante(SET, { stock: 0 })])]);

    const ficha = await servicio.obtenerProductoPorSlug("set-navidad");

    expect(repositorio.buscarSetsPublicos).toHaveBeenCalledWith([SET], HOY);
    expect(ficha.variantes[0]).toEqual({
      id: SET,
      nombre: "100 g",
      sku: null,
      precio: "1000.00",
      precioAnterior: null,
      hayStock: true,
      esSet: true,
      partes: [
        {
          id: 7,
          nombre: "Jabones",
          cantidad: 2,
          opciones: [
            {
              varianteId: 12,
              producto: "Jabón 12",
              variante: "100 g",
              hayStock: true,
              imagen: FOTO_12,
            },
            {
              varianteId: 13,
              producto: "Jabón 13",
              variante: "100 g",
              hayStock: true,
              imagen: null,
            },
          ],
        },
        {
          id: 8,
          nombre: "Extra",
          cantidad: 1,
          opciones: [
            {
              varianteId: 15,
              producto: "Jabón 15",
              variante: "100 g",
              hayStock: true,
              imagen: null,
            },
          ],
        },
      ],
    });
  });

  it("K5: claves exactas de la parte y de la opción; el número de stock no sale", async () => {
    const { servicio } = armar([producto([variante(SET, { stock: 0 })])]);

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(Object.keys(v).sort()).toEqual(
      ["esSet", "hayStock", "id", "nombre", "partes", "precio", "precioAnterior", "sku"].sort()
    );
    expect(Object.keys(v.partes[0]).sort()).toEqual(["cantidad", "id", "nombre", "opciones"]);
    expect(Object.keys(v.partes[0].opciones[0]).sort()).toEqual(
      ["hayStock", "imagen", "producto", "variante", "varianteId"].sort()
    );
    expect(JSON.stringify(v)).not.toMatch(/stock"?\s*:\s*\d/i);
  });

  it("F2: la foto de la opción lleva solo url y alt, aunque el repositorio traiga más", async () => {
    const conDeMas = { ...FOTO_12, public_id: "velua/12", orden: 1, productoId: 9 };
    const { servicio } = armar(
      [producto([variante(SET, { stock: 0 })])],
      new Map([
        [SET, [{ id: 7, nombre: "Jabones", cantidad: 1, opciones: [opcion(12, 5, conDeMas)] }]],
      ])
    );

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v.partes[0].opciones[0].imagen).toEqual(FOTO_12);
    expect(JSON.stringify(v)).not.toMatch(/public_id|publicId/);
  });

  it("F2: una foto sin alt sale con alt null, y sin foto, imagen null", async () => {
    const { servicio } = armar(
      [producto([variante(SET, { stock: 0 })])],
      new Map([
        [
          SET,
          [
            {
              id: 7,
              nombre: "Jabones",
              cantidad: 1,
              opciones: [opcion(12, 5, { url: FOTO_12.url }), opcion(13, 5, null)],
            },
          ],
        ],
      ])
    );

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v.partes[0].opciones.map((o) => o.imagen)).toEqual([
      { url: FOTO_12.url, alt: null },
      null,
    ]);
  });

  it.each([
    ["se repite lo que hay: 2 de uno solo con stock 2", { s12: 2, s13: 0 }, true],
    ["no alcanza: 1 de cada uno, pero la parte pide 2 y solo hay 1", { s12: 1, s13: 0 }, false],
    ["sumando opciones: 1 y 1", { s12: 1, s13: 1 }, true],
    ["sin el extra", { s15: 0 }, false],
    ["un stock negativo no resta: -1 y 2 alcanzan para 2", { s12: -1, s13: 2 }, true],
  ])("hayStock del set: %s", async (_caso, stocks, esperado) => {
    const { servicio } = armar(
      [producto([variante(SET, { stock: 0 })])],
      new Map([[SET, partes(stocks)]])
    );

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v.hayStock).toBe(esperado);
  });

  it("C17: una parte sin opciones que se vendan: el set no se puede armar", async () => {
    const sinOpciones = [{ id: 7, nombre: "Jabones", cantidad: 2, opciones: [] }];
    const { servicio } = armar(
      [producto([variante(SET, { stock: 0 })])],
      new Map([[SET, sinOpciones]])
    );

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v).toMatchObject({ hayStock: false, esSet: true });
    expect(v.partes[0].opciones).toEqual([]);
  });

  it("un set cuyas partes no vinieron (sin filas en la base) no se puede armar", async () => {
    const { servicio } = armar([producto([variante(SET, { stock: 0 })])], new Map([[SET, []]]));

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v).toMatchObject({ hayStock: false, esSet: true, partes: [] });
  });

  it("el stock propio del set no cuenta: con stock 50 y nada para armar, no hay", async () => {
    const { servicio } = armar(
      [producto([variante(SET, { stock: 50 })])],
      new Map([[SET, partes({ s15: 0 })]])
    );

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v.hayStock).toBe(false);
  });

  it("una variante común sigue igual: su stock, sin partes", async () => {
    const { servicio } = armar([producto([variante(99, { stock: 0 })])], new Map());

    const [v] = (await servicio.obtenerProductoPorSlug("set-navidad")).variantes;

    expect(v).toMatchObject({ hayStock: false, esSet: false, partes: [] });
  });

  it("un día para todo: la ficha y los sets usan el mismo hoy", async () => {
    const hoy = jest.fn(() => HOY);
    const repositorio = {
      obtenerProductoPorSlug: jest.fn(async () => producto([variante(SET, { stock: 0 })])),
      buscarSetsPublicos: jest.fn(async () => new Map()),
    };

    await new CatalogoService(repositorio, { hoy }).obtenerProductoPorSlug("set-navidad");

    expect(hoy).toHaveBeenCalledTimes(1);
  });
});

describe("Catálogo con sets: la grilla (Y7, Y8)", () => {
  it("un set que se puede armar sale con stock, aunque su variante tenga 0", async () => {
    const { servicio } = armar([producto([variante(SET, { stock: 0 })])]);

    const { datos } = await servicio.listarProductos();

    expect(datos[0].hayStock).toBe(true);
  });

  it("un set que no se puede armar sale sin stock", async () => {
    const { servicio } = armar(
      [producto([variante(SET, { stock: 0 })])],
      new Map([[SET, partes({ s15: 0 })]])
    );

    const { datos } = await servicio.listarProductos();

    expect(datos[0].hayStock).toBe(false);
  });

  it("Y8: una sola llamada por página, con todas las variantes y el día de la grilla", async () => {
    const otro = { ...producto([variante(20), variante(21)]), id: 2 };
    const { servicio, repositorio } = armar([producto([variante(SET, { stock: 0 })]), otro]);

    await servicio.listarProductos();

    expect(repositorio.buscarSetsPublicos).toHaveBeenCalledTimes(1);
    expect(repositorio.buscarSetsPublicos).toHaveBeenCalledWith([SET, 20, 21], HOY);
  });

  it("una página vacía no consulta los sets", async () => {
    const { servicio, repositorio } = armar([]);

    await servicio.listarProductos();

    expect(repositorio.buscarSetsPublicos).not.toHaveBeenCalled();
  });
});
