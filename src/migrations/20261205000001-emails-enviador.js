"use strict";

/** Estados de la bandeja hasta esta migración. */
const ESTADOS_ANTES = ["pendiente", "enviado", "fallido"];

/**
 * Estados con el enviador (t11): `enviando` es un mail tomado por una vuelta que
 * todavía no tiene resultado; `descartado`, uno que nunca se va a mandar (la cola
 * que se juntó antes de que existiera el enviador).
 */
const ESTADOS_DESPUES = ["pendiente", "enviando", "enviado", "fallido", "descartado"];

/**
 * Tipos que NO se descartan al encender el enviador. El código de arrepentimiento
 * se le informa a la clienta dentro de las 24 h y por el mismo medio (Disposición
 * 954/2025, art. 5): descartarlo dejaría el trámite sin su código.
 */
const TIPOS_QUE_NO_SE_DESCARTAN = ["arrepentimiento_recibido"];

/**
 * @description Lista de valores para un ENUM, escapada para el SQL crudo.
 * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
 * @param {string[]} valores - Valores del ENUM.
 * @returns {string} Lista lista para ENUM(...).
 */
const listaEnum = (queryInterface, valores) =>
  valores.map((v) => queryInterface.sequelize.escape(v)).join(", ");

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Prepara la bandeja de salida para el enviador (t11).
   *
   * 1. Suma los estados `enviando` y `descartado`, y `tomado_en`: el enviador
   *    toma un mail en una transacción corta (lo pasa a `enviando`), lo manda
   *    afuera de la transacción y después anota el resultado. Un `enviando`
   *    viejo vuelve a `pendiente`.
   * 2. Descarta lo que se juntó en la cola antes del enviador: mandarlo de golpe
   *    llevaría a las clientas mails de días atrás, con estados que ya no son
   *    ciertos. Todo, menos el código de arrepentimiento.
   *
   * Se puede volver a correr: el ENUM se redefine igual y el descarte solo toca
   * lo que sigue pendiente de antes de este momento.
   *
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @param {import("sequelize").Sequelize} Sequelize - Constructor con los tipos de dato.
   * @returns {Promise<void>}
   */
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      `ALTER TABLE emails_pendientes MODIFY estado ENUM(${listaEnum(queryInterface, ESTADOS_DESPUES)})
         NOT NULL DEFAULT 'pendiente'`
    );

    const columnas = await queryInterface.describeTable("emails_pendientes");
    if (!columnas.tomado_en) {
      await queryInterface.addColumn("emails_pendientes", "tomado_en", {
        type: Sequelize.DATE,
        allowNull: true,
        after: "intentos",
      });
    }

    // El corte es este momento, en UTC como guarda Sequelize las fechas (no
    // CURRENT_TIMESTAMP, que usa la zona horaria del servidor): lo encolado después,
    // ya con el enviador desplegado, no se toca.
    await queryInterface.sequelize.query(
      `UPDATE emails_pendientes
          SET estado = 'descartado', ultimo_error = 'COLA_ANTERIOR'
        WHERE estado = 'pendiente'
          AND creado_en <= UTC_TIMESTAMP()
          AND tipo NOT IN (:conservar)`,
      { replacements: { conservar: TIPOS_QUE_NO_SE_DESCARTAN } }
    );
  },

  /**
   * @description Vuelve la bandeja a como estaba. Se niega si hay mails en
   * `enviando` o `descartado`: el ENUM viejo no tiene esos estados, y pasarlos a
   * otro (pendiente, fallido) mentiría sobre lo que pasó con cada mail.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   * @throws {Error} Si hay filas que el estado viejo no puede representar.
   */
  async down(queryInterface) {
    const [[{ n }]] = await queryInterface.sequelize.query(
      "SELECT COUNT(*) AS n FROM emails_pendientes WHERE estado IN ('enviando', 'descartado')"
    );
    if (Number(n) > 0) {
      throw new Error(
        `emails_pendientes tiene ${n} fila(s) en enviando o descartado: el down las perdería. Revertilo a mano.`
      );
    }

    const columnas = await queryInterface.describeTable("emails_pendientes");
    if (columnas.tomado_en) {
      await queryInterface.removeColumn("emails_pendientes", "tomado_en");
    }
    await queryInterface.sequelize.query(
      `ALTER TABLE emails_pendientes MODIFY estado ENUM(${listaEnum(queryInterface, ESTADOS_ANTES)})
         NOT NULL DEFAULT 'pendiente'`
    );
  },
};
