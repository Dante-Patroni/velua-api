jest.mock("../../src/services/envios/coherenciaEnvio", () => {
  const real = jest.requireActual("../../src/services/envios/coherenciaEnvio");
  return { exigirEnvioCoherente: jest.fn(real.exigirEnvioCoherente) };
});

const { CheckoutService } = require("../../src/services/CheckoutService");
const { exigirEnvioCoherente } = require("../../src/services/envios/coherenciaEnvio");
const { Cotizador } = require("../../src/services/cotizador");

/**
 * Envío por Correo en el checkout de la tienda (claude/diseno-e1-tienda-correo.md):
 * D1 (recotizar al crear el pedido), C2 (antes de abrir la transacción), D5 (lo que se
 * guarda), D6 (envío gratis) y D8 (interruptor).
 */

const AHORA = new Date("2026-12-22T15:00:00.000Z");
const PRECIO_CORREO = 575400; // $5.754, en centavos

const variante = (cambios = {}) => ({
  id: 1,
  nombre: "100 g",
  sku: "VEL-LAVANDA",
  precio: "8500.00",
  precioAnterior: null,
  stock: 10,
  activa: true,
  esSet: false,
  pesoGramos: 100,
  productoId: 1,
  producto: {
    id: 1,
    nombre: "Lavanda",
    slug: "lavanda",
    activo: true,
    disponibleDesde: null,
    categoriaVisible: true,
  },
  ...cambios,
});

/**
 * @description Repositorio de pedidos simulado, con su transacción. `orden` anota cuándo
 * empieza la transacción, para comparar con la llamada al Correo (C2).
 * @param {Object} [opciones] - `variantes` dentro de la transacción y la lista `orden`.
 * @returns {Object} El repositorio.
 */
const crearRepositorio = ({ variantes = [variante()], orden = [] } = {}) => {
  const estado = { variantes: structuredClone(variantes), pedidos: [], emails: [] };
  const tx = {
    tomarCupoTransferencia: jest.fn(async () => {}),
    contarTransferenciasSinPagar: jest.fn(async () => 0),
    buscarVariantes: jest.fn(async (ids) =>
      estado.variantes.filter((v) => ids.includes(v.id)).map((v) => structuredClone(v))
    ),
    buscarZonaEnvio: jest.fn(async () => null),
    descontarStock: jest.fn(async (id, cantidad) => {
      const v = estado.variantes.find((x) => x.id === id);
      if (!v || v.stock < cantidad) throw new Error("STOCK_INSUFICIENTE");
      v.stock -= cantidad;
    }),
    existeNumero: jest.fn(async () => false),
    crearPedido: jest.fn(async (datos) => {
      const pedido = { id: estado.pedidos.length + 1, ...datos };
      estado.pedidos.push(pedido);
      return pedido;
    }),
    crearItems: jest.fn(async () => {}),
    registrarEvento: jest.fn(async () => {}),
    encolarEmail: jest.fn(async (e) => estado.emails.push(e)),
  };
  return {
    estado,
    tx,
    transaccion: jest.fn(async (trabajo) => {
      orden.push("transaccion");
      const copia = structuredClone(estado);
      try {
        return await trabajo(tx);
      } catch (error) {
        Object.assign(estado, copia);
        throw error;
      }
    }),
  };
};

/**
 * @description El EnvioCorreoService simulado: responde una tarifa (o lo que se le diga)
 * y anota en `orden` cuándo se lo llamó.
 * @param {Object} [opciones] - `respuesta`, `orden` y `demora` (una promesa a esperar).
 * @returns {{cotizar: jest.Mock}} El servicio.
 */
const crearEnvioCorreo = ({ respuesta, orden = [], demora = null } = {}) => ({
  cotizar: jest.fn(async ({ correo }) => {
    orden.push("correo");
    if (demora) await demora;
    if (respuesta) return respuesta;
    return {
      ok: true,
      cpDestino: correo.tipo === "sucursal" ? "B1900ABC" : correo.cp,
      precioCentavos: PRECIO_CORREO,
      demoraMinDias: 2,
      demoraMaxDias: 5,
    };
  }),
});

/**
 * @description El servicio de checkout con el cotizador previo real, sobre un
 * repositorio común (sin transacción) con las variantes que se le pasen.
 * @param {Object} repo - Repositorio de pedidos.
 * @param {Object} opciones - `envioCorreo`, `variantesComunes`, `config`.
 * @returns {CheckoutService} El servicio.
 */
const servicioCon = (repo, { envioCorreo, variantesComunes = [variante()], config = {} } = {}) => {
  const comun = {
    buscarVariantes: jest.fn(async (ids) => variantesComunes.filter((v) => ids.includes(v.id))),
    buscarZonaEnvio: jest.fn(async () => null),
  };
  return new CheckoutService(
    repo,
    { transferenciaHabilitada: true, envioCorreoTienda: true, ...config },
    () => AHORA,
    null,
    console,
    {
      cotizadorPrevio:
        envioCorreo === null
          ? null
          : new Cotizador(comun, { envioCorreo: envioCorreo ?? crearEnvioCorreo(), ...config }),
    }
  );
};

const A_DOMICILIO = Object.freeze({
  metodo: "correo",
  correo: { tipo: "domicilio", provincia: "X", cp: "5000" },
  direccion: { calle: "Av. Colón", numero: "1250", ciudad: "Córdoba" },
});

const A_SUCURSAL = Object.freeze({
  metodo: "correo",
  correo: { tipo: "sucursal", provincia: "B", sucursal: "B0123" },
});

const entrada = (cambios = {}) => ({
  items: [{ varianteId: 1, cantidad: 2 }],
  cliente: { nombre: "Lucía Fernández", email: "lucia@ejemplo.test", telefono: "358 412-3344" },
  entrega: A_DOMICILIO,
  medioPago: "transferencia",
  // 2 × $8.500 + $5.754 del Correo
  totalEsperado: "22754.00",
  ...cambios,
});

describe("CheckoutService con envío por Correo", () => {
  describe("interruptor (D8)", () => {
    it("apagado: ENVIO_NO_DISPONIBLE con motivo DESHABILITADO, sin abrir la transacción ni llamar al Correo", async () => {
      const repo = crearRepositorio();
      const envioCorreo = crearEnvioCorreo();

      await expect(
        servicioCon(repo, { envioCorreo, config: { envioCorreoTienda: false } }).crearPedido(
          entrada()
        )
      ).rejects.toMatchObject({
        message: "ENVIO_NO_DISPONIBLE",
        details: { motivo: "DESHABILITADO" },
      });
      expect(repo.transaccion).not.toHaveBeenCalled();
      expect(envioCorreo.cotizar).not.toHaveBeenCalled();
    });

    it("sin cotizador previo, igual que apagado", async () => {
      const repo = crearRepositorio();
      await expect(
        servicioCon(repo, { envioCorreo: null }).crearPedido(entrada())
      ).rejects.toMatchObject({
        message: "ENVIO_NO_DISPONIBLE",
        details: { motivo: "DESHABILITADO" },
      });
      expect(repo.transaccion).not.toHaveBeenCalled();
    });

    it("con el interruptor apagado, un envío por zona sigue andando", async () => {
      const repo = crearRepositorio();
      const zona = { id: 5, nombre: "Provincia de Córdoba", costo: "6500.00", activa: true };
      repo.tx.buscarZonaEnvio.mockResolvedValue(zona);

      const r = await servicioCon(repo, { config: { envioCorreoTienda: false } }).crearPedido(
        entrada({
          entrega: {
            metodo: "envio",
            zonaEnvioId: 5,
            direccion: { calle: "A", numero: "1", ciudad: "C", provincia: "Córdoba", cp: "5000" },
          },
          totalEsperado: "23500.00",
        })
      );

      expect(r.total).toBe("23500.00");
      expect(repo.estado.pedidos[0]).toMatchObject({ envioOrigen: "zona", envioTipo: null });
    });
  });

  describe("C2: el Correo se consulta antes de abrir la transacción", () => {
    it("una sola llamada al Correo, y antes de la transacción", async () => {
      const orden = [];
      const repo = crearRepositorio({ orden });
      const envioCorreo = crearEnvioCorreo({ orden });

      await servicioCon(repo, { envioCorreo }).crearPedido(entrada());

      expect(orden).toEqual(["correo", "transaccion"]);
      expect(envioCorreo.cotizar).toHaveBeenCalledTimes(1);
      expect(envioCorreo.cotizar).toHaveBeenCalledWith(
        expect.objectContaining({ canal: "checkout" })
      );
    });

    it("con el Correo lento, la transacción no empieza hasta tener el precio (T12)", async () => {
      let responder;
      const demora = new Promise((r) => {
        responder = r;
      });
      const repo = crearRepositorio();
      const envioCorreo = crearEnvioCorreo({ demora });

      const pedido = servicioCon(repo, { envioCorreo }).crearPedido(entrada());
      await new Promise((r) => setImmediate(r));
      expect(envioCorreo.cotizar).toHaveBeenCalled();
      expect(repo.transaccion).not.toHaveBeenCalled();

      responder();
      await pedido;
      expect(repo.transaccion).toHaveBeenCalledTimes(1);
    });

    it("si el Correo no cotiza, no se abre la transacción ni se aparta stock (D2)", async () => {
      const repo = crearRepositorio();
      const envioCorreo = crearEnvioCorreo({
        respuesta: { ok: false, motivo: "CORREO_NO_DISPONIBLE" },
      });

      await expect(servicioCon(repo, { envioCorreo }).crearPedido(entrada())).rejects.toMatchObject(
        {
          message: "ENVIO_NO_DISPONIBLE",
          details: { motivo: "CORREO_NO_DISPONIBLE" },
        }
      );
      expect(repo.transaccion).not.toHaveBeenCalled();
    });

    it("si el peso cambió entre la cotización y el bloqueo: TOTAL_CAMBIO, sin pedido ni stock", async () => {
      // Antes: 2 × 100 g en la caja chica (1000 g por el mínimo). Adentro: 2 × 600 g,
      // que ya no es el mismo paquete.
      const repo = crearRepositorio({ variantes: [variante({ pesoGramos: 600 })] });

      await expect(servicioCon(repo).crearPedido(entrada())).rejects.toThrow("TOTAL_CAMBIO");
      expect(repo.estado.pedidos).toHaveLength(0);
      expect(repo.tx.descontarStock).not.toHaveBeenCalled();
    });

    it("el total que vio la clienta tiene que incluir el envío del Correo (D1)", async () => {
      const repo = crearRepositorio();
      await expect(
        servicioCon(repo).crearPedido(entrada({ totalEsperado: "17000.00" }))
      ).rejects.toThrow("TOTAL_CAMBIO");
      expect(repo.estado.pedidos).toHaveLength(0);
    });
  });

  describe("lo que se guarda (D5)", () => {
    it("a domicilio: un envío más, sin zona, con la provincia y el CP que se cotizaron", async () => {
      const repo = crearRepositorio();

      const r = await servicioCon(repo).crearPedido(entrada());

      expect(r.total).toBe("22754.00");
      expect(repo.estado.pedidos[0]).toMatchObject({
        metodoEntrega: "envio",
        zonaEnvioId: null,
        envioOrigen: "correo",
        envioTipo: "domicilio",
        envioSucursal: null,
        direccionCalle: "Av. Colón",
        direccionNumero: "1250",
        direccionCiudad: "Córdoba",
        direccionProvincia: "X",
        direccionCp: "5000",
        costoEnvio: "5754.00",
      });
    });

    it("a sucursal: el código, la provincia y el CP de la sucursal, sin dirección", async () => {
      const repo = crearRepositorio();

      await servicioCon(repo).crearPedido(entrada({ entrega: A_SUCURSAL }));

      expect(repo.estado.pedidos[0]).toMatchObject({
        metodoEntrega: "envio",
        zonaEnvioId: null,
        envioOrigen: "correo",
        envioTipo: "sucursal",
        envioSucursal: "B0123",
        direccionCalle: null,
        direccionCiudad: null,
        direccionProvincia: "B",
        direccionCp: "1900",
      });
    });

    it("el mail de la clienta dice que es un envío, con el detalle del Correo", async () => {
      const repo = crearRepositorio();
      await servicioCon(repo).crearPedido(entrada());
      const mail = repo.estado.emails.find((e) => e.tipo === "pedido_recibido");
      expect(mail.datos.metodoEntrega).toBe("envio");
      expect(mail.datos.envio).toMatchObject({ modo: "correo", tipo: "domicilio", cp: "5000" });
    });
  });

  describe("a domicilio hace falta la dirección", () => {
    it.each([["calle"], ["numero"], ["ciudad"]])(
      "sin %s: DATOS_INVALIDOS, sin llamar al Correo",
      async (campo) => {
        const repo = crearRepositorio();
        const envioCorreo = crearEnvioCorreo();
        const direccion = { ...A_DOMICILIO.direccion, [campo]: " " };

        await expect(
          servicioCon(repo, { envioCorreo }).crearPedido(
            entrada({ entrega: { ...A_DOMICILIO, direccion } })
          )
        ).rejects.toMatchObject({
          message: "DATOS_INVALIDOS",
          details: { [`entrega.direccion.${campo}`]: expect.any(String) },
        });
        expect(envioCorreo.cotizar).not.toHaveBeenCalled();
      }
    );

    it("un tipo que no es domicilio ni sucursal: DATOS_INVALIDOS", async () => {
      const repo = crearRepositorio();
      await expect(
        servicioCon(repo).crearPedido(
          entrada({ entrega: { metodo: "correo", correo: { tipo: "x" } } })
        )
      ).rejects.toThrow("DATOS_INVALIDOS");
    });
  });

  describe("invariante de la entrega (revisión del mentor)", () => {
    it("se exige antes de guardar, con lo que se va a guardar", async () => {
      const repo = crearRepositorio();
      await servicioCon(repo).crearPedido(entrada());
      expect(exigirEnvioCoherente).toHaveBeenLastCalledWith({
        metodoEntrega: "envio",
        zonaEnvioId: null,
        envioOrigen: "correo",
      });
    });

    it("si no se cumple, el pedido no se guarda y el stock no se toca", async () => {
      const repo = crearRepositorio();
      exigirEnvioCoherente.mockImplementationOnce(() => {
        throw new Error("ENVIO_INCOHERENTE");
      });

      await expect(servicioCon(repo).crearPedido(entrada())).rejects.toThrow("ENVIO_INCOHERENTE");
      expect(repo.tx.crearPedido).not.toHaveBeenCalled();
      expect(repo.estado.variantes[0].stock).toBe(10);
    });
  });

  it("envío gratis: con el umbral alcanzado, el Correo no se cobra (D6)", async () => {
    const repo = crearRepositorio();

    const r = await servicioCon(repo, { config: { umbralEnvioGratis: "15000.00" } }).crearPedido(
      entrada({ totalEsperado: "17000.00" })
    );

    expect(r.total).toBe("17000.00");
    expect(repo.estado.pedidos[0].costoEnvio).toBe("0.00");
  });
});
