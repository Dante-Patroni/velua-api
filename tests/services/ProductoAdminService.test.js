const ProductoAdminService = require("../../src/services/ProductoAdminService");

/** Sesión del panel: cada cambio de catálogo queda registrado con su usuario. */
const SESION = { usuarioId: 7 };

/**
 * Variante como la devuelve el repositorio.
 */
const varianteCruda = (cambios = {}) => ({
  id: 10,
  productoId: 1,
  nombre: "100 g",
  sku: "VEL-100",
  precio: "8500.00",
  precioAnterior: null,
  stock: 12,
  pesoGramos: 100,
  activa: 1,
  // Ya convertido por el repositorio (booleanoDeMysql).
  esSet: false,
  ...cambios,
});

/**
 * Producto como lo devuelve el repositorio, con sus campos internos.
 */
const productoCrudo = (cambios = {}) => ({
  id: 1,
  categoriaId: 4,
  nombre: "Éclat Noir",
  slug: "eclat-noir",
  descripcionCorta: "Con carbón activado",
  descripcion: "Texto largo",
  ingredientes: "Aceite de oliva",
  modoUso: "Humedecer y enjuagar",
  activo: 1,
  destacado: 0,
  creadoEn: "2026-09-01T10:00:00.000Z",
  categoria: { id: 4, nombre: "L’Essence Botanique", slug: "essence-botanique", orden: 1 },
  variantes: [varianteCruda()],
  imagenes: [{ id: 3, url: "https://cdn/a.jpg", alt: "A", orden: 0, publicId: "velua/a" }],
  ...cambios,
});

describe("ProductoAdminService", () => {
  let servicio;
  let repositorio;

  beforeEach(() => {
    repositorio = {
      listar: jest.fn(),
      buscarPorId: jest.fn().mockResolvedValue(productoCrudo()),
      existeSlug: jest.fn().mockResolvedValue(false),
      existeCategoria: jest.fn().mockResolvedValue(true),
      categoriaTieneHijas: jest.fn().mockResolvedValue(false),
      existeSku: jest.fn().mockResolvedValue(false),
      crearConVariantes: jest.fn().mockResolvedValue({ id: 1 }),
      actualizar: jest.fn().mockResolvedValue(undefined),
      crearVariante: jest.fn().mockResolvedValue({ id: 11 }),
      actualizarVariante: jest.fn().mockResolvedValue(undefined),
      cambiarEstadoProducto: jest.fn().mockResolvedValue(undefined),
    };
    servicio = new ProductoAdminService(repositorio);
  });

  describe("listar", () => {
    it("arma la grilla con los totales convertidos", async () => {
      repositorio.listar.mockResolvedValue({
        filas: [
          {
            ...productoCrudo(),
            cantidadVariantes: "2",
            precioDesde: "8500.00",
            stockTotal: "20",
            cantidadImagenes: "3",
          },
        ],
        total: 15,
      });

      const { datos, meta } = await servicio.listar({ pagina: 2, limite: 10 });

      expect(datos[0].cantidadVariantes).toBe(2);
      expect(datos[0].stockTotal).toBe(20);
      expect(datos[0].cantidadImagenes).toBe(3);
      expect(meta).toEqual({ pagina: 2, limite: 10, total: 15 });
    });

    it("conserva el precio como cadena", async () => {
      repositorio.listar.mockResolvedValue({
        filas: [{ ...productoCrudo(), precioDesde: "8500.00" }],
        total: 1,
      });

      const { datos } = await servicio.listar({});

      expect(datos[0].precioDesde).toBe("8500.00");
    });

    it("no trae variantes ni imágenes en la grilla", async () => {
      repositorio.listar.mockResolvedValue({ filas: [productoCrudo()], total: 1 });

      const { datos } = await servicio.listar({});

      expect(datos[0]).not.toHaveProperty("variantes");
      expect(datos[0]).not.toHaveProperty("imagenes");
    });
  });

  describe("obtener", () => {
    it("lanza NO_ENCONTRADO si no existe", async () => {
      repositorio.buscarPorId.mockResolvedValue(null);

      await expect(servicio.obtener(99)).rejects.toThrow("NO_ENCONTRADO");
    });

    it("el panel SÍ ve el stock real de cada variante", async () => {
      // A diferencia de la tienda, que solo expone hayStock
      const p = await servicio.obtener(1);

      expect(p.variantes[0].stock).toBe(12);
    });

    it("ve también las variantes desactivadas", async () => {
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          variantes: [varianteCruda({ id: 10, activa: 1 }), varianteCruda({ id: 11, activa: 0 })],
        })
      );

      const p = await servicio.obtener(1);

      expect(p.variantes).toHaveLength(2);
      expect(p.variantes[1].activa).toBe(false);
    });

    it("dice qué presentación es un set (para no ofrecerla como opción de otro)", async () => {
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          variantes: [varianteCruda({ id: 10, esSet: true }), varianteCruda({ id: 11 })],
        })
      );

      const p = await servicio.obtener(1);

      expect(p.variantes.map((v) => v.esSet)).toEqual([true, false]);
    });

    it.each([[undefined], [1], [null], ["true"]])(
      "esSet que no llegó como booleano (%p): DATOS_DE_VENTA_INCOMPLETOS, no pasa como «no es set»",
      async (esSet) => {
        repositorio.buscarPorId.mockResolvedValue(
          productoCrudo({ variantes: [varianteCruda({ id: 10, esSet })] })
        );

        await expect(servicio.obtener(1)).rejects.toThrow("DATOS_DE_VENTA_INCOMPLETOS");
      }
    );

    it("no filtra campos internos", async () => {
      const p = await servicio.obtener(1);

      expect(p).not.toHaveProperty("creadoEn");
      expect(p).not.toHaveProperty("categoriaId");
      expect(p.categoria).not.toHaveProperty("orden");
      expect(p.variantes[0]).not.toHaveProperty("productoId");
    });

    it("expone el id de cada imagen, que el panel necesita para borrarlas", async () => {
      const p = await servicio.obtener(1);

      expect(p.imagenes[0].id).toBe(3);
      expect(p.imagenes[0]).not.toHaveProperty("publicId");
    });
  });

  describe("crear", () => {
    const base = {
      categoriaId: 4,
      nombre: "Jabón de Prueba",
      variantes: [{ nombre: "100 g", precio: "8500", stock: 5 }],
    };

    it("rechaza un producto sin variantes", async () => {
      await expect(servicio.crear({ ...base, variantes: [] }, SESION)).rejects.toThrow(
        "SIN_VARIANTES"
      );
      expect(repositorio.crearConVariantes).not.toHaveBeenCalled();
    });

    it("rechaza una categoría que no existe, indicando el campo", async () => {
      repositorio.existeCategoria.mockResolvedValue(false);

      await expect(servicio.crear(base, SESION)).rejects.toThrow("DATOS_INVALIDOS");
      await servicio.crear(base, SESION).catch((e) => {
        expect(e.details).toHaveProperty("categoriaId");
      });
    });

    it("rechaza una categoría que tiene hijas", async () => {
      repositorio.categoriaTieneHijas.mockResolvedValue(true);

      await expect(servicio.crear(base, SESION)).rejects.toMatchObject({
        message: "DATOS_INVALIDOS",
        details: { categoriaId: expect.any(String) },
      });
      expect(repositorio.crearConVariantes).not.toHaveBeenCalled();
    });

    it("genera el slug del nombre", async () => {
      await servicio.crear({ ...base, nombre: "Soleil d’Été" }, SESION);

      expect(repositorio.crearConVariantes).toHaveBeenCalledWith(
        expect.objectContaining({ slug: "soleil-d-ete" }),
        expect.any(Array),
        7
      );
    });

    it("agrega sufijo si el slug generado está tomado", async () => {
      repositorio.existeSlug.mockImplementation(async (s) => s === "velours");

      await servicio.crear({ ...base, nombre: "Velours" }, SESION);

      expect(repositorio.crearConVariantes).toHaveBeenCalledWith(
        expect.objectContaining({ slug: "velours-2" }),
        expect.any(Array),
        7
      );
    });

    it("rechaza un slug elegido a mano que ya existe", async () => {
      repositorio.existeSlug.mockResolvedValue(true);

      await expect(servicio.crear({ ...base, slug: "eclat-noir" }, SESION)).rejects.toThrow(
        "CONFLICTO_DE_DATOS"
      );
    });

    it("normaliza los importes a dos decimales", async () => {
      await servicio.crear(
        {
          ...base,
          variantes: [{ nombre: "100 g", precio: "8500", stock: 1 }],
        },
        SESION
      );

      const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(variantes[0].precio).toBe("8500.00");
    });

    it("acepta la coma como separador decimal", async () => {
      await servicio.crear(
        {
          ...base,
          variantes: [{ nombre: "100 g", precio: "8500,75", stock: 1 }],
        },
        SESION
      );

      const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(variantes[0].precio).toBe("8500.75");
    });

    it("no pierde precisión con importes grandes", async () => {
      await servicio.crear(
        {
          ...base,
          variantes: [{ nombre: "100 g", precio: "9999999999.99", stock: 1 }],
        },
        SESION
      );

      const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(variantes[0].precio).toBe("9999999999.99");
    });

    it("rechaza un precio que no es un importe", async () => {
      await expect(
        servicio.crear(
          { ...base, variantes: [{ nombre: "A", precio: "ocho mil", stock: 1 }] },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    // Primero el tipo, después el valor (revisión del #140): antes, String(["1", "2"])
    // daba "1,2" y pasaba como $1,20.
    it.each([
      ["una lista de textos", ["1", "2"]],
      ["una lista con un número", [100]],
      ["un objeto", { valor: "100" }],
      ["un booleano", true],
      ["null", null],
    ])("rechaza un precio que es %s", async (_caso, precio) => {
      await expect(
        servicio.crear({ ...base, variantes: [{ nombre: "A", precio, stock: 1 }] }, SESION)
      ).rejects.toMatchObject({
        message: "DATOS_INVALIDOS",
        details: { "variantes[0].precio": "Tiene que ser un importe con hasta dos decimales" },
      });
      expect(repositorio.crearConVariantes).not.toHaveBeenCalled();
    });

    it("rechaza un precio anterior que es una lista", async () => {
      await expect(
        servicio.crear(
          {
            ...base,
            variantes: [{ nombre: "A", precio: "100", precioAnterior: ["1", "2"], stock: 1 }],
          },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("un precio como número sigue valiendo", async () => {
      await servicio.crear(
        { ...base, variantes: [{ nombre: "A", precio: 8500, stock: 1 }] },
        SESION
      );

      const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(variantes[0].precio).toBe("8500.00");
    });

    it("rechaza un precio con más de dos decimales", async () => {
      await expect(
        servicio.crear(
          { ...base, variantes: [{ nombre: "A", precio: "8500.123", stock: 1 }] },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza un precio anterior menor que el actual", async () => {
      // Sin esto la tienda mostraria un descuento negativo
      await expect(
        servicio.crear(
          {
            ...base,
            variantes: [{ nombre: "A", precio: "8500", precioAnterior: "8000", stock: 1 }],
          },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza un precio anterior igual al actual", async () => {
      // Es el bug del "0% OFF" que tienen las dos tiendas del rubro que miramos
      await expect(
        servicio.crear(
          {
            ...base,
            variantes: [{ nombre: "A", precio: "8500", precioAnterior: "8500.00", stock: 1 }],
          },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("acepta un precio anterior mayor", async () => {
      await servicio.crear(
        {
          ...base,
          variantes: [{ nombre: "A", precio: "8500", precioAnterior: "9900", stock: 1 }],
        },
        SESION
      );

      const [, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(variantes[0].precioAnterior).toBe("9900.00");
    });

    it("rechaza SKU repetidos en la misma carga", async () => {
      await expect(
        servicio.crear(
          {
            ...base,
            variantes: [
              { nombre: "A", precio: "1", stock: 0, sku: "IGUAL" },
              { nombre: "B", precio: "2", stock: 0, sku: "IGUAL" },
            ],
          },
          SESION
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza un stock negativo", async () => {
      await expect(
        servicio.crear({ ...base, variantes: [{ nombre: "A", precio: "1", stock: -3 }] }, SESION)
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza un stock con decimales", async () => {
      await expect(
        servicio.crear({ ...base, variantes: [{ nombre: "A", precio: "1", stock: 2.5 }] }, SESION)
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("rechaza una variante sin nombre", async () => {
      await expect(
        servicio.crear({ ...base, variantes: [{ precio: "1", stock: 1 }] }, SESION)
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("crea el producto activo y las variantes activas", async () => {
      await servicio.crear(base, SESION);

      const [producto, variantes] = repositorio.crearConVariantes.mock.calls[0];
      expect(producto.activo).toBe(true);
      expect(variantes[0].activa).toBe(true);
    });
  });

  describe("actualizar", () => {
    it("lanza NO_ENCONTRADO si no existe", async () => {
      repositorio.buscarPorId.mockResolvedValue(null);

      await expect(servicio.actualizar(99, { nombre: "X" })).rejects.toThrow("NO_ENCONTRADO");
    });

    it("cambiar el nombre NO cambia el slug", async () => {
      await servicio.actualizar(1, { nombre: "Éclat Noir Intenso" });

      const cambios = repositorio.actualizar.mock.calls[0][1];
      expect(cambios.nombre).toBe("Éclat Noir Intenso");
      expect(cambios).not.toHaveProperty("slug");
    });

    it("rechaza mover el producto a una categoría inexistente", async () => {
      repositorio.existeCategoria.mockResolvedValue(false);

      await expect(servicio.actualizar(1, { categoriaId: 99 })).rejects.toThrow("DATOS_INVALIDOS");
      expect(repositorio.actualizar).not.toHaveBeenCalled();
    });

    it("rechaza mover el producto a una categoría que tiene hijas", async () => {
      repositorio.categoriaTieneHijas.mockResolvedValue(true);

      await expect(servicio.actualizar(1, { categoriaId: 99 })).rejects.toMatchObject({
        message: "DATOS_INVALIDOS",
        details: { categoriaId: expect.any(String) },
      });
      expect(repositorio.actualizar).not.toHaveBeenCalled();
    });

    it("no escribe nada si no hay cambios", async () => {
      await servicio.actualizar(1, {});

      expect(repositorio.actualizar).not.toHaveBeenCalled();
    });

    it("guardar el mismo slug no dispara verificación", async () => {
      await servicio.actualizar(1, { slug: "eclat-noir" });

      expect(repositorio.existeSlug).not.toHaveBeenCalled();
    });
  });

  describe("cambiarEstado", () => {
    it("despublica un producto activo", async () => {
      await servicio.cambiarEstado(1, false, SESION);

      expect(repositorio.cambiarEstadoProducto).toHaveBeenCalledWith(1, false, 7);
    });

    it("no escribe si el estado ya es el pedido", async () => {
      repositorio.buscarPorId.mockResolvedValue(productoCrudo({ activo: 0 }));

      await servicio.cambiarEstado(1, false, SESION);

      expect(repositorio.cambiarEstadoProducto).not.toHaveBeenCalled();
    });
  });

  describe("borrar", () => {
    let imagenes;

    beforeEach(() => {
      imagenes = { borrarArchivoRemoto: jest.fn().mockResolvedValue(true) };
      repositorio.tieneVentas = jest.fn().mockResolvedValue(false);
      repositorio.estaEnUnSet = jest.fn().mockResolvedValue(false);
      repositorio.borrar = jest.fn().mockResolvedValue(undefined);
      servicio = new ProductoAdminService(repositorio, imagenes);
    });

    it("lanza NO_ENCONTRADO si el producto no existe", async () => {
      repositorio.buscarPorId.mockResolvedValue(null);

      await expect(servicio.borrar(99)).rejects.toThrow("NO_ENCONTRADO");
      expect(repositorio.borrar).not.toHaveBeenCalled();
    });

    it("rechaza borrar un producto que se vendió", async () => {
      // Borrarlo dejaria pedidos apuntando a un producto que ya no existe
      repositorio.tieneVentas.mockResolvedValue(true);

      await expect(servicio.borrar(1)).rejects.toThrow("PRODUCTO_CON_VENTAS");
      expect(repositorio.borrar).not.toHaveBeenCalled();
      expect(imagenes.borrarArchivoRemoto).not.toHaveBeenCalled();
    });

    it("rechaza borrar un producto que está en la lista de un set (H8), sin tocar las imágenes", async () => {
      repositorio.estaEnUnSet.mockResolvedValue(true);

      await expect(servicio.borrar(1)).rejects.toThrow("PRODUCTO_EN_SET");
      expect(repositorio.borrar).not.toHaveBeenCalled();
      expect(imagenes.borrarArchivoRemoto).not.toHaveBeenCalled();
    });

    it("borra los archivos remotos antes que el producto", async () => {
      // Las filas se van en cascada, los archivos en Cloudinary no
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          imagenes: [
            { id: 3, url: "u1", publicId: "velua/productos/a", alt: null, orden: 0 },
            { id: 4, url: "u2", publicId: "velua/productos/b", alt: null, orden: 1 },
          ],
        })
      );

      await servicio.borrar(1);

      expect(imagenes.borrarArchivoRemoto).toHaveBeenCalledWith("velua/productos/a");
      expect(imagenes.borrarArchivoRemoto).toHaveBeenCalledWith("velua/productos/b");
      expect(repositorio.borrar).toHaveBeenCalledWith(1);
    });

    it("no intenta borrar archivos de imágenes sin publicId", async () => {
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          imagenes: [{ id: 3, url: "u", publicId: null, alt: null, orden: 0 }],
        })
      );

      await servicio.borrar(1);

      expect(imagenes.borrarArchivoRemoto).not.toHaveBeenCalled();
      expect(repositorio.borrar).toHaveBeenCalledWith(1);
    });

    it("borra un producto sin imágenes", async () => {
      repositorio.buscarPorId.mockResolvedValue(productoCrudo({ imagenes: [] }));

      await servicio.borrar(1);

      expect(repositorio.borrar).toHaveBeenCalledWith(1);
    });
  });

  describe("agregarVariante", () => {
    it("rechaza un SKU que ya usa otra variante", async () => {
      repositorio.existeSku.mockResolvedValue(true);

      await expect(
        servicio.agregarVariante(
          1,
          { nombre: "60 g", precio: "5500", stock: 3, sku: "VEL-100" },
          SESION
        )
      ).rejects.toThrow("CONFLICTO_DE_DATOS");
      expect(repositorio.crearVariante).not.toHaveBeenCalled();
    });

    it("agrega la variante al producto", async () => {
      await servicio.agregarVariante(1, { nombre: "60 g", precio: "5500", stock: 3 }, SESION);

      expect(repositorio.crearVariante).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ nombre: "60 g", precio: "5500.00", activa: true }),
        7
      );
    });
  });

  describe("actualizarVariante", () => {
    it("rechaza una variante que no es de ese producto", async () => {
      await expect(servicio.actualizarVariante(1, 999, { stock: 5 }, SESION)).rejects.toThrow(
        "NO_ENCONTRADO"
      );
    });

    it.each([
      ["precio", ["1", "2"]],
      ["precio", [100]],
      ["precio", true],
      ["precioAnterior", ["99999", "2"]],
      ["precioAnterior", { valor: "9000" }],
    ])(
      "rechaza %s con un tipo que no es texto ni número (%p), sin escribir",
      async (campo, valor) => {
        await expect(
          servicio.actualizarVariante(1, 10, { [campo]: valor }, SESION)
        ).rejects.toThrow("DATOS_INVALIDOS");
        expect(repositorio.actualizarVariante).not.toHaveBeenCalled();
      }
    );

    it("actualiza solo el stock", async () => {
      await servicio.actualizarVariante(1, 10, { stock: 25 }, SESION);

      expect(repositorio.actualizarVariante).toHaveBeenCalledWith(10, { stock: 25 }, 7);
    });

    it("valida el precio anterior contra el precio actual si no se manda uno nuevo", async () => {
      // La variante vale 8500: poner 8000 como anterior tiene que fallar
      await expect(
        servicio.actualizarVariante(1, 10, { precioAnterior: "8000" }, SESION)
      ).rejects.toThrow("DATOS_INVALIDOS");
    });

    it("valida el precio anterior contra el precio nuevo si se mandan los dos", async () => {
      await servicio.actualizarVariante(1, 10, { precio: "6000", precioAnterior: "7000" }, SESION);

      expect(repositorio.actualizarVariante).toHaveBeenCalledWith(
        10,
        {
          precio: "6000.00",
          precioAnterior: "7000.00",
        },
        7
      );
    });

    it("permite quitar el precio anterior", async () => {
      await servicio.actualizarVariante(1, 10, { precioAnterior: null }, SESION);

      expect(repositorio.actualizarVariante).toHaveBeenCalledWith(10, { precioAnterior: null }, 7);
    });

    it("excluye la propia variante al verificar el SKU", async () => {
      await servicio.actualizarVariante(1, 10, { sku: "VEL-100-B" }, SESION);

      expect(repositorio.existeSku).toHaveBeenCalledWith("VEL-100-B", 10);
    });
  });

  describe("cambiarEstadoVariante", () => {
    it("no deja desactivar la última variante activa", async () => {
      // Quedaria un producto visible que no se puede comprar
      await expect(servicio.cambiarEstadoVariante(1, 10, false, SESION)).rejects.toThrow(
        "ULTIMA_VARIANTE_ACTIVA"
      );
      expect(repositorio.actualizarVariante).not.toHaveBeenCalled();
    });

    it("desactiva una variante si queda otra activa", async () => {
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          variantes: [varianteCruda({ id: 10 }), varianteCruda({ id: 11, sku: "VEL-60" })],
        })
      );

      await servicio.cambiarEstadoVariante(1, 10, false, SESION);

      expect(repositorio.actualizarVariante).toHaveBeenCalledWith(10, { activa: false }, 7);
    });

    it("permite reactivar una variante desactivada", async () => {
      repositorio.buscarPorId.mockResolvedValue(
        productoCrudo({
          variantes: [varianteCruda({ id: 10 }), varianteCruda({ id: 11, activa: 0 })],
        })
      );

      await servicio.cambiarEstadoVariante(1, 11, true, SESION);

      expect(repositorio.actualizarVariante).toHaveBeenCalledWith(11, { activa: true }, 7);
    });

    it("rechaza una variante de otro producto", async () => {
      await expect(servicio.cambiarEstadoVariante(1, 999, false, SESION)).rejects.toThrow(
        "NO_ENCONTRADO"
      );
    });
  });
});
