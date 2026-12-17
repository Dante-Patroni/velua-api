const { Model, DataTypes } = require("sequelize");

/**
 * @description Define el modelo PedidoItemComponente: un producto que la clienta
 * eligió dentro de un set, **congelado** en el checkout (K1). Como el resto del
 * pedido, no se toca más: si mañana cambia el set, el pedido de ayer sigue diciendo
 * qué se eligió. `varianteId` sin clave foránea, a propósito: el registro sobrevive
 * aunque se borre la variante. Se llena desde H8-2.
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo PedidoItemComponente.
 */
module.exports = (sequelize) => {
  class PedidoItemComponente extends Model {
    /**
     * @description Declara las relaciones del componente.
     * @param {Object} models - Diccionario de modelos.
     * @returns {void}
     */
    static associate(models) {
      PedidoItemComponente.belongsTo(models.PedidoItem, { as: "item", foreignKey: "pedidoItemId" });
    }
  }

  PedidoItemComponente.init(
    {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      pedidoItemId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      parteNombre: { type: DataTypes.STRING(60), allowNull: false },
      varianteId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      nombreProducto: { type: DataTypes.STRING(140), allowNull: false },
      nombreVariante: { type: DataTypes.STRING(80), allowNull: false },
      cantidadPorSet: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
    },
    {
      sequelize,
      modelName: "PedidoItemComponente",
      tableName: "pedido_item_componentes",
      underscored: true,
      timestamps: false,
    }
  );

  return PedidoItemComponente;
};
