"use strict";

/**
 * Registro de cambios de precio, peso y estado del catálogo
 * (claude/diseno-permiso-precios.md, P5 y P8; aprobado por el mentor el 12/12).
 *
 * Una fila por campo que cambió de verdad (comparado ya normalizado: precio en
 * centavos, peso como entero). Se escribe en la misma transacción que el cambio,
 * con la variante o el producto bloqueados, así el «antes» es el real.
 *
 * **Sin claves foráneas a productos ni variantes, a propósito:** borrar un
 * producto borra sus variantes en cascada, y el registro tiene que sobrevivir a
 * eso (es justamente lo que alguien querría borrar). Los ids quedan como dato
 * histórico. `usuario_id` tampoco tiene clave foránea, por el mismo motivo.
 */
const TABLA = "cambios_catalogo";

module.exports = {
  /**
   * @description Crea la tabla, si falta.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `CREATE TABLE IF NOT EXISTS ${TABLA} (
         id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
         producto_id INT UNSIGNED NOT NULL,
         variante_id INT UNSIGNED NULL,
         campo ENUM('precio','precio_anterior','peso_gramos','activa','producto_activo') NOT NULL,
         valor_anterior VARCHAR(20) NULL,
         valor_nuevo VARCHAR(20) NULL,
         usuario_id INT UNSIGNED NOT NULL,
         creado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
         KEY idx_cambios_catalogo_producto (producto_id, creado_en),
         KEY idx_cambios_catalogo_variante (variante_id, creado_en)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  },

  /**
   * @description Borra la tabla y su contenido. Solo para volver atrás en desarrollo.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${TABLA}`);
  },
};
