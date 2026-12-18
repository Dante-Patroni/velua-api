const fs = require("fs");
const path = require("path");

/**
 * Newman comprueba efectos, no respuestas (condición del mentor, revisión del #140).
 *
 * La carpeta de H8-2 «desactivaba» productos con un PATCH que respondía 200 sin hacer
 * nada, y el test pasaba porque miraba el status. Regla: toda request que guarda algo
 * y espera éxito tiene, más adelante en su carpeta, un GET **del mismo recurso** con
 * al menos una afirmación además del status. Si no hay un GET posible, la request
 * declara en su descripción `Efecto: «<nombre de otra request>» …`: la request
 * nombrada, **más adelante** en la colección, es la que comprueba el efecto.
 *
 * «El mismo recurso» se compara por segmentos y está atado al id (revisión del #143):
 * - Si la mutación tiene un id (`{{…}}`), el GET comparte con ella el camino hasta
 *   ese primer id: `GET /admin/productos/{{p}}` relee `PATCH …/{{p}}/variantes/{{v}}`;
 *   un listado (`GET /admin/productos`) no relee nada.
 * - Si la mutación crea (no tiene id), el GET pide el recurso creado: su camino sigue
 *   con una variable que la misma mutación guardó (`POST /admin/productos` →
 *   `GET /admin/productos/{{x}}`, con `x` guardada en esa request).
 */
const COLECCION = path.join(__dirname, "..", "tests.json");

/** POST que calculan sin guardar: no tienen efecto que releer. */
const SOLO_CALCULAN = new Set(["/cotizar", "/admin/ventas/cotizacion", "/admin/envios/cotizacion"]);
/** Recursos que se releen por otra ruta: una venta del panel es un pedido. */
const SE_RELEEN_EN = { "/admin/ventas": "/admin/pedidos" };
const GUARDAN = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const EXITO = /status\((200|201|204)\)/;

const rutaDe = (req) => req.request.url.raw.replace("{{base_url}}", "").split("?")[0];
const testsDe = (req) =>
  (req.event ?? []).filter((e) => e.listen === "test").flatMap((e) => e.script.exec);
const descripcionDe = (req) => {
  const d = req.request.description;
  return typeof d === "string" ? d : (d?.content ?? "");
};
const afirmaAlgoMas = (req) =>
  testsDe(req).some((l) => l.includes("pm.test(") && !l.includes("have.status"));
const segmentos = (ruta) => ruta.split("/").filter(Boolean);
const esVariable = (segmento) => /^\{\{[^}]+\}\}$/.test(segmento ?? "");
const guardadas = (req) =>
  new Set(
    testsDe(req).flatMap((l) =>
      [...l.matchAll(/collectionVariables\.set\('([^']+)'/g)].map((m) => m[1])
    )
  );

/**
 * @description Si un GET relee el recurso de una mutación: por segmentos (no por
 * texto) y atado al id.
 * @param {Object} get - Request GET.
 * @param {Object} mutacion - Request que guarda.
 * @returns {boolean} true si el GET mira ese recurso.
 */
const releeElRecurso = (get, mutacion) => {
  const ruta = rutaDe(mutacion);
  const m = segmentos(SE_RELEEN_EN[ruta] ?? ruta);
  const g = segmentos(rutaDe(get));
  const comun = Math.min(m.length, g.length);
  for (let k = 0; k < comun; k += 1) if (m[k] !== g[k]) return false;

  const primerId = m.findIndex(esVariable);
  if (primerId !== -1) return g.length > primerId;
  // Una creación: el GET sigue con una variable que la misma mutación guardó.
  const siguiente = g[m.length];
  return esVariable(siguiente) && guardadas(mutacion).has(siguiente.slice(2, -2));
};

describe("Newman comprueba el efecto de lo que guarda", () => {
  let carpetas;
  let orden;
  let posicion;

  beforeAll(() => {
    const coleccion = JSON.parse(fs.readFileSync(COLECCION, "utf8"));
    carpetas = [];
    orden = [];
    posicion = new Map();
    const recorrer = (items, nombre) => {
      const requests = items.filter((it) => !it.item);
      if (requests.length > 0) carpetas.push({ nombre, requests });
      for (const it of items) {
        if (it.item) recorrer(it.item, it.name);
        else {
          posicion.set(it, orden.length);
          orden.push(it.name);
        }
      }
    };
    recorrer(coleccion.item, "");
  });

  const mutaciones = () =>
    carpetas.flatMap(({ nombre, requests }) =>
      requests
        .map((req, i) => ({ carpeta: nombre, req, i, requests }))
        .filter(({ req }) => {
          const ruta = rutaDe(req);
          return (
            GUARDAN.has(req.request.method) &&
            !ruta.startsWith("/auth/login") &&
            !ruta.startsWith("/auth/logout") &&
            !SOLO_CALCULAN.has(ruta) &&
            EXITO.test(testsDe(req).join(" "))
          );
        })
    );

  test("el recorrido encuentra las mutaciones (si la colección cambia de forma, falla en vez de pasar vacío)", () => {
    expect(mutaciones().length).toBeGreaterThanOrEqual(70);
  });

  test("toda request que guarda algo se relee con un GET del mismo recurso, o nombra quién la comprueba", () => {
    const sinComprobar = [];
    for (const { carpeta, req, i, requests } of mutaciones()) {
      if (descripcionDe(req).startsWith("Efecto:")) continue;
      const releida = requests
        .slice(i + 1)
        .some((s) => s.request.method === "GET" && releeElRecurso(s, req) && afirmaAlgoMas(s));
      if (!releida) sinComprobar.push(`${carpeta} / ${req.name}`);
    }

    expect(sinComprobar).toEqual([]);
  });

  test("cada «Efecto:» nombra una request que existe después de la mutación (no antes, ni otra con el mismo nombre)", () => {
    const malas = [];
    for (const { carpeta, req } of mutaciones()) {
      const descripcion = descripcionDe(req);
      if (!descripcion.startsWith("Efecto:")) continue;
      const nombrada = descripcion.match(/^Efecto: «([^»]+)»/)?.[1];
      // Desde la posición real de esta request: un nombre repetido antes no cuenta.
      const ella = nombrada === undefined ? -1 : orden.indexOf(nombrada, posicion.get(req) + 1);
      if (ella === -1) malas.push(`${carpeta} / ${req.name}: ${descripcion.slice(0, 80)}`);
    }

    expect(malas).toEqual([]);
  });
});

describe("releeElRecurso", () => {
  const req = (metodo, ruta, guarda = []) => ({
    name: `${metodo} ${ruta}`,
    request: { method: metodo, url: { raw: `{{base_url}}${ruta}` } },
    event: [
      {
        listen: "test",
        script: { exec: guarda.map((v) => `pm.collectionVariables.set('${v}', 1);`) },
      },
    ],
  });

  it.each([
    ["el mismo recurso", "PATCH", "/admin/productos/{{p}}/estado", "/admin/productos/{{p}}", true],
    [
      "el padre, con el primer id",
      "PATCH",
      "/admin/productos/{{p}}/variantes/{{v}}",
      "/admin/productos/{{p}}",
      true,
    ],
    [
      "el mismo camino",
      "PUT",
      "/admin/productos/{{p}}/variantes/{{v}}/combo",
      "/admin/productos/{{p}}/variantes/{{v}}/combo",
      true,
    ],
    ["un listado no relee", "PATCH", "/admin/productos/{{p}}/estado", "/admin/productos", false],
    [
      "otro producto no relee",
      "PATCH",
      "/admin/productos/{{p}}/estado",
      "/admin/productos/{{q}}",
      false,
    ],
    [
      "otro recurso no relee",
      "POST",
      "/admin/pedidos/{{id}}/cancelacion",
      "/admin/productos/{{id}}",
      false,
    ],
    [
      "ids literales: por segmentos, 12 no es 1",
      "PATCH",
      "/admin/pedidos/12",
      "/admin/pedidos/1",
      false,
    ],
    [
      "una venta se relee como pedido, con su id",
      "POST",
      "/admin/ventas",
      "/admin/pedidos/{{venta_id}}",
      true,
    ],
    ["una venta no se relee con el listado", "POST", "/admin/ventas", "/admin/pedidos", false],
  ])("%s", (_caso, metodo, ruta, get, esperado) => {
    expect(releeElRecurso(req("GET", get), req(metodo, ruta, ["venta_id"]))).toBe(esperado);
  });

  it("una creación se relee con la variable que ella guardó, y no con otra ni con el listado", () => {
    const alta = req("POST", "/admin/productos", ["nuevo_id"]);
    expect(releeElRecurso(req("GET", "/admin/productos/{{nuevo_id}}"), alta)).toBe(true);
    expect(releeElRecurso(req("GET", "/admin/productos/{{otro_id}}"), alta)).toBe(false);
    expect(releeElRecurso(req("GET", "/admin/productos"), alta)).toBe(false);
  });
});
