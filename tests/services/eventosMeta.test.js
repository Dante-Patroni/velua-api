const crypto = require("node:crypto");
const {
  resolverConsentimiento,
  sanearUserAgent,
  encolarEventoMeta,
  armarEventoCompra,
  URL_COMPRA,
  LARGO_USER_AGENT,
} = require("../../src/services/eventosMeta");

const AHORA = new Date("2026-12-26T15:00:00.000Z");
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";

const pedido = (cambios = {}) => ({
  id: 7,
  numero: "VEL-ABC234",
  canal: "tienda",
  consentimientoMeta: true,
  clienteEmail: "ana@example.com",
  userAgent: UA,
  total: "17000.00",
  ...cambios,
});

const armarTx = () => ({ encolarEventoMeta: jest.fn().mockResolvedValue() });

describe("sanearUserAgent (C6)", () => {
  it("saca caracteres de control y recorta", () => {
    expect(sanearUserAgent(" Mozilla\r\n/5.0\u0000\u007f ")).toBe("Mozilla/5.0");
    expect(sanearUserAgent("x".repeat(2000))).toHaveLength(LARGO_USER_AGENT);
  });

  it.each([[undefined], [null], [42], [["Mozilla"]], [""], ["\r\n\t"]])(
    "lo que no es texto útil da null (%p)",
    (valor) => {
      expect(sanearUserAgent(valor)).toBeNull();
    }
  );
});

describe("resolverConsentimiento (C14, C15, condición 1)", () => {
  it("true con una versión publicada: se guarda con la versión", () => {
    expect(resolverConsentimiento(true, "1", ["1"])).toEqual({
      consentimientoMeta: true,
      consentimientoMetaVersion: "1",
    });
  });

  it("toma las versiones publicadas de la configuración", () => {
    expect(resolverConsentimiento(true, "1").consentimientoMeta).toBe(true);
  });

  it.each(["1", "2"])(
    "la versión %s está publicada: con true se guarda con su versión",
    (version) => {
      expect(resolverConsentimiento(true, version)).toEqual({
        consentimientoMeta: true,
        consentimientoMetaVersion: version,
      });
    }
  );

  it("una versión que todavía no se publicó no cuenta, y la compra sigue", () => {
    expect(resolverConsentimiento(true, "3")).toEqual({
      consentimientoMeta: false,
      consentimientoMetaVersion: null,
    });
  });

  it.each([
    ["rechazó", false, "1"],
    ["sin elección", undefined, undefined],
    ["true sin versión", true, undefined],
    ["true con una versión vieja o desconocida", true, "0"],
    ["true con una versión de otro tipo", true, 1],
    ["un valor parecido a true", "true", "1"],
    ["1 en lugar de true", 1, "1"],
  ])("%s: no consintió, y no lanza", (_caso, consentimiento, version) => {
    expect(resolverConsentimiento(consentimiento, version, ["1"])).toEqual({
      consentimientoMeta: false,
      consentimientoMetaVersion: null,
    });
  });
});

describe("encolarEventoMeta (C3, C9)", () => {
  it("compra de la tienda con la integración encendida: una fila con la hora de la aprobación", async () => {
    const tx = armarTx();
    await expect(encolarEventoMeta(tx, pedido(), { habilitado: true, ahora: AHORA })).resolves.toBe(
      true
    );
    expect(tx.encolarEventoMeta).toHaveBeenCalledWith({
      pedidoId: 7,
      eventTime: AHORA,
      proximoIntento: AHORA,
    });
  });

  // Cada condición, por separado: si alguna se borra, su caso falla (mutación).
  it.each([
    ["integración apagada", {}, { habilitado: false }],
    ["habilitado no booleano (falla segura)", {}, { habilitado: "true" }],
    ["habilitado ausente", {}, { habilitado: undefined }],
    ["venta del panel", { canal: "panel" }, {}],
    ["sin consentimiento", { consentimientoMeta: false }, {}],
    ["consentimiento ausente (pedido de antes)", { consentimientoMeta: undefined }, {}],
    ["consentimiento 1 (no es true)", { consentimientoMeta: 1 }, {}],
    ['consentimiento "true" como texto', { consentimientoMeta: "true" }, {}],
    ["canal ausente", { canal: undefined }, {}],
    ["sin mail", { clienteEmail: null }, {}],
    ["mail vacío", { clienteEmail: "  " }, {}],
    ["sin user agent (pedido de antes)", { userAgent: null }, {}],
    ["fecha inválida", {}, { ahora: new Date("x") }],
  ])("no encola: %s", async (_caso, cambiosPedido, opciones) => {
    const tx = armarTx();
    const r = await encolarEventoMeta(tx, pedido(cambiosPedido), {
      habilitado: true,
      ahora: AHORA,
      ...opciones,
    });
    expect(r).toBe(false);
    expect(tx.encolarEventoMeta).not.toHaveBeenCalled();
  });
});

describe("armarEventoCompra (C2)", () => {
  const datos = {
    numero: "VEL-ABC234",
    total: "17000.50",
    clienteEmail: " Ana@Example.com ",
    userAgent: UA,
    eventTime: AHORA,
  };

  it("lleva exactamente estas claves y ninguna otra", () => {
    const e = armarEventoCompra(datos);
    expect(e).toEqual({
      event_name: "Purchase",
      event_time: Math.floor(AHORA.getTime() / 1000),
      event_id: "VEL-ABC234",
      action_source: "website",
      event_source_url: URL_COMPRA,
      user_data: {
        em: [crypto.createHash("sha256").update("ana@example.com").digest("hex")],
        client_user_agent: UA,
      },
      custom_data: { currency: "ARS", value: 17000.5, order_id: "VEL-ABC234" },
    });
  });

  it("no lleva el mail en claro ni datos de más aunque vengan en la fila", () => {
    const e = armarEventoCompra({
      ...datos,
      clienteNombre: "Ana",
      clienteTelefono: "3584000000",
      direccionCalle: "Calle Falsa",
    });
    const texto = JSON.stringify(e);
    for (const dato of ["ana@example.com", "Ana@Example.com", "Ana", "3584000000", "Calle Falsa"]) {
      expect(texto).not.toContain(dato);
    }
  });

  it("el mismo pedido da el mismo evento en cada reintento (C9)", () => {
    expect(armarEventoCompra(datos)).toEqual(armarEventoCompra({ ...datos }));
  });

  it.each([
    ["sin número", { numero: "" }],
    ["total con otra forma", { total: "17.000,00" }],
    ["total negativo", { total: "-1.00" }],
    ["sin mail", { clienteEmail: undefined }],
    ["sin user agent", { userAgent: null }],
    ["sin fecha", { eventTime: undefined }],
  ])("datos inválidos: %s", (_caso, cambios) => {
    expect(() => armarEventoCompra({ ...datos, ...cambios })).toThrow("DATOS_EVENTO_INVALIDOS");
  });
});
