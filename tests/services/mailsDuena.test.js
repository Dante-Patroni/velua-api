const {
  TIPOS_DUENA,
  leerDestinoAvisos,
  avisoParaDuena,
  encolarParaDuena,
  revisarDestinoAvisos,
} = require("../../src/services/mailsDuena");
const { TIPOS } = require("../../src/mailer/plantillas");

const ENV = Object.freeze({
  EMAIL_AVISOS: "duena@velua.test",
  EMAIL_REMITENTE: "avisos@velua.test",
});

const AVISO = Object.freeze({
  pedidoId: 7,
  tipo: "aviso_pago_aprobado",
  datos: { numero: "VEL-TV89DE", total: "8075.00", medioPago: "mercadopago" },
});

// Los tests estructurales de las dos puertas (nadie más usa encolarEmail, ni
// EmailPendiente, ni la tabla con SQL crudo) están en tests/services/mailsClienta.test.js.

describe("TIPOS_DUENA", () => {
  test("es una lista cerrada y cada tipo tiene plantilla", () => {
    expect(Object.isFrozen(TIPOS_DUENA)).toBe(true);
    for (const tipo of TIPOS_DUENA) {
      expect(TIPOS).toContain(tipo);
    }
  });

  test("incluye el aviso de arrepentimiento, que no empieza con aviso_", () => {
    expect(TIPOS_DUENA).toContain("arrepentimiento_aviso");
  });
});

describe("leerDestinoAvisos", () => {
  test("con una dirección válida, distinta del remitente, la devuelve", () => {
    expect(leerDestinoAvisos(ENV)).toEqual({ destino: "duena@velua.test", motivo: null });
  });

  test.each([
    ["sin la variable", {}, "Falta EMAIL_AVISOS"],
    ["vacía", { EMAIL_AVISOS: "   " }, "Falta EMAIL_AVISOS"],
    [
      "con un salto de línea",
      { EMAIL_AVISOS: "duena@velua.test\r\nBcc: x@y.test" },
      "no es válido",
    ],
    ["con dos direcciones", { EMAIL_AVISOS: "a@velua.test,b@velua.test" }, "no es válido"],
    [
      "igual al remitente, que no recibe correo",
      { EMAIL_AVISOS: "Avisos@Velua.test", EMAIL_REMITENTE: "avisos@velua.test" },
      "igual a EMAIL_REMITENTE",
    ],
  ])("%s, no hay destino y el motivo no muestra el valor", (_caso, env, motivo) => {
    const r = leerDestinoAvisos(env);

    expect(r.destino).toBeNull();
    expect(r.motivo).toContain(motivo);
    expect(r.motivo).not.toMatch(/@/);
  });
});

describe("avisoParaDuena", () => {
  test("el destinatario sale siempre de EMAIL_AVISOS, aunque el aviso traiga otro", () => {
    const fila = avisoParaDuena({ ...AVISO, destinatario: "otra@malo.test" }, ENV);

    expect(fila.destinatario).toBe("duena@velua.test");
  });

  test("solo guarda los datos mínimos: lo de la clienta no llega a la cola", () => {
    const fila = avisoParaDuena(
      {
        ...AVISO,
        datos: {
          ...AVISO.datos,
          nombre: "Valentina",
          clienteEmail: "valentina@ejemplo.test",
          telefono: "3584000000",
          direccion: "Calle Falsa 123",
          motivo: "llamame",
        },
      },
      ENV
    );

    expect(fila).toEqual({
      pedidoId: 7,
      tipo: "aviso_pago_aprobado",
      destinatario: "duena@velua.test",
      datos: { numero: "VEL-TV89DE", total: "8075.00", medioPago: "mercadopago" },
    });
  });

  test("sin pedido, no inventa un pedidoId", () => {
    const fila = avisoParaDuena(
      { tipo: "arrepentimiento_aviso", datos: { codigo: "ARR-K7Q2XM", pedidoNumero: null } },
      ENV
    );

    expect(fila).not.toHaveProperty("pedidoId");
    expect(fila.datos).toEqual({ codigo: "ARR-K7Q2XM", pedidoNumero: null });
  });

  test("sin destino válido devuelve null", () => {
    expect(avisoParaDuena(AVISO, {})).toBeNull();
  });

  test.each(["pago_confirmado", "pedido_recibido", "aviso_inventado", undefined])(
    "un tipo que no es de la dueña (%s) lanza, aun sin destino",
    (tipo) => {
      expect(() => avisoParaDuena({ ...AVISO, tipo }, ENV)).toThrow("TIPO_NO_ES_DE_LA_DUENA");
      expect(() => avisoParaDuena({ ...AVISO, tipo }, {})).toThrow("TIPO_NO_ES_DE_LA_DUENA");
    }
  );
});

describe("encolarParaDuena", () => {
  test("con destino, encola una vez y devuelve true", async () => {
    const tx = { encolarEmail: jest.fn().mockResolvedValue() };

    expect(await encolarParaDuena(tx, AVISO, ENV)).toBe(true);
    expect(tx.encolarEmail).toHaveBeenCalledTimes(1);
    expect(tx.encolarEmail).toHaveBeenCalledWith(
      expect.objectContaining({ tipo: "aviso_pago_aprobado", destinatario: "duena@velua.test" })
    );
  });

  test("sin destino, no encola y la operación sigue (false, sin lanzar)", async () => {
    const tx = { encolarEmail: jest.fn() };

    expect(await encolarParaDuena(tx, AVISO, { EMAIL_AVISOS: "no-es-un-mail" })).toBe(false);
    expect(tx.encolarEmail).not.toHaveBeenCalled();
  });

  test("si encolar falla, el error sube para que la transacción vuelva atrás", async () => {
    const tx = { encolarEmail: jest.fn().mockRejectedValue(new Error("ERROR_DE_BASE")) };

    await expect(encolarParaDuena(tx, AVISO, ENV)).rejects.toThrow("ERROR_DE_BASE");
  });

  test("por defecto lee process.env", async () => {
    const antes = process.env.EMAIL_AVISOS;
    process.env.EMAIL_AVISOS = "duena@velua.test";
    try {
      const tx = { encolarEmail: jest.fn().mockResolvedValue() };
      expect(await encolarParaDuena(tx, AVISO)).toBe(true);
    } finally {
      if (antes === undefined) delete process.env.EMAIL_AVISOS;
      else process.env.EMAIL_AVISOS = antes;
    }
  });
});

describe("revisarDestinoAvisos, al arrancar", () => {
  const logger = () => ({ warn: jest.fn(), error: jest.fn() });

  test("con destino válido no dice nada", () => {
    const l = logger();

    expect(revisarDestinoAvisos({ env: ENV, logger: l })).toBe(true);
    expect(l.warn).not.toHaveBeenCalled();
    expect(l.error).not.toHaveBeenCalled();
  });

  test("en producción, la falta es un error (no frena el arranque)", () => {
    const l = logger();

    expect(revisarDestinoAvisos({ env: { NODE_ENV: "production" }, logger: l })).toBe(false);
    expect(l.error).toHaveBeenCalledWith(expect.stringContaining("Falta EMAIL_AVISOS"));
    expect(l.warn).not.toHaveBeenCalled();
  });

  test("en producción, igual al remitente también es un error", () => {
    const l = logger();
    const env = {
      NODE_ENV: "production",
      EMAIL_AVISOS: "avisos@velua.test",
      EMAIL_REMITENTE: "avisos@velua.test",
    };

    revisarDestinoAvisos({ env, logger: l });

    expect(l.error).toHaveBeenCalledWith(expect.stringContaining("EMAIL_REMITENTE"));
    expect(l.error.mock.calls[0][0]).not.toContain("avisos@velua.test");
  });

  test("fuera de producción, la falta es un warn", () => {
    const l = logger();

    revisarDestinoAvisos({ env: { NODE_ENV: "development" }, logger: l });

    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(l.error).not.toHaveBeenCalled();
  });
});
