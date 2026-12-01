const { Op } = require("sequelize");

const SequelizePedidoRepository = require("../../src/repositories/sequelize/SequelizePedidoRepository");
const { avisoVencido, estaVencido } = require("../../src/services/PedidoEstadoService");

const AHORA = new Date("2026-12-01T12:00:00.000Z");
const MS = 1;
const HORA = 60 * 60 * 1000;

/**
 * @description Evalúa un `where` de Sequelize sobre un pedido en memoria, como lo
 * haría MySQL. Cubre solo lo que usan estas consultas: igualdad, `Op.in`, `Op.ne`,
 * `Op.lte`, `Op.lt` y `Op.and`. Una comparación con NULL es falsa, como en SQL.
 * @param {Object} where - Condición de Sequelize.
 * @param {Object} fila - Pedido con los atributos del modelo.
 * @returns {boolean} Si la fila cumple la condición.
 */
const cumple = (where, fila) => {
  const and = where[Op.and] ?? [];
  const propias = Object.entries(where).every(([campo, condicion]) => {
    const valor = fila[campo] ?? null;
    if (condicion === null) return valor === null;
    if (typeof condicion !== "object" || condicion instanceof Date) return valor === condicion;
    const operadores = Object.getOwnPropertySymbols(condicion);
    if (operadores.length === 0) throw new Error(`Condición sin operador en ${campo}`);
    return operadores.every((op) => {
      const esperado = condicion[op];
      if (op === Op.in) return valor !== null && esperado.includes(valor);
      if (op === Op.ne)
        return esperado === null ? valor !== null : valor !== null && valor !== esperado;
      if (op === Op.lte) return valor !== null && new Date(valor).getTime() <= esperado.getTime();
      if (op === Op.lt) return valor !== null && new Date(valor).getTime() < esperado.getTime();
      throw new Error(`Operador no cubierto en ${campo}: ${String(op)}`);
    });
  });
  return propias && and.every((sub) => cumple(sub, fila));
};

/**
 * @description Repositorio con modelos falsos que guardan las opciones de cada consulta.
 * @returns {{repositorio: SequelizePedidoRepository, panel: jest.Mock, vencidos: jest.Mock}}
 */
const crear = () => {
  const panel = jest.fn().mockResolvedValue({ rows: [], count: 0 });
  const vencidos = jest.fn().mockResolvedValue([]);
  const repositorio = new SequelizePedidoRepository({
    Pedido: { findAndCountAll: panel, findAll: vencidos },
  });
  return { repositorio, panel, vencidos };
};

/** El `where` del filtro de avisos vencidos del panel. */
const whereDelFiltro = async () => {
  const { repositorio, panel } = crear();
  await repositorio.listarParaPanel({ avisoVencido: true, ahora: AHORA, pagina: 1, limite: 20 });
  return panel.mock.calls[0][0].where;
};

/** Pedido por transferencia, avisado, sin confirmar y con el plazo vencido hace una hora. */
const avisado = (cambios = {}) => ({
  medioPago: "transferencia",
  estadoPago: "pendiente",
  estadoPedido: "nuevo",
  comprobanteInformadoEn: new Date(AHORA.getTime() - 73 * HORA),
  expiraEn: new Date(AHORA.getTime() - HORA),
  ...cambios,
});

const CASOS = [
  ["avisado y vencido hace una hora", avisado(), true],
  ["vence exactamente ahora (el borde)", avisado({ expiraEn: new Date(AHORA) }), true],
  ["venció hace 1 ms", avisado({ expiraEn: new Date(AHORA.getTime() - MS) }), true],
  ["vence dentro de 1 ms", avisado({ expiraEn: new Date(AHORA.getTime() + MS) }), false],
  ["con el pago rechazado", avisado({ estadoPago: "rechazado" }), true],
  ["confirmado (pago aprobado)", avisado({ estadoPago: "aprobado" }), false],
  ["cancelado", avisado({ estadoPago: "cancelado", estadoPedido: "cancelado" }), false],
  ["cancelado con el pago pendiente", avisado({ estadoPedido: "cancelado" }), false],
  ["devuelto", avisado({ estadoPago: "devuelto" }), false],
  ["sin aviso", avisado({ comprobanteInformadoEn: null }), false],
  ["sin plazo", avisado({ expiraEn: null }), false],
];

describe("avisoVencido: el campo y el filtro del panel dicen lo mismo", () => {
  it.each(CASOS)("%s", async (_caso, pedido, esperado) => {
    const where = await whereDelFiltro();

    expect(avisoVencido(pedido, AHORA)).toBe(esperado);
    expect(cumple(where, pedido)).toBe(esperado);
  });

  it("el filtro usa el mismo instante que recibe, no su propio reloj", async () => {
    const where = await whereDelFiltro();

    expect(where[Op.and][0].expiraEn[Op.lte]).toBe(AHORA);
  });
});

describe("listarParaPanel: el filtro de avisos vencidos", () => {
  it("sin el filtro, la consulta no lo agrega", async () => {
    const { repositorio, panel } = crear();

    await repositorio.listarParaPanel({ avisoVencido: false, ahora: AHORA, pagina: 1, limite: 20 });

    expect(panel.mock.calls[0][0].where).toEqual({});
    expect(Object.getOwnPropertySymbols(panel.mock.calls[0][0].where)).toEqual([]);
  });

  it("se suma a los otros filtros sin pisarlos", async () => {
    const { repositorio, panel } = crear();

    await repositorio.listarParaPanel({
      estadoPago: "rechazado",
      avisoVencido: true,
      ahora: AHORA,
      pagina: 1,
      limite: 20,
    });
    const { where } = panel.mock.calls[0][0];

    expect(where.estadoPago).toBe("rechazado");
    expect(cumple(where, avisado({ estadoPago: "rechazado" }))).toBe(true);
    expect(cumple(where, avisado({ estadoPago: "pendiente" }))).toBe(false);
  });

  it("pide comprobanteInformadoEn para calcular el campo", async () => {
    const { repositorio, panel } = crear();

    await repositorio.listarParaPanel({ avisoVencido: false, ahora: AHORA, pagina: 1, limite: 20 });

    expect(panel.mock.calls[0][0].attributes).toContain("comprobanteInformadoEn");
  });
});

describe("el job de vencimiento nunca cancela un pedido avisado", () => {
  it("la consulta del job deja afuera a los avisados con el plazo vencido", async () => {
    const { repositorio, vencidos } = crear();

    await repositorio.listarVencidos(AHORA, 10);
    const { where } = vencidos.mock.calls[0][0];

    expect(where.comprobanteInformadoEn).toBeNull();
    expect(cumple(where, avisado())).toBe(false);
    expect(cumple(where, avisado({ comprobanteInformadoEn: null }))).toBe(true);
  });

  it("y la regla que se revisa con el candado tampoco lo da por vencido", () => {
    expect(avisoVencido(avisado(), AHORA)).toBe(true);
    expect(estaVencido(avisado(), AHORA)).toBe(false);
  });
});
