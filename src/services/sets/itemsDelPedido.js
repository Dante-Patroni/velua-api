/**
 * Lo que se muestra de cada ítem de un pedido, con lo elegido en un set (H8-3,
 * claude/diseno-h8-3-mostrar-sets.md). Un solo lugar para el seguimiento público y
 * el detalle del panel: los dos muestran lo **congelado** al vender, nunca la
 * configuración actual del set (Y9).
 */

/**
 * @description Lo elegido, congelado, en el orden en que se guardó (el de las partes).
 * Se ordena por id acá además del `ORDER BY` del repositorio: el orden agrupa las
 * partes (lista plana con `parte`, A2) y no puede depender de cómo vengan las filas.
 * @param {Object} item - Ítem crudo del repositorio, con `componentes`.
 * @returns {Array<Object>} Componentes crudos, ordenados.
 */
const componentesOrdenados = (item) =>
  [...(Array.isArray(item.componentes) ? item.componentes : [])].sort((a, b) => a.id - b.id);

/**
 * @description **La** regla de un ítem mal guardado (D1, D2 de
 * claude/diseno-pedido-sets-panel.md): un set sin nada elegido, un ítem común con
 * elegidos, o `esCombo` que no llegó como booleano. La usan el detalle del panel, la
 * reposición de stock y cada transición del pedido; su par en SQL es
 * `sqlPedidoInconsistente` (condiciones.js), y un script contra MySQL comprueba que
 * digan lo mismo.
 * @param {{esCombo: *, componentes?: *}} item - Ítem crudo del repositorio.
 * @returns {boolean} true si el ítem está mal guardado.
 */
const esItemInconsistente = (item) => {
  const esCombo = item?.esCombo;
  const cuantos = Array.isArray(item?.componentes) ? item.componentes.length : 0;
  return typeof esCombo !== "boolean" || (esCombo ? cuantos === 0 : cuantos > 0);
};

/**
 * @description Ítem para el seguimiento público. Sin ids ni sku (Y5): solo qué se
 * compró y qué se eligió.
 * @param {Object} item - Ítem crudo del repositorio.
 * @returns {Object} Ítem con el contrato ItemPedidoPublico.
 */
const itemPublico = (item) => ({
  producto: item.nombreProducto,
  variante: item.nombreVariante,
  cantidad: item.cantidad,
  precioUnitario: item.precioUnitario,
  subtotal: item.subtotal,
  esSet: item.esCombo === true,
  componentes: componentesOrdenados(item).map((c) => ({
    parte: c.parteNombre,
    producto: c.nombreProducto,
    variante: c.nombreVariante,
    cantidadPorSet: c.cantidadPorSet,
  })),
});

/**
 * @description Ítem para el detalle del panel: lo público más el sku, el id de cada
 * elegido y la marca `inconsistente` (Y10, A2). Un ítem es inconsistente si es un set
 * sin nada elegido, uno común con elegidos, o si `es_combo` no llegó como booleano:
 * la dueña tiene que notarlo antes de armar. Se muestra igual, no se oculta.
 * @param {Object} item - Ítem crudo del repositorio.
 * @returns {Object} Ítem con el contrato ItemPedidoPanel.
 */
const itemPanel = (item) => {
  const componentes = componentesOrdenados(item);
  const esCombo = item.esCombo;
  const inconsistente = esItemInconsistente(item);
  return {
    producto: item.nombreProducto,
    variante: item.nombreVariante,
    sku: item.sku,
    precioUnitario: item.precioUnitario,
    cantidad: item.cantidad,
    subtotal: item.subtotal,
    esSet: esCombo === true,
    inconsistente,
    componentes: componentes.map((c) => ({
      parte: c.parteNombre,
      varianteId: c.varianteId,
      producto: c.nombreProducto,
      variante: c.nombreVariante,
      cantidadPorSet: c.cantidadPorSet,
    })),
  };
};

module.exports = { itemPublico, itemPanel, esItemInconsistente };
