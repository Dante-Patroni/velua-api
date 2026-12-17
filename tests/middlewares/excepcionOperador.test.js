const {
  salvoSoloStock,
  salvoDesactivar,
  excepcionDe,
} = require("../../src/middlewares/excepcionOperador");
const { permisosDeRol } = require("../../src/config/permisos");

/**
 * Las excepciones del operador (PR B), con el req.usuario que deja la sesión real:
 * los permisos salen del rol, como en crearAuthMiddleware.
 */
const OPERADOR = Object.freeze({ id: 2, rol: "operador", permisos: permisosDeRol("operador") });
const ADMIN = Object.freeze({ id: 1, rol: "admin", permisos: permisosDeRol("admin") });

/**
 * @description Corre un middleware y devuelve si siguió o respondió 403.
 * @param {Function} middleware - La excepción.
 * @param {Object} usuario - req.usuario.
 * @param {*} body - req.body.
 * @returns {"sigue"|number} "sigue" si llamó a next, o el código HTTP.
 */
const correr = (middleware, usuario, body) => {
  let resultado = null;
  const res = {
    status(codigo) {
      resultado = codigo;
      return this;
    },
    json() {
      return this;
    },
  };
  middleware({ usuario, body }, res, () => {
    resultado = "sigue";
  });
  return resultado;
};

describe("salvoSoloStock", () => {
  it("el operador con solo stock sigue (reponer es su trabajo, aunque vuelva a poner en venta)", () => {
    expect(correr(salvoSoloStock, OPERADOR, { stock: 50 })).toBe("sigue");
  });

  it.each([
    ["precio", { precio: "1.00" }],
    ["precio anterior", { precioAnterior: "1.00" }],
    ["nombre", { nombre: "500 ml" }],
    ["sku", { sku: "OTRO" }],
    ["peso", { pesoGramos: 1 }],
    ["un campo inventado", { descuento: 100 }],
    ["stock y precio", { stock: 5, precio: "1.00" }],
    ["stock y nombre", { stock: 5, nombre: "500 ml" }],
    ["un cuerpo vacío", {}],
    ["un array", [{ stock: 5 }]],
    ["sin cuerpo", undefined],
  ])("el operador con %s recibe 403", (_caso, body) => {
    expect(correr(salvoSoloStock, OPERADOR, body)).toBe(403);
  });

  it("el admin sigue con cualquier campo", () => {
    expect(correr(salvoSoloStock, ADMIN, { precio: "1.00", nombre: "x", stock: 5 })).toBe("sigue");
  });
});

describe.each(["activo", "activa"])("salvoDesactivar(%j)", (campo) => {
  const middleware = salvoDesactivar(campo);

  it("el operador con exactamente false sigue", () => {
    expect(correr(middleware, OPERADOR, { [campo]: false })).toBe("sigue");
  });

  it.each([
    ["true", { [campo]: true }],
    ['"false"', { [campo]: "false" }],
    ["0", { [campo]: 0 }],
    ["null", { [campo]: null }],
    ["la clave ausente", {}],
    ["false y un precio (revisión del mentor)", { [campo]: false, precio: 1 }],
    ["false y otra clave cualquiera", { [campo]: false, otraCosa: true }],
    ["la otra clave de estado", { [campo === "activo" ? "activa" : "activo"]: false }],
  ])("el operador con %s recibe 403", (_caso, body) => {
    expect(correr(middleware, OPERADOR, body)).toBe(403);
  });

  it("el admin puede activar", () => {
    expect(correr(middleware, ADMIN, { [campo]: true })).toBe("sigue");
  });
});

describe("excepcionDe", () => {
  it("describe las excepciones de la fábrica y nada más", () => {
    expect(excepcionDe(salvoSoloStock)).toBe("salvo solo stock");
    expect(excepcionDe(salvoDesactivar("activa"))).toBe("salvo solo activa: false");
    expect(excepcionDe(() => {})).toBeNull();
  });
});
