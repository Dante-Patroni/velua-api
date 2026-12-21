"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  /**
   * @description Prepara las compras para la API de Conversiones de Meta
   * (claude/diseno-capi-meta-etapa1.md, aprobado por el mentor el 21/12).
   *
   * 1. `pedidos.user_agent`: Meta exige el navegador en un evento de sitio web. Se
   *    guarda solo con la integración encendida y vuelve a null cuando el evento
   *    termina (C13).
   * 2. `eventos_meta`: la bandeja de salida. La aprobación del pago inserta una
   *    fila en su transacción y el enviador la manda después (C1). `pedido_id` es
   *    único: una sola compra por pedido (C5). `event_time` es la hora de la
   *    aprobación, la misma en cada reintento (C9).
   *
   * MySQL no hace transaccional el DDL: cada paso mira si ya está hecho, así la
   * migración se puede volver a correr si se corta a la mitad.
   *
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @param {import("sequelize").Sequelize} Sequelize - Constructor con los tipos de dato.
   * @returns {Promise<void>}
   */
  async up(queryInterface, Sequelize) {
    const columnas = await queryInterface.describeTable("pedidos");
    if (!columnas.user_agent) {
      await queryInterface.addColumn("pedidos", "user_agent", {
        type: Sequelize.STRING(512),
        allowNull: true,
      });
    }

    const tablas = (await queryInterface.showAllTables()).map((t) =>
      typeof t === "string" ? t : t.tableName
    );
    if (!tablas.includes("eventos_meta")) {
      await queryInterface.createTable("eventos_meta", {
        id: { type: Sequelize.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
        pedido_id: {
          type: Sequelize.INTEGER.UNSIGNED,
          allowNull: false,
          references: { model: "pedidos", key: "id" },
          onDelete: "CASCADE",
          onUpdate: "CASCADE",
        },
        estado: {
          type: Sequelize.ENUM("pendiente", "enviando", "enviado", "fallido", "vencido"),
          allowNull: false,
          defaultValue: "pendiente",
        },
        event_time: { type: Sequelize.DATE, allowNull: false },
        intentos: { type: Sequelize.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
        proximo_intento: { type: Sequelize.DATE, allowNull: false },
        tomado_en: { type: Sequelize.DATE, allowNull: true },
        ultimo_error: { type: Sequelize.STRING(60), allowNull: true },
        enviado_en: { type: Sequelize.DATE, allowNull: true },
        creado_en: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
        },
      });
      // Explícito: `unique` en la definición de la columna no crea el índice junto
      // con la FK (verificado con MySQL 9.7.2 en scripts/probar-enviador-meta.js).
      await queryInterface.addIndex("eventos_meta", ["pedido_id"], {
        unique: true,
        name: "uq_eventos_meta_pedido",
      });
      await queryInterface.addIndex("eventos_meta", ["estado", "proximo_intento"], {
        name: "ix_eventos_meta_estado_proximo",
      });
    }
  },

  /**
   * @description Vuelve atrás: borra la bandeja y la columna. Lo que estaba en la
   * bandeja sin mandar se pierde, y es lo esperado: si se revierte, no se manda.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de consultas.
   * @returns {Promise<void>}
   */
  async down(queryInterface) {
    await queryInterface.dropTable("eventos_meta");
    const columnas = await queryInterface.describeTable("pedidos");
    if (columnas.user_agent) {
      await queryInterface.removeColumn("pedidos", "user_agent");
    }
  },
};
