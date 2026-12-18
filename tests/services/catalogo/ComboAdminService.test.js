const { ComboAdminService } = require("../../../src/services/catalogo/ComboAdminService");
const { validarConfiguracion } = require("../../../src/services/catalogo/configuracionSet");
const { filasDeSet } = require("../../../src/services/catalogo/registroCambios");

/** Variante como la devuelve el repositorio, ya con booleanos estrictos. */
const v = (id, cambios = {}) => [
  id,
  {
    id,
    producto: `Producto ${id}`,
    variante: "100 g",
    stock: 5,
    activa: true,
    productoActivo: true,
    categoriaVisible: true,
    esSet: false,
    ...cambios,
  },
];

const repositorio = (
  leido,
  guardado = { varianteDesactivada: false, productoDespublicado: false }
) => ({
  obtener: jest.fn(async () => leido),
  reemplazar: jest.fn(async () => guardado),
});

describe("ComboAdminService.obtener", () => {
  it("variante que no es de ese producto: NO_ENCONTRADO", async () => {
    await expect(new ComboAdminService(repositorio(null)).obtener(1, 40)).rejects.toThrow(
      "NO_ENCONTRADO"
    );
  });

  it("sin partes: no es set y no está disponible", async () => {
    const r = await new ComboAdminService(
      repositorio({ partes: [], ofrecidaPor: [], variantes: new Map() })
    ).obtener(1, 40);

    expect(r).toEqual({
      varianteId: 40,
      esSet: false,
      disponible: false,
      partes: [],
      ofrecidaPor: [],
      avisos: [],
    });
  });

  it("con stock suficiente: disponible, con el stock como número (es el panel)", async () => {
    const r = await new ComboAdminService(
      repositorio({
        partes: [{ id: 7, nombre: "Jabones", cantidad: 2, orden: 1, opciones: [12, 13] }],
        ofrecidaPor: [],
        variantes: new Map([v(12, { stock: 1 }), v(13, { stock: 1 })]),
      })
    ).obtener(1, 40);

    expect(r.esSet).toBe(true);
    expect(r.disponible).toBe(true);
    expect(r.partes[0].opciones).toEqual([
      { varianteId: 12, producto: "Producto 12", variante: "100 g", stock: 1, vendible: true },
      { varianteId: 13, producto: "Producto 13", variante: "100 g", stock: 1, vendible: true },
    ]);
    expect(r.avisos).toEqual([]);
  });

  it("el stock de lo que no se vende no cuenta, y se avisa", async () => {
    const r = await new ComboAdminService(
      repositorio({
        partes: [{ id: 7, nombre: "Jabones", cantidad: 2, orden: 1, opciones: [12, 13] }],
        ofrecidaPor: [],
        variantes: new Map([v(12, { stock: 1 }), v(13, { stock: 50, activa: false })]),
      })
    ).obtener(1, 40);

    expect(r.disponible).toBe(false);
    expect(r.avisos).toEqual([
      { parteId: 7, codigo: "PARTE_SIN_STOCK_SUFICIENTE" },
      { parteId: 7, codigo: "OPCION_NO_SE_VENDE" },
    ]);
  });

  it("una opción que pasó a ser set no cuenta como vendible", async () => {
    const r = await new ComboAdminService(
      repositorio({
        partes: [{ id: 7, nombre: "Jabones", cantidad: 1, orden: 1, opciones: [12] }],
        ofrecidaPor: [],
        variantes: new Map([v(12, { esSet: true })]),
      })
    ).obtener(1, 40);

    expect(r.partes[0].opciones[0].vendible).toBe(false);
  });

  it("informa en qué sets está esta variante", async () => {
    const r = await new ComboAdminService(
      repositorio({ partes: [], ofrecidaPor: [50], variantes: new Map([v(50)]) })
    ).obtener(1, 12);

    expect(r.ofrecidaPor).toEqual([{ varianteId: 50, producto: "Producto 50", variante: "100 g" }]);
  });
});

describe("ComboAdminService.reemplazar", () => {
  const leido = { partes: [], ofrecidaPor: [], variantes: new Map() };

  it("pasa al repositorio la validación, el registro y el usuario de la sesión", async () => {
    const repo = repositorio(leido);
    const partes = [{ nombre: "Jabones", cantidad: 2, opciones: [12] }];

    await new ComboAdminService(repo).reemplazar(1, 40, partes, { usuarioId: 7 });

    expect(repo.reemplazar).toHaveBeenCalledWith({
      productoId: 1,
      varianteId: 40,
      partes,
      usuarioId: 7,
      validar: validarConfiguracion,
      filasRegistro: filasDeSet,
    });
  });

  it("sin usuario de la sesión no guarda: el registro quedaría sin autor", async () => {
    const repo = repositorio(leido);

    await expect(new ComboAdminService(repo).reemplazar(1, 40, [], {})).rejects.toThrow(
      "falta el usuario de la sesión"
    );
    expect(repo.reemplazar).not.toHaveBeenCalled();
  });

  it("variante que no es de ese producto: NO_ENCONTRADO", async () => {
    await expect(
      new ComboAdminService(repositorio(leido, false)).reemplazar(1, 40, [], { usuarioId: 7 })
    ).rejects.toThrow("NO_ENCONTRADO");
  });

  it("W9: la respuesta dice si la variante quedó inactiva y si el producto se despublicó", async () => {
    const repo = repositorio(leido, { varianteDesactivada: true, productoDespublicado: true });

    const r = await new ComboAdminService(repo).reemplazar(1, 40, [], { usuarioId: 7 });

    expect(r).toMatchObject({
      esSet: false,
      varianteDesactivada: true,
      productoDespublicado: true,
    });
  });
});
