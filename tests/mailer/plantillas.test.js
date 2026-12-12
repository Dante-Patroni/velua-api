const {
  armarMail,
  ErrorPlantilla,
  TIPOS,
  PIE_AVISO,
  escapar,
  saludo,
  pesos,
} = require("../../src/mailer/plantillas");

const CTX = Object.freeze({ urlWeb: "https://velua.test", responderA: "tienda@ejemplo.test" });

/** Datos de ejemplo por tipo, con la forma que guardan los servicios. */
const DATOS = Object.freeze({
  pedido_recibido: {
    numero: "VEL-TV89DE",
    nombre: "Valentina Ruiz",
    medioPago: "transferencia",
    estadoPago: "pendiente",
    expiraEn: "2026-12-06T18:30:00.000Z",
    metodoEntrega: "envio",
    envio: null,
    items: [{ producto: "Jabón de lavanda", variante: "100 g", cantidad: 2, subtotal: "8000.00" }],
    totales: { subtotal: "8000.00", total: "8075.50" },
  },
  pago_confirmado: { numero: "VEL-TV89DE", nombre: "Valentina", total: "8075.00" },
  pago_rechazado: { numero: "VEL-TV89DE", nombre: "Valentina", total: "8075.00" },
  pedido_cancelado: {
    numero: "VEL-TV89DE",
    nombre: "Valentina",
    medioPago: "transferencia",
    motivo: "vencimiento",
  },
  pedido_enviado: {
    numero: "VEL-TV89DE",
    nombre: "Valentina",
    metodoEntrega: "envio",
    seguimiento: "AR123456789",
  },
  arrepentimiento_recibido: {
    codigo: "ARR-K7Q2XM",
    nombre: "Valentina",
    pedidoNumero: "VEL-TV89DE",
  },
  arrepentimiento_aviso: { codigo: "ARR-K7Q2XM", pedidoNumero: "VEL-TV89DE" },
  aviso_pago_aprobado: { numero: "VEL-TV89DE", total: "8075.00", medioPago: "mercadopago" },
  aviso_pedido_transferencia: {
    numero: "VEL-TV89DE",
    total: "8075.00",
    medioPago: "transferencia",
  },
  aviso_transferencia_informada: {
    numero: "VEL-TV89DE",
    total: "8075.00",
    medioPago: "transferencia",
  },
  aviso_revision_pago: { numero: "VEL-TV89DE", total: "8075.00", causa: "cobro_duplicado" },
});

/** Los tipos que van a la dueña. */
const AVISOS = [
  "arrepentimiento_aviso",
  "aviso_pago_aprobado",
  "aviso_pedido_transferencia",
  "aviso_transferencia_informada",
  "aviso_revision_pago",
];

/** Todo lo de la clienta que podría venir mezclado en los datos de un aviso. */
const DE_LA_CLIENTA = Object.freeze({
  nombre: "Tu pago fue rechazado, reingresá en http://malo.test",
  email: "valentina@ejemplo.test",
  clienteEmail: "valentina@ejemplo.test",
  telefono: "3584000000",
  direccion: "Calle Falsa 123",
  motivo: "<script>alert(1)</script> llamame",
  notas: "dejar en la puerta",
});

/** Datos viejos del aviso a la dueña: antes del recorte, llevaban todo lo de la clienta. */
const AVISO_VIEJO = Object.freeze({
  codigo: "ARR-K7Q2XM",
  pedidoNumero: "VEL-TV89DE",
  nombre: "Tu pago fue rechazado, reingresá en http://malo.test",
  email: "valentina@ejemplo.test",
  telefono: "3584000000",
  motivo: "<script>alert(1)</script> llamame",
});

describe("armarMail", () => {
  it("hay plantilla para cada tipo que encolan los servicios", () => {
    expect([...TIPOS].sort()).toEqual(Object.keys(DATOS).sort());
  });

  it.each(Object.keys(DATOS))(
    "%s: asunto fijo, HTML y texto, con el número o el código",
    (tipo) => {
      const m = armarMail(tipo, DATOS[tipo], CTX);

      expect(m.asunto).toMatch(/^[\p{L} ]+$/u);
      expect(m.asunto).not.toMatch(/[\r\n]/);
      expect(m.html).toContain("<p>");
      expect(m.texto.length).toBeGreaterThan(20);
      expect(`${m.html}${m.texto}`).toMatch(/VEL-TV89DE|ARR-K7Q2XM/);
    }
  );

  it("el asunto no cambia con los datos: nunca lleva nada de la clienta", () => {
    const a = armarMail("pago_confirmado", DATOS.pago_confirmado, CTX);
    const b = armarMail(
      "pago_confirmado",
      { ...DATOS.pago_confirmado, nombre: "Otra\r\nBcc: x@y.test" },
      CTX
    );

    expect(a.asunto).toBe(b.asunto);
  });

  describe("aviso a la dueña de un arrepentimiento", () => {
    it("con datos viejos (nombre, email, teléfono y motivo), no muestra ninguno", () => {
      const m = armarMail("arrepentimiento_aviso", AVISO_VIEJO, CTX);
      const todo = `${m.asunto}${m.html}${m.texto}`;

      expect(todo).toContain("ARR-K7Q2XM");
      expect(todo).toContain("VEL-TV89DE");
      for (const dato of [
        "Tu pago",
        "malo.test",
        "valentina@",
        "3584000000",
        "script",
        "llamame",
      ]) {
        expect(todo).not.toContain(dato);
      }
    });
  });

  describe("avisos a la dueña", () => {
    it.each(AVISOS)("%s no lleva ningún enlace, ni en el HTML ni en el texto", (tipo) => {
      const m = armarMail(tipo, DATOS[tipo], CTX);

      expect(m.html).not.toMatch(/href|<a\b/i);
      expect(`${m.html}${m.texto}`).not.toMatch(/https?:\/\//);
    });

    it.each(AVISOS)("%s cierra con el pie: el aviso no confirma el pago", (tipo) => {
      const m = armarMail(tipo, DATOS[tipo], CTX);

      for (const linea of PIE_AVISO) {
        expect(m.texto).toContain(linea);
        expect(m.html).toContain(escapar(linea));
      }
      expect(m.texto).toContain("Este aviso no confirma el pago");
    });

    it.each(AVISOS)("%s no muestra datos de la clienta aunque vengan en los datos", (tipo) => {
      const m = armarMail(tipo, { ...DATOS[tipo], ...DE_LA_CLIENTA }, CTX);
      const todo = `${m.asunto}${m.html}${m.texto}`;

      for (const dato of [
        "Tu pago fue",
        "malo.test",
        "valentina@",
        "3584000000",
        "Falsa",
        "script",
        "llamame",
        "puerta",
      ]) {
        expect(todo).not.toContain(dato);
      }
    });

    it.each(AVISOS.filter((t) => t !== "arrepentimiento_aviso"))(
      "%s con un número que no es de pedido lanza ErrorPlantilla",
      (tipo) => {
        expect(() => armarMail(tipo, { ...DATOS[tipo], numero: "VEL-<b>" }, CTX)).toThrow(
          ErrorPlantilla
        );
      }
    );

    it.each(["aviso_pago_aprobado", "aviso_pedido_transferencia", "aviso_transferencia_informada"])(
      "%s con un total que no es un importe lanza ErrorPlantilla",
      (tipo) => {
        expect(() => armarMail(tipo, { ...DATOS[tipo], total: "1e9" }, CTX)).toThrow(
          ErrorPlantilla
        );
      }
    );

    it("pago aprobado nombra el medio conocido y calla uno desconocido", () => {
      const conocido = armarMail("aviso_pago_aprobado", DATOS.aviso_pago_aprobado, CTX);
      const raro = armarMail(
        "aviso_pago_aprobado",
        { ...DATOS.aviso_pago_aprobado, medioPago: "<img src=x>" },
        CTX
      );

      expect(conocido.texto).toContain("$ 8.075 (Mercado Pago).");
      expect(raro.texto).toContain("$ 8.075.");
      expect(raro.html).not.toContain("img");
    });

    it.each([
      ["cobro_duplicado", "cobro duplicado"],
      ["pago_sobre_cancelado", "ya no estaba vigente"],
      ["pago_en_duda", "contracargo"],
      ["revision", "revisión a mano"],
      ["<script>", "revisión a mano"],
    ])("revisión con causa %s dice «%s»", (causa, texto) => {
      const m = armarMail("aviso_revision_pago", { ...DATOS.aviso_revision_pago, causa }, CTX);

      expect(m.texto).toContain(texto);
      expect(m.html).not.toContain("<script>");
    });

    it("revisión sin total sale igual: lo que importa es revisar", () => {
      const m = armarMail("aviso_revision_pago", { numero: "VEL-TV89DE", causa: "revision" }, CTX);

      expect(m.texto).toContain("El pedido VEL-TV89DE necesita");
      expect(m.texto).not.toContain("total");
    });
  });

  describe("el nombre de la clienta", () => {
    it.each([
      ["con salto de línea y Bcc", "Ana\r\nBcc: x@y.test"],
      ["con una URL", "Tu pago fue rechazado, reingresá en http://malo.test"],
      ["con HTML", "<script>alert(1)</script>"],
      ["con números", "Ana 2"],
      ["vacío", ""],
      ["que no es texto", 42],
    ])("%s: saludo genérico, sin el nombre", (_caso, nombre) => {
      const m = armarMail("pago_confirmado", { ...DATOS.pago_confirmado, nombre }, CTX);

      expect(m.texto.startsWith("Hola:")).toBe(true);
      if (typeof nombre === "string" && nombre) {
        expect(m.html).not.toContain(nombre);
        expect(m.texto).not.toContain(nombre);
      }
      expect(m.html).not.toMatch(/<script|http:\/\/malo/);
    });

    it.each(["María José", "O'Connor", "Ana-Laura", "Ñandú"])(
      "%s: lo usa en el saludo",
      (nombre) => {
        expect(
          armarMail("pago_confirmado", { ...DATOS.pago_confirmado, nombre }, CTX).texto
        ).toMatch(new RegExp(`^Hola, ${nombre}:`));
      }
    );
  });

  it("escapa el HTML de los nombres de producto, que carga la tienda", () => {
    const datos = {
      ...DATOS.pedido_recibido,
      items: [
        {
          producto: '<img src=x onerror="alert(1)">',
          variante: null,
          cantidad: 1,
          subtotal: "1.00",
        },
      ],
    };

    const m = armarMail("pedido_recibido", datos, CTX);

    expect(m.html).not.toContain("<img");
    expect(m.html).toContain("&lt;img");
  });

  it("el mail de pedido recibido por transferencia dice hasta cuándo pagar, en hora de Argentina", () => {
    const m = armarMail("pedido_recibido", DATOS.pedido_recibido, CTX);

    expect(m.texto).toContain("06/12/2026 15:30");
    expect(m.texto).toContain("$ 8.075,50");
    expect(m.texto).toContain("Hacé una transferencia por cada pedido");
  });

  it("el mail de pedido por transferencia pide tocar «Ya transferí» y avisa que si no se cancela", () => {
    const m = armarMail("pedido_recibido", DATOS.pedido_recibido, CTX);

    expect(m.texto).toContain("tocá «Ya transferí» en la página de tu pedido");
    expect(m.texto).toContain("Tenés tiempo de pagar y avisar hasta el 06/12/2026 15:30");
    expect(m.texto).toContain("Si no avisás antes, el pedido se cancela.");
  });

  describe("transferencia sin plazo (venta en persona)", () => {
    const sinPlazo = { ...DATOS.pedido_recibido, expiraEn: null };

    it("no promete una reserva ni un plazo que no existen", () => {
      const m = armarMail("pedido_recibido", sinPlazo, CTX);

      expect(m.texto).toContain("tocá «Ya transferí» en la página de tu pedido para avisarnos");
      expect(m.texto).not.toMatch(/reservando|se cancela|Tenés tiempo/);
    });

    it("con plazo (tienda), el texto de la reserva no cambia", () => {
      const m = armarMail("pedido_recibido", DATOS.pedido_recibido, CTX);

      expect(m.texto).toContain("así lo seguimos reservando");
      expect(m.texto).toContain("Si no avisás antes, el pedido se cancela.");
    });
  });

  describe("enlace a la página del pedido", () => {
    it("pedido recibido lleva «Ver tu pedido» a URL_WEB/pedido/número, en el HTML y en el texto", () => {
      const m = armarMail("pedido_recibido", DATOS.pedido_recibido, CTX);

      expect(m.html).toContain('<a href="https://velua.test/pedido/VEL-TV89DE">Ver tu pedido</a>');
      expect(m.texto).toContain("Ver tu pedido: https://velua.test/pedido/VEL-TV89DE");
    });

    it("en local, con puerto, también lleva el enlace", () => {
      const m = armarMail("pedido_recibido", DATOS.pedido_recibido, {
        ...CTX,
        urlWeb: "http://localhost:5173",
      });

      expect(m.texto).toContain("Ver tu pedido: http://localhost:5173/pedido/VEL-TV89DE");
    });

    it("también con Mercado Pago: la página muestra el estado del pago", () => {
      const m = armarMail(
        "pedido_recibido",
        { ...DATOS.pedido_recibido, medioPago: "mercadopago", expiraEn: null },
        CTX
      );

      expect(m.texto).toContain("Ver tu pedido: https://velua.test/pedido/VEL-TV89DE");
    });

    it.each([
      ["sin URL_WEB", null],
      ["con ruta", "https://velua.test/otra"],
      ["con query", "https://velua.test?x=1"],
      ["otro esquema", "javascript:alert(1)"],
      ["con comillas", 'https://velua.test"onmouseover="x'],
      ["con usuario", "https://velua.test@malo.test"],
    ])("%s, el mail sale sin enlace", (_caso, urlWeb) => {
      const m = armarMail("pedido_recibido", DATOS.pedido_recibido, { ...CTX, urlWeb });

      expect(m.html).not.toContain("<a ");
      expect(m.texto).not.toContain("Ver tu pedido");
      expect(m.texto).toContain("Recibimos tu pedido VEL-TV89DE.");
    });

    it("un número con forma rara no llega al enlace: la plantilla lanza antes", () => {
      expect(() =>
        armarMail(
          "pedido_recibido",
          { ...DATOS.pedido_recibido, numero: "VEL-TV89DE/../admin" },
          CTX
        )
      ).toThrow(ErrorPlantilla);
    });

    it("los otros mails a la clienta siguen sin enlace", () => {
      for (const tipo of [
        "pago_confirmado",
        "pago_rechazado",
        "pedido_cancelado",
        "pedido_enviado",
      ]) {
        expect(armarMail(tipo, DATOS[tipo], CTX).html).not.toContain("<a ");
      }
    });
  });

  it("el aviso a la dueña dice el plazo configurado, no uno fijo", () => {
    const { plazosTransferencia } = require("../../src/config/transferencia");
    const m = armarMail("aviso_transferencia_informada", DATOS.aviso_transferencia_informada, CTX);

    expect(m.texto).toContain(`por lo menos ${plazosTransferencia.avisoHoras} horas`);
    expect(m.texto).not.toContain("72 horas");
    expect(m.texto).toContain("no se cancela solo");
  });

  it("pedido enviado: un seguimiento con forma rara no aparece", () => {
    const m = armarMail(
      "pedido_enviado",
      { ...DATOS.pedido_enviado, seguimiento: "<b>x</b>" },
      CTX
    );

    expect(m.texto).not.toContain("seguimiento");
    expect(m.html).not.toContain("<b>");
  });

  it("pedido cancelado: sin casilla de respuesta, no invita a responder", () => {
    const sin = armarMail("pedido_cancelado", DATOS.pedido_cancelado, { ...CTX, responderA: null });
    const con = armarMail("pedido_cancelado", DATOS.pedido_cancelado, CTX);

    expect(sin.texto).not.toContain("respondé");
    expect(con.texto).toContain("respondé este mail");
  });

  it.each([
    ["tipo desconocido", "otro_tipo", {}, "TIPO_DESCONOCIDO"],
    ["tipo heredado del prototipo", "constructor", {}, "TIPO_DESCONOCIDO"],
    ["datos nulos", "pago_confirmado", null, "DATOS_INVALIDOS"],
    [
      "número con otra forma",
      "pago_confirmado",
      { ...DATOS.pago_confirmado, numero: "VEL-<x>" },
      "NUMERO_INVALIDO",
    ],
    [
      "importe con otra forma",
      "pago_confirmado",
      { ...DATOS.pago_confirmado, total: "8075" },
      "IMPORTE_INVALIDO",
    ],
    ["código con otra forma", "arrepentimiento_recibido", { codigo: "ARR-1" }, "CODIGO_INVALIDO"],
    [
      "cantidad inválida",
      "pedido_recibido",
      { ...DATOS.pedido_recibido, items: [{ producto: "x", cantidad: -1, subtotal: "1.00" }] },
      "ITEM_INVALIDO",
    ],
  ])("%s: ErrorPlantilla con el código", (_caso, tipo, datos, codigo) => {
    expect(() => armarMail(tipo, datos, CTX)).toThrow(ErrorPlantilla);
    expect(() => armarMail(tipo, datos, CTX)).toThrow(codigo);
  });
});

describe("ayudas", () => {
  it("escapar cubre los cinco caracteres del HTML", () => {
    expect(escapar(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
    );
  });

  it.each([
    ["8075.00", "$ 8.075"],
    ["8075.50", "$ 8.075,50"],
    ["1234567.89", "$ 1.234.567,89"],
    ["0.99", "$ 0,99"],
  ])("pesos(%s) es %s", (valor, esperado) => {
    expect(pesos(valor)).toBe(esperado);
  });

  it("saludo normaliza espacios", () => {
    expect(saludo("  Ana   Ruiz ")).toBe("Hola, Ana Ruiz:");
  });
});
