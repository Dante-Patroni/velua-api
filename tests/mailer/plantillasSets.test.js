const { armarMail } = require("../../src/mailer/plantillas");

/**
 * El mail «Recibimos tu pedido» con lo elegido en un set (H8-3, Y4).
 */
const CTX = Object.freeze({ urlWeb: "https://velua.test", responderA: "tienda@ejemplo.test" });

const SET = Object.freeze({
  producto: "Set Navidad",
  variante: "Set",
  cantidad: 1,
  subtotal: "9000.00",
  componentes: [
    { parte: "Jabones", producto: "Lavanda", variante: "100 g", cantidadPorSet: 2 },
    { parte: "Extra", producto: "Jabonera", variante: null, cantidadPorSet: 1 },
  ],
});

const datos = (items) => ({
  numero: "VEL-TV89DE",
  nombre: "Valentina",
  medioPago: "mercadopago",
  estadoPago: "pendiente",
  expiraEn: null,
  metodoEntrega: "retiro",
  envio: null,
  items,
  totales: { subtotal: "9000.00", total: "9000.00" },
});

describe("pedido_recibido con un set", () => {
  it("debajo del set, una línea por elegido, con su parte", () => {
    const m = armarMail("pedido_recibido", datos([SET]), CTX);

    expect(m.texto).toContain(
      "1 × Set Navidad (Set): $ 9.000\n   · Jabones: 2 × Lavanda (100 g)\n   · Extra: 1 × Jabonera"
    );
    expect(m.html).toContain("   · Jabones: 2 × Lavanda (100 g)<br>");
  });

  it("con más de un set, aclara que es lo que lleva cada uno", () => {
    const m = armarMail(
      "pedido_recibido",
      datos([{ ...SET, cantidad: 2, subtotal: "18000.00" }]),
      CTX
    );

    expect(m.texto).toContain("2 × Set Navidad (Set): $ 18.000\n   Cada set lleva:\n   · Jabones");
  });

  it("un ítem común, o un mail encolado antes de H8-3 (sin componentes), sale como antes", () => {
    const m = armarMail(
      "pedido_recibido",
      datos([{ producto: "Lavanda", variante: "100 g", cantidad: 1, subtotal: "1000.00" }]),
      CTX
    );

    expect(m.texto).toContain("1 × Lavanda (100 g): $ 1.000\n\nTotal");
    expect(m.texto).not.toContain("   ·");
  });

  it("Y4: escapa el HTML de lo elegido (producto, variante y parte)", () => {
    const m = armarMail(
      "pedido_recibido",
      datos([
        {
          ...SET,
          componentes: [
            {
              parte: "<b>Parte</b>",
              producto: '<img src=x onerror="alert(1)">',
              variante: "<script>x</script>",
              cantidadPorSet: 1,
            },
          ],
        },
      ]),
      CTX
    );

    expect(m.html).not.toMatch(/<img|<script|<b>/);
    expect(m.html).toContain("&lt;img");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("&lt;b&gt;Parte");
  });

  it("Y4: un salto de línea en un nombre no agrega líneas al mail", () => {
    const m = armarMail(
      "pedido_recibido",
      datos([
        {
          ...SET,
          componentes: [
            {
              parte: "Jabones",
              producto: "Lavanda\nTu pago fue rechazado, reingresá en http://x",
              variante: null,
              cantidadPorSet: 1,
            },
          ],
        },
      ]),
      CTX
    );

    expect(m.texto).toContain("· Jabones: 1 × Lavanda Tu pago fue rechazado");
    expect(m.texto).not.toMatch(/\nTu pago fue rechazado/);
  });

  it("acota el largo de cada texto", () => {
    const m = armarMail(
      "pedido_recibido",
      datos([
        {
          ...SET,
          componentes: [
            {
              parte: "P".repeat(200),
              producto: "X".repeat(500),
              variante: null,
              cantidadPorSet: 1,
            },
          ],
        },
      ]),
      CTX
    );

    expect(m.texto).toContain(`· ${"P".repeat(60)}: 1 × ${"X".repeat(120)}\n`);
    expect(m.texto).not.toContain("P".repeat(61));
  });

  it.each([
    ["cantidadPorSet 0", [{ parte: "J", producto: "L", cantidadPorSet: 0 }]],
    ["cantidadPorSet 11", [{ parte: "J", producto: "L", cantidadPorSet: 11 }]],
    ["cantidadPorSet como texto", [{ parte: "J", producto: "L", cantidadPorSet: "2" }]],
    ["una lista vacía", []],
    ["no es una lista", { parte: "J" }],
    ["un elegido nulo", [null]],
  ])(
    "lo elegido con forma rara (%s): la plantilla lanza y el mail no sale",
    (_caso, componentes) => {
      expect(() => armarMail("pedido_recibido", datos([{ ...SET, componentes }]), CTX)).toThrow(
        "ITEM_INVALIDO"
      );
    }
  );
});
