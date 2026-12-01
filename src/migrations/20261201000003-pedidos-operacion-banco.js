"use strict";

/**
 * Número de operación del banco de una transferencia confirmada (threat model de
 * pagos, fila 5).
 *
 * - `operacion_banco`: el número normalizado (utils/operacionBanco.js), en ASCII y
 *   exacto (`ascii_bin`): la API lo guarda en mayúsculas, sin separadores ni ceros a
 *   la izquierda, y lo compara tal cual.
 * - `ux_pedidos_operacion_banco`: índice único. Es el control: aunque dos
 *   confirmaciones pasen el chequeo del código al mismo tiempo, la base no deja
 *   guardar el mismo número en dos pedidos. MySQL admite varios NULL en un índice
 *   único, así que los pedidos sin confirmar no chocan.
 *
 * MySQL no deshace un ALTER TABLE dentro de una transacción: si se corta a mitad de
 * camino, volver a correrla agrega solo lo que falta.
 */
const COLUMNA = "operacion_banco";
const INDICE = "ux_pedidos_operacion_banco";

/**
 * @description Lee qué partes de esta migración ya existen.
 * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
 * @returns {Promise<{columna: boolean, indice: boolean}>} Si existen la columna y el índice.
 */
async function leerEstado(queryInterface) {
  const columnas = await queryInterface.describeTable("pedidos");
  const indices = await queryInterface.showIndex("pedidos");
  return {
    columna: Boolean(columnas[COLUMNA]),
    indice: indices.some((i) => i.name === INDICE),
  };
}

module.exports = {
  /**
   * @description Agrega la columna y el índice único, si faltan.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    const estado = await leerEstado(queryInterface);
    if (!estado.columna) {
      await queryInterface.sequelize.query(
        `ALTER TABLE pedidos ADD COLUMN ${COLUMNA}
           VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER revision_pago_clave`
      );
    }
    if (!estado.indice) {
      await queryInterface.addIndex("pedidos", [COLUMNA], { name: INDICE, unique: true });
    }
  },

  /**
   * @description Saca el índice y la columna, pero **no** si algún pedido ya tiene
   * un número cargado: deshacer borraría el registro de qué transferencia confirmó
   * cada pedido. Para deshacer en ese caso, primero hay que decidir qué hacer con esos
   * datos (por ejemplo, copiarlos), a mano.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    const estado = await leerEstado(queryInterface);
    if (estado.columna) {
      const [{ cargados }] = await queryInterface.sequelize.query(
        `SELECT COUNT(*) AS cargados FROM pedidos WHERE ${COLUMNA} IS NOT NULL`,
        { type: queryInterface.sequelize.QueryTypes.SELECT }
      );
      if (Number(cargados) > 0) {
        throw new Error(
          `No se deshace: ${cargados} pedido(s) tienen número de operación del banco. Deshacer los borraría.`
        );
      }
    }
    if (estado.indice) {
      await queryInterface.removeIndex("pedidos", INDICE);
    }
    if (estado.columna) {
      await queryInterface.removeColumn("pedidos", COLUMNA);
    }
  },
};
