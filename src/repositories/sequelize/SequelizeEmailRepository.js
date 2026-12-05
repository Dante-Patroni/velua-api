const { Op } = require("sequelize");
const { EmailRepository } = require("../EmailRepository");

/**
 * @description Formatea una fecha en UTC para una consulta cruda.
 *
 * Los modelos guardan las fechas en UTC, pero Sequelize escapa un Date en las
 * `replacements` de una consulta cruda con la hora local del proceso: con el
 * servidor en Argentina, "ahora" quedaba tres horas atrás y ningún mail estaba
 * listo para salir hasta tres horas después de encolado.
 *
 * @param {Date} fecha - Fecha.
 * @returns {string} "AAAA-MM-DD HH:MM:SS" en UTC.
 */
const aUtc = (fecha) => fecha.toISOString().slice(0, 19).replace("T", " ");

/**
 * @description Implementación en Sequelize de la bandeja de salida para el enviador.
 *
 * Cada marca de resultado exige `estado = 'enviando'` **y el mismo `tomado_en`
 * de su toma**: si el mail se liberó por colgado y otra vuelta lo tomó de nuevo,
 * una marca tardía de la primera toma no pisa a la segunda.
 */
class SequelizeEmailRepository extends EmailRepository {
  /**
   * @description Instancia el repositorio inyectando los modelos.
   * @param {Object} models - Diccionario con los modelos y la instancia de sequelize.
   */
  constructor(models) {
    super();
    this.models = models;
  }

  /**
   * @description Toma un lote de mails listos, en una transacción corta.
   *
   * `FOR UPDATE SKIP LOCKED`: si otra vuelta tiene filas bloqueadas, esta las
   * saltea en vez de esperarlas, y ninguna fila sale en dos lotes. La transacción
   * termina antes de mandar nada: así no queda abierta mientras se espera a Resend,
   * y el bloqueo no se suelta antes de que la fila diga `enviando`.
   *
   * @param {Date} ahora - Reloj.
   * @param {number} limite - Máximo de mails.
   * @param {string[]} prioridad - Tipos que van primero, en ese orden.
   * @returns {Promise<Object[]>} Mails tomados (instancias planas), en orden.
   */
  tomarLote(ahora, limite, prioridad) {
    const { sequelize, EmailPendiente } = this.models;
    return sequelize.transaction(async (transaction) => {
      // CASE con un parámetro por tipo: el orden de prioridad nunca se concatena al SQL.
      const casos = prioridad.map((_t, i) => `WHEN :tipo${i} THEN ${i}`).join(" ");
      const orden = prioridad.length > 0 ? `CASE tipo ${casos} ELSE :resto END, id` : "id";
      const filas = await sequelize.query(
        `SELECT id FROM emails_pendientes
          WHERE estado = 'pendiente' AND enviar_desde <= :ahora
          ORDER BY ${orden}
          LIMIT :limite
          FOR UPDATE SKIP LOCKED`,
        {
          replacements: {
            ahora: aUtc(ahora),
            limite,
            resto: prioridad.length,
            ...Object.fromEntries(prioridad.map((t, i) => [`tipo${i}`, t])),
          },
          transaction,
          type: sequelize.QueryTypes.SELECT,
        }
      );
      const ids = filas.map((f) => f.id);
      if (ids.length === 0) return [];

      await EmailPendiente.update(
        { estado: "enviando", tomadoEn: ahora, intentos: sequelize.literal("intentos + 1") },
        { where: { id: ids }, transaction }
      );
      const tomados = await EmailPendiente.findAll({ where: { id: ids }, transaction });
      const porId = new Map(tomados.map((m) => [String(m.id), m.get({ plain: true })]));
      return ids.map((id) => porId.get(String(id)));
    });
  }

  /**
   * @description Devuelve a `pendiente` los `enviando` colgados; los que agotaron
   * los intentos pasan a `fallido` con SIN_RESULTADO.
   * @param {Date} antesDe - Tomados antes de este momento.
   * @param {number} intentosMax - Intentos máximos.
   * @returns {Promise<{liberados: number, fallidos: number}>} Cuántos de cada uno.
   */
  async liberarColgados(antesDe, intentosMax) {
    const { EmailPendiente } = this.models;
    const colgados = { estado: "enviando", tomadoEn: { [Op.lt]: antesDe } };
    const [fallidos] = await EmailPendiente.update(
      { estado: "fallido", ultimoError: "SIN_RESULTADO" },
      { where: { ...colgados, intentos: { [Op.gte]: intentosMax } } }
    );
    const [liberados] = await EmailPendiente.update(
      { estado: "pendiente", ultimoError: "SIN_RESULTADO" },
      { where: { ...colgados, intentos: { [Op.lt]: intentosMax } } }
    );
    return { liberados, fallidos };
  }

  /**
   * @description Condición de una marca: el mail sigue en `enviando` y es la
   * misma toma (mismo `tomado_en`, tal como lo devolvió tomarLote).
   * @param {{id: number, tomadoEn: Date}} toma - Mail tomado.
   * @returns {Object} Condición para el where.
   */
  #deEstaToma({ id, tomadoEn }) {
    return { id, estado: "enviando", tomadoEn };
  }

  /**
   * @description Marca un mail como enviado.
   * @param {{id: number, tomadoEn: Date}} toma - Mail tomado.
   * @param {Date} ahora - Reloj.
   * @returns {Promise<void>}
   */
  async marcarEnviado(toma, ahora) {
    await this.models.EmailPendiente.update(
      { estado: "enviado", enviadoEn: ahora, ultimoError: null },
      { where: this.#deEstaToma(toma) }
    );
  }

  /**
   * @description Devuelve un mail a `pendiente` para reintentarlo más tarde.
   * @param {{id: number, tomadoEn: Date}} toma - Mail tomado.
   * @param {string} codigo - Código del error, sin datos.
   * @param {Date} enviarDesde - Desde cuándo reintentar.
   * @returns {Promise<void>}
   */
  async marcarReintento(toma, codigo, enviarDesde) {
    await this.models.EmailPendiente.update(
      { estado: "pendiente", ultimoError: codigo, enviarDesde },
      { where: this.#deEstaToma(toma) }
    );
  }

  /**
   * @description Marca un mail como `fallido`.
   * @param {{id: number, tomadoEn: Date}} toma - Mail tomado.
   * @param {string} codigo - Código del error, sin datos.
   * @returns {Promise<void>}
   */
  async marcarFallido(toma, codigo) {
    await this.models.EmailPendiente.update(
      { estado: "fallido", ultimoError: codigo },
      { where: this.#deEstaToma(toma) }
    );
  }
}

module.exports = SequelizeEmailRepository;
