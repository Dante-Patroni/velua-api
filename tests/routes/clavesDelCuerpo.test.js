/**
 * Toda ruta que escribe revisa las claves del cuerpo (claude/diseno-claves-desconocidas.md).
 *
 * Carga la app de verdad y recorre el router. Cada POST, PUT o PATCH tiene que
 * terminar su validación con `manejarErroresValidacion` (registra las claves de más,
 * fase 1) o con `manejarErroresValidacionEstricta` (las rechaza), o estar en
 * EXCEPCIONES con su motivo. Las estrictas se declaran en ESTRICTAS: pasar una ruta a
 * estricta es una línea de este archivo, a la vista en la revisión.
 */
const ESTRICTAS = ["PATCH /admin/productos/:id"];

const EXCEPCIONES = {
  "POST /auth/logout": "Sin cuerpo: borra la cookie de sesión",
  "POST /pedidos/:numero/pago": "No lee el cuerpo: solo el número de la URL",
  "POST /pedidos/:numero/comprobante": "No lee el cuerpo: solo el número de la URL",
  "POST /webhooks/mercadopago": "El cuerpo lo define Mercado Pago, no nosotros",
};

/**
 * Rutas con piezas de express-validator que no exponen sus campos (oneOf, checkExact),
 * con cuántas tiene cada una. Las de hoy son checkExact: rechazan lo que no conocen.
 */
const OPACAS = {
  "PUT /admin/productos/:id/variantes/:varianteId/combo": 1,
  "POST /admin/envios/cotizacion": 1,
};

const ESCRIBEN = ["post", "put", "patch"];

jest.setTimeout(30000);

describe("claves del cuerpo en todas las rutas que escriben", () => {
  let rutas;
  let registrar;
  let rechazar;

  beforeAll(() => {
    const app = require("../../src/app");
    ({
      manejarErroresValidacion: registrar,
      manejarErroresValidacionEstricta: rechazar,
    } = require("../../src/middlewares/validacion"));

    rutas = [];
    for (const capa of app.router.stack) {
      for (const sub of capa.handle?.stack ?? []) {
        if (!sub.route) continue;
        for (const metodo of Object.keys(sub.route.methods).filter((m) => ESCRIBEN.includes(m))) {
          rutas.push({
            clave: `${metodo.toUpperCase()} ${sub.route.path}`,
            handlers: sub.route.stack.map((s) => s.handle),
          });
        }
      }
    }
  });

  test("el recorrido encuentra las rutas (si Express cambia, esto falla en vez de pasar vacío)", () => {
    expect(rutas.length).toBeGreaterThanOrEqual(30);
  });

  test("toda ruta que escribe revisa las claves, o es una excepción con motivo", () => {
    const sinRevisar = rutas
      .filter(({ handlers }) => !handlers.includes(registrar) && !handlers.includes(rechazar))
      .map(({ clave }) => clave);

    expect(sinRevisar.sort()).toEqual(Object.keys(EXCEPCIONES).sort());
  });

  test("las excepciones existen y no revisan nada (si una empieza a leer el cuerpo, sale de la lista)", () => {
    for (const clave of Object.keys(EXCEPCIONES)) {
      const ruta = rutas.find((r) => r.clave === clave);
      expect({ clave, existe: Boolean(ruta) }).toEqual({ clave, existe: true });
    }
  });

  test("las estrictas son exactamente las declaradas", () => {
    const estrictas = rutas
      .filter(({ handlers }) => handlers.includes(rechazar))
      .map(({ clave }) => clave);

    expect(estrictas.sort()).toEqual([...ESTRICTAS].sort());
  });

  test("PATCH variante: precio y precioAnterior son claves conocidas (las valida el servicio)", async () => {
    const { clavesDeMas } = require("../../src/middlewares/clavesDelCuerpo");
    const ruta = rutas.find((r) => r.clave === "PATCH /admin/productos/:id/variantes/:varianteId");
    const req = {
      body: { precio: "9000.00", precioAnterior: null, stock: 3, activa: false },
      params: { id: "1", varianteId: "2" },
    };
    for (const regla of ruta.handlers.filter((h) => h.builder !== undefined)) await regla.run(req);

    expect(clavesDeMas(req)).toEqual(["activa"]);
  });

  test("ninguna regla mira el cuerpo entero: sin body() sin campo ni comodín de primer nivel", () => {
    // Las claves conocidas salen de matchedData: una regla sobre todo el cuerpo
    // (`body()`, `body("*")`, o `checkSchema` con "*") las haría conocidas a todas, y el
    // registro dejaría de ver claves de más sin avisar (revisión del mentor, #140).
    // Lo anidado con comodín («items.*.varianteId») sí vale: su primer tramo tiene nombre.
    const ciegas = [];
    for (const { clave, handlers } of rutas) {
      for (const h of handlers.filter((x) => x.builder !== undefined)) {
        const { fields, locations } = h.builder.build();
        if (!locations.includes("body")) continue;
        for (const campo of fields) {
          const primero = campo.split(/[.[]/)[0];
          if (primero === "" || primero === "*") ciegas.push(`${clave}: "${campo}"`);
        }
      }
    }

    expect(ciegas).toEqual([]);
  });

  test("las piezas de express-validator que no se pueden revisar están declaradas", () => {
    // oneOf y checkExact son runners sin `builder`: este test no puede ver sus campos.
    // Un oneOf podría esconder una regla sobre todo el cuerpo. Por eso cada ruta que
    // use uno se declara en OPACAS, con qué es, a la vista de la revisión.
    const opacas = {};
    for (const { clave, handlers } of rutas) {
      const n = handlers.filter(
        (h) => typeof h.run === "function" && h.builder === undefined
      ).length;
      if (n > 0) opacas[clave] = n;
    }

    expect(opacas).toEqual(OPACAS);
  });

  test("ninguna ruta tiene los dos cierres", () => {
    const ambos = rutas
      .filter(({ handlers }) => handlers.includes(registrar) && handlers.includes(rechazar))
      .map(({ clave }) => clave);

    expect(ambos).toEqual([]);
  });

  test("el cierre va después de las reglas: es el último antes del controlador", () => {
    // matchedData solo conoce las reglas que ya corrieron: un cierre antes de una
    // regla tomaría como de más una clave que sí se valida.
    for (const { clave, handlers } of rutas) {
      const i = handlers.findIndex((h) => h === registrar || h === rechazar);
      if (i === -1) continue;
      const despues = handlers.slice(i + 1).filter((h) => h.builder !== undefined);
      expect({ clave, reglasDespues: despues.length }).toEqual({ clave, reglasDespues: 0 });
    }
  });
});
