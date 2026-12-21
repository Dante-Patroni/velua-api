"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Guarda en cada pedido el consentimiento para informarle la compra
   * a Meta (claude/diseno-capi-meta-etapa1.md, aprobado por el mentor el 21/12).
   *
   * - `consentimiento_meta`: NOT NULL DEFAULT false (C16). Los pedidos de antes y
   *   las ventas del panel quedan en false: nunca se manda una compra sin un `true`
   *   explícito.
   * - `consentimiento_meta_version`: la versión del texto que aceptó (C15). La hora
   *   es la del pedido (`creado_en`), no la de la aceptación.
   *
   * Repetible: cada paso mira si ya está hecho.
   *
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @param {import("sequelize").Sequelize} Sequelize - Constructor con los tipos de dato.
   * @returns {Promise<void>}
   */
  async up(queryInterface, Sequelize) {
    const columnas = await queryInterface.describeTable("pedidos");
    if (!columnas.consentimiento_meta) {
      await queryInterface.addColumn("pedidos", "consentimiento_meta", {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      });
    }
    if (!columnas.consentimiento_meta_version) {
      await queryInterface.addColumn("pedidos", "consentimiento_meta_version", {
        type: Sequelize.STRING(20),
        allowNull: true,
      });
    }
  },

  /**
   * @description Vuelve atrás: borra las dos columnas.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    const columnas = await queryInterface.describeTable("pedidos");
    if (columnas.consentimiento_meta_version) {
      await queryInterface.removeColumn("pedidos", "consentimiento_meta_version");
    }
    if (columnas.consentimiento_meta) {
      await queryInterface.removeColumn("pedidos", "consentimiento_meta");
    }
  },
};
