"use strict";

/**
 * Sets configurables, H8-1 (claude/diseno-h8-combos.md, aprobado por el mentor el
 * 15/12, con K1 y K2).
 *
 * - `combo_partes`: lo que la clienta elige en un set («Elegí 2 jabones»). Un set es
 *   una variante con al menos una parte: `esSet` sale de acá, con una sola regla
 *   (`sqlEsSet` en repositories/sequelize/condiciones.js).
 * - `combo_opciones`: la lista **explícita** de cada parte (K2). No queda atada a
 *   una categoría: un producto nuevo no entra solo.
 * - `pedido_items.es_combo` y `pedido_item_componentes`: lo que se vendió y lo que
 *   se eligió, **congelado** en el checkout (K1). La reposición al cancelar decide
 *   con esto y no con la configuración actual del set, que pudo cambiar. Se usan
 *   desde H8-2.
 * - `cambios_catalogo.campo` suma `combo_opcion` y `combo_unidades` (C11).
 *
 * Las tablas se crean con `IF NOT EXISTS` y la columna se agrega solo si falta: el
 * DDL de MySQL no es transaccional, así que si la migración se corta a la mitad,
 * volver a correrla termina el trabajo sin fallar en lo que ya existe.
 */

/** Campos de `cambios_catalogo` antes de esta migración. */
const CAMPOS_ANTES = ["precio", "precio_anterior", "peso_gramos", "activa", "producto_activo"];

/** Campos que suma esta migración. */
const CAMPOS_NUEVOS = ["combo_opcion", "combo_unidades"];

/**
 * @description `ENUM(...)` de MySQL con los valores dados, entre comillas simples.
 * Los valores son fijos de este archivo, nunca datos externos.
 * @param {string[]} valores - Valores del ENUM.
 * @returns {string} Tipo SQL.
 */
const enumSql = (valores) => `ENUM(${valores.map((v) => `'${v}'`).join(",")})`;

module.exports = {
  /**
   * @description Crea las tablas de los sets y agrega lo necesario en pedidos y registro.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    const { sequelize } = queryInterface;

    // Al borrar la variante del set se van sus partes (y con ellas, sus listas).
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS combo_partes (
         id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
         combo_variante_id INT UNSIGNED NOT NULL,
         nombre VARCHAR(60) NOT NULL,
         cantidad TINYINT UNSIGNED NOT NULL,
         orden TINYINT UNSIGNED NOT NULL,
         UNIQUE KEY uq_combo_partes_orden (combo_variante_id, orden),
         CONSTRAINT fk_combo_partes_variante FOREIGN KEY (combo_variante_id)
           REFERENCES variantes (id) ON DELETE CASCADE ON UPDATE CASCADE,
         CONSTRAINT ck_combo_partes_cantidad CHECK (cantidad BETWEEN 1 AND 10)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );

    // Un producto que está en la lista de un set no se puede borrar (RESTRICT): el
    // set quedaría ofreciendo algo que no existe. Primero se saca de la lista.
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS combo_opciones (
         parte_id INT UNSIGNED NOT NULL,
         componente_variante_id INT UNSIGNED NOT NULL,
         PRIMARY KEY (parte_id, componente_variante_id),
         KEY ix_combo_opciones_componente (componente_variante_id),
         CONSTRAINT fk_combo_opciones_parte FOREIGN KEY (parte_id)
           REFERENCES combo_partes (id) ON DELETE CASCADE ON UPDATE CASCADE,
         CONSTRAINT fk_combo_opciones_componente FOREIGN KEY (componente_variante_id)
           REFERENCES variantes (id) ON DELETE RESTRICT ON UPDATE CASCADE
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );

    const [columnas] = await sequelize.query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedido_items'
          AND COLUMN_NAME = 'es_combo'`
    );
    if (Number(columnas[0].n) === 0) {
      await sequelize.query(
        "ALTER TABLE pedido_items ADD COLUMN es_combo TINYINT(1) NOT NULL DEFAULT 0"
      );
    }

    // `variante_id` sin clave foránea, a propósito (K1): lo elegido tiene que
    // sobrevivir aunque después se borre esa variante. Los nombres van congelados.
    await sequelize.query(
      `CREATE TABLE IF NOT EXISTS pedido_item_componentes (
         id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
         pedido_item_id INT UNSIGNED NOT NULL,
         parte_nombre VARCHAR(60) NOT NULL,
         variante_id INT UNSIGNED NOT NULL,
         nombre_producto VARCHAR(140) NOT NULL,
         nombre_variante VARCHAR(80) NOT NULL,
         cantidad_por_set TINYINT UNSIGNED NOT NULL,
         KEY ix_item_componentes_item (pedido_item_id),
         CONSTRAINT fk_item_componentes_item FOREIGN KEY (pedido_item_id)
           REFERENCES pedido_items (id) ON DELETE CASCADE ON UPDATE CASCADE,
         CONSTRAINT ck_item_componentes_cantidad CHECK (cantidad_por_set BETWEEN 1 AND 10)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );

    // Agregar valores al final de un ENUM no reescribe la tabla.
    await sequelize.query(
      `ALTER TABLE cambios_catalogo MODIFY COLUMN campo ${enumSql([
        ...CAMPOS_ANTES,
        ...CAMPOS_NUEVOS,
      ])} NOT NULL`
    );
  },

  /**
   * @description Vuelve atrás. Solo para desarrollo: borra la configuración de los
   * sets, lo elegido en los pedidos y las filas del registro de sets.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    const { sequelize } = queryInterface;

    await sequelize.query(
      `DELETE FROM cambios_catalogo WHERE campo IN (${CAMPOS_NUEVOS.map((c) => `'${c}'`).join(",")})`
    );
    await sequelize.query(
      `ALTER TABLE cambios_catalogo MODIFY COLUMN campo ${enumSql(CAMPOS_ANTES)} NOT NULL`
    );
    await sequelize.query("DROP TABLE IF EXISTS pedido_item_componentes");

    const [columnas] = await sequelize.query(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pedido_items'
          AND COLUMN_NAME = 'es_combo'`
    );
    if (Number(columnas[0].n) > 0) {
      await sequelize.query("ALTER TABLE pedido_items DROP COLUMN es_combo");
    }

    await sequelize.query("DROP TABLE IF EXISTS combo_opciones");
    await sequelize.query("DROP TABLE IF EXISTS combo_partes");
  },
};
