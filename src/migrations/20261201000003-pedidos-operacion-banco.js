"use strict";

/**
 * Número de operación del banco de una transferencia confirmada (threat model de
 * pagos, fila 5; opción 2 aprobada por el mentor el 01/12).
 *
 * - `operaciones_banco`: una fila por número de operación (el número normalizado,
 *   utils/operacionBanco.js, como clave primaria). Es lo que se bloquea al confirmar:
 *   dos confirmaciones con el mismo número se ordenan sobre esta fila.
 * - `pedidos.operacion_banco`: el número con el que se confirmó el pago. Varios
 *   pedidos pueden compartirlo (una transferencia que paga varios pedidos), por eso
 *   el índice no es único. La clave foránea impide que un pedido tenga un número que
 *   no está registrado en `operaciones_banco`.
 *
 * Las dos columnas en ASCII y exactas (`ascii_bin`): la API guarda el número en
 * mayúsculas, sin separadores ni ceros a la izquierda, y lo compara tal cual. La
 * clave foránea exige el mismo tipo y la misma collation en las dos.
 *
 * MySQL no deshace un DDL dentro de una transacción: si se corta a mitad de camino,
 * volver a correrla agrega solo lo que falta.
 */
const TABLA = "operaciones_banco";
const COLUMNA = "operacion_banco";
const INDICE = "ix_pedidos_operacion_banco";
const CLAVE_FORANEA = "fk_pedidos_operacion_banco";
const TIPO = "VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin";

/**
 * @description Lee qué partes de esta migración ya existen.
 * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
 * @returns {Promise<{tabla: boolean, columna: boolean, indice: boolean, claveForanea: boolean}>}
 *   Si existe cada parte.
 */
async function leerEstado(queryInterface) {
  const { sequelize } = queryInterface;
  const [[{ tablas }]] = await sequelize.query(
    `SELECT COUNT(*) AS tablas FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    { replacements: [TABLA] }
  );
  const columnas = await queryInterface.describeTable("pedidos");
  const indices = await queryInterface.showIndex("pedidos");
  const [[{ claves }]] = await sequelize.query(
    `SELECT COUNT(*) AS claves FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedidos'
        AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    { replacements: [CLAVE_FORANEA] }
  );
  return {
    tabla: Number(tablas) > 0,
    columna: Boolean(columnas[COLUMNA]),
    indice: indices.some((i) => i.name === INDICE),
    claveForanea: Number(claves) > 0,
  };
}

module.exports = {
  /**
   * @description Crea la tabla, la columna, el índice y la clave foránea, si faltan.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    const { sequelize } = queryInterface;
    const estado = await leerEstado(queryInterface);
    if (!estado.tabla) {
      await sequelize.query(
        `CREATE TABLE ${TABLA} (
           operacion ${TIPO} NOT NULL,
           creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (operacion)
         ) ENGINE=InnoDB`
      );
    }
    if (!estado.columna) {
      await sequelize.query(
        `ALTER TABLE pedidos ADD COLUMN ${COLUMNA} ${TIPO} NULL AFTER revision_pago_clave`
      );
    }
    if (!estado.indice) {
      await queryInterface.addIndex("pedidos", [COLUMNA], { name: INDICE });
    }
    if (!estado.claveForanea) {
      await sequelize.query(
        `ALTER TABLE pedidos ADD CONSTRAINT ${CLAVE_FORANEA}
           FOREIGN KEY (${COLUMNA}) REFERENCES ${TABLA} (operacion)
           ON UPDATE RESTRICT ON DELETE RESTRICT`
      );
    }
  },

  /**
   * @description Saca todo, pero **no** si algún pedido ya tiene un número cargado:
   * deshacer borraría el registro de qué transferencia confirmó cada pedido. Para
   * deshacer en ese caso, primero hay que decidir qué hacer con esos datos (por
   * ejemplo, copiarlos), a mano. Las filas de `operaciones_banco` sin pedidos no
   * guardan nada que se pierda.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    const { sequelize } = queryInterface;
    const estado = await leerEstado(queryInterface);
    if (estado.columna) {
      const [{ cargados }] = await sequelize.query(
        `SELECT COUNT(*) AS cargados FROM pedidos WHERE ${COLUMNA} IS NOT NULL`,
        { type: sequelize.QueryTypes.SELECT }
      );
      if (Number(cargados) > 0) {
        throw new Error(
          `No se deshace: ${cargados} pedido(s) tienen número de operación del banco. Deshacer los borraría.`
        );
      }
    }
    if (estado.claveForanea) {
      await sequelize.query(`ALTER TABLE pedidos DROP FOREIGN KEY ${CLAVE_FORANEA}`);
    }
    if (estado.indice) {
      await queryInterface.removeIndex("pedidos", INDICE);
    }
    if (estado.columna) {
      await queryInterface.removeColumn("pedidos", COLUMNA);
    }
    if (estado.tabla) {
      await sequelize.query(`DROP TABLE ${TABLA}`);
    }
  },
};
