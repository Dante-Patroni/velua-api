const { Model, DataTypes } = require("sequelize");

/**
 * @description Define el modelo EventoMeta: una compra en la bandeja de salida hacia
 * la API de Conversiones de Meta (claude/diseno-capi-meta-etapa1.md).
 *
 * La fila se inserta en la misma transacción que aprueba el pago; el enviador
 * (src/jobs/enviadorMeta.js) la manda después. No guarda el payload: se arma al
 * enviar, con la hora congelada en `eventTime` (C9). Una sola fila por pedido (C5).
 *
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo EventoMeta.
 */
module.exports = (sequelize) => {
  class EventoMeta extends Model {}

  EventoMeta.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      pedidoId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true },
      estado: {
        type: DataTypes.ENUM("pendiente", "enviando", "enviado", "fallido", "vencido"),
        allowNull: false,
        defaultValue: "pendiente",
      },
      // Hora de la aprobación: la misma en cada reintento.
      eventTime: { type: DataTypes.DATE, allowNull: false },
      intentos: { type: DataTypes.SMALLINT.UNSIGNED, allowNull: false, defaultValue: 0 },
      proximoIntento: { type: DataTypes.DATE, allowNull: false },
      // Cuándo lo tomó una vuelta: un `enviando` viejo vuelve a pendiente (C12).
      tomadoEn: { type: DataTypes.DATE, allowNull: true },
      // Solo un código (HTTP_400, META_190, TIMEOUT…), nunca la respuesta de Meta.
      ultimoError: { type: DataTypes.STRING(60), allowNull: true },
      enviadoEn: { type: DataTypes.DATE, allowNull: true },
    },
    {
      sequelize,
      modelName: "EventoMeta",
      tableName: "eventos_meta",
      underscored: true,
      timestamps: true,
      createdAt: "creadoEn",
      updatedAt: false,
    }
  );

  return EventoMeta;
};
