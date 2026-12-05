/** Endpoint de envío de la API de Resend. */
const URL_RESEND = "https://api.resend.com/emails";

/** Cuánto se espera a Resend antes de abandonar el intento. */
const TIMEOUT_MS = 10_000;

/** Resend rechaza los pedidos sin User-Agent. */
const USER_AGENT = "velua-api";

/**
 * @description Clasifica la respuesta de Resend en un resultado del enviador.
 *
 * Reintentar solo vale si el problema es pasajero: límite de velocidad (429) o
 * error del lado de Resend (5xx). Cualquier otro 4xx es permanente (la clave no
 * vale, el remitente no está verificado, el destinatario es inválido): repetirlo
 * cinco veces gastaría la cuota sin cambiar nada.
 *
 * El código nunca lleva el mensaje del proveedor: puede repetir la dirección del
 * destinatario.
 *
 * @param {number} status - Código HTTP.
 * @returns {{ok: boolean, reintentar: boolean, codigo: string|null}} Resultado.
 */
const clasificar = (status) => {
  if (status >= 200 && status < 300) return { ok: true, reintentar: false, codigo: null };
  if (status === 429) return { ok: false, reintentar: true, codigo: "HTTP_429" };
  if (status >= 500) return { ok: false, reintentar: true, codigo: `HTTP_${status}` };
  return { ok: false, reintentar: false, codigo: `HTTP_${status}` };
};

/**
 * @description Manda mails por la API HTTP de Resend.
 *
 * Cada envío lleva `Idempotency-Key: email/<id>`: si el proceso se corta entre el
 * envío y la marca de enviado, la vuelta siguiente repite el pedido con la misma
 * clave y Resend no manda el mail dos veces (dentro de sus 24 horas de ventana).
 */
class ResendTransporte {
  /**
   * @description Instancia el transporte.
   * @param {Object} opciones - Opciones.
   * @param {string} opciones.apiKey - Clave de Resend con permiso solo de envío.
   * @param {typeof fetch} [opciones.fetch] - Implementación de fetch. Se inyecta en los tests.
   * @param {number} [opciones.timeoutMs] - Tiempo máximo por envío.
   */
  constructor({ apiKey, fetch: fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  /**
   * @description Manda un mail. Nunca lanza: devuelve el resultado clasificado.
   * @param {Object} mail - Mail a enviar.
   * @param {string} mail.de - Remitente, con nombre opcional.
   * @param {string} mail.para - Destinatario.
   * @param {string|null} mail.responderA - Reply-To, o null.
   * @param {string} mail.asunto - Asunto fijo.
   * @param {string} mail.html - Cuerpo en HTML.
   * @param {string} mail.texto - Cuerpo en texto.
   * @param {string} mail.idempotencia - Clave de idempotencia.
   * @returns {Promise<{ok: boolean, reintentar: boolean, codigo: string|null}>} Resultado.
   */
  async enviar({ de, para, responderA, asunto, html, texto, idempotencia }) {
    try {
      const respuesta = await this.fetch(URL_RESEND, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencia,
          "User-Agent": USER_AGENT,
        },
        body: JSON.stringify({
          from: de,
          to: [para],
          subject: asunto,
          html,
          text: texto,
          ...(responderA ? { reply_to: responderA } : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return clasificar(respuesta.status);
    } catch (error) {
      const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      return { ok: false, reintentar: true, codigo: timeout ? "TIMEOUT" : "RED" };
    }
  }
}

module.exports = { ResendTransporte, clasificar };
