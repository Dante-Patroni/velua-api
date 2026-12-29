"use strict";

/**
 * Precios provisorios de las zonas con precio fijo, mientras el envío por Correo
 * está frenado en la tienda (velua-web: cotizaba con claves de más, 400). Se toma el
 * peor caso razonable hasta 1 kg, para no vender por debajo del costo:
 * - Provincia de Córdoba: domicilio medido con el contrato a CP 5000, $10.841.
 * - Resto del país: tarifa de lista zona 3 (Tierra del Fuego) a domicilio, $11.894;
 *   su sucursal ($8.210) coincide con la cotización del contrato a Comodoro.
 * Decisión de Dante, 29/12. Se retiran con D8, al encender el Correo.
 */
const CAMBIOS = Object.freeze([
  Object.freeze({ nombre: "Provincia de Córdoba", antes: "6500.00", despues: "11000.00" }),
  Object.freeze({ nombre: "Resto del país", antes: "9800.00", despues: "12000.00" }),
]);

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Sube el precio de cada zona solo si todavía tiene el precio de
   * antes: si alguien lo cambió, no lo pisa. En una base nueva no hay zonas (las
   * carga el seed después) y no cambia nada. Repetible.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    for (const { nombre, antes, despues } of CAMBIOS) {
      await queryInterface.bulkUpdate("zonas_envio", { costo: despues }, { nombre, costo: antes });
    }
  },

  /**
   * @description Vuelve al precio de antes, solo en la zona que sigue con el
   * precio que puso `up`.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    for (const { nombre, antes, despues } of CAMBIOS) {
      await queryInterface.bulkUpdate("zonas_envio", { costo: antes }, { nombre, costo: despues });
    }
  },
};
