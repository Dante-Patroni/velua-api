const { sqlCategoriaVisibleDeProducto, sqlEsSet, booleanoDeMysql } = require("./condiciones");

/**
 * @description Configuración de los sets (H8-1): qué partes tiene un set y qué
 * productos se pueden elegir en cada una.
 */
class SequelizeComboRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos de Sequelize.
   */
  constructor(models) {
    this.models = models;
  }

  /**
   * @description Lee una o varias variantes con lo que hace falta para decidir si se
   * venden y si son sets, con la regla única de cada cosa.
   * @param {number[]} ids - Ids de las variantes.
   * @param {Object} [opciones] - Opciones de la consulta.
   * @param {import("sequelize").Transaction} [opciones.transaction] - Transacción.
   * @returns {Promise<Map<number, Object>>} Por id: nombre, producto, stock y estados
   *   como booleanos estrictos.
   */
  async #leerVariantes(ids, { transaction } = {}) {
    if (ids.length === 0) return new Map();
    const { sequelize } = this.models;
    const filas = await sequelize.query(
      `SELECT v.id, v.nombre AS variante, v.stock, v.activa, v.producto_id AS productoId,
              pr.nombre AS producto, pr.activo AS productoActivo,
              ${sqlCategoriaVisibleDeProducto("pr")} AS categoriaVisible,
              ${sqlEsSet("v")} AS esSet
         FROM variantes v
         JOIN productos pr ON pr.id = v.producto_id
        WHERE v.id IN (:ids)`,
      { type: sequelize.QueryTypes.SELECT, replacements: { ids }, transaction }
    );
    // MySQL devuelve 1 o 0: solo 1 es verdadero.
    return new Map(
      filas.map((f) => [
        f.id,
        {
          id: f.id,
          productoId: f.productoId,
          producto: f.producto,
          variante: f.variante,
          stock: f.stock,
          activa: f.activa === 1 || f.activa === true,
          productoActivo: f.productoActivo === 1 || f.productoActivo === true,
          categoriaVisible: f.categoriaVisible === 1,
          // undefined si no es 1 ni 0: la validación (C12) exige false estricto.
          esSet: booleanoDeMysql(f.esSet),
        },
      ])
    );
  }

  /**
   * @description Partes guardadas de un set, con sus opciones ordenadas.
   * @param {number} comboVarianteId - Variante del set.
   * @param {import("sequelize").Transaction} [transaction] - Transacción.
   * @returns {Promise<Array<{id: number, nombre: string, cantidad: number, orden: number,
   *   opciones: number[]}>>} Las partes, en orden.
   */
  async #leerPartes(comboVarianteId, transaction) {
    const { sequelize } = this.models;
    const filas = await sequelize.query(
      `SELECT cp.id, cp.nombre, cp.cantidad, cp.orden, co.componente_variante_id AS opcion
         FROM combo_partes cp
         LEFT JOIN combo_opciones co ON co.parte_id = cp.id
        WHERE cp.combo_variante_id = :comboVarianteId
        ORDER BY cp.orden, co.componente_variante_id`,
      { type: sequelize.QueryTypes.SELECT, replacements: { comboVarianteId }, transaction }
    );
    const partes = new Map();
    for (const f of filas) {
      if (!partes.has(f.id)) {
        partes.set(f.id, {
          id: f.id,
          nombre: f.nombre,
          cantidad: f.cantidad,
          orden: f.orden,
          opciones: [],
        });
      }
      if (f.opcion !== null) partes.get(f.id).opciones.push(f.opcion);
    }
    return [...partes.values()];
  }

  /**
   * @description Sets en cuya lista está esta variante.
   * @param {number} varianteId - Variante.
   * @param {Object} [opciones] - Opciones de la consulta.
   * @param {import("sequelize").Transaction} [opciones.transaction] - Transacción.
   * @param {boolean} [opciones.bloquear] - Lectura con bloqueo compartido (dentro de la transacción).
   * @returns {Promise<number[]>} Ids de las variantes de esos sets.
   */
  async #setsQueLaOfrecen(varianteId, { transaction, bloquear = false } = {}) {
    const { sequelize } = this.models;
    const filas = await sequelize.query(
      `SELECT DISTINCT cp.combo_variante_id AS id
         FROM combo_opciones co
         JOIN combo_partes cp ON cp.id = co.parte_id
        WHERE co.componente_variante_id = :varianteId
        ORDER BY cp.combo_variante_id
        ${bloquear ? "FOR SHARE" : ""}`,
      { type: sequelize.QueryTypes.SELECT, replacements: { varianteId }, transaction }
    );
    return filas.map((f) => f.id);
  }

  /**
   * @description Configuración de un set para el panel, con el stock y el estado de
   * cada opción. Solo lectura.
   * @param {number} productoId - Producto de la ruta.
   * @param {number} varianteId - Variante de la ruta.
   * @returns {Promise<Object|null>} `{ varianteId, partes, opcionesInfo, ofrecidaPor }`,
   *   o null si la variante no existe o no es de ese producto.
   */
  async obtener(productoId, varianteId) {
    const propia = (await this.#leerVariantes([varianteId])).get(varianteId);
    if (!propia || propia.productoId !== productoId) return null;

    const partes = await this.#leerPartes(varianteId);
    const ofrecidaPor = await this.#setsQueLaOfrecen(varianteId);
    const ids = [...new Set([...partes.flatMap((p) => p.opciones), ...ofrecidaPor])];
    return { varianteId, partes, ofrecidaPor, variantes: await this.#leerVariantes(ids) };
  }

  /**
   * @description Reemplaza la configuración entera de un set, en una transacción.
   *
   * **Bloqueo:** primero se bloquean con FOR UPDATE la variante del set y todas las
   * opciones pedidas, en orden de id (el mismo orden que el checkout). Dos cambios
   * que podrían armar un set dentro de otro (convertir X en set mientras se agrega X
   * a la lista de otro) bloquean los dos la fila de X: el segundo espera y, al
   * seguir, ve lo que guardó el primero. Las lecturas que deciden C12 van después
   * del bloqueo, y la de «está en la lista de otro set» con FOR SHARE.
   *
   * @param {Object} params - Qué guardar.
   * @param {number} params.productoId - Producto de la ruta.
   * @param {number} params.varianteId - Variante del set.
   * @param {Array<Object>} params.partes - Lo pedido, sin validar todavía.
   * @param {number} params.usuarioId - Usuario de la sesión, para el registro.
   * @param {(datos: Object) => Array<Object>} params.validar - Valida y normaliza con
   *   los datos leídos bajo bloqueo (configuracionSet.validarConfiguracion).
   * @param {(datos: Object) => Array<Object>} params.filasRegistro - Filas para
   *   `cambios_catalogo` (registroCambios.filasDeSet).
   * @returns {Promise<boolean>} false si la variante no existe o no es de ese producto.
   * @throws {Error} Lo que lance `validar` (DATOS_INVALIDOS); nada se guarda.
   */
  reemplazar({ productoId, varianteId, partes, usuarioId, validar, filasRegistro }) {
    const { sequelize, CambioCatalogo } = this.models;
    const pedidas = Array.isArray(partes)
      ? partes.flatMap((p) => (Array.isArray(p?.opciones) ? p.opciones : []))
      : [];
    const aBloquear = [...new Set([varianteId, ...pedidas.filter(Number.isInteger)])].sort(
      (a, b) => a - b
    );

    return sequelize.transaction(async (transaction) => {
      const bloqueadas = await sequelize.query(
        `SELECT id, producto_id AS productoId FROM variantes
          WHERE id IN (:ids) ORDER BY id FOR UPDATE`,
        { type: sequelize.QueryTypes.SELECT, replacements: { ids: aBloquear }, transaction }
      );
      const propia = bloqueadas.find((v) => v.id === varianteId);
      if (!propia || propia.productoId !== productoId) return false;

      const componentes = await this.#leerVariantes(
        aBloquear.filter((id) => id !== varianteId),
        { transaction }
      );
      const ofrecidaPor = await this.#setsQueLaOfrecen(varianteId, { transaction, bloquear: true });
      const normalizadas = validar({
        comboVarianteId: varianteId,
        partes,
        componentes,
        esOpcionDeOtroSet: ofrecidaPor.length > 0,
      });

      const antes = await this.#leerPartes(varianteId, transaction);
      await sequelize.query("DELETE FROM combo_partes WHERE combo_variante_id = :varianteId", {
        replacements: { varianteId },
        transaction,
      });
      for (const parte of normalizadas) {
        const [parteId] = await sequelize.query(
          `INSERT INTO combo_partes (combo_variante_id, nombre, cantidad, orden)
           VALUES (:varianteId, :nombre, :cantidad, :orden)`,
          {
            type: sequelize.QueryTypes.INSERT,
            replacements: {
              varianteId,
              nombre: parte.nombre,
              cantidad: parte.cantidad,
              orden: parte.orden,
            },
            transaction,
          }
        );
        await sequelize.query(
          `INSERT INTO combo_opciones (parte_id, componente_variante_id) VALUES ${parte.opciones
            .map(() => "(?, ?)")
            .join(", ")}`,
          {
            type: sequelize.QueryTypes.INSERT,
            replacements: parte.opciones.flatMap((id) => [parteId, id]),
            transaction,
          }
        );
      }

      const filas = filasRegistro({
        productoId,
        varianteId,
        antes,
        despues: normalizadas,
        usuarioId,
      });
      if (filas.length > 0) await CambioCatalogo.bulkCreate(filas, { transaction });
      return true;
    });
  }
}

module.exports = SequelizeComboRepository;
