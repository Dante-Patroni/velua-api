const { Op, literal } = require("sequelize");
const { sqlCategoriaVisibleDeProducto, sqlEsSet, booleanoDeMysql } = require("./condiciones");

/**
 * @description Booleano explícito: según la columna llega true o 1. Cualquier otra cosa
 * cuenta como apagada, y eso solo agrega un aviso.
 * @param {*} valor - Valor de la base.
 * @returns {boolean} true solo con true o 1.
 */
const verdadero = (valor) => valor === true || valor === 1;

/**
 * @description Lecturas que necesita la cotización de envíos. Solo lectura.
 */
class SequelizeEnvioRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos de Sequelize.
   */
  constructor(models) {
    this.models = models;
  }

  /**
   * @description Busca el peso y el estado de varias variantes. No filtra por activa
   * ni por categoría: la cotización de envío avisa, no rechaza (decisión del mentor,
   * E1a, X6).
   *
   * `esSet` sale de la regla única `sqlEsSet` y se convierte con `booleanoDeMysql`:
   * un valor que no es 1 ni 0 queda `undefined` y el servicio corta, en vez de
   * cotizar un set en la caja chica (X4, diseño H8: «esSet al #124»).
   * @param {number[]} ids - Ids de las variantes.
   * @returns {Promise<Array<{id: number, nombre: string, pesoGramos: number|null,
   *   activa: boolean, esSet: boolean|undefined, producto: string,
   *   productoActivo: boolean, categoriaVisible: boolean}>>} Las que existen.
   */
  async buscarPesos(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];

    const variantes = await this.models.Variante.findAll({
      where: { id: { [Op.in]: ids } },
      attributes: [
        "id",
        "nombre",
        "pesoGramos",
        "activa",
        [literal(sqlEsSet("Variante")), "esSet"],
      ],
      include: [
        {
          model: this.models.Producto,
          as: "producto",
          attributes: [
            "nombre",
            "activo",
            [literal(sqlCategoriaVisibleDeProducto("producto")), "categoriaVisible"],
          ],
        },
      ],
    });

    return variantes.map((v) => {
      const json = v.toJSON();
      return {
        id: json.id,
        nombre: json.nombre,
        pesoGramos: json.pesoGramos,
        activa: verdadero(json.activa),
        esSet: booleanoDeMysql(json.esSet),
        producto: json.producto?.nombre ?? null,
        productoActivo: verdadero(json.producto?.activo),
        categoriaVisible: verdadero(json.producto?.categoriaVisible),
      };
    });
  }
}

module.exports = SequelizeEnvioRepository;
