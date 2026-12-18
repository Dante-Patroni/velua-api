const { body } = require("express-validator");
const {
  clavesDeMas,
  crearRegistro,
  nombreSeguro,
  rutaDe,
  TOPE_RECORDADAS,
} = require("../../src/middlewares/clavesDelCuerpo");
const { crearCierreDeValidacion } = require("../../src/middlewares/validacion");

/**
 * Claves del cuerpo que ninguna regla conoce (claude/diseno-claves-desconocidas.md):
 * Z1 (fallar en silencio), Z5 (memoria), Z6 y Z7 (el nombre de la clave es entrada).
 */
const REGLAS = [
  body("nombre").optional().isString(),
  body("destacado").optional().isBoolean(),
  body("items").optional().isArray(),
  body("items.*.varianteId").optional().isInt(),
];

/** Corre las reglas sobre un cuerpo, como lo haría la ruta. */
const pedir = async (cuerpo, { metodo = "PATCH", ruta = "/admin/productos/:id" } = {}) => {
  const req = { body: cuerpo, method: metodo, baseUrl: "/api/v1", route: { path: ruta } };
  for (const regla of REGLAS) await regla.run(req);
  return req;
};

/** Ejecuta un cierre y devuelve qué hizo. */
const cerrar = (cierre, req) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  const next = jest.fn();
  cierre(req, res, next);
  return { res, next };
};

describe("clavesDeMas", () => {
  it("las claves que valida alguna regla no son de más, vengan o no", async () => {
    expect(clavesDeMas(await pedir({ nombre: "Lavanda", destacado: true }))).toEqual([]);
    expect(clavesDeMas(await pedir({}))).toEqual([]);
  });

  it("una clave que ninguna regla valida es de más", async () => {
    expect(clavesDeMas(await pedir({ nombre: "Lavanda", activo: false }))).toEqual(["activo"]);
  });

  it("lo anidado no se mira acá: lo revisa la validación de cada ruta", async () => {
    const req = await pedir({ items: [{ varianteId: 1, precio: "1.00" }] });
    expect(clavesDeMas(req)).toEqual([]);
  });

  it.each([[undefined], [null], ["texto"], [[1, 2]]])(
    "un cuerpo que no es un objeto (%p) no tiene claves de más",
    async (cuerpo) => {
      expect(clavesDeMas(await pedir(cuerpo))).toEqual([]);
    }
  );

  it("Z6: más de 10 claves de más: se miran 10 y se anota <más>", async () => {
    const cuerpo = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`c${i}`, 1]));
    const nombres = clavesDeMas(await pedir(cuerpo));
    expect(nombres).toHaveLength(11);
    expect(nombres.at(-1)).toBe("<más>");
  });
});

describe("nombreSeguro (Z6, Z7)", () => {
  it.each(["activo", "precioAnterior", "campo_2", "a".repeat(40)])(
    "un identificador simple queda igual: %s",
    (n) => {
      expect(nombreSeguro(n)).toBe(n);
    }
  );

  it.each([
    ["con forma de mail", "juan@mail.com"],
    ["con salto de línea", "activo\n[claves-de-mas] falso"],
    ["muy largo", "a".repeat(41)],
    ["con espacios", "un campo"],
    ["que empieza con número", "1campo"],
    ["con HTML", "<script>"],
    ["vacío", ""],
    ["prototipo", "__proto__"],
  ])("%s: <otra>", (_caso, n) => {
    expect(nombreSeguro(n)).toBe("<otra>");
  });
});

describe("crearRegistro (Z5)", () => {
  it("una línea por ruta y clave por hora; la hora siguiente, otra vez", () => {
    let ahora = 0;
    const lineas = [];
    const { registrar } = crearRegistro({ ahora: () => ahora, escribir: (l) => lineas.push(l) });

    registrar("PATCH /x", ["activo"]);
    registrar("PATCH /x", ["activo"]);
    registrar("POST /y", ["activo"]);
    ahora = 60 * 60 * 1000;
    registrar("PATCH /x", ["activo"]);

    expect(lineas).toEqual([
      "[claves-de-mas] PATCH /x: activo",
      "[claves-de-mas] POST /y: activo",
      "[claves-de-mas] PATCH /x: activo",
    ]);
  });

  it("10.000 claves distintas no hacen crecer la memoria más allá del tope; se resumen al cambiar la hora", () => {
    let ahora = 0;
    const lineas = [];
    const registro = crearRegistro({ ahora: () => ahora, escribir: (l) => lineas.push(l) });

    for (let i = 0; i < 10000; i += 1) registro.registrar("POST /cotizar", [`a${i}`]);

    expect(registro.recordadas()).toBe(TOPE_RECORDADAS);
    expect(lineas).toHaveLength(TOPE_RECORDADAS);

    ahora = 60 * 60 * 1000;
    registro.registrar("POST /cotizar", ["otra"]);
    expect(lineas.at(-2)).toBe(
      `[claves-de-mas] ${10000 - TOPE_RECORDADAS} claves de más sin detalle en la hora anterior (tope de ${TOPE_RECORDADAS})`
    );
    expect(registro.recordadas()).toBe(1);
  });
});

describe("rutaDe", () => {
  it("la plantilla de la ruta, sin ids", () => {
    expect(
      rutaDe({ method: "PATCH", baseUrl: "/api/v1", route: { path: "/admin/productos/:id" } })
    ).toBe("PATCH /api/v1/admin/productos/:id");
  });
});

describe("cierre de validación", () => {
  it("registrar: con una clave de más, responde igual que siempre y la registra con su ruta", async () => {
    const registro = { registrar: jest.fn() };
    const { next, res } = cerrar(
      crearCierreDeValidacion("registrar", registro),
      await pedir({ nombre: "L", activo: false })
    );

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(registro.registrar).toHaveBeenCalledWith("PATCH /api/v1/admin/productos/:id", [
      "activo",
    ]);
  });

  it("registrar: el valor nunca llega al registro (Z4), aunque sea un mail", async () => {
    const registro = { registrar: jest.fn() };
    cerrar(
      crearCierreDeValidacion("registrar", registro),
      await pedir({ email: "cliente@ejemplo.test" })
    );

    expect(JSON.stringify(registro.registrar.mock.calls)).not.toContain("cliente@ejemplo.test");
  });

  it("registrar: sin claves de más no registra nada", async () => {
    const registro = { registrar: jest.fn() };
    cerrar(crearCierreDeValidacion("registrar", registro), await pedir({ nombre: "L" }));

    expect(registro.registrar).not.toHaveBeenCalled();
  });

  it("rechazar: 400 DATOS_INVALIDOS con cada clave de más (saneada) en details, sin registrar", async () => {
    const registro = { registrar: jest.fn() };
    const { next, res } = cerrar(
      crearCierreDeValidacion("rechazar", registro),
      await pedir({ nombre: "L", activo: false, "x@y.z": 1 })
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: "DATOS_INVALIDOS",
      details: { activo: "Campo no permitido", "<otra>": "Campo no permitido" },
    });
    expect(registro.registrar).not.toHaveBeenCalled();
  });

  it("rechazar: un cuerpo con solo claves conocidas pasa", async () => {
    const { next } = cerrar(
      crearCierreDeValidacion("rechazar"),
      await pedir({ nombre: "L", destacado: true })
    );
    expect(next).toHaveBeenCalled();
  });

  it("los errores de las reglas siguen como antes, y en rechazar se suman a las claves de más", async () => {
    const { res } = cerrar(
      crearCierreDeValidacion("rechazar"),
      await pedir({ destacado: "si", activo: false })
    );

    expect(res.json).toHaveBeenCalledWith({
      error: "DATOS_INVALIDOS",
      details: { destacado: "Invalid value", activo: "Campo no permitido" },
    });
  });

  it("un modo que no existe no se acepta", () => {
    expect(() => crearCierreDeValidacion("avisar")).toThrow("MODO_INVALIDO");
  });
});
