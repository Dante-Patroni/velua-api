const util = require("util");

const {
  ClienteMiCorreo,
  ESPERA_TRAS_RECHAZO_MS,
  TAMANO_MAXIMO_RESPUESTA,
  elegirTarifa,
  RUTAS,
  PROVINCIAS,
} = require("../../../src/services/envios/clienteMiCorreo");

/**
 * Servidor falso de MiCorreo: responde como el manual (versión del 18/05/2026) y como
 * el manual no dice. Nunca se llama al Correo desde un test: el cliente recibe este
 * fetch inyectado, y el test falla si pide cualquier otra URL.
 *
 * Todos los valores son inventados (usuario, contraseña, customerId, token).
 */

const BASE = "https://api.correoargentino.com.ar/micorreo/v1";
const T0 = Date.parse("2026-12-16T18:00:00-03:00");

const CONFIG = Object.freeze({
  habilitado: true,
  motivo: null,
  urlBase: BASE,
  usuario: "usuario-inventado",
  password: "clave-inventada",
  customerId: "0000123456",
  cpOrigen: "5800",
});

/**
 * Tokens inventados con la forma de un JWT (tres partes separadas por punto), que es lo
 * único que el cliente verifica. A propósito no se parecen a uno real (no empiezan con
 * «eyJ» y son de baja entropía): así el escaneo de secretos del CI no los confunde con
 * un token, sin tener que silenciarlo.
 */
const TOKEN = "falso.falso.uno";
const TOKEN_2 = "falso.falso.dos";

/** Paquete de la caja grande, como lo arma calcularPaquete. */
const PAQUETE = Object.freeze({ alto: 9, ancho: 20, largo: 20, peso: 1000 });

/** Respuesta de /rates del manual, con las dos entregas y los dos productos de 2026. */
const TARIFAS_MANUAL = {
  customerId: "0000123456",
  validTo: "2026-12-17T18:00:00.000-03:00",
  rates: [
    {
      deliveredType: "D",
      productType: "CP",
      productName: "Correo Argentino Clasico",
      price: 5754.0,
      deliveryTimeMin: "2",
      deliveryTimeMax: "5",
    },
    {
      deliveredType: "D",
      productType: "EP",
      productName: "Correo Argentino Expreso",
      price: 6327.0,
      deliveryTimeMin: "1",
      deliveryTimeMax: "3",
    },
    {
      deliveredType: "S",
      productType: "CP",
      productName: "Correo Argentino Clasico",
      price: 498.06,
      deliveryTimeMin: 2,
      deliveryTimeMax: 5,
    },
  ],
};

/** Una sucursal como la del manual. Lleva responsable, mail y teléfono: no se copian. */
const sucursal = (cambios = {}) => ({
  code: "X0001",
  name: "Rio Cuarto Centro",
  manager: "Persona Inventada",
  email: "sucursal@ejemplo.test",
  phone: "(0358) 000000",
  services: { packageReception: true, pickupAvailability: true },
  location: {
    address: {
      streetName: "Calle Inventada",
      streetNumber: "123",
      floor: null,
      apartment: null,
      locality: "Rio Cuarto",
      city: "Rio Cuarto",
      province: "Cordoba",
      provinceCode: "X",
      postalCode: "X5800ABC",
    },
    latitude: "-33.1",
    longitude: "-64.3",
  },
  hours: {},
  status: "ACTIVE",
  ...cambios,
});

/**
 * @description Arma un servidor falso. Cada ruta responde con una lista de respuestas
 * (una por llamada; la última se repite).
 * @param {Object<string, Array<{status?: number, cuerpo?: *, texto?: string, falla?: Error}>>} rutas
 * @returns {{fetch: Function, llamadas: Array<{url: string, opciones: Object}>}}
 */
const servidorFalso = (rutas) => {
  const llamadas = [];
  const contador = {};
  const fetch = async (url, opciones) => {
    llamadas.push({ url, opciones });
    const { origin, pathname } = new URL(url);
    if (origin + pathname.replace(/\/(token|rates|agencies)$/, "") !== BASE) {
      throw new Error(`El cliente pidió una URL que no es la del Correo: ${url}`);
    }
    const ruta = pathname.slice(pathname.lastIndexOf("/"));
    const respuestas = rutas[ruta];
    if (!respuestas) throw new Error(`El servidor falso no tiene la ruta ${ruta}`);
    contador[ruta] = (contador[ruta] ?? 0) + 1;
    const r = respuestas[Math.min(contador[ruta], respuestas.length) - 1];
    if (r.falla) throw r.falla;
    const cuerpo = r.texto ?? JSON.stringify(r.cuerpo);
    return new Response(cuerpo, { status: r.status ?? 200 });
  };
  return { fetch, llamadas };
};

const tokenOk = (token = TOKEN, expires = "2026-12-16 23:00:00") => ({
  status: 200,
  cuerpo: { token, expires },
});

/**
 * @description Cliente contra un servidor falso, con el reloj fijo.
 * @param {Object} rutas - Respuestas por ruta.
 * @param {Object} [extra] - Opciones del cliente.
 */
const armar = (rutas, extra = {}) => {
  const servidor = servidorFalso(rutas);
  let ahora = T0;
  const cliente = new ClienteMiCorreo({
    config: CONFIG,
    fetch: servidor.fetch,
    ahora: () => ahora,
    ...extra,
  });
  return {
    cliente,
    llamadas: servidor.llamadas,
    avanzar: (ms) => {
      ahora += ms;
    },
    deRuta: (ruta) => servidor.llamadas.filter((l) => new URL(l.url).pathname.endsWith(ruta)),
  };
};

describe("ClienteMiCorreo: antes de llamar", () => {
  it("deshabilitado, no llama a nadie", async () => {
    const fetch = jest.fn();
    const cliente = new ClienteMiCorreo({ config: { habilitado: false }, fetch });

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "DESHABILITADO",
    });
    expect(await cliente.sucursales({ provincia: "X" })).toEqual({
      ok: false,
      codigo: "DESHABILITADO",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["CP de 3 dígitos", { cpDestino: "580", paquete: PAQUETE }],
    ["CP de 5 dígitos", { cpDestino: "58000", paquete: PAQUETE }],
    ["CP como número", { cpDestino: 5800, paquete: PAQUETE }],
    ["CP con una ruta", { cpDestino: "5800/../users/validate", paquete: PAQUETE }],
    ["tipo inventado", { cpDestino: "5800", tipo: "X", paquete: PAQUETE }],
    ["sin paquete", { cpDestino: "5800" }],
    ["peso 0", { cpDestino: "5800", paquete: { ...PAQUETE, peso: 0 } }],
    ["peso de más de 25 kg", { cpDestino: "5800", paquete: { ...PAQUETE, peso: 25001 } }],
    ["medida con decimales", { cpDestino: "5800", paquete: { ...PAQUETE, largo: 12.5 } }],
    ["medida como texto", { cpDestino: "5800", paquete: { ...PAQUETE, alto: "9" } }],
    ["lado de más de 150 cm", { cpDestino: "5800", paquete: { ...PAQUETE, largo: 151 } }],
    [
      "lados que suman más de 300 cm",
      { cpDestino: "5800", paquete: { alto: 100, ancho: 100, largo: 101, peso: 1000 } },
    ],
  ])("%s: DATOS_INVALIDOS sin llamar al Correo", async (_caso, pedido) => {
    const { cliente, llamadas } = armar({});

    expect(await cliente.cotizar(pedido)).toEqual({ ok: false, codigo: "DATOS_INVALIDOS" });
    expect(llamadas).toHaveLength(0);
  });

  it.each(["I", "O", "Ñ", "b", "BA", "", undefined, "B&customerId=1"])(
    "provincia %j: DATOS_INVALIDOS sin llamar al Correo",
    async (provincia) => {
      const { cliente, llamadas } = armar({});

      expect(await cliente.sucursales({ provincia })).toEqual({
        ok: false,
        codigo: "DATOS_INVALIDOS",
      });
      expect(llamadas).toHaveLength(0);
    }
  );

  it("las provincias son las 24 letras del manual", () => {
    expect(PROVINCIAS).toHaveLength(24);
    expect(PROVINCIAS).not.toEqual(expect.arrayContaining(["I"]));
    expect(PROVINCIAS).not.toEqual(expect.arrayContaining(["O"]));
  });
});

describe("ClienteMiCorreo: cotizar contra el servidor falso", () => {
  it("pide el token con Basic Auth y cotiza con Bearer, en las URLs exactas", async () => {
    const { cliente, llamadas } = armar({
      "/token": [tokenOk()],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    const r = await cliente.cotizar({ cpDestino: "1704", tipo: "D", paquete: PAQUETE });

    expect(r.ok).toBe(true);
    expect(llamadas.map((l) => [l.opciones.method, l.url])).toEqual([
      ["POST", `${BASE}/token`],
      ["POST", `${BASE}/rates`],
    ]);
    const basico = Buffer.from("usuario-inventado:clave-inventada").toString("base64");
    expect(llamadas[0].opciones.headers.Authorization).toBe(`Basic ${basico}`);
    expect(llamadas[1].opciones.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(llamadas[1].opciones.redirect).toBe("error");
    expect(JSON.parse(llamadas[1].opciones.body)).toEqual({
      customerId: "0000123456",
      postalCodeOrigin: "5800",
      postalCodeDestination: "1704",
      deliveredType: "D",
      dimensions: { weight: 1000, height: 9, width: 20, length: 20 },
    });
  });

  it("normaliza las tarifas: precio en centavos sin punto flotante y demoras como número", async () => {
    const { cliente } = armar({ "/token": [tokenOk()], "/rates": [{ cuerpo: TARIFAS_MANUAL }] });

    const r = await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(r.validoHastaMs).toBe(Date.parse("2026-12-17T18:00:00.000-03:00"));
    expect(r.tarifas).toEqual([
      {
        tipo: "D",
        producto: "CP",
        nombre: "Correo Argentino Clasico",
        precioCentavos: 575400,
        demoraMinDias: 2,
        demoraMaxDias: 5,
      },
      {
        tipo: "D",
        producto: "EP",
        nombre: "Correo Argentino Expreso",
        precioCentavos: 632700,
        demoraMinDias: 1,
        demoraMaxDias: 3,
      },
      {
        tipo: "S",
        producto: "CP",
        nombre: "Correo Argentino Clasico",
        precioCentavos: 49806,
        demoraMinDias: 2,
        demoraMaxDias: 5,
      },
    ]);
  });

  it("sin tipo, no manda deliveredType (el Correo cotiza las dos entregas)", async () => {
    const { cliente, llamadas } = armar({
      "/token": [tokenOk()],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await cliente.cotizar({ cpDestino: "X5800ABC", paquete: PAQUETE });

    expect(JSON.parse(llamadas[1].opciones.body)).not.toHaveProperty("deliveredType");
  });

  it("el resultado nunca lleva el token", async () => {
    const { cliente } = armar({ "/token": [tokenOk()], "/rates": [{ cuerpo: TARIFAS_MANUAL }] });

    const r = await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
});

describe("ClienteMiCorreo: el token", () => {
  it("se reusa mientras está vigente: dos cotizaciones, un solo /token", async () => {
    const { cliente, deRuta } = armar({
      "/token": [tokenOk()],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(deRuta("/token")).toHaveLength(1);
    expect(deRuta("/rates")).toHaveLength(2);
  });

  it("dos cotizaciones simultáneas sin token comparten un solo pedido de token", async () => {
    const { cliente, deRuta } = armar({
      "/token": [tokenOk()],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await Promise.all([
      cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }),
      cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }),
    ]);

    expect(deRuta("/token")).toHaveLength(1);
  });

  it("se renueva un minuto antes de vencer", async () => {
    const { cliente, deRuta, avanzar } = armar({
      "/token": [tokenOk(TOKEN, "2026-12-16 18:30:00"), tokenOk(TOKEN_2, "2026-12-16 23:00:00")],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    avanzar(28 * 60 * 1000); // 18:28: todavía vale
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    avanzar(90 * 1000); // 18:29:30: dentro del minuto de margen
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(deRuta("/token")).toHaveLength(2);
    expect(deRuta("/rates")[2].opciones.headers.Authorization).toBe(`Bearer ${TOKEN_2}`);
  });

  it("aunque el Correo diga que vence en un año, se guarda una hora como mucho", async () => {
    const { cliente, deRuta, avanzar } = armar({
      "/token": [tokenOk(TOKEN, "2027-12-16 18:00:00")],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    avanzar(60 * 60 * 1000);
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(deRuta("/token")).toHaveLength(2);
  });

  it.each([undefined, "mañana", "2026-12-16T23:00:00Z", "2026-12-16 17:00:00"])(
    "con expires %j (ilegible o vencido) el token sirve para una llamada y no se guarda",
    async (expires) => {
      const { cliente, deRuta } = armar({
        "/token": [{ cuerpo: { token: TOKEN, expires } }],
        "/rates": [{ cuerpo: TARIFAS_MANUAL }],
      });

      expect((await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).ok).toBe(true);
      await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

      expect(deRuta("/token")).toHaveLength(2);
    }
  );

  it("un 401 en /rates descarta el token, pide otro y reintenta una sola vez", async () => {
    const { cliente, deRuta } = armar({
      "/token": [tokenOk(TOKEN), tokenOk(TOKEN_2)],
      "/rates": [
        { status: 401, cuerpo: { code: "401", message: "Unauthorized" } },
        { cuerpo: TARIFAS_MANUAL },
      ],
    });

    const r = await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(r.ok).toBe(true);
    expect(deRuta("/token")).toHaveLength(2);
    expect(deRuta("/rates")[1].opciones.headers.Authorization).toBe(`Bearer ${TOKEN_2}`);
  });

  it("dos 401 seguidos: CREDENCIAL_RECHAZADA, sin un tercer intento", async () => {
    const { cliente, deRuta } = armar({
      "/token": [tokenOk()],
      "/rates": [{ status: 401, cuerpo: { code: "401", message: "Unauthorized" } }],
    });

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "CREDENCIAL_RECHAZADA",
    });
    expect(deRuta("/rates")).toHaveLength(2);
    expect(deRuta("/token")).toHaveLength(2);
  });

  it("si /token responde 401, CREDENCIAL_RECHAZADA y no se cotiza", async () => {
    const { cliente, deRuta } = armar({
      "/token": [{ status: 401, cuerpo: { code: "401", message: "Unauthorized" } }],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "CREDENCIAL_RECHAZADA",
    });
    expect(deRuta("/rates")).toHaveLength(0);
  });

  it.each([
    ["sin token", { expires: "2026-12-16 23:00:00" }],
    ["token que no es un JWT", { token: "no-es-un-jwt", expires: "2026-12-16 23:00:00" }],
    ["token como número", { token: 12345, expires: "2026-12-16 23:00:00" }],
  ])("/token con %s: RESPUESTA_INVALIDA", async (_caso, cuerpo) => {
    const { cliente, deRuta } = armar({
      "/token": [{ cuerpo }],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "RESPUESTA_INVALIDA",
    });
    expect(deRuta("/rates")).toHaveLength(0);
  });
});

describe("ClienteMiCorreo: respuestas que no hay que creer (fila 5, M6)", () => {
  const cotizarCon = async (respuestaRates) => {
    const { cliente, deRuta } = armar({ "/token": [tokenOk()], "/rates": [respuestaRates] });
    const r = await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    return { r, intentos: deRuta("/rates").length };
  };

  it.each([
    ["200 con error y code como texto (M6)", { cuerpo: { error: "Error inventado", code: "0" } }],
    ["200 con code como número", { cuerpo: { code: 402, message: "Cliente FAP no identificado" } }],
    ["200 con code y tarifas", { cuerpo: { ...TARIFAS_MANUAL, code: "0" } }],
  ])("%s: ERROR_CORREO", async (_caso, respuesta) => {
    expect((await cotizarCon(respuesta)).r).toEqual({ ok: false, codigo: "ERROR_CORREO" });
  });

  it.each([
    ["JSON roto", { texto: "{rates: [" }],
    ["HTML de una página de error", { texto: "<html>Servicio no disponible</html>" }],
    ["un array", { cuerpo: [] }],
    ["sin rates", { cuerpo: { validTo: TARIFAS_MANUAL.validTo } }],
    ["rates vacío", { cuerpo: { ...TARIFAS_MANUAL, rates: [] } }],
    ["sin validTo", { cuerpo: { ...TARIFAS_MANUAL, validTo: undefined } }],
    ["validTo ilegible", { cuerpo: { ...TARIFAS_MANUAL, validTo: "mañana" } }],
  ])("%s: RESPUESTA_INVALIDA", async (_caso, respuesta) => {
    expect((await cotizarCon(respuesta)).r).toEqual({ ok: false, codigo: "RESPUESTA_INVALIDA" });
  });

  const conPrecio = (price) => ({
    cuerpo: { ...TARIFAS_MANUAL, rates: [{ ...TARIFAS_MANUAL.rates[0], price }] },
  });

  it.each([
    ["0", 0],
    ["negativo", -5754],
    ["texto que no es un número", "gratis"],
    ["notación científica", 1e21],
    ["tres decimales", 5754.005],
    ["más de $100.000", 100000.01],
    ["null", null],
    ["un objeto", { amount: 5754, currency: "USD" }],
  ])("precio %s: RESPUESTA_INVALIDA", async (_caso, price) => {
    expect((await cotizarCon(conPrecio(price))).r).toEqual({
      ok: false,
      codigo: "RESPUESTA_INVALIDA",
    });
  });

  it('precio como texto decimal ("5754.00") se acepta', async () => {
    const { r } = await cotizarCon(conPrecio("5754.00"));
    expect(r.tarifas[0].precioCentavos).toBe(575400);
  });

  it("el tope de $100.000 se acepta justo", async () => {
    const { r } = await cotizarCon(conPrecio(100000));
    expect(r.tarifas[0].precioCentavos).toBe(10_000_000);
  });

  it.each([
    ["tipo inventado", { deliveredType: "X" }],
    ["producto con minúsculas", { productType: "cp" }],
    ["demora como texto raro", { deliveryTimeMin: "dos" }],
    ["demora mínima mayor que la máxima", { deliveryTimeMin: "6", deliveryTimeMax: "2" }],
  ])(
    "una tarifa con %s invalida toda la respuesta, aunque las otras estén bien",
    async (_c, cambio) => {
      const rates = [...TARIFAS_MANUAL.rates, { ...TARIFAS_MANUAL.rates[0], ...cambio }];
      expect((await cotizarCon({ cuerpo: { ...TARIFAS_MANUAL, rates } })).r).toEqual({
        ok: false,
        codigo: "RESPUESTA_INVALIDA",
      });
    }
  );

  it("un nombre de producto con caracteres de control se descarta, la tarifa no", async () => {
    const rates = [{ ...TARIFAS_MANUAL.rates[0], productName: "Clasico\u0000<script>" }];
    const { r } = await cotizarCon({ cuerpo: { ...TARIFAS_MANUAL, rates } });
    expect(r.tarifas[0].nombre).toBeNull();
    expect(r.tarifas[0].precioCentavos).toBe(575400);
  });

  it.each([400, 402, 403, 404, 409, 429, 500, 503])(
    "HTTP %i: el código, sin reintentar",
    async (status) => {
      const { r, intentos } = await cotizarCon({
        status,
        cuerpo: { code: String(status), message: "x" },
      });
      expect(r).toEqual({ ok: false, codigo: `HTTP_${status}` });
      expect(intentos).toBe(1);
    }
  );

  it("el error nunca lleva el mensaje del Correo (puede repetir el customerId)", async () => {
    const { r } = await cotizarCon({
      status: 402,
      cuerpo: { code: "402", message: "Cliente FAP no identificado 0000123456" },
    });
    expect(JSON.stringify(r)).not.toContain("0000123456");
    expect(JSON.stringify(r)).not.toContain("FAP");
  });

  it("una respuesta de más de 2 MB no se procesa", async () => {
    const enorme = JSON.stringify({ ...TARIFAS_MANUAL, relleno: "x".repeat(2 * 1024 * 1024) });
    expect((await cotizarCon({ texto: enorme })).r).toEqual({
      ok: false,
      codigo: "RESPUESTA_INVALIDA",
    });
  });

  it("si la red falla: RED", async () => {
    const falla = Object.assign(new Error("fetch failed"), { name: "TypeError" });
    expect((await cotizarCon({ falla })).r).toEqual({ ok: false, codigo: "RED" });
  });

  it("fila 6: si el Correo no contesta, TIMEOUT al cumplirse el plazo", async () => {
    const fetchLento = (url, { signal }) =>
      new URL(url).pathname.endsWith("/token")
        ? Promise.resolve(new Response(JSON.stringify(tokenOk().cuerpo)))
        : new Promise((_resolver, rechazar) => {
            signal.addEventListener("abort", () => rechazar(signal.reason));
          });
    const cliente = new ClienteMiCorreo({
      config: CONFIG,
      fetch: fetchLento,
      ahora: () => T0,
      timeoutMs: 20,
    });

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "TIMEOUT",
    });
  });
});

describe("elegirTarifa (M2)", () => {
  const tarifa = (tipo, producto, precioCentavos = 100) => ({ tipo, producto, precioCentavos });

  it("elige el Clásico del tipo pedido, aunque el Expreso esté primero o sea más barato", () => {
    const tarifas = [tarifa("D", "EP", 50), tarifa("S", "CP", 60), tarifa("D", "CP", 500)];
    expect(elegirTarifa(tarifas, "D")).toEqual(tarifa("D", "CP", 500));
    expect(elegirTarifa(tarifas, "S")).toEqual(tarifa("S", "CP", 60));
  });

  it("sin Clásico para ese tipo, no hay tarifa", () => {
    expect(elegirTarifa([tarifa("D", "EP"), tarifa("S", "CP")], "D")).toBeNull();
  });

  it("dos Clásicos del mismo tipo es ambiguo: no hay tarifa", () => {
    expect(elegirTarifa([tarifa("D", "CP", 100), tarifa("D", "CP", 50)], "D")).toBeNull();
  });
});

describe("ClienteMiCorreo: sucursales", () => {
  const listar = async (cuerpo, provincia = "X") => {
    const { cliente, llamadas } = armar({ "/token": [tokenOk()], "/agencies": [{ cuerpo }] });
    return { r: await cliente.sucursales({ provincia }), llamadas };
  };

  it("pide las de la provincia con GET y query, y devuelve solo lo que la tienda muestra", async () => {
    const { r, llamadas } = await listar([sucursal()]);

    const url = new URL(llamadas[1].url);
    expect(llamadas[1].opciones.method).toBe("GET");
    expect(url.origin + url.pathname).toBe(`${BASE}/agencies`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      customerId: "0000123456",
      provinceCode: "X",
    });
    expect(r).toEqual({
      ok: true,
      sucursales: [
        {
          codigo: "X0001",
          nombre: "Rio Cuarto Centro",
          calle: "Calle Inventada",
          numero: "123",
          localidad: "Rio Cuarto",
          provincia: "X",
          cp: "X5800ABC",
        },
      ],
    });
    expect(JSON.stringify(r)).not.toMatch(/Persona Inventada|sucursal@ejemplo|0358/);
  });

  it.each([
    ["inactiva", { status: "INACTIVE" }],
    ["sin estado", { status: undefined }],
    [
      "que no entrega paquetes",
      { services: { packageReception: true, pickupAvailability: false } },
    ],
    ["con pickupAvailability como texto", { services: { pickupAvailability: "true" } }],
    ["sin services", { services: undefined }],
    [
      "de otra provincia",
      {
        location: {
          ...sucursal().location,
          address: { ...sucursal().location.address, provinceCode: "B" },
        },
      },
    ],
    [
      "con CP raro",
      {
        location: {
          ...sucursal().location,
          address: { ...sucursal().location.address, postalCode: "5800; DROP" },
        },
      },
    ],
    ["con código raro", { code: "X0001/../../token" }],
    ["sin nombre", { name: "" }],
  ])("una sucursal %s se descarta; las demás quedan", async (_caso, cambio) => {
    const { r } = await listar([sucursal(cambio), sucursal({ code: "X0002" })]);
    expect(r.ok).toBe(true);
    expect(r.sucursales.map((s) => s.codigo)).toEqual(["X0002"]);
  });

  it.each([
    ["un objeto en vez de una lista", { sucursales: [] }, "RESPUESTA_INVALIDA"],
    ["200 con code (M6)", { code: "402", message: "Customer ID no valido" }, "ERROR_CORREO"],
  ])("%s: %s", async (_caso, cuerpo, codigo) => {
    expect((await listar(cuerpo)).r).toEqual({ ok: false, codigo });
  });
});

describe("lista cerrada de rutas (fila 13, M4)", () => {
  it("el cliente conoce solo /token, /rates y /agencies", () => {
    expect(Object.values(RUTAS).sort()).toEqual(["/agencies", "/rates", "/token"]);
    expect(Object.isFrozen(RUTAS)).toBe(true);
  });

  it.each(["/users/validate", "/register", "/shipping/import", "/rates/../users/validate"])(
    "llamar a %s: RUTA_NO_PERMITIDA, sin tocar la red",
    async (ruta) => {
      const fetch = jest.fn();
      const cliente = new ClienteMiCorreo({ config: CONFIG, fetch });

      expect(await cliente.llamar(ruta, { method: "POST" })).toEqual({
        ok: false,
        codigo: "RUTA_NO_PERMITIDA",
      });
      expect(fetch).not.toHaveBeenCalled();
    }
  );
});

describe("revisión del #133: no bloquear la cuenta de la dueña", () => {
  const rechazo = { status: 401, cuerpo: { code: "401", message: "Unauthorized" } };

  it("con /token en 401, 5 cotizaciones hacen 1 sola llamada a /token y avisan una vez", async () => {
    const alCortar = jest.fn();
    const { cliente, deRuta } = armar(
      { "/token": [rechazo], "/rates": [{ cuerpo: TARIFAS_MANUAL }] },
      { alCortar }
    );

    for (let i = 0; i < 5; i += 1) {
      expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
        ok: false,
        codigo: "CREDENCIAL_RECHAZADA",
      });
    }

    expect(deRuta("/token")).toHaveLength(1);
    expect(alCortar).toHaveBeenCalledTimes(1);
    expect(alCortar).toHaveBeenCalledWith({
      codigo: "CREDENCIAL_RECHAZADA",
      hastaMs: T0 + ESPERA_TRAS_RECHAZO_MS,
    });
  });

  it("las sucursales también respetan el corte", async () => {
    const { cliente, deRuta } = armar({ "/token": [rechazo], "/agencies": [{ cuerpo: [] }] });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }).catch(() => {});
    expect(await cliente.sucursales({ provincia: "X" })).toEqual({
      ok: false,
      codigo: "CREDENCIAL_RECHAZADA",
    });
    expect(deRuta("/token")).toHaveLength(1);
    expect(deRuta("/agencies")).toHaveLength(0);
  });

  it("5 cotizaciones simultáneas con la credencial rechazada: 1 sola llamada a /token", async () => {
    const { cliente, deRuta } = armar({ "/token": [rechazo] });

    await Promise.all(
      Array.from({ length: 5 }, () => cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }))
    );

    expect(deRuta("/token")).toHaveLength(1);
  });

  it("pasados los 15 minutos vuelve a intentar, y si ahora anda, cotiza", async () => {
    const { cliente, deRuta, avanzar } = armar({
      "/token": [rechazo, tokenOk()],
      "/rates": [{ cuerpo: TARIFAS_MANUAL }],
    });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    avanzar(ESPERA_TRAS_RECHAZO_MS - 1);
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    expect(deRuta("/token")).toHaveLength(1);

    avanzar(1);
    expect((await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).ok).toBe(true);
    expect(deRuta("/token")).toHaveLength(2);
  });

  it("dos 401 seguidos en /rates también cortan: la cotización siguiente no llama a nadie", async () => {
    const alCortar = jest.fn();
    const { cliente, llamadas } = armar(
      { "/token": [tokenOk()], "/rates": [rechazo] },
      { alCortar }
    );

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    const antes = llamadas.length;
    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "CREDENCIAL_RECHAZADA",
    });

    expect(llamadas).toHaveLength(antes);
    expect(alCortar).toHaveBeenCalledTimes(1);
  });

  it("dos cotizaciones simultáneas que terminan en 401: un solo aviso", async () => {
    const alCortar = jest.fn();
    const { cliente } = armar({ "/token": [tokenOk()], "/rates": [rechazo] }, { alCortar });

    await Promise.all([
      cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }),
      cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE }),
    ]);

    expect(alCortar).toHaveBeenCalledTimes(1);
  });

  it("si el aviso falla, el corte sigue", async () => {
    const alCortar = () => {
      throw new Error("el log se cayó");
    };
    const { cliente, deRuta } = armar({ "/token": [rechazo] }, { alCortar });

    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });

    expect(deRuta("/token")).toHaveLength(1);
  });
});

describe("revisión del #133: leer el cuerpo con límite", () => {
  const PARTE = 64 * 1024;

  /**
   * @description Un cuerpo en partes que cuenta cuántas se leyeron.
   * @param {number} bytes - Tamaño total.
   * @returns {{stream: ReadableStream, leidas: () => number, cancelado: () => boolean}}
   */
  const cuerpoContado = (bytes) => {
    let leidas = 0;
    let cancelado = false;
    const total = Math.ceil(bytes / PARTE);
    const stream = new ReadableStream(
      {
        pull(controlador) {
          if (leidas >= total) {
            controlador.close();
            return;
          }
          leidas += 1;
          controlador.enqueue(new Uint8Array(PARTE).fill(0x20));
        },
        cancel() {
          cancelado = true;
        },
      },
      { highWaterMark: 0 }
    ); // Sin lectura anticipada: cada parte se lee cuando se pide.
    return { stream, leidas: () => leidas, cancelado: () => cancelado, total };
  };

  const clienteCon = (respuesta) =>
    new ClienteMiCorreo({
      config: CONFIG,
      ahora: () => T0,
      fetch: async (url) =>
        new URL(url).pathname.endsWith("/token")
          ? new Response(JSON.stringify(tokenOk().cuerpo))
          : respuesta,
    });

  it("3 MB sin Content-Length: RESPUESTA_INVALIDA y la lectura se corta al pasar los 2 MB", async () => {
    const cuerpo = cuerpoContado(3 * 1024 * 1024);
    const cliente = clienteCon(new Response(cuerpo.stream));

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "RESPUESTA_INVALIDA",
    });
    expect(cuerpo.cancelado()).toBe(true);
    expect(cuerpo.leidas()).toBeLessThanOrEqual(TAMANO_MAXIMO_RESPUESTA / PARTE + 2);
    expect(cuerpo.leidas()).toBeLessThan(cuerpo.total);
  });

  it("con un Content-Length de más de 2 MB, error sin leer nada", async () => {
    const cuerpo = cuerpoContado(3 * 1024 * 1024);
    const cliente = clienteCon(
      new Response(cuerpo.stream, { headers: { "Content-Length": String(3 * 1024 * 1024) } })
    );

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "RESPUESTA_INVALIDA",
    });
    expect(cuerpo.leidas()).toBe(0);
  });

  it("el cuerpo de un error HTTP no se lee", async () => {
    const cuerpo = cuerpoContado(1024 * 1024);
    const cliente = clienteCon(new Response(cuerpo.stream, { status: 500 }));

    expect(await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).toEqual({
      ok: false,
      codigo: "HTTP_500",
    });
    expect(cuerpo.leidas()).toBe(0);
  });

  it("justo en el límite, se lee", async () => {
    const relleno = " ".repeat(TAMANO_MAXIMO_RESPUESTA - JSON.stringify(TARIFAS_MANUAL).length);
    const cliente = clienteCon(new Response(JSON.stringify(TARIFAS_MANUAL) + relleno));

    expect((await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE })).ok).toBe(true);
  });
});

describe("revisión del #133: imprimir el cliente no muestra secretos", () => {
  it("ni util.inspect ni JSON.stringify muestran la credencial ni el token", async () => {
    const { cliente } = armar({ "/token": [tokenOk()], "/rates": [{ cuerpo: TARIFAS_MANUAL }] });
    await cliente.cotizar({ cpDestino: "1704", paquete: PAQUETE });
    const basico = Buffer.from("usuario-inventado:clave-inventada").toString("base64");

    for (const impreso of [
      util.inspect(cliente, { depth: 10, showHidden: true }),
      JSON.stringify(cliente),
    ]) {
      expect(impreso).not.toContain("clave-inventada");
      expect(impreso).not.toContain("usuario-inventado");
      expect(impreso).not.toContain(basico);
      expect(impreso).not.toContain(TOKEN);
    }
  });
});

describe("revisión del #133: el corte no tiene una segunda puerta", () => {
  it("pedir un token sin pasar por el corte no es posible desde afuera", () => {
    const cliente = new ClienteMiCorreo({ config: CONFIG, fetch: jest.fn() });

    expect(cliente.pedirToken).toBeUndefined();
    expect(Object.getOwnPropertyNames(ClienteMiCorreo.prototype)).not.toContain("pedirToken");
  });
});
