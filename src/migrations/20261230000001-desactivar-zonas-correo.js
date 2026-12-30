"use strict";

/**
 * D8 (claude/diseno-e1-tienda-correo.md): con el envío por Correo encendido en la
 * tienda, las zonas de precio fijo fuera de Río Cuarto se desactivan (no se borran:
 * los pedidos viejos las siguen referenciando). Queda solo «Río Cuarto», la entrega
 * en mano en el 5800. Se despliega después de encender `ENVIO_CORREO_TIENDA` y de
 * verificar que la tienda cotiza con el Correo.
 *
 * Riesgo aceptado (Dante, 29/12): la venta del panel tampoco puede elegir estas zonas
 * y todavía no acepta el Correo (E1a-2). Las ventas en persona son locales.
 */
const ZONAS = Object.freeze(["Provincia de Córdoba", "Resto del país"]);

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Desactiva las dos zonas, solo si siguen activas. Repetible; en una
   * base nueva no hay zonas (las carga el seed después) y no cambia nada.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    for (const nombre of ZONAS) {
      await queryInterface.bulkUpdate("zonas_envio", { activa: false }, { nombre, activa: true });
    }
  },

  /**
   * @description Vuelve a activarlas, con el precio que tengan.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    for (const nombre of ZONAS) {
      await queryInterface.bulkUpdate("zonas_envio", { activa: true }, { nombre, activa: false });
    }
  },
};
