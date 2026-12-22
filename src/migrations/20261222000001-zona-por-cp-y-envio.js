"use strict";

const NOMBRE_ANTES = "Río Cuarto y alrededores";
const NOMBRE_NUEVO = "Río Cuarto";
const CPS_EN_MANO = "5800";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Prepara el envío por Correo en la tienda
   * (claude/diseno-e1-tienda-correo.md, aprobado por el mentor el 22/12).
   *
   * - `zonas_envio.cps_permitidos` (D9, C1): CP de 4 dígitos separados por comas. Una
   *   zona con lista solo acepta direcciones con uno de esos CP; una zona gratis sin
   *   lista no acepta ninguna (services/envios/zonaPorCp.js). A «Río Cuarto y
   *   alrededores» se le pone su lista acá, buscándola por nombre, y pasa a llamarse
   *   «Río Cuarto»: la entrega en mano gratis es solo en el 5800. Los alrededores
   *   eligen el Correo, o retiro y se arregla por WhatsApp (Dante, 22/12).
   * - `pedidos.envio_tipo`, `envio_sucursal` y `envio_origen` (D5): cómo se cotizó el
   *   envío de cada pedido. Los de antes quedan en null. Los usa el PR siguiente.
   *
   * Repetible: cada paso mira si ya está hecho.
   *
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @param {import("sequelize").Sequelize} Sequelize - Constructor con los tipos de dato.
   * @returns {Promise<void>}
   */
  async up(queryInterface, Sequelize) {
    const zonas = await queryInterface.describeTable("zonas_envio");
    if (!zonas.cps_permitidos) {
      await queryInterface.addColumn("zonas_envio", "cps_permitidos", {
        type: Sequelize.STRING(500),
        allowNull: true,
      });
    }
    // En una base nueva la zona todavía no existe (la carga el seed, con su lista).
    await queryInterface.bulkUpdate(
      "zonas_envio",
      { cps_permitidos: CPS_EN_MANO, nombre: NOMBRE_NUEVO },
      { nombre: NOMBRE_ANTES, cps_permitidos: null }
    );

    const pedidos = await queryInterface.describeTable("pedidos");
    if (!pedidos.envio_tipo) {
      await queryInterface.addColumn("pedidos", "envio_tipo", {
        type: Sequelize.ENUM("domicilio", "sucursal"),
        allowNull: true,
      });
    }
    if (!pedidos.envio_sucursal) {
      await queryInterface.addColumn("pedidos", "envio_sucursal", {
        type: Sequelize.STRING(20),
        allowNull: true,
      });
    }
    if (!pedidos.envio_origen) {
      await queryInterface.addColumn("pedidos", "envio_origen", {
        type: Sequelize.ENUM("zona", "correo"),
        allowNull: true,
      });
    }
  },

  /**
   * @description Vuelve atrás: borra las cuatro columnas y devuelve el nombre de la zona.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    const pedidos = await queryInterface.describeTable("pedidos");
    for (const columna of ["envio_origen", "envio_sucursal", "envio_tipo"]) {
      if (pedidos[columna]) await queryInterface.removeColumn("pedidos", columna);
    }
    const zonas = await queryInterface.describeTable("zonas_envio");
    if (zonas.cps_permitidos) {
      await queryInterface.bulkUpdate(
        "zonas_envio",
        { nombre: NOMBRE_ANTES },
        { nombre: NOMBRE_NUEVO, cps_permitidos: CPS_EN_MANO }
      );
      await queryInterface.removeColumn("zonas_envio", "cps_permitidos");
    }
  },
};
