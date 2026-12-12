const { CAJAS, ORDEN_CAJAS, LIMITES } = require("../../config/paquetes");

/**
 * Cálculo del paquete de un pedido: qué caja, qué medidas y qué peso se le declaran
 * al Correo (claude/threat-model-envios.md, filas 18, 19 y 26).
 *
 * Lógica pura, sin red ni base. Quien llama arma los ítems **con datos del servidor**
 * (el peso de cada variante y si es un set salen de la base, nunca del navegador).
 *
 * Nunca inventa un dato: si un peso falta, es 0 o está fuera de rango, o si el pedido
 * no entra en una sola caja, el resultado es `aConfirmar` con el motivo, y el envío lo
 * cotiza la dueña a mano.
 */

/**
 * @typedef {Object} ItemPaquete
 * @property {number} cantidad - Unidades, entero mayor que 0.
 * @property {number|null} pesoGramos - Peso medido de la variante.
 * @property {boolean} esSet - true si es un set (va siempre en la caja grande). Tiene
 *   que ser un booleano: cualquier otro valor es DATOS_INVALIDOS. Influye en el precio
 *   del envío igual que el peso: cuando exista en la base, lo edita solo quien puede
 *   editar precios (threat model, fila 26).
 */

/**
 * @typedef {Object} Paquete
 * @property {false} aConfirmar
 * @property {string} caja - Nombre de la caja elegida.
 * @property {{alto: number, ancho: number, largo: number, peso: number}} dimensiones -
 *   Centímetros y gramos enteros, listos para el Correo.
 */

/**
 * @typedef {Object} PaqueteAConfirmar
 * @property {true} aConfirmar
 * @property {"PESO_INVALIDO"|"NO_ENTRA"|"EXCEDE_LIMITES"} motivo
 */

/**
 * @description Indica si un peso de variante se puede usar: entero dentro del rango.
 * Un "100" (texto) no es un peso: `Number.isInteger` ya lo rechaza, y el `typeof`
 * lo deja explícito para quien lea (y por si alguien cambia la función de abajo).
 * @param {*} peso - Peso de la variante.
 * @param {Object} [limites] - Límites (config/paquetes.js).
 * @returns {boolean} true si es válido.
 */
const pesoValido = (peso, limites = LIMITES) =>
  typeof peso === "number" &&
  Number.isInteger(peso) &&
  peso >= limites.pesoVarianteMinimoGramos &&
  peso <= limites.pesoVarianteMaximoGramos;

/**
 * @description Indica si la combinación de jabones y sets entra en una caja.
 * @param {Object} caja - Caja de la configuración.
 * @param {number} jabones - Jabones sueltos.
 * @param {number} sets - Sets.
 * @returns {boolean} true si entra.
 */
const entra = (caja, jabones, sets) => {
  if (sets === 0) return jabones <= caja.capacidadJabones;
  return sets <= caja.capacidadSets && jabones <= caja.jabonesConSet;
};

/**
 * @description Calcula el paquete de un pedido.
 * @param {ItemPaquete[]} items - Ítems del pedido, con datos del servidor.
 * @param {{cajas?: Object, orden?: string[], limites?: Object}} [config] - Para los tests.
 * @returns {Paquete|PaqueteAConfirmar} El paquete, o por qué hay que confirmarlo a mano.
 * @throws {Error} DATOS_INVALIDOS si no hay ítems, una cantidad no es un entero
 *   positivo o `esSet` no es un booleano.
 */
const calcularPaquete = (items, { cajas = CAJAS, orden = ORDEN_CAJAS, limites = LIMITES } = {}) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("DATOS_INVALIDOS");
  }
  for (const item of items) {
    if (!Number.isSafeInteger(item?.cantidad) || item.cantidad < 1) {
      throw new Error("DATOS_INVALIDOS");
    }
    // Falla cerrado: un valor ambiguo ("true", 1 de una consulta cruda, undefined
    // por un mapeo olvidado) no puede caer en la opción barata (jabón, caja chica).
    // Es un error de quien llama, como una cantidad inválida (revisión del #124).
    if (typeof item.esSet !== "boolean") {
      throw new Error("DATOS_INVALIDOS");
    }
  }
  // Un solo peso que no sirve alcanza: no se cotiza con un peso inventado.
  if (!items.every((i) => pesoValido(i.pesoGramos, limites))) {
    return { aConfirmar: true, motivo: "PESO_INVALIDO" };
  }

  const sets = items.filter((i) => i.esSet === true).reduce((n, i) => n + i.cantidad, 0);
  const jabones = items.filter((i) => i.esSet !== true).reduce((n, i) => n + i.cantidad, 0);

  const nombre = orden.find((n) => entra(cajas[n], jabones, sets));
  if (!nombre) {
    return { aConfirmar: true, motivo: "NO_ENTRA" };
  }
  const caja = cajas[nombre];

  // Hacia arriba: nunca se declara menos de lo que se despacha.
  const alto = Math.ceil(caja.medidasCm.alto);
  const ancho = Math.ceil(caja.medidasCm.ancho);
  const largo = Math.ceil(caja.medidasCm.largo);
  const contenido = items.reduce((g, i) => g + i.pesoGramos * i.cantidad, 0);
  const peso = Math.max(limites.pesoMinimoGramos, contenido + caja.pesoGramos);

  const excede =
    peso > limites.pesoMaximoGramos ||
    [alto, ancho, largo].some((lado) => lado > limites.ladoMaximoCm) ||
    alto + ancho + largo > limites.sumaLadosMaximaCm;
  if (excede) {
    return { aConfirmar: true, motivo: "EXCEDE_LIMITES" };
  }

  return { aConfirmar: false, caja: nombre, dimensiones: { alto, ancho, largo, peso } };
};

module.exports = { calcularPaquete, pesoValido };
