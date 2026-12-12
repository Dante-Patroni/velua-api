/**
 * Cajas de envío y límites del paquete (claude/threat-model-envios.md, filas 18 y 19;
 * datos de la dueña del 12/12).
 *
 * **Provisorio:** capacidades y pesos de caja estimados hasta tener las cajas reales.
 * Las capacidades se quedan cortas a propósito: un pedido que se cotiza en una caja
 * más grande de la necesaria cuesta unos pesos de más; uno que no entra en la caja
 * cotizada termina en un cobro extra en el mostrador, que paga la dueña.
 *
 * - Medidas exteriores en centímetros, tal como se miden. El cálculo las redondea
 *   **hacia arriba** al entero (la API del Correo pide enteros): redondear hacia
 *   abajo es declarar menos de lo que se despacha.
 * - Los sets (caja de 18 × 18 × 5 cm) van siempre en la caja grande: uno por caja,
 *   con lugar arriba para una capa de jabones.
 */

const CAJAS = Object.freeze({
  chica: Object.freeze({
    medidasCm: Object.freeze({ alto: 5, ancho: 11, largo: 12.5 }),
    pesoGramos: 40,
    capacidadJabones: 2,
    capacidadSets: 0,
    jabonesConSet: 0,
  }),
  grande: Object.freeze({
    medidasCm: Object.freeze({ alto: 9, ancho: 20, largo: 20 }),
    pesoGramos: 120,
    capacidadJabones: 12,
    capacidadSets: 1,
    jabonesConSet: 4,
  }),
});

/** Orden en que se prueban las cajas: de la más chica a la más grande. */
const ORDEN_CAJAS = Object.freeze(["chica", "grande"]);

const LIMITES = Object.freeze({
  /** Mínimo que acepta el portal de MiCorreo (dato de la dueña, 12/12). La API acepta 1 g. */
  pesoMinimoGramos: 1000,
  /** Lo más estricto de los dos manuales (2022: 25 kg; 2026: 50 kg). */
  pesoMaximoGramos: 25000,
  /** Lo más estricto de los dos manuales (2022: 150 cm; 2026: 200 cm). */
  ladoMaximoCm: 150,
  /** Manual de 2026: suma de los tres lados. */
  sumaLadosMaximaCm: 300,
  /** Rango válido del peso de una variante (fila 26). Fuera de rango, no se cotiza. */
  pesoVarianteMinimoGramos: 1,
  pesoVarianteMaximoGramos: 5000,
});

module.exports = { CAJAS, ORDEN_CAJAS, LIMITES };
