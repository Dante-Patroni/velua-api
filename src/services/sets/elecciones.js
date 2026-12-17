/**
 * Lo que la clienta eligió dentro de un set (H8-2, claude/diseno-h8-combos.md).
 *
 * En `items[]` de `/cotizar`, `POST /pedidos` y la venta en persona:
 *
 *   { "varianteId": 40, "cantidad": 1,
 *     "elecciones": [ { "parteId": 7, "componentes": [12, 12] } ] }
 *
 * Acá se valida **solo la forma** y se normaliza. Si lo elegido corresponde a la
 * configuración del set (C1, C2, C4, C15) lo decide el cotizador, con el set leído
 * (y en el checkout, bloqueado).
 *
 * Una sola normalización para los tres canales (K6): las partes ordenadas por id y
 * los componentes de cada una ordenados. Así «[12, 14]» y «[14, 12]» son la misma
 * elección, y la identidad de una línea (`claveDeLinea`) es la misma en todos lados.
 */

/** Topes de la forma. Los de la configuración (configuracionSet.js) son los mismos. */
const LIMITES_ELECCION = Object.freeze({ partes: 5, componentesPorParte: 10 });

/**
 * @description Error de datos con el detalle, como el resto de la API.
 * @param {string} campo - Campo con el problema.
 * @param {string} mensaje - Qué está mal.
 * @returns {Error} DATOS_INVALIDOS.
 */
const invalido = (campo, mensaje) =>
  Object.assign(new Error("DATOS_INVALIDOS"), { details: { [campo]: mensaje } });

/**
 * @description Indica si un valor es un objeto común con exactamente estas claves.
 * @param {*} valor - Valor a revisar.
 * @param {string[]} claves - Claves permitidas (todas obligatorias).
 * @returns {boolean} true si coincide.
 */
const objetoExacto = (valor, claves) =>
  typeof valor === "object" &&
  valor !== null &&
  !Array.isArray(valor) &&
  Object.keys(valor).length === claves.length &&
  claves.every((c) => Object.hasOwn(valor, c));

/**
 * @description Valida la forma de las elecciones de una línea y las normaliza.
 * @param {*} elecciones - Lo recibido (puede faltar: una línea común no las trae).
 * @param {string} campo - Nombre del campo para el detalle del error.
 * @returns {Array<{parteId: number, componentes: number[]}>|null} Las elecciones
 *   normalizadas, o null si no vinieron.
 * @throws {Error} DATOS_INVALIDOS si la forma no es la esperada.
 */
const normalizarElecciones = (elecciones, campo = "elecciones") => {
  if (elecciones === undefined || elecciones === null) return null;
  if (
    !Array.isArray(elecciones) ||
    elecciones.length === 0 ||
    elecciones.length > LIMITES_ELECCION.partes
  ) {
    throw invalido(campo, `De 1 a ${LIMITES_ELECCION.partes} partes elegidas`);
  }

  const vistas = new Set();
  const normalizadas = elecciones.map((eleccion) => {
    if (!objetoExacto(eleccion, ["parteId", "componentes"])) {
      throw invalido(campo, "Cada parte lleva solo parteId y componentes");
    }
    const { parteId, componentes } = eleccion;
    if (!Number.isInteger(parteId) || parteId < 1) {
      throw invalido(campo, "Parte inválida");
    }
    if (vistas.has(parteId)) {
      throw invalido(campo, "Una parte aparece dos veces");
    }
    vistas.add(parteId);
    if (
      !Array.isArray(componentes) ||
      componentes.length === 0 ||
      componentes.length > LIMITES_ELECCION.componentesPorParte
    ) {
      throw invalido(campo, `De 1 a ${LIMITES_ELECCION.componentesPorParte} productos por parte`);
    }
    if (!componentes.every((id) => Number.isInteger(id) && id > 0)) {
      throw invalido(campo, "Cada producto elegido es un id entero");
    }
    return { parteId, componentes: [...componentes].sort((a, b) => a - b) };
  });

  return normalizadas.sort((a, b) => a.parteId - b.parteId);
};

/**
 * @description Identidad de una línea del carrito (K6): la variante más lo elegido,
 * ya normalizado. Dos líneas con la misma clave son la misma línea.
 * @param {number} varianteId - Variante de la línea.
 * @param {Array<Object>|null} elecciones - Elecciones normalizadas, o null.
 * @returns {string} La clave.
 */
const claveDeLinea = (varianteId, elecciones) =>
  elecciones === null
    ? String(varianteId)
    : `${varianteId}|${elecciones.map((e) => `${e.parteId}:${e.componentes.join(",")}`).join(";")}`;

module.exports = { normalizarElecciones, claveDeLinea, LIMITES_ELECCION };
