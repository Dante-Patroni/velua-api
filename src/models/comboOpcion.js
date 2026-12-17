const { Model, DataTypes } = require("sequelize");

/**
 * @description Define el modelo ComboOpcion: un producto de la lista de una parte de
 * un set. La lista es explícita y copiada (K2): no está atada a una categoría.
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo ComboOpcion.
 */
module.exports = (sequelize) => {
  class ComboOpcion extends Model {
    /**
     * @description Declara las relaciones de la opción.
     * @param {Object} models - Diccionario de modelos.
     * @returns {void}
     */
    static associate(models) {
      ComboOpcion.belongsTo(models.ComboParte, { as: "parte", foreignKey: "parteId" });
      ComboOpcion.belongsTo(models.Variante, {
        as: "componente",
        foreignKey: "componenteVarianteId",
      });
    }
  }

  ComboOpcion.init(
    {
      parteId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, primaryKey: true },
      componenteVarianteId: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        primaryKey: true,
      },
    },
    {
      sequelize,
      modelName: "ComboOpcion",
      tableName: "combo_opciones",
      underscored: true,
      timestamps: false,
    }
  );

  return ComboOpcion;
};
