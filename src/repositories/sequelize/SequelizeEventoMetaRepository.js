const { Op } = require("sequelize");

/**
 * @description Formatea una fecha en UTC para una consulta cruda. Sequelize escapa
 * un Date en las `replacements` con la hora local del proceso (ver
 * SequelizeEmailRepository): por eso se pasa ya como texto UTC.
 * @param {Date} fecha - Fecha.
 * @returns {string} "AAAA-MM-DD HH:MM:SS" en UTC.
 */
const aUtc = (fecha) => fecha.toISOString().slice(0, 19).replace("T", " ");

/**
 * @description Bandeja de salida de las compras para Meta, para el enviador
 * (src/jobs/enviadorMeta.js). Mismo esquema que SequelizeEmailRepository: cada
 * marca de resultado exige `estado = 'enviando'` y el mismo `tomado_en` de su
 * toma (C12), así una marca tardía de una toma liberada no pisa a la siguiente.
 */
class SequelizeEventoMetaRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos y la instancia de sequelize.
   */
  constructor(models) {
    this.models = models;
  }

  /**
   * @description Pasa a `vencido` lo pendiente cuya hora congelada es anterior al
   * límite (C9): Meta rechaza un evento de más de 7 días, y con él todo el lote.
   * @param {Date} antesDe - Límite.
   * @returns {Promise<number>} Cuántos vencieron.
   */
  async marcarVencidos(antesDe) {
    const [n] = await this.models.EventoMeta.update(
      { estado: "vencido", ultimoError: "VENCIDO" },
      { where: { estado: "pendiente", eventTime: { [Op.lt]: antesDe } } }
    );
    return n;
  }

  /**
   * @description Borra el user agent de los pedidos que ya no lo necesitan (C13):
   * pago resuelto (aprobado, devuelto o cancelado) y sin una compra para Meta en
   * curso. Un pago `rechazado` lo conserva: puede volver a pendiente y aprobarse.
   * @returns {Promise<number>} Cuántos pedidos se limpiaron.
   */
  async limpiarUserAgents() {
    const { sequelize } = this.models;
    const [, meta] = await sequelize.query(
      `UPDATE pedidos p
          SET p.user_agent = NULL
        WHERE p.user_agent IS NOT NULL
          AND p.estado_pago IN ('aprobado', 'devuelto', 'cancelado')
          AND NOT EXISTS (
            SELECT 1 FROM eventos_meta e
             WHERE e.pedido_id = p.id AND e.estado IN ('pendiente', 'enviando')
          )`
    );
    return Number(meta?.affectedRows ?? meta ?? 0);
  }

  /**
   * @description Devuelve a `pendiente` los `enviando` colgados; los que agotaron
   * los intentos pasan a `fallido` (C12).
   * @param {Date} antesDe - Tomados antes de este momento.
   * @param {number} intentosMax - Intentos máximos.
   * @returns {Promise<{liberados: number, fallidos: number}>} Cuántos de cada uno.
   */
  async liberarColgados(antesDe, intentosMax) {
    const { EventoMeta } = this.models;
    const colgados = { estado: "enviando", tomadoEn: { [Op.lt]: antesDe } };
    const [fallidos] = await EventoMeta.update(
      { estado: "fallido", ultimoError: "SIN_RESULTADO" },
      { where: { ...colgados, intentos: { [Op.gte]: intentosMax } } }
    );
    const [liberados] = await EventoMeta.update(
      { estado: "pendiente", ultimoError: "SIN_RESULTADO" },
      { where: { ...colgados, intentos: { [Op.lt]: intentosMax } } }
    );
    return { liberados, fallidos };
  }

  /**
   * @description Toma un lote listo, en una transacción corta con
   * `FOR UPDATE SKIP LOCKED`, y lo pasa a `enviando`. Devuelve cada fila con lo
   * que hace falta del pedido para armar el evento, y nada más.
   * @param {Date} ahora - Reloj.
   * @param {number} limite - Máximo de filas.
   * @returns {Promise<Object[]>} Filas tomadas, en orden de id.
   */
  tomarLote(ahora, limite) {
    const { sequelize, EventoMeta } = this.models;
    return sequelize.transaction(async (transaction) => {
      const filas = await sequelize.query(
        `SELECT id FROM eventos_meta
          WHERE estado = 'pendiente' AND proximo_intento <= :ahora
          ORDER BY id
          LIMIT :limite
          FOR UPDATE SKIP LOCKED`,
        {
          replacements: { ahora: aUtc(ahora), limite },
          transaction,
          type: sequelize.QueryTypes.SELECT,
        }
      );
      const ids = filas.map((f) => f.id);
      if (ids.length === 0) return [];

      await EventoMeta.update(
        { estado: "enviando", tomadoEn: ahora, intentos: sequelize.literal("intentos + 1") },
        { where: { id: ids }, transaction }
      );
      const { Pedido } = this.models;
      const tomadas = await EventoMeta.findAll({
        where: { id: ids },
        transaction,
        order: [["id", "ASC"]],
      });
      // Del pedido, solo lo que arma el evento (lista blanca de columnas, C2).
      const pedidos = await Pedido.findAll({
        where: { id: tomadas.map((t) => t.pedidoId) },
        attributes: ["id", "numero", "total", "clienteEmail", "userAgent"],
        transaction,
      });
      const porId = new Map(pedidos.map((p) => [p.id, p.get({ plain: true })]));
      return tomadas.map((t) => {
        const e = t.get({ plain: true });
        const p = porId.get(e.pedidoId) ?? {};
        return {
          id: e.id,
          pedidoId: e.pedidoId,
          eventTime: e.eventTime,
          intentos: e.intentos,
          tomadoEn: e.tomadoEn,
          numero: p.numero,
          total: p.total === undefined ? undefined : String(p.total),
          clienteEmail: p.clienteEmail,
          userAgent: p.userAgent,
        };
      });
    });
  }

  /**
   * @description Condición de una marca: sigue en `enviando` y es la misma toma.
   * @param {{id: number, tomadoEn: Date}} toma - Fila tomada.
   * @returns {Object} Condición para el where.
   */
  #deEstaToma({ id, tomadoEn }) {
    return { id, estado: "enviando", tomadoEn };
  }

  /**
   * @description Marca una compra como enviada.
   * @param {{id: number, tomadoEn: Date}} toma - Fila tomada.
   * @param {Date} ahora - Reloj.
   * @returns {Promise<void>}
   */
  async marcarEnviado(toma, ahora) {
    await this.models.EventoMeta.update(
      { estado: "enviado", enviadoEn: ahora, ultimoError: null },
      { where: this.#deEstaToma(toma) }
    );
  }

  /**
   * @description Devuelve una compra a `pendiente` para reintentarla más tarde.
   * @param {{id: number, tomadoEn: Date}} toma - Fila tomada.
   * @param {string} codigo - Código del error, sin datos.
   * @param {Date} cuando - Desde cuándo reintentar.
   * @returns {Promise<void>}
   */
  async marcarReintento(toma, codigo, cuando) {
    await this.models.EventoMeta.update(
      { estado: "pendiente", ultimoError: codigo, proximoIntento: cuando },
      { where: this.#deEstaToma(toma) }
    );
  }

  /**
   * @description Devuelve una compra a `pendiente` **sin contar el intento**: el
   * problema no es de la compra sino del token (C11). Así una credencial revocada
   * no agota los intentos de todas las compras mientras alguien la cambia.
   * @param {{id: number, tomadoEn: Date}} toma - Fila tomada.
   * @param {string} codigo - Código del error, sin datos.
   * @param {Date} cuando - Desde cuándo reintentar.
   * @returns {Promise<void>}
   */
  async devolverSinIntento(toma, codigo, cuando) {
    const { EventoMeta, sequelize } = this.models;
    await EventoMeta.update(
      {
        estado: "pendiente",
        ultimoError: codigo,
        proximoIntento: cuando,
        intentos: sequelize.literal("GREATEST(intentos, 1) - 1"),
      },
      { where: this.#deEstaToma(toma) }
    );
  }

  /**
   * @description Marca una compra como `fallido`.
   * @param {{id: number, tomadoEn: Date}} toma - Fila tomada.
   * @param {string} codigo - Código del error, sin datos.
   * @returns {Promise<void>}
   */
  async marcarFallido(toma, codigo) {
    await this.models.EventoMeta.update(
      { estado: "fallido", ultimoError: codigo },
      { where: this.#deEstaToma(toma) }
    );
  }
}

module.exports = SequelizeEventoMetaRepository;
