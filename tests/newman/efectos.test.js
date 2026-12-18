const fs = require("fs");
const path = require("path");

/**
 * Newman comprueba efectos, no respuestas (condición del mentor, revisión del #140).
 *
 * La carpeta de H8-2 «desactivaba» productos con un PATCH que respondía 200 sin hacer
 * nada, y el test pasaba porque miraba el status. Regla: toda request que guarda algo
 * y espera éxito tiene, más adelante en su carpeta, un GET del mismo recurso con al
 * menos una afirmación además del status. Si no hay un GET posible, la request lo
 * declara en su descripción:
 *
 * - `Efecto: «<nombre de otra request>» …`: la request nombrada, más adelante en la
 *   colección, es la que comprueba el efecto (otra carpeta, un login, etc.).
 * - `Efecto: no guarda: <motivo>`: la request no cambia nada (un reintento idempotente).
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
const mismoRecurso = (get, mutacion) => {
  const base = Object.entries(SE_RELEEN_EN).reduce(
    (r, [desde, hacia]) => (r === desde ? hacia : r),
    mutacion
  );
  return get.startsWith(base) || base.startsWith(get);
};

describe("Newman comprueba el efecto de lo que guarda", () => {
  let carpetas;
  let orden;

  beforeAll(() => {
    const coleccion = JSON.parse(fs.readFileSync(COLECCION, "utf8"));
    carpetas = [];
    orden = [];
    const recorrer = (items, nombre) => {
      const requests = items.filter((it) => !it.item);
      if (requests.length > 0) carpetas.push({ nombre, requests });
      for (const it of items) {
        if (it.item) recorrer(it.item, it.name);
        else orden.push(it.name);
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

  test("toda request que guarda algo se relee con un GET, o declara cómo se comprueba", () => {
    const sinComprobar = [];
    for (const { carpeta, req, i, requests } of mutaciones()) {
      const descripcion = descripcionDe(req);
      if (descripcion.startsWith("Efecto:")) continue;
      const ruta = rutaDe(req);
      const releida = requests
        .slice(i + 1)
        .some(
          (s) => s.request.method === "GET" && mismoRecurso(rutaDe(s), ruta) && afirmaAlgoMas(s)
        );
      if (!releida) sinComprobar.push(`${carpeta} / ${req.name}`);
    }

    expect(sinComprobar).toEqual([]);
  });

  test("cada «Efecto:» es comprobable: nombra una request posterior que existe, o dice por qué no guarda", () => {
    const malas = [];
    for (const { carpeta, req } of mutaciones()) {
      const descripcion = descripcionDe(req);
      if (!descripcion.startsWith("Efecto:")) continue;
      if (/^Efecto: no guarda: \S/.test(descripcion)) continue;
      const nombrada = descripcion.match(/^Efecto: «([^»]+)»/)?.[1];
      const yo = orden.indexOf(req.name);
      const ella = nombrada === undefined ? -1 : orden.indexOf(nombrada, yo + 1);
      if (ella === -1) malas.push(`${carpeta} / ${req.name}: ${descripcion.slice(0, 80)}`);
    }

    expect(malas).toEqual([]);
  });
});
