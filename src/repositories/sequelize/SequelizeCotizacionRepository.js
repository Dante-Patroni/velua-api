const { Op, literal } = require("sequelize");
const { sqlCategoriaVisibleDeProducto, sqlEsSet, booleanoDeMysql } = require("./condiciones");
const CotizacionRepository = require("../CotizacionRepository");
const { leerPartesDeSets } = require("./partesDeSets");

/**
 * @description Implementación en Sequelize del repositorio de cotización.
 */
class SequelizeCotizacionRepository extends CotizacionRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos de Sequelize.
   */
  constructor(models) {
    super();
    this.models = models;
  }

  /**
   * @description Busca varias variantes de una sola vez.
   *
   * No filtra por activa ni por stock: trae lo que hay y el servicio decide qué
   * hacer. Si filtrara acá, una variante desactivada y una inexistente se verían
   * igual desde afuera, y los mensajes para quien compra tienen que ser
   * distintos.
   *
   * @param {number[]} ids - Ids de las variantes.
   * Tampoco filtra por categoría: trae `producto.categoriaVisible` (booleano, con la
   * misma regla que el catálogo) y el cotizador decide.
   *
   * @returns {Promise<Array<Object>>} Variantes encontradas, con su producto y las imágenes del producto.
   */
  async buscarVariantes(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      return [];
    }

    const variantes = await this.models.Variante.findAll({
      where: { id: { [Op.in]: ids } },
      // precioAnterior: si está, la variante está en oferta y el descuento por
      // medio de pago no se le suma (premisa de Ofertas del PLAN).
      // esSet (H8): con la regla única; el cotizador decide qué hacer con un set.
      attributes: [
        "id",
        "nombre",
        "precio",
        "precioAnterior",
        "stock",
        "activa",
        "productoId",
        // El peso arma el paquete del envío por Correo (calcularPaquete).
        "pesoGramos",
        [literal(sqlEsSet("Variante")), "esSet"],
      ],
      include: [
        {
          model: this.models.Producto,
          as: "producto",
          attributes: [
            "id",
            "nombre",
            "slug",
            "activo",
            "disponibleDesde",
            [literal(sqlCategoriaVisibleDeProducto("producto")), "categoriaVisible"],
          ],
          include: [
            {
              model: this.models.ImagenProducto,
              as: "imagenes",
              required: false,
              attributes: ["url", "alt", "orden"],
            },
          ],
        },
      ],
    });

    // MySQL devuelve 1 o 0. Categoría: solo 1 es visible, y cualquier otra cosa no lo
    // es (falla cerrado: no visible bloquea). esSet: solo 1 o 0 valen; cualquier otra
    // cosa queda undefined y el cotizador corta, porque «no es set» habilita vender.
    return variantes.map((v) => {
      const json = { ...v.toJSON() };
      json.esSet = booleanoDeMysql(json.esSet);
      return json.producto
        ? {
            ...json,
            producto: { ...json.producto, categoriaVisible: json.producto.categoriaVisible === 1 },
          }
        : json;
    });
  }

  /**
   * @description Configuración de varios sets para venderlos (H8-2).
   * @param {number[]} ids - Variantes de los sets.
   * @returns {Promise<Map<number, Array<Object>>>} Las partes de cada set.
   */
  buscarPartesDeSets(ids) {
    return leerPartesDeSets(this.models.sequelize, ids);
  }

  /**
   * @description Busca una zona de envío activa por id.
   * @param {number} id - Id de la zona.
   * @returns {Promise<Object|null>} Zona cruda, o null si no existe o está inactiva.
   */
  async buscarZonaEnvio(id) {
    const zona = await this.models.ZonaEnvio.findOne({
      where: { id, activa: true },
    });
    return zona ? zona.toJSON() : null;
  }

  /**
   * @description Lista las zonas de envío activas.
   * @returns {Promise<Array<Object>>} Zonas ordenadas por su campo orden.
   */
  async listarZonasEnvio() {
    const zonas = await this.models.ZonaEnvio.findAll({
      where: { activa: true },
      order: [
        ["orden", "ASC"],
        ["nombre", "ASC"],
      ],
    });
    return zonas.map((z) => z.toJSON());
  }
}

module.exports = SequelizeCotizacionRepository;
