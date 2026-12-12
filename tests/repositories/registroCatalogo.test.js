const SequelizeProductoRepository = require("../../src/repositories/sequelize/SequelizeProductoRepository");

/**
 * El repositorio escribe el registro de cambios en la misma transacción que el
 * cambio, con la variante o el producto bloqueados (diseno-permiso-precios.md, P5
 * y P6). Con modelos simulados: la prueba con MySQL real es
 * scripts/probar-registro-catalogo.js.
 */

const crearModelos = ({ variante = null, producto = null } = {}) => {
  const transaction = { LOCK: { UPDATE: "UPDATE" }, id: "tx" };
  let siguiente = 100;
  return {
    transaction,
    sequelize: { transaction: (trabajo) => trabajo(transaction) },
    Producto: {
      create: jest.fn(async (datos) => ({ id: 1, ...datos, toJSON: () => ({ id: 1, ...datos }) })),
      findByPk: jest.fn().mockResolvedValue(producto),
      update: jest.fn().mockResolvedValue([1]),
    },
    Variante: {
      create: jest.fn(async (datos) => {
        const id = siguiente++;
        return { id, ...datos, toJSON: () => ({ id, ...datos }) };
      }),
      findByPk: jest
        .fn()
        .mockResolvedValue(variante && { ...variante, get: () => ({ ...variante }) }),
      update: jest.fn().mockResolvedValue([1]),
    },
    CambioCatalogo: { bulkCreate: jest.fn().mockResolvedValue([]) },
  };
};

const ANTES = {
  id: 10,
  productoId: 1,
  precio: "8500.00",
  precioAnterior: null,
  pesoGramos: 100,
  activa: 1,
};

describe("actualizarVariante", () => {
  it("bloquea la variante, actualiza y registra en la misma transacción", async () => {
    const m = crearModelos({ variante: ANTES });
    const repo = new SequelizeProductoRepository(m);

    await repo.actualizarVariante(10, { precio: "7000.00" }, 7);

    expect(m.Variante.findByPk).toHaveBeenCalledWith(10, {
      transaction: m.transaction,
      lock: "UPDATE",
    });
    expect(m.Variante.update).toHaveBeenCalledWith(
      { precio: "7000.00" },
      { where: { id: 10 }, transaction: m.transaction }
    );
    expect(m.CambioCatalogo.bulkCreate).toHaveBeenCalledWith(
      [
        {
          productoId: 1,
          varianteId: 10,
          campo: "precio",
          valorAnterior: "8500.00",
          valorNuevo: "7000.00",
          usuarioId: 7,
        },
      ],
      { transaction: m.transaction }
    );
  });

  it("sin cambios registrables (solo stock), no escribe el registro", async () => {
    const m = crearModelos({ variante: ANTES });
    await new SequelizeProductoRepository(m).actualizarVariante(10, { stock: 3 }, 7);

    expect(m.Variante.update).toHaveBeenCalled();
    expect(m.CambioCatalogo.bulkCreate).not.toHaveBeenCalled();
  });

  it("una variante que no existe: NO_ENCONTRADO, sin escribir", async () => {
    const m = crearModelos({ variante: null });
    await expect(
      new SequelizeProductoRepository(m).actualizarVariante(99, { precio: "1.00" }, 7)
    ).rejects.toThrow("NO_ENCONTRADO");
    expect(m.Variante.update).not.toHaveBeenCalled();
  });
});

describe("altas", () => {
  it("crearConVariantes registra el alta de cada variante con su id", async () => {
    const m = crearModelos();
    await new SequelizeProductoRepository(m).crearConVariantes(
      { nombre: "Set" },
      [
        { nombre: "A", precio: "1000.00", precioAnterior: null, pesoGramos: 100, activa: true },
        { nombre: "B", precio: "2000.00", precioAnterior: null, pesoGramos: null, activa: true },
      ],
      7
    );

    const [filas, opciones] = m.CambioCatalogo.bulkCreate.mock.calls[0];
    expect(opciones).toEqual({ transaction: m.transaction });
    expect(filas.map((f) => [f.varianteId, f.campo, f.valorNuevo])).toEqual([
      [100, "precio", "1000.00"],
      [100, "peso_gramos", "100"],
      [101, "precio", "2000.00"],
    ]);
  });

  it("crearVariante registra el alta en la misma transacción", async () => {
    const m = crearModelos();
    await new SequelizeProductoRepository(m).crearVariante(
      1,
      { nombre: "A", precio: "1000.00", precioAnterior: null, pesoGramos: null, activa: true },
      7
    );
    expect(m.Variante.create).toHaveBeenCalledWith(expect.any(Object), {
      transaction: m.transaction,
    });
    expect(m.CambioCatalogo.bulkCreate.mock.calls[0][0]).toHaveLength(1);
  });
});

describe("cambiarEstadoProducto", () => {
  it("bloquea el producto y registra la reactivación", async () => {
    const m = crearModelos({ producto: { id: 1, activo: 0 } });
    await new SequelizeProductoRepository(m).cambiarEstadoProducto(1, true, 7);

    expect(m.Producto.findByPk).toHaveBeenCalledWith(1, {
      attributes: ["id", "activo"],
      transaction: m.transaction,
      lock: "UPDATE",
    });
    expect(m.CambioCatalogo.bulkCreate.mock.calls[0][0]).toEqual([
      expect.objectContaining({ campo: "producto_activo", valorNuevo: "true", varianteId: null }),
    ]);
  });
});
