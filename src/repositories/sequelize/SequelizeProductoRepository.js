const { Op, literal } = require("sequelize");
const ProductoRepository = require("../ProductoRepository");
const { booleanoDeMysql, contiene, sqlEsSet } = require("./condiciones");
const { entradaPropia } = require("../../utils/entradaPropia");
const { filasDeVariante, filasDeProducto } = require("../../services/catalogo/registroCambios");

/**
 * @description Subconsultas que resumen las variantes y las imágenes de cada
 * producto. Se hacen así y no con includes porque, al combinar `limit` con
 * relaciones de muchos, Sequelize parte la consulta y los totales se rompen.
 */
const RESUMEN = {
  cantidadVariantes: literal(
    "(SELECT COUNT(*) FROM variantes v WHERE v.producto_id = `Producto`.`id` AND v.activa = 1)"
  ),
  precioDesde: literal(
    "(SELECT MIN(v.precio) FROM variantes v WHERE v.producto_id = `Producto`.`id` AND v.activa = 1)"
  ),
  stockTotal: literal(
    "(SELECT COALESCE(SUM(v.stock), 0) FROM variantes v WHERE v.producto_id = `Producto`.`id` AND v.activa = 1)"
  ),
  cantidadImagenes: literal(
    "(SELECT COUNT(*) FROM imagenes_producto i WHERE i.producto_id = `Producto`.`id`)"
  ),
};

const ATRIBUTOS_LISTADO = [
  "id",
  "nombre",
  "slug",
  "descripcionCorta",
  "activo",
  "destacado",
  "creado_en",
  [RESUMEN.cantidadVariantes, "cantidadVariantes"],
  [RESUMEN.precioDesde, "precioDesde"],
  [RESUMEN.stockTotal, "stockTotal"],
  [RESUMEN.cantidadImagenes, "cantidadImagenes"],
];

const ORDENES = {
  recientes: [["creado_en", "DESC"]],
  nombre: [["nombre", "ASC"]],
  stock: [[RESUMEN.stockTotal, "ASC"]],
};

/**
 * @description Implementación en Sequelize del repositorio de productos del panel.
 */
class SequelizeProductoRepository extends ProductoRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos y la instancia de sequelize.
   */
  constructor(models) {
    super();
    this.models = models;
  }

  /**
   * @description Lista productos paginados para la grilla del panel.
   * @param {Object} filtros - pagina, limite, q, categoriaId, estado y orden.
   * @returns {Promise<{filas: Array<Object>, total: number}>} Filas crudas y total.
   */
  async listar(filtros = {}) {
    const limite = parseInt(filtros.limite, 10) || 20;
    const offset = ((parseInt(filtros.pagina, 10) || 1) - 1) * limite;

    const where = {};
    if (filtros.estado === "activos") where.activo = true;
    if (filtros.estado === "inactivos") where.activo = false;
    if (filtros.categoriaId) where.categoriaId = filtros.categoriaId;
    if (filtros.q) {
      where[Op.or] = [
        { nombre: { [Op.like]: contiene(filtros.q) } },
        { slug: { [Op.like]: contiene(filtros.q) } },
      ];
    }

    const { rows, count } = await this.models.Producto.findAndCountAll({
      where,
      attributes: ATRIBUTOS_LISTADO,
      include: [
        {
          model: this.models.Categoria,
          as: "categoria",
          attributes: ["id", "nombre", "slug"],
        },
      ],
      limit: limite,
      offset,
      order: entradaPropia(ORDENES, filtros.orden) ?? ORDENES.recientes,
    });

    return { filas: rows.map((r) => r.toJSON()), total: count };
  }

  /**
   * @description Busca un producto por id con su categoría, todas sus variantes
   * y todas sus imágenes, ordenadas. Cada variante trae `esSet` (regla única,
   * convertido con booleanoDeMysql: undefined si el valor fuera raro).
   * @param {number} id - Id del producto.
   * @returns {Promise<Object|null>} Producto crudo, o null.
   */
  async buscarPorId(id) {
    const producto = await this.models.Producto.findByPk(id, {
      include: [
        {
          model: this.models.Categoria,
          as: "categoria",
          attributes: ["id", "nombre", "slug"],
        },
        {
          model: this.models.Variante,
          as: "variantes",
          required: false,
          // Si cada presentación es un set, con la regla única (para el panel: no
          // ofrecer un set como opción de otro). La convierte el servicio.
          attributes: { include: [[literal(sqlEsSet("variantes")), "esSet"]] },
        },
        {
          model: this.models.ImagenProducto,
          as: "imagenes",
          required: false,
        },
      ],
      order: [
        [{ model: this.models.Variante, as: "variantes" }, "id", "ASC"],
        [{ model: this.models.ImagenProducto, as: "imagenes" }, "orden", "ASC"],
      ],
    });

    if (!producto) return null;
    const json = producto.toJSON();
    json.variantes = (json.variantes ?? []).map((v) => ({ ...v, esSet: booleanoDeMysql(v.esSet) }));
    return json;
  }

  /**
   * @description Indica si un slug ya está en uso por otro producto.
   * @param {string} slug - Slug a verificar.
   * @param {number} [excluirId] - Id a ignorar.
   * @returns {Promise<boolean>} true si el slug está tomado.
   */
  async existeSlug(slug, excluirId) {
    const where = { slug };
    if (excluirId) {
      where.id = { [Op.ne]: excluirId };
    }
    return (await this.models.Producto.count({ where })) > 0;
  }

  /**
   * @description Indica si existe una categoría con ese id, activa o no.
   * @param {number} categoriaId - Id de la categoría.
   * @returns {Promise<boolean>} true si existe.
   */
  async existeCategoria(categoriaId) {
    return (await this.models.Categoria.count({ where: { id: categoriaId } })) > 0;
  }

  /**
   * @description Indica si una categoría tiene categorías hijas.
   * @param {number} categoriaId - Id de la categoría.
   * @returns {Promise<boolean>} true si tiene al menos una.
   */
  async categoriaTieneHijas(categoriaId) {
    return (await this.models.Categoria.count({ where: { padreId: categoriaId } })) > 0;
  }

  /**
   * @description Crea un producto con sus variantes en una transacción.
   * Si falla una variante, no queda el producto suelto sin nada que vender.
   * @param {Object} producto - Datos del producto.
   * @param {Array<Object>} variantes - Variantes a crear.
   * @param {number} usuarioId - Usuario de la sesión, para el registro de cambios.
   * @returns {Promise<Object>} Producto creado.
   */
  crearConVariantes(producto, variantes, usuarioId) {
    return this.models.sequelize.transaction(async (transaction) => {
      const creado = await this.models.Producto.create(producto, { transaction });

      // Una por una (no bulkCreate): cada alta necesita su id para el registro.
      const filas = [];
      for (const datos of variantes) {
        const variante = await this.models.Variante.create(
          { ...datos, productoId: creado.id },
          { transaction }
        );
        filas.push(
          ...filasDeVariante({
            productoId: creado.id,
            varianteId: variante.id,
            antes: null,
            cambios: datos,
            usuarioId,
          })
        );
      }
      await this.#registrar(filas, transaction);

      return creado.toJSON();
    });
  }

  /**
   * @description Actualiza los campos indicados de un producto.
   * @param {number} id - Id del producto.
   * @param {Object} cambios - Campos a modificar.
   * @returns {Promise<void>}
   */
  async actualizar(id, cambios) {
    await this.models.Producto.update(cambios, { where: { id } });
  }

  /**
   * @description Agrega una variante a un producto existente.
   * @param {number} productoId - Id del producto.
   * @param {Object} datos - Datos de la variante.
   * @param {number} usuarioId - Usuario de la sesión, para el registro de cambios.
   * @returns {Promise<Object>} Variante creada.
   */
  crearVariante(productoId, datos, usuarioId) {
    return this.models.sequelize.transaction(async (transaction) => {
      const variante = await this.models.Variante.create({ ...datos, productoId }, { transaction });
      await this.#registrar(
        filasDeVariante({
          productoId,
          varianteId: variante.id,
          antes: null,
          cambios: datos,
          usuarioId,
        }),
        transaction
      );
      return variante.toJSON();
    });
  }

  /**
   * @description Actualiza una variante y registra los cambios de precio, precio
   * anterior, peso y estado. La variante se bloquea (`FOR UPDATE`) antes de leer el
   * «antes»: dos cambios a la vez quedan en orden y cada fila del registro tiene el
   * valor anterior real (diseno-permiso-precios.md, P5 y P6).
   * @param {number} varianteId - Id de la variante.
   * @param {Object} cambios - Campos a modificar.
   * @param {number} usuarioId - Usuario de la sesión, para el registro de cambios.
   * @returns {Promise<void>}
   */
  actualizarVariante(varianteId, cambios, usuarioId) {
    return this.models.sequelize.transaction(async (transaction) => {
      const antes = await this.models.Variante.findByPk(varianteId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!antes) {
        throw new Error("NO_ENCONTRADO");
      }
      await this.models.Variante.update(cambios, { where: { id: varianteId }, transaction });
      await this.#registrar(
        filasDeVariante({
          productoId: antes.productoId,
          varianteId: antes.id,
          antes: antes.get({ plain: true }),
          cambios,
          usuarioId,
        }),
        transaction
      );
    });
  }

  /**
   * @description Activa o desactiva un producto y registra el cambio, con el
   * producto bloqueado (diseno-permiso-precios.md, P8).
   * @param {number} productoId - Id del producto.
   * @param {boolean} activo - Estado nuevo.
   * @param {number} usuarioId - Usuario de la sesión, para el registro de cambios.
   * @returns {Promise<void>}
   */
  cambiarEstadoProducto(productoId, activo, usuarioId) {
    return this.models.sequelize.transaction(async (transaction) => {
      const antes = await this.models.Producto.findByPk(productoId, {
        attributes: ["id", "activo"],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!antes) {
        throw new Error("NO_ENCONTRADO");
      }
      await this.models.Producto.update({ activo }, { where: { id: productoId }, transaction });
      await this.#registrar(
        filasDeProducto({ productoId, activoAntes: antes.activo, activo, usuarioId }),
        transaction
      );
    });
  }

  /**
   * @description Escribe filas del registro de cambios en la transacción dada.
   * @param {Array<Object>} filas - Filas de `cambios_catalogo`.
   * @param {Object} transaction - Transacción de Sequelize.
   * @returns {Promise<void>}
   */
  async #registrar(filas, transaction) {
    if (filas.length > 0) {
      await this.models.CambioCatalogo.bulkCreate(filas, { transaction });
    }
  }

  /**
   * @description Indica si un SKU ya está en uso por otra variante.
   * @param {string} sku - SKU a verificar.
   * @param {number} [excluirVarianteId] - Id de variante a ignorar.
   * @returns {Promise<boolean>} true si el SKU está tomado.
   */
  async existeSku(sku, excluirVarianteId) {
    const where = { sku };
    if (excluirVarianteId) {
      where.id = { [Op.ne]: excluirVarianteId };
    }
    return (await this.models.Variante.count({ where })) > 0;
  }

  /**
   * @description Indica si alguna variante del producto figura en un pedido.
   * Se consulta por las variantes y no por el producto porque `pedido_items`
   * referencia la variante, no el producto.
   * @param {number} productoId - Id del producto.
   * @returns {Promise<boolean>} true si tiene ventas registradas.
   */
  async tieneVentas(productoId) {
    const [fila] = await this.models.sequelize.query(
      `SELECT COUNT(*) AS cantidad
         FROM pedido_items pi
         JOIN variantes v ON v.id = pi.variante_id
        WHERE v.producto_id = :productoId`,
      {
        replacements: { productoId },
        type: this.models.sequelize.QueryTypes.SELECT,
      }
    );
    return Number(fila.cantidad) > 0;
  }

  /**
   * @description Indica si alguna variante del producto está en la lista de un set
   * (H8). Borrarlo dejaría al set ofreciendo algo que no existe; la base lo impide
   * con RESTRICT, y esto deja preguntarlo antes de tocar nada.
   * @param {number} productoId - Id del producto.
   * @returns {Promise<boolean>} true si está en la lista de algún set.
   */
  async estaEnUnSet(productoId) {
    const [fila] = await this.models.sequelize.query(
      `SELECT COUNT(*) AS cantidad
         FROM combo_opciones co
         JOIN variantes v ON v.id = co.componente_variante_id
        WHERE v.producto_id = :productoId`,
      {
        replacements: { productoId },
        type: this.models.sequelize.QueryTypes.SELECT,
      }
    );
    return Number(fila.cantidad) > 0;
  }

  /**
   * @description Borra un producto. Las variantes y las imágenes se van con él
   * por la clave foránea en cascada; los archivos remotos los borra el service
   * antes de llamar acá.
   * @param {number} productoId - Id del producto.
   * @returns {Promise<void>}
   */
  async borrar(productoId) {
    await this.models.Producto.destroy({ where: { id: productoId } });
  }
}

module.exports = SequelizeProductoRepository;
