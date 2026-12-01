"use strict";

/**
 * Revisión de pago (threat model de pagos, filas 1 y 2).
 *
 * - `revision_pago_desde`: desde cuándo un pago de Mercado Pago dejó el cobro en
 *   duda (devuelto, contracargo, disputa, un estado desconocido). Mientras no sea
 *   NULL, el pedido no se prepara ni se despacha.
 * - `revision_pago_clave`: pago, estado y detalle de la última revisión, para que
 *   el mismo aviso repetido no vuelva a marcar el pedido. En ASCII y exacta
 *   (`ascii_bin`): la API la arma con texto saneado y la compara tal cual.
 *
 * MySQL no deshace un ALTER TABLE dentro de una transacción. Si la migración se
 * corta entre las dos columnas, volver a correrla agrega solo la que falta (y
 * `down`, igual, saca solo las que existen).
 */
const COLUMNAS = {
  revision_pago_desde: "DATETIME NULL AFTER comprobante_informado_en",
  revision_pago_clave:
    "VARCHAR(130) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER revision_pago_desde",
};

module.exports = {
  /**
   * @description Agrega las columnas que falten, en orden.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    for (const [columna, definicion] of Object.entries(COLUMNAS)) {
      const existentes = await queryInterface.describeTable("pedidos");
      if (!existentes[columna]) {
        await queryInterface.sequelize.query(
          `ALTER TABLE pedidos ADD COLUMN ${columna} ${definicion}`
        );
      }
    }
  },

  /**
   * @description Saca las columnas que existan, en orden inverso. Se pierde la
   * marca de los pedidos en revisión: antes de deshacer en producción, revisar que
   * no haya ninguno (`SELECT COUNT(*) FROM pedidos WHERE revision_pago_desde IS NOT NULL`).
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    for (const columna of Object.keys(COLUMNAS).reverse()) {
      const existentes = await queryInterface.describeTable("pedidos");
      if (existentes[columna]) {
        await queryInterface.removeColumn("pedidos", columna);
      }
    }
  },
};
