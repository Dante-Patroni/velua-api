const fs = require("fs");
const path = require("path");
const { encolarParaClienta } = require("../../src/services/mailsClienta");

const SRC = path.join(__dirname, "..", "..", "src");

/**
 * @description Todos los archivos .js de una carpeta, recorriendo subcarpetas.
 * @param {string} carpeta - Carpeta de inicio.
 * @returns {string[]} Rutas absolutas.
 */
const archivosJs = (carpeta) =>
  fs.readdirSync(carpeta, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(carpeta, e.name);
    if (e.isDirectory()) return archivosJs(ruta);
    return e.name.endsWith(".js") ? [ruta] : [];
  });

const MAIL = (destinatario) => ({
  tipo: "pedido_recibido",
  destinatario,
  datos: { numero: "VEL-AAAAAA" },
});

describe("encolarParaClienta", () => {
  test.each([
    ["null", null],
    ["undefined", undefined],
    ["vacío", ""],
    ["solo espacios", "   "],
    ["un número", 123],
  ])("con destinatario %s, no encola nada y devuelve false", async (_caso, destinatario) => {
    const tx = { encolarEmail: jest.fn() };

    const r = await encolarParaClienta(tx, MAIL(destinatario));

    expect(r).toBe(false);
    expect(tx.encolarEmail).not.toHaveBeenCalled();
  });

  test("con destinatario, encola el mail tal cual, una vez, y devuelve true", async () => {
    const tx = { encolarEmail: jest.fn().mockResolvedValue() };
    const mail = MAIL("valentina@ejemplo.test");

    const r = await encolarParaClienta(tx, mail);

    expect(r).toBe(true);
    expect(tx.encolarEmail).toHaveBeenCalledTimes(1);
    expect(tx.encolarEmail).toHaveBeenCalledWith(mail);
  });

  test.each([
    "arrepentimiento_aviso",
    "aviso_pago_aprobado",
    "aviso_pedido_transferencia",
    "aviso_transferencia_informada",
    "aviso_revision_pago",
  ])("rechaza el tipo %s, que es de la dueña, sin encolar nada", async (tipo) => {
    const tx = { encolarEmail: jest.fn() };

    await expect(
      encolarParaClienta(tx, { ...MAIL("valentina@ejemplo.test"), tipo })
    ).rejects.toThrow("TIPO_DE_LA_DUENA");
    expect(tx.encolarEmail).not.toHaveBeenCalled();
  });

  test("si encolar falla, el error sube para que la transacción vuelva atrás", async () => {
    const tx = { encolarEmail: jest.fn().mockRejectedValue(new Error("ERROR_DE_BASE")) };

    await expect(encolarParaClienta(tx, MAIL("valentina@ejemplo.test"))).rejects.toThrow(
      "ERROR_DE_BASE"
    );
  });
});

describe("dos puertas, una por destinatario", () => {
  // Un encolado directo con un pedido sin email rompería la transacción entera
  // (destinatario es NOT NULL): la venta del panel no se podría cobrar ni cancelar.
  // Y un aviso a la dueña por otro camino podría salir a otra dirección o con
  // datos de la clienta. Estos tests vigilan que no haya un tercer camino.

  /**
   * @description Archivos de src que mencionan un nombre, fuera de los permitidos.
   * @param {RegExp} patron - Qué buscar.
   * @param {string[]} permitidos - Rutas relativas a src que sí pueden. Una que
   *   termina en "/" permite toda la carpeta.
   * @returns {string[]} Rutas relativas a src que lo mencionan sin permiso.
   */
  const fueraDe = (patron, permitidos) =>
    archivosJs(SRC)
      .map((ruta) => path.relative(SRC, ruta).split(path.sep).join("/"))
      .filter((rel) => !permitidos.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p)))
      .filter((rel) => patron.test(fs.readFileSync(path.join(SRC, rel), "utf8")));

  test("solo las dos puertas usan encolarEmail (además de su definición en el repositorio)", () => {
    // Cualquier mención cuenta, no solo tx.encolarEmail(...): también una
    // desestructuración como `const { encolarEmail } = tx`.
    expect(
      fueraDe(/\bencolarEmail\b/, [
        "services/mailsClienta.js",
        "services/mailsDuena.js",
        "repositories/PedidoRepository.js",
        "repositories/sequelize/SequelizePedidoRepository.js",
      ])
    ).toEqual([]);
  });

  test("nadie escribe la tabla de mails por su cuenta: EmailPendiente solo en su modelo y tres repositorios", () => {
    // El otro camino para esquivar las puertas es crear la fila a mano. Los tres
    // repositorios: el de pedidos (encolarEmail), el de arrepentimientos (recibe
    // los mails ya armados, el aviso por avisoParaDuena) y el del enviador.
    expect(
      fueraDe(/\bEmailPendiente\b/, [
        "models/emailPendiente.js",
        "repositories/sequelize/SequelizePedidoRepository.js",
        "repositories/sequelize/SequelizeArrepentimientoRepository.js",
        "repositories/sequelize/SequelizeEmailRepository.js",
      ])
    ).toEqual([]);
  });

  test("nadie toca la tabla con SQL crudo: emails_pendientes solo donde corresponde", () => {
    // El tercer camino (mentor, #108): sequelize.query("INSERT INTO emails_pendientes …")
    // no menciona ni encolarEmail ni EmailPendiente. Las migraciones van enteras:
    // no son código que corra en un request. Sin distinguir mayúsculas, porque SQL
    // tampoco distingue. Límite conocido: un nombre armado por partes no se ve.
    expect(
      fueraDe(/\bemails_pendientes\b/i, [
        "migrations/",
        "models/emailPendiente.js",
        "repositories/sequelize/SequelizeEmailRepository.js",
        "seeders/20261004000001-pedidos-de-prueba.js",
      ])
    ).toEqual([]);
  });
});
