const fs = require("node:fs");
const path = require("node:path");
const {
  ALIAS_CATEGORIA,
  ALIAS_PRODUCTO,
  padreActivo,
  categoriaVisible,
  sqlCategoriaVisibleDeProducto,
  sqlEsSet,
  sqlPedidoInconsistente,
  ALIAS_PEDIDO,
  ALIAS_VARIANTE,
  booleanoDeMysql,
  escaparLike,
  contiene,
} = require("../../src/repositories/sequelize/condiciones");

describe("padreActivo: alias en lista cerrada", () => {
  it.each(ALIAS_CATEGORIA)("con el alias permitido %s arma la condición con ese alias", (alias) => {
    const condicion = padreActivo(alias);

    expect(condicion.val).toContain(`\`${alias}\`.\`padre_id\` IS NULL`);
    expect(condicion.val).toContain(`p.id = \`${alias}\`.\`padre_id\``);
  });

  it.each([
    ["otra tabla", "Producto"],
    ["mayúsculas distintas", "CATEGORIA"],
    ["un intento de inyección", "categoria`.`id` = 1 OR 1=1 -- "],
    ["texto vacío", ""],
    ["undefined", undefined],
    ["un objeto con toString", { toString: () => "categoria" }],
    ["un array con el alias", ["categoria"]],
  ])("con %s lanza ALIAS_NO_PERMITIDO", (_caso, alias) => {
    expect(() => padreActivo(alias)).toThrow("ALIAS_NO_PERMITIDO");
  });

  it("la lista no se puede modificar", () => {
    expect(Object.isFrozen(ALIAS_CATEGORIA)).toBe(true);
  });
});

const INVALIDOS = [
  ["otra tabla", "Variante"],
  ["mayúsculas distintas", "PRODUCTO"],
  ["un intento de inyección", "producto`.`id` = 1 OR 1=1 -- "],
  ["texto vacío", ""],
  ["undefined", undefined],
  ["un objeto con toString", { toString: () => "producto" }],
  ["un array con el alias", ["producto"]],
];

describe("categoriaVisible: activa y con el padre activo", () => {
  it.each(ALIAS_CATEGORIA)("con %s exige activa y el padre activo, sobre ese alias", (alias) => {
    const condicion = categoriaVisible(alias);

    expect(condicion.val).toBe(`(\`${alias}\`.\`activa\` = 1 AND ${padreActivo(alias).val})`);
  });

  it.each([...INVALIDOS, ["un alias de producto", "producto"]])(
    "con %s lanza ALIAS_NO_PERMITIDO",
    (_caso, alias) => {
      expect(() => categoriaVisible(alias)).toThrow("ALIAS_NO_PERMITIDO");
    }
  );
});

describe("sqlCategoriaVisibleDeProducto: la misma regla, leída desde el producto", () => {
  it.each(ALIAS_PRODUCTO)("con %s busca la categoría del producto con ese alias", (alias) => {
    const sql = sqlCategoriaVisibleDeProducto(alias);

    expect(sql).toContain(`\`cv\`.\`id\` = \`${alias}\`.\`categoria_id\``);
  });

  it("usa la misma regla que el catálogo", () => {
    const regla = categoriaVisible("categoria").val.replaceAll("`categoria`", "`cv`");

    expect(sqlCategoriaVisibleDeProducto("pr")).toContain(regla);
  });

  it("una categoría que no existe da 0, no NULL", () => {
    expect(sqlCategoriaVisibleDeProducto("pr")).toMatch(/^COALESCE\(.*, 0\)$/);
  });

  it.each([...INVALIDOS, ["un alias de categoría", "categoria"]])(
    "con %s lanza ALIAS_NO_PERMITIDO",
    (_caso, alias) => {
      expect(() => sqlCategoriaVisibleDeProducto(alias)).toThrow("ALIAS_NO_PERMITIDO");
    }
  );

  it("la lista no se puede modificar", () => {
    expect(Object.isFrozen(ALIAS_PRODUCTO)).toBe(true);
  });
});

describe("escaparLike y contiene", () => {
  it.each([
    ["%", "\\%"],
    ["_", "\\_"],
    ["\\", "\\\\"],
    ["50% off", "50\\% off"],
    ["a_b\\c%", "a\\_b\\\\c\\%"],
    ["%%__", "\\%\\%\\_\\_"],
  ])("escapa %j como %j", (texto, esperado) => {
    expect(escaparLike(texto)).toBe(esperado);
  });

  it("un texto sin comodines no cambia", () => {
    expect(escaparLike("Jabón de lavanda")).toBe("Jabón de lavanda");
  });

  it("contiene envuelve el texto escapado en %", () => {
    expect(contiene("50%")).toBe("%50\\%%");
  });
});

describe("búsquedas con LIKE en los repositorios", () => {
  const carpeta = path.join(__dirname, "../../src/repositories/sequelize");
  const archivos = fs.readdirSync(carpeta).filter((nombre) => nombre.endsWith(".js"));

  it("ninguna arma el patrón de LIKE a mano: todas pasan por contiene()", () => {
    // Un `%${texto}%` escrito a mano deja los comodines sin escapar. Si una
    // búsqueda nueva lo necesita, que use contiene().
    const aMano = archivos.filter((nombre) =>
      /\[Op\.(not)?[Ll]ike\]:\s*`/.test(fs.readFileSync(path.join(carpeta, nombre), "utf8"))
    );

    expect(aMano).toEqual([]);
  });

  it("las búsquedas del catálogo y del panel usan contiene()", () => {
    for (const nombre of ["SequelizeCatalogoRepository.js", "SequelizeProductoRepository.js"]) {
      const codigo = fs.readFileSync(path.join(carpeta, nombre), "utf8");
      expect(codigo).toMatch(/\[Op\.like\]: contiene\(filtros\.q\)/);
    }
  });
});

describe("sqlEsSet: la regla única de «es un set» (H8)", () => {
  it.each(ALIAS_VARIANTE)("con %s: existe al menos una parte de esa variante", (alias) => {
    expect(sqlEsSet(alias)).toBe(
      `EXISTS (SELECT 1 FROM combo_partes \`cpe\` WHERE \`cpe\`.\`combo_variante_id\` = \`${alias}\`.\`id\`)`
    );
  });

  it.each([
    ...INVALIDOS.filter(([, alias]) => alias !== "Variante"),
    ["un alias de producto", "pr"],
    ["minúsculas distintas", "variante"],
  ])("con %s lanza ALIAS_NO_PERMITIDO", (_caso, alias) => {
    expect(() => sqlEsSet(alias)).toThrow("ALIAS_NO_PERMITIDO");
  });

  it("la lista no se puede modificar", () => {
    expect(Object.isFrozen(ALIAS_VARIANTE)).toBe(true);
  });

  it("con bloquear: la subconsulta lee con FOR SHARE (adentro, que es lo que se bloquea)", () => {
    expect(sqlEsSet("v", { bloquear: true })).toBe(
      "EXISTS (SELECT 1 FROM combo_partes `cpe` WHERE `cpe`.`combo_variante_id` = `v`.`id` FOR SHARE)"
    );
    expect(sqlEsSet("v", { bloquear: false })).toBe(sqlEsSet("v"));
  });

  it.each([["true"], [1], [null]])("bloquear que no es booleano (%p): OPCION_INVALIDA", (valor) => {
    expect(() => sqlEsSet("v", { bloquear: valor })).toThrow("OPCION_INVALIDA");
  });

  it("ningún otro archivo de src deduce si algo es un set leyendo combo_partes", () => {
    const fs = require("fs");
    const path = require("path");
    const raiz = path.join(__dirname, "../../src");
    const archivos = (carpeta) =>
      fs.readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
        const ruta = path.join(carpeta, e.name);
        if (e.isDirectory()) return archivos(ruta);
        return e.name.endsWith(".js") ? [path.relative(raiz, ruta)] : [];
      });
    // La migración crea la tabla, el modelo la describe, el repositorio de la
    // configuración la lee y la escribe, y partesDeSets la lee para vender (H8-2).
    // Nadie más la mira: para saber si algo es un set se usa sqlEsSet.
    const conLaTabla = archivos(raiz).filter((f) =>
      fs.readFileSync(path.join(raiz, f), "utf8").includes("combo_partes")
    );

    expect(conLaTabla.sort()).toEqual(
      [
        path.join("migrations", "20261217000001-combos.js"),
        path.join("models", "comboParte.js"),
        path.join("repositories", "sequelize", "SequelizeComboRepository.js"),
        path.join("repositories", "sequelize", "partesDeSets.js"),
        path.join("repositories", "sequelize", "condiciones.js"),
      ].sort()
    );
  });
});

describe("booleanoDeMysql: falla cerrado ante lo inesperado (revisión del #136)", () => {
  it.each([
    [1, true],
    [0, false],
    ["1", undefined],
    ["0", undefined],
    [null, undefined],
    [undefined, undefined],
    [true, undefined],
    [false, undefined],
    [2, undefined],
  ])("%j → %j", (valor, esperado) => {
    expect(booleanoDeMysql(valor)).toBe(esperado);
  });
});

describe("sqlPedidoInconsistente: alias en lista cerrada (D2)", () => {
  it.each(ALIAS_PEDIDO)("acepta el alias %s y lo usa en la consulta", (alias) => {
    expect(sqlPedidoInconsistente(alias)).toContain(`= \`${alias}\`.\`id\``);
  });

  it.each([["pedidos"], ["Pedido`; DROP TABLE pedidos; --"], [""], [undefined]])(
    "rechaza el alias %p",
    (alias) => {
      expect(() => sqlPedidoInconsistente(alias)).toThrow("ALIAS_NO_PERMITIDO");
    }
  );

  it("cubre los tres casos de la regla: es_combo raro, set sin elegidos, común con elegidos", () => {
    const sql = sqlPedidoInconsistente("Pedido");
    expect(sql).toContain("`pin`.`es_combo` IS NULL OR `pin`.`es_combo` NOT IN (0, 1)");
    expect(sql).toContain(
      "(`pin`.`es_combo` = 1) <> EXISTS (SELECT 1 FROM pedido_item_componentes"
    );
  });
});
