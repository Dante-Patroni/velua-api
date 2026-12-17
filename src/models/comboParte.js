const { Model, DataTypes } = require("sequelize");

/**
 * @description Define el modelo ComboParte: una parte a elegir de un set («Elegí 2
 * jabones»). Un set es una variante con al menos una parte (claude/diseno-h8-combos.md).
 * Para saber si una variante es un set se usa `sqlEsSet` (condiciones.js), nunca una
 * consulta propia.
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo ComboParte.
 */
module.exports = (sequelize) => {
  class ComboParte extends Model {
    /**
     * @description Declara las relaciones de la parte.
     * @param {Object} models - Diccionario de modelos.
     * @returns {void}
     */
    static associate(models) {
      ComboParte.belongsTo(models.Variante, { as: "combo", foreignKey: "comboVarianteId" });
      ComboParte.hasMany(models.ComboOpcion, { as: "opciones", foreignKey: "parteId" });
    }
  }

  ComboParte.init(
    {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      comboVarianteId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      nombre: { type: DataTypes.STRING(60), allowNull: false },
      cantidad: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
      orden: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false },
    },
    {
      sequelize,
      modelName: "ComboParte",
      tableName: "combo_partes",
      underscored: true,
      timestamps: false,
    }
  );

  return ComboParte;
};
