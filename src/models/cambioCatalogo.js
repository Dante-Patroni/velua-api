const { Model, DataTypes } = require("sequelize");

/** Campos del catálogo cuyo cambio queda registrado. */
const CAMPOS_REGISTRADOS = Object.freeze([
  "precio",
  "precio_anterior",
  "peso_gramos",
  "activa",
  "producto_activo",
  // Sets (H8, C11): una opción que entra o sale de la lista, y el total de unidades.
  "combo_opcion",
  "combo_unidades",
]);

/**
 * @description Define el modelo CambioCatalogo: una fila del registro de cambios
 * de precio, peso y estado (claude/diseno-permiso-precios.md, P5 y P8). El
 * registro solo crece: sus filas no se editan ni se borran. Sin asociaciones a
 * propósito: tiene que sobrevivir al borrado de un producto (ver la migración).
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo CambioCatalogo.
 */
module.exports = (sequelize) => {
  class CambioCatalogo extends Model {}

  CambioCatalogo.init(
    {
      id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      productoId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      varianteId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      campo: { type: DataTypes.ENUM(...CAMPOS_REGISTRADOS), allowNull: false },
      valorAnterior: { type: DataTypes.STRING(20), allowNull: true },
      valorNuevo: { type: DataTypes.STRING(20), allowNull: true },
      usuarioId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    },
    {
      sequelize,
      modelName: "CambioCatalogo",
      tableName: "cambios_catalogo",
      underscored: true,
      timestamps: true,
      createdAt: "creadoEn",
      updatedAt: false,
    }
  );

  return CambioCatalogo;
};

module.exports.CAMPOS_REGISTRADOS = CAMPOS_REGISTRADOS;
