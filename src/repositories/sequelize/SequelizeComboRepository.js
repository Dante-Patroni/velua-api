const { sqlCategoriaVisibleDeProducto, sqlEsSet, booleanoDeMysql } = require("./condiciones");
const { filasDeVariante, filasDeProducto } = require("../../services/catalogo/registroCambios");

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
   * @param {{bloquear?: boolean}} [opciones] - bloquear: lee con FOR UPDATE. Dentro de
   *   `reemplazar` es obligatorio: una lectura común lee la foto de REPEATABLE READ, que
   *   puede ser de antes de esperar el bloqueo y no ver partes que otra transacción
   *   guardó mientras tanto. La lectura bloqueante lee el último commit.
   * @returns {Promise<Array<{id: number, nombre: string, cantidad: number, orden: number,
   *   opciones: number[]}>>} Las partes, en orden.
   */
  async #leerPartes(comboVarianteId, transaction, { bloquear = false } = {}) {
    const { sequelize } = this.models;
    const filas = await sequelize.query(
      `SELECT cp.id, cp.nombre, cp.cantidad, cp.orden, co.componente_variante_id AS opcion
         FROM combo_partes cp
         LEFT JOIN combo_opciones co ON co.parte_id = cp.id
        WHERE cp.combo_variante_id = :comboVarianteId
        ORDER BY cp.orden, co.componente_variante_id${bloquear ? " FOR UPDATE" : ""}`,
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
   * **Dejar de ser set (W9, revisión del mentor del diseño del panel):** con
   * `partes: []` sobre una variante que era set, la variante queda **inactiva** en la
   * misma transacción: su stock no se usó mientras fue set (K8) y puede tener
   * cualquier valor; activarla para venderla como producto común es una decisión
   * aparte. Si era la última presentación activa del producto, el producto se
   * **despublica** (la regla ULTIMA_VARIANTE_ACTIVA no deja un producto publicado sin
   * nada para comprar). Las dos cosas quedan en `cambios_catalogo`. Solo puede dejar
   * menos a la venta, nunca más. Para decidir «era la última» se bloquean también las
   * otras presentaciones del producto, en el mismo FOR UPDATE en orden de id (no
   * después: rompería el orden del checkout); el producto se bloquea después de las
   * variantes.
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
   * @returns {Promise<false|{varianteDesactivada: boolean, productoDespublicado: boolean}>}
   *   false si la variante no existe o no es de ese producto; si no, qué más cambió.
   * @throws {Error} Lo que lance `validar` (DATOS_INVALIDOS); nada se guarda.
   */
  reemplazar({ productoId, varianteId, partes, usuarioId, validar, filasRegistro }) {
    const { sequelize, CambioCatalogo } = this.models;
    const pedidas = Array.isArray(partes)
      ? partes.flatMap((p) => (Array.isArray(p?.opciones) ? p.opciones : []))
      : [];
    const dejaDeSerSet = Array.isArray(partes) && partes.length === 0;

    return sequelize.transaction(async (transaction) => {
      // Para dejar de ser set hacen falta las otras presentaciones del producto: se
      // bloquean junto con todo lo demás, en un solo FOR UPDATE en orden de id.
      // Ojo: esta es la primera lectura común de la transacción y fija la foto de
      // REPEATABLE READ antes de esperar el bloqueo. Todo lo que se lea después para
      // decidir tiene que ser bloqueante (FOR UPDATE / FOR SHARE). La lista de ids sale
      // de esa foto: solo puede faltar una presentación creada en ese instante, y el
      // efecto sería despublicar de más, que es el lado seguro. Se acepta.
      const hermanas = dejaDeSerSet
        ? (
            await sequelize.query("SELECT id FROM variantes WHERE producto_id = :productoId", {
              type: sequelize.QueryTypes.SELECT,
              replacements: { productoId },
              transaction,
            })
          ).map((f) => f.id)
        : [];
      const aBloquear = [
        ...new Set([varianteId, ...pedidas.filter(Number.isInteger), ...hermanas]),
      ].sort((a, b) => a - b);
      const bloqueadas = await sequelize.query(
        `SELECT id, producto_id AS productoId, activa FROM variantes
          WHERE id IN (:ids) ORDER BY id FOR UPDATE`,
        { type: sequelize.QueryTypes.SELECT, replacements: { ids: aBloquear }, transaction }
      );
      const propia = bloqueadas.find((v) => v.id === varianteId);
      if (!propia || propia.productoId !== productoId) return false;

      const componentes = await this.#leerVariantes(
        pedidas.filter((id) => Number.isInteger(id) && id !== varianteId),
        { transaction }
      );
      const ofrecidaPor = await this.#setsQueLaOfrecen(varianteId, { transaction, bloquear: true });
      const normalizadas = validar({
        comboVarianteId: varianteId,
        partes,
        componentes,
        esOpcionDeOtroSet: ofrecidaPor.length > 0,
      });

      // Bloqueante: se borran en la línea siguiente, y tiene que ver las partes que otra
      // pestaña guardó mientras esta esperaba (la foto la fijó la lectura de hermanas).
      const antes = await this.#leerPartes(varianteId, transaction, { bloquear: true });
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

      if (!dejaDeSerSet || antes.length === 0) {
        return { varianteDesactivada: false, productoDespublicado: false };
      }
      return this.#dejarDeVender({ productoId, varianteId, bloqueadas, usuarioId, transaction });
    });
  }

  /**
   * @description Lo que pasa cuando una variante deja de ser set (W9): queda
   * inactiva y, si era la última activa, el producto se despublica. Con su registro,
   * en la transacción de `reemplazar`, con las variantes ya bloqueadas.
   * @param {Object} params - Datos.
   * @param {number} params.productoId - Producto.
   * @param {number} params.varianteId - Variante que deja de ser set.
   * @param {Array<{id: number, productoId: number, activa: *}>} params.bloqueadas -
   *   Variantes bloqueadas (incluye todas las del producto).
   * @param {number} params.usuarioId - Usuario, para el registro.
   * @param {Object} params.transaction - Transacción.
   * @returns {Promise<{varianteDesactivada: boolean, productoDespublicado: boolean}>}
   *   Qué cambió.
   */
  async #dejarDeVender({ productoId, varianteId, bloqueadas, usuarioId, transaction }) {
    const { sequelize, CambioCatalogo } = this.models;
    /**
     * @description Si una fila leída está activa (MySQL devuelve 1 o 0).
     * @param {{activa: *}} v - Fila.
     * @returns {boolean} true solo si es 1 o true.
     */
    const activa = (v) => v.activa === 1 || v.activa === true;
    const propia = bloqueadas.find((v) => v.id === varianteId);
    const otrasActivas = bloqueadas.filter(
      (v) => v.productoId === productoId && v.id !== varianteId && activa(v)
    );

    const varianteDesactivada = activa(propia);
    if (varianteDesactivada) {
      await sequelize.query("UPDATE variantes SET activa = 0 WHERE id = :varianteId", {
        replacements: { varianteId },
        transaction,
      });
      const filas = filasDeVariante({
        productoId,
        varianteId,
        antes: { activa: true },
        cambios: { activa: false },
        usuarioId,
      });
      if (filas.length > 0) await CambioCatalogo.bulkCreate(filas, { transaction });
    }

    let productoDespublicado = false;
    if (otrasActivas.length === 0) {
      // El producto, después de las variantes: el mismo orden del resto del sistema.
      const [producto] = await sequelize.query(
        "SELECT id, activo FROM productos WHERE id = :productoId FOR UPDATE",
        { type: sequelize.QueryTypes.SELECT, replacements: { productoId }, transaction }
      );
      if (producto && activa({ activa: producto.activo })) {
        await sequelize.query("UPDATE productos SET activo = 0 WHERE id = :productoId", {
          replacements: { productoId },
          transaction,
        });
        // La misma fila que registra cambiarEstadoProducto.
        const filas = filasDeProducto({ productoId, activoAntes: true, activo: false, usuarioId });
        if (filas.length > 0) await CambioCatalogo.bulkCreate(filas, { transaction });
        productoDespublicado = true;
      }
    }
    return { varianteDesactivada, productoDespublicado };
  }
}

module.exports = SequelizeComboRepository;
