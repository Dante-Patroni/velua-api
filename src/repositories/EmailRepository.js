/**
 * @description Contrato del repositorio de la bandeja de salida de mails, para el
 * enviador (t11). Las implementaciones concretas viven en ./sequelize.
 */
class EmailRepository {
  /**
   * @description Toma un lote de mails listos para enviar, en una transacción
   * corta: los bloquea con SKIP LOCKED, los pasa a `enviando`, suma un intento,
   * anota `tomado_en` y confirma. El envío pasa después, fuera de la transacción.
   * @param {Date} _ahora - Reloj.
   * @param {number} _limite - Máximo de mails.
   * @param {string[]} _prioridad - Tipos que van primero, en ese orden.
   * @returns {Promise<Object[]>} Mails tomados, en orden de prioridad.
   */
  async tomarLote(_ahora, _limite, _prioridad) {
    throw new Error("Metodo tomarLote no implementado");
  }

  /**
   * @description Devuelve a `pendiente` los `enviando` tomados antes de cierto
   * momento (una vuelta que se cortó sin anotar el resultado). Los que ya
   * agotaron los intentos pasan a `fallido`.
   * @param {Date} _antesDe - Tomados antes de este momento.
   * @param {number} _intentosMax - Intentos máximos.
   * @returns {Promise<{liberados: number, fallidos: number}>} Cuántos de cada uno.
   */
  async liberarColgados(_antesDe, _intentosMax) {
    throw new Error("Metodo liberarColgados no implementado");
  }

  /**
   * @description Marca un mail como enviado.
   * @param {number} _id - Id del mail.
   * @param {Date} _ahora - Reloj.
   * @returns {Promise<void>}
   */
  async marcarEnviado(_id, _ahora) {
    throw new Error("Metodo marcarEnviado no implementado");
  }

  /**
   * @description Devuelve un mail a `pendiente` para reintentarlo más tarde.
   * @param {number} _id - Id del mail.
   * @param {string} _codigo - Código del error, sin datos.
   * @param {Date} _enviarDesde - Desde cuándo reintentar.
   * @returns {Promise<void>}
   */
  async marcarReintento(_id, _codigo, _enviarDesde) {
    throw new Error("Metodo marcarReintento no implementado");
  }

  /**
   * @description Marca un mail como `fallido`: no se reintenta más.
   * @param {number} _id - Id del mail.
   * @param {string} _codigo - Código del error, sin datos.
   * @returns {Promise<void>}
   */
  async marcarFallido(_id, _codigo) {
    throw new Error("Metodo marcarFallido no implementado");
  }
}

module.exports = { EmailRepository };
