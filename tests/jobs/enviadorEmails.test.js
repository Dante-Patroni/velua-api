const {
  EnviadorEmails,
  crearEnviadorEmails,
  INTENTOS_MAX,
  ESPERAS_MIN,
  PRIORIDAD,
} = require("../../src/jobs/enviadorEmails");
const { leerConfigMail } = require("../../src/config/mail");

const AHORA = new Date("2026-12-05T18:00:00.000Z");

const CONFIG_PROD = leerConfigMail({
  NODE_ENV: "production",
  RESEND_API_KEY: "re_clave",
  EMAIL_REMITENTE: "avisos@velua.test",
  EMAIL_REMITENTE_NOMBRE: "Velua",
  EMAIL_RESPONDER_A: "tienda@ejemplo.test",
  URL_WEB: "https://velua.test",
});

const CONFIG_DEV = leerConfigMail({
  NODE_ENV: "development",
  RESEND_API_KEY: "re_clave",
  EMAIL_REMITENTE: "avisos@velua.test",
  EMAIL_DESTINO_PRUEBA: "dante@ejemplo.test",
  URL_WEB: "http://localhost:5173",
});

/**
 * @description Un mail ya tomado por la vuelta (estado enviando, intento sumado).
 * @param {Object} [cambios] - Campos a cambiar.
 * @returns {Object} Mail.
 */
const mail = (cambios = {}) => ({
  id: 41,
  pedidoId: 7,
  tipo: "pago_confirmado",
  destinatario: "ana@ejemplo.test",
  datos: { numero: "VEL-TV89DE", nombre: "Ana", total: "8075.00" },
  estado: "enviando",
  intentos: 1,
  tomadoEn: new Date("2026-12-05T17:59:00.000Z"),
  ...cambios,
});

/**
 * @description Arma el enviador con un repositorio y un transporte falsos.
 * @param {Object} [opciones] - Lote, resultado del transporte y configuración.
 * @returns {{enviador: EnviadorEmails, repo: Object, transporte: Object, logger: Object}} Piezas.
 */
const crear = ({
  lote = [mail()],
  resultado = { ok: true, reintentar: false, codigo: null },
  config = CONFIG_PROD,
} = {}) => {
  const repo = {
    liberarColgados: jest.fn().mockResolvedValue({ liberados: 0, fallidos: 0 }),
    tomarLote: jest.fn().mockResolvedValue(lote),
    marcarEnviado: jest.fn().mockResolvedValue(),
    marcarReintento: jest.fn().mockResolvedValue(),
    marcarFallido: jest.fn().mockResolvedValue(),
  };
  const transporte = { enviar: jest.fn().mockResolvedValue(resultado) };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const enviador = new EnviadorEmails({
    emailRepository: repo,
    transporte,
    config,
    logger,
    ahora: () => AHORA,
  });
  return { enviador, repo, transporte, logger };
};

/**
 * @description Todo lo que se escribió en el log, en un solo texto.
 * @param {Object} logger - Logger falso.
 * @returns {string} Las líneas del log.
 */
const textoDelLog = (logger) =>
  [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls]
    .flat()
    .join("\n");

describe("EnviadorEmails.ejecutarVuelta", () => {
  it("libera los colgados, toma el lote con la prioridad, manda y marca enviado", async () => {
    const { enviador, repo, transporte } = crear();

    const r = await enviador.ejecutarVuelta();

    expect(r).toEqual({ tomados: 1, enviados: 1, reintentos: 0, fallidos: 0, errores: 0 });
    expect(repo.liberarColgados).toHaveBeenCalledWith(
      new Date(AHORA.getTime() - 10 * 60 * 1000),
      INTENTOS_MAX
    );
    expect(repo.tomarLote).toHaveBeenCalledWith(AHORA, 20, PRIORIDAD);
    expect(transporte.enviar).toHaveBeenCalledWith(
      expect.objectContaining({
        de: "Velua <avisos@velua.test>",
        para: "ana@ejemplo.test",
        responderA: "tienda@ejemplo.test",
        asunto: "Confirmamos tu pago",
        idempotencia: "email/41",
      })
    );
    expect(repo.marcarEnviado).toHaveBeenCalledWith(
      expect.objectContaining({ id: 41, tomadoEn: mail().tomadoEn }),
      AHORA
    );
  });

  it("van primero el código de arrepentimiento y el aviso de pago para revisar", () => {
    // El aviso de arrepentimiento a la dueña va con prioridad normal, así cada
    // solicitud falsa del formulario público no le quita el doble de cuota a los
    // pedidos. El de pago para revisar no se dispara desde afuera y puede haber
    // plata para devolver.
    expect([...PRIORIDAD]).toEqual(["arrepentimiento_recibido", "aviso_revision_pago"]);
  });

  it("fuera de producción, el mail va a EMAIL_DESTINO_PRUEBA, nunca a la clienta", async () => {
    const { enviador, transporte } = crear({ config: CONFIG_DEV });

    await enviador.ejecutarVuelta();

    expect(transporte.enviar.mock.calls[0][0].para).toBe("dante@ejemplo.test");
  });

  it.each([
    ["429", "HTTP_429"],
    ["5xx", "HTTP_503"],
    ["timeout", "TIMEOUT"],
  ])("ante un %s, reintenta con la espera del intento", async (_caso, codigo) => {
    const { enviador, repo } = crear({
      lote: [mail({ intentos: 2 })],
      resultado: { ok: false, reintentar: true, codigo },
    });

    const r = await enviador.ejecutarVuelta();

    expect(r.reintentos).toBe(1);
    const espera = ESPERAS_MIN[1] * 60 * 1000;
    expect(repo.marcarReintento).toHaveBeenCalledWith(
      expect.objectContaining({ id: 41 }),
      codigo,
      new Date(AHORA.getTime() + espera)
    );
    expect(repo.marcarFallido).not.toHaveBeenCalled();
  });

  it("las esperas crecen y el último intento no se reintenta", async () => {
    expect([...ESPERAS_MIN]).toEqual([...ESPERAS_MIN].sort((a, b) => a - b));
    // La cuota diaria se renueva a la medianoche UTC o a las 24 horas: el último
    // intento tiene que caer después de un día entero, en cualquiera de los dos casos.
    expect(ESPERAS_MIN.reduce((a, b) => a + b, 0)).toBeGreaterThan(1440);
    expect(ESPERAS_MIN.at(-1)).toBeGreaterThanOrEqual(1440);

    const { enviador, repo } = crear({
      lote: [mail({ intentos: INTENTOS_MAX })],
      resultado: { ok: false, reintentar: true, codigo: "HTTP_503" },
    });

    await enviador.ejecutarVuelta();

    expect(repo.marcarReintento).not.toHaveBeenCalled();
    expect(repo.marcarFallido).toHaveBeenCalledWith(
      expect.objectContaining({ id: 41 }),
      "HTTP_503"
    );
  });

  it("un rechazo permanente (4xx) va a fallido enseguida, sin reintentar", async () => {
    const { enviador, repo } = crear({
      resultado: { ok: false, reintentar: false, codigo: "HTTP_422" },
    });

    const r = await enviador.ejecutarVuelta();

    expect(r.fallidos).toBe(1);
    expect(repo.marcarFallido).toHaveBeenCalledWith(
      expect.objectContaining({ id: 41 }),
      "HTTP_422"
    );
    expect(repo.marcarReintento).not.toHaveBeenCalled();
  });

  it.each([
    ["tipo desconocido", { tipo: "otro" }, "TIPO_DESCONOCIDO"],
    ["datos con otra forma", { datos: { numero: "x" } }, "NUMERO_INVALIDO"],
    [
      "destinatario con salto de línea",
      { destinatario: "ana@ejemplo.test\nBcc: x@y.test" },
      "DESTINATARIO_INVALIDO",
    ],
  ])("%s: fallido sin llamar a Resend", async (_caso, cambios, codigo) => {
    const { enviador, repo, transporte } = crear({ lote: [mail(cambios)] });

    await enviador.ejecutarVuelta();

    expect(transporte.enviar).not.toHaveBeenCalled();
    expect(repo.marcarFallido).toHaveBeenCalledWith(expect.objectContaining({ id: 41 }), codigo);
  });

  it("el log nombra id, tipo y pedido, nunca el destinatario ni el cuerpo", async () => {
    const { enviador, logger } = crear({
      lote: [mail(), mail({ id: 42, destinatario: "otra@ejemplo.test" })],
      resultado: { ok: false, reintentar: false, codigo: "HTTP_422" },
    });

    await enviador.ejecutarVuelta();

    const log = textoDelLog(logger);
    expect(log).toContain("#41 pago_confirmado pedido 7");
    expect(log).not.toMatch(/ejemplo\.test|Ana|8075|VEL-TV89DE/);
  });

  it("si anotar el resultado falla, sigue con el resto y lo cuenta como error", async () => {
    const { enviador, repo } = crear({ lote: [mail(), mail({ id: 42 })] });
    repo.marcarEnviado.mockRejectedValueOnce(new Error("Lock wait timeout ana@ejemplo.test"));

    const r = await enviador.ejecutarVuelta();

    expect(r).toEqual(expect.objectContaining({ enviados: 1, errores: 1 }));
    expect(repo.marcarEnviado).toHaveBeenCalledTimes(2);
  });

  it("si no puede tomar el lote, no lanza y no escribe el mensaje de la base en el log", async () => {
    const { enviador, repo, logger } = crear();
    repo.tomarLote.mockRejectedValue(new Error("Access denied for user 'velua'@'10.0.0.1'"));

    const r = await enviador.ejecutarVuelta();

    expect(r.errores).toBe(1);
    expect(textoDelLog(logger)).not.toContain("Access denied");
  });

  it("si la vuelta anterior no terminó, esta no hace nada", async () => {
    const { enviador, repo, transporte } = crear();
    let soltar;
    transporte.enviar.mockImplementationOnce(
      () => new Promise((ok) => (soltar = () => ok({ ok: true, reintentar: false, codigo: null })))
    );

    const primera = enviador.ejecutarVuelta();
    await new Promise((ok) => setImmediate(ok));
    const segunda = await enviador.ejecutarVuelta();
    soltar();
    await primera;

    expect(segunda.salteada).toBe(true);
    expect(repo.tomarLote).toHaveBeenCalledTimes(1);
  });

  it("avisa en el log una vez por vuelta cuando la cuota diaria pasa de 80", async () => {
    const { enviador, logger } = crear({
      lote: [mail(), mail({ id: 42 })],
      resultado: { ok: true, reintentar: false, codigo: null, cuotaDiaria: 83 },
    });

    const r = await enviador.ejecutarVuelta();

    expect(r.cuotaDiaria).toBe(83);
    const avisos = logger.warn.mock.calls.flat().filter((l) => l.includes("cuota diaria"));
    expect(avisos).toEqual([expect.stringContaining("83 mails usados hoy")]);
  });

  it("con la cuota por debajo de 80, no avisa", async () => {
    const { enviador, logger } = crear({
      resultado: { ok: true, reintentar: false, codigo: null, cuotaDiaria: 79 },
    });

    const r = await enviador.ejecutarVuelta();

    expect(r).not.toHaveProperty("cuotaDiaria");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("avisa en el log cuando libera colgados", async () => {
    const { enviador, repo, logger } = crear({ lote: [] });
    repo.liberarColgados.mockResolvedValue({ liberados: 2, fallidos: 1 });

    await enviador.ejecutarVuelta();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("2 vuelven a la cola, 1 fallidos")
    );
  });
});

describe("crearEnviadorEmails", () => {
  it("sin configuración válida no lo arma y avisa la variable, no el valor", () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    const e = crearEnviadorEmails(
      {},
      { env: { NODE_ENV: "production", RESEND_API_KEY: "sk_secreto" }, logger }
    );

    expect(e).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("RESEND_API_KEY"));
    expect(textoDelLog(logger)).not.toContain("sk_secreto");
  });

  it("fuera de producción avisa que todo va al destino de prueba", () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const env = {
      NODE_ENV: "development",
      RESEND_API_KEY: "re_clave",
      EMAIL_REMITENTE: "avisos@velua.test",
      EMAIL_DESTINO_PRUEBA: "dante@ejemplo.test",
      URL_WEB: "http://localhost:5173",
    };

    const e = crearEnviadorEmails({}, { env, logger });

    expect(e).toBeInstanceOf(EnviadorEmails);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("EMAIL_DESTINO_PRUEBA"));
    expect(textoDelLog(logger)).not.toContain("dante@");
  });
});
