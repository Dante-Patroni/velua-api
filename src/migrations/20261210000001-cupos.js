"use strict";

/**
 * Cupos globales (hallazgo H3 de la t46; diseño aprobado por el mentor el 10/12).
 *
 * Una fila por recurso limitado. Hoy, una sola: `transferencia`, el cupo de
 * pedidos por transferencia sin pagar en toda la tienda. El checkout por
 * transferencia la bloquea antes de contar, así dos checkouts en paralelo no
 * pueden leer los dos «hay lugar» y pasar los dos.
 *
 * La fila no guarda el número: el tope está en la configuración
 * (TRANSFERENCIA_PENDIENTES_MAX) y el conteo sale de `pedidos`. La tabla existe
 * solo para tener una fila real que bloquear: un `SELECT … FOR UPDATE` sobre una
 * fila que no existe no ordena a nadie (ver SequelizePedidoRepository).
 *
 * Se crea con la fila adentro, pero el checkout la vuelve a crear si falta
 * (`INSERT … ON DUPLICATE KEY UPDATE`): borrarla no abre el cupo.
 */
const TABLA = "cupos";

module.exports = {
  /**
   * @description Crea la tabla y la fila de la transferencia, si faltan.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `CREATE TABLE IF NOT EXISTS ${TABLA} (
         nombre VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY
       ) ENGINE=InnoDB`
    );
    await queryInterface.sequelize.query(
      `INSERT INTO ${TABLA} (nombre) VALUES ('transferencia')
         ON DUPLICATE KEY UPDATE nombre = nombre`
    );
  },

  /**
   * @description Borra la tabla. El checkout por transferencia falla (cerrado)
   * mientras no exista.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${TABLA}`);
  },
};
