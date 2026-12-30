const { Op, literal } = require("sequelize");
const CatalogoRepository = require("../CatalogoRepository");
const {
  categoriaVisible,
  contiene,
  sqlCategoriaVisibleDeProducto,
  sqlEsSet,
} = require("./condiciones");
const { leerPartesDeSets } = require("./partesDeSets");

/** Día de negocio: lo calcula el servicio (hoyEnArgentina), nunca la base. */
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const { entradaPropia } = require("../../utils/entradaPropia");

/** Campos de la categoría que necesita el catálogo. */
const ATRIBUTOS_CATEGORIA = ["id", "padreId", "nombre", "slug", "descripcion", "imagenUrl"];

/**
 * @description Implementación en Sequelize de la interfaz CatalogoRepository.
 */
class SequelizeCatalogoRepository extends CatalogoRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos de Sequelize.
   * @param {Object} models - Diccionario con los modelos instanciados.
   */
  constructor(models) {
    super();
    this.models = models;
  }

  /**
   * @description Lista las categorías visibles, ordenadas por la columna 'orden'.
   * Devuelve la lista plana, con padreId: el árbol lo arma el servicio.
   * @returns {Promise<Array<Object>>} Lista de objetos crudos de categorías.
   */
  async listarCategorias() {
    const categorias = await this.models.Categoria.findAll({
      where: { [Op.and]: [categoriaVisible("Categoria")] },
      order: [
        ["orden", "ASC"],
        ["nombre", "ASC"],
      ],
      attributes: ATRIBUTOS_CATEGORIA,
    });
    return categorias.map((cat) => cat.toJSON());
  }

  /**
   * @description Lista productos con sus relaciones activas, sin formatear para la API.
   *
   * Si se filtra por una categoría que tiene hijas, entran los productos de
   * todas ellas: la página de "Jabones" muestra los de sus tres colecciones.
   *
   * @param {Object} filtros - Opciones (pagina, limite, categoria, destacados, proximamente, hoy, q).
   * @returns {Promise<{ filas: Array<Object>, total: number }>} Filas y total para la paginación.
   */
  async listarProductos(filtros = {}) {
    const limite = parseInt(filtros.limite, 10) || 20;
    const offset = ((parseInt(filtros.pagina, 10) || 1) - 1) * limite;

    const whereProducto = { activo: true };
    if (filtros.destacados) {
      whereProducto.destacado = true;
    }
    if (filtros.proximamente) {
      // Si falta la fecha, Sequelize rechaza el undefined: falla en lugar de listar todo.
      whereProducto.disponibleDesde = { [Op.gt]: filtros.hoy };
    }
    if (filtros.q) {
      whereProducto[Op.or] = [
        { nombre: { [Op.like]: contiene(filtros.q) } },
        { descripcionCorta: { [Op.like]: contiene(filtros.q) } },
      ];
    }

    const includeCategoria = {
      model: this.models.Categoria,
      as: "categoria",
      where: { [Op.and]: [categoriaVisible("categoria")] },
      attributes: [...ATRIBUTOS_CATEGORIA, "orden"],
    };

    if (filtros.categoria) {
      const ids = await this.#idsDeCategoria(filtros.categoria);
      if (ids.length === 0) {
        return { filas: [], total: 0 };
      }
      includeCategoria.where.id = { [Op.in]: ids };
    }

    const precioMinimo = literal(
      "(SELECT MIN(v.precio) FROM variantes v " +
        "WHERE v.producto_id = Producto.id AND v.activa = 1)"
    );

    const ordenCategoria = literal(
      "(SELECT c.orden FROM categorias c WHERE c.id = `Producto`.`categoria_id`)"
    );

    const ordenes = {
      precio_asc: [[precioMinimo, "ASC"]],
      precio_desc: [[precioMinimo, "DESC"]],
      defecto: [
        [ordenCategoria, "ASC"],
        ["nombre", "ASC"],
      ],
    };

    // mas_vendidos todavia no esta implementado: cae al orden por defecto
    const orden = entradaPropia(ordenes, filtros.orden) ?? ordenes.defecto;

    const { rows, count } = await this.models.Producto.findAndCountAll({
      where: whereProducto,
      distinct: true,
      limit: limite,
      offset: offset,
      include: [
        includeCategoria,
        {
          model: this.models.Variante,
          as: "variantes",
          where: { activa: true },
          required: false,
        },
        {
          model: this.models.ImagenProducto,
          as: "imagenes",
          required: false,
          attributes: ["url", "alt", "orden"],
        },
      ],
      order: [...orden, [{ model: this.models.ImagenProducto, as: "imagenes" }, "orden", "ASC"]],
    });

    return {
      filas: rows.map((r) => r.toJSON()),
      total: count,
    };
  }

  /**
   * @description Obtiene el producto y sus relaciones activas por slug, devolviendo datos crudos.
   *
   * Un producto cuya categoría (o la categoría padre) está desactivada no se
   * muestra, aunque él siga activo: es la misma regla que la grilla.
   *
   * @param {string} slug - Slug identificador del producto.
   * @returns {Promise<Object|null>} Objeto de base de datos convertido a JSON o null.
   */
  async obtenerProductoPorSlug(slug) {
    const producto = await this.models.Producto.findOne({
      where: { slug, activo: true },
      include: [
        {
          model: this.models.Categoria,
          as: "categoria",
          where: { [Op.and]: [categoriaVisible("categoria")] },
          attributes: ATRIBUTOS_CATEGORIA,
        },
        {
          model: this.models.Variante,
          as: "variantes",
          where: { activa: true },
          required: false,
          attributes: ["id", "nombre", "sku", "precio", "precioAnterior", "stock"],
        },
        {
          model: this.models.ImagenProducto,
          as: "imagenes",
          required: false,
          attributes: ["url", "alt", "orden"],
        },
      ],
      order: [[{ model: this.models.ImagenProducto, as: "imagenes" }, "orden", "ASC"]],
    });

    return producto ? producto.toJSON() : null;
  }

  /**
   * @description Las partes de los sets entre esas variantes, con **solo las opciones
   * que se venden** (H8-3, C13). Una opción es vendible con la misma regla que usa el
   * cotizador: variante activa, producto activo, categoría visible (`sqlCategoriaVisible`),
   * ya a la venta y que no sea un set (`sqlEsSet`). Una opción oculta no aparece: ni
   * su nombre ni su stock.
   *
   * **El día lo pasa el servicio** (`hoy`, el mismo `hoyEnArgentina` del cotizador),
   * nunca `CURDATE()`: la base corre en UTC, y entre las 21 y las 24 de Argentina las
   * dos reglas verían días distintos (revisión del diseño H8-3, A1). Lo prueba
   * scripts/probar-catalogo-sets.js con un día inyectado.
   *
   * **La foto de cada opción** (claude/diseno-fotos-opciones-set.md, F1) es la primera
   * del producto según `orden` (desempate por `id`), y se busca **solo para las opciones
   * vendibles**: una opción oculta no expone ni su nombre ni su foto. Solo `url` y `alt`
   * (F2): nunca `public_id`.
   *
   * Cuatro consultas por llamada como máximo, sea cual sea la cantidad de sets (Y8, F5).
   * @param {number[]} varianteIds - Variantes a mirar (sets o no).
   * @param {string} hoy - Día de negocio (AAAA-MM-DD).
   * @returns {Promise<Map<number, Array<{id: number, nombre: string, cantidad: number,
   *   opciones: Array<{id: number, producto: string, variante: string, stock: number,
   *   imagen: {url: string, alt: (string|null)}|null}>}>>>}
   *   Partes de cada variante que es set, en orden; las opciones, por id.
   * @throws {Error} FECHA_INVALIDA si `hoy` no es un día.
   */
  async buscarSetsPublicos(varianteIds, hoy) {
    const porSet = new Map();
    if (!Array.isArray(varianteIds) || varianteIds.length === 0) return porSet;
    if (typeof hoy !== "string" || !DIA.test(hoy)) throw new Error("FECHA_INVALIDA");

    const { sequelize } = this.models;
    const SELECT = { type: sequelize.QueryTypes.SELECT };

    const sets = (
      await sequelize.query(
        `SELECT v.id FROM variantes v WHERE v.id IN (:ids) AND ${sqlEsSet("v")}`,
        {
          ...SELECT,
          replacements: { ids: varianteIds },
        }
      )
    ).map((f) => f.id);
    if (sets.length === 0) return porSet;

    const partes = await leerPartesDeSets(sequelize, sets);
    const ids = [...new Set([...partes.values()].flat().flatMap((p) => [...p.opciones]))];
    const vendibles =
      ids.length === 0
        ? []
        : await sequelize.query(
            `SELECT v.id, v.nombre AS variante, v.stock, pr.nombre AS producto, pr.id AS productoId
               FROM variantes v
               JOIN productos pr ON pr.id = v.producto_id
              WHERE v.id IN (:ids)
                AND v.activa = 1
                AND pr.activo = 1
                AND ${sqlCategoriaVisibleDeProducto("pr")} = 1
                AND (pr.disponible_desde IS NULL OR pr.disponible_desde <= :hoy)
                AND NOT ${sqlEsSet("v")}
              ORDER BY v.id`,
            { ...SELECT, replacements: { ids, hoy } }
          );
    const porId = new Map(vendibles.map((o) => [o.id, o]));
    const productos = [...new Set(vendibles.map((o) => o.productoId))];
    const fotos =
      productos.length === 0
        ? []
        : await sequelize.query(
            `SELECT t.producto_id AS productoId, t.url, t.alt
               FROM (SELECT i.producto_id, i.url, i.alt,
                            ROW_NUMBER() OVER (PARTITION BY i.producto_id ORDER BY i.orden, i.id) AS n
                       FROM imagenes_producto i
                      WHERE i.producto_id IN (:productos)) t
              WHERE t.n = 1`,
            { ...SELECT, replacements: { productos } }
          );
    const fotoDe = new Map(fotos.map((f) => [f.productoId, { url: f.url, alt: f.alt ?? null }]));

    for (const setId of sets) {
      porSet.set(
        setId,
        (partes.get(setId) ?? []).map((p) => ({
          id: p.id,
          nombre: p.nombre,
          cantidad: p.cantidad,
          opciones: [...p.opciones]
            .filter((id) => porId.has(id))
            .sort((a, b) => a - b)
            .map((id) => {
              const o = porId.get(id);
              return {
                id: o.id,
                producto: o.producto,
                variante: o.variante,
                stock: o.stock,
                imagen: fotoDe.get(o.productoId) ?? null,
              };
            }),
        }))
      );
    }
    return porSet;
  }

  /**
   * @description Ids de las categorías que abarca un slug: la categoría misma y,
   * si tiene hijas, todas sus hijas activas. Si el slug no existe o está
   * desactivado, devuelve una lista vacía.
   * @param {string} slug - Slug de la categoría.
   * @returns {Promise<number[]>} Ids de las categorías.
   */
  async #idsDeCategoria(slug) {
    const filas = await this.models.sequelize.query(
      `SELECT c.id
         FROM categorias c
         JOIN categorias base ON base.slug = :slug AND base.activa = 1
        WHERE c.activa = 1 AND (c.id = base.id OR c.padre_id = base.id)`,
      { replacements: { slug }, type: this.models.sequelize.QueryTypes.SELECT }
    );
    return filas.map((f) => f.id);
  }
}

module.exports = SequelizeCatalogoRepository;
