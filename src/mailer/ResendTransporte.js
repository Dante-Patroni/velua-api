/** Endpoint de envío de la API de Resend. */
const URL_RESEND = "https://api.resend.com/emails";

/** Cuánto se espera a Resend antes de abandonar el intento. */
const TIMEOUT_MS = 10_000;

/** Resend rechaza los pedidos sin User-Agent. */
const USER_AGENT = "velua-api";

/**
 * Errores de Resend que se distinguen por su `name` (el campo del cuerpo), con el
 * código que se guarda y si conviene reintentar. Un `name` que no está acá se
 * clasifica solo por el status.
 */
const ERRORES_CONOCIDOS = Object.freeze({
  // La cuota del plan: se renueva sola, hay que esperar (ver las esperas del enviador).
  daily_quota_exceeded: { codigo: "CUOTA_DIARIA", reintentar: true },
  monthly_quota_exceeded: { codigo: "CUOTA_MENSUAL", reintentar: true },
  // Otra petición con la misma clave de idempotencia todavía en curso: seguro reintentar.
  concurrent_idempotent_requests: { codigo: "IDEMPOTENCIA_EN_CURSO", reintentar: true },
  // La misma clave con otro contenido: reintentar no sirve sin cambiar la clave.
  invalid_idempotent_request: { codigo: "IDEMPOTENCIA_DISTINTA", reintentar: false },
});

/**
 * @description Clasifica la respuesta de Resend en un resultado del enviador.
 *
 * Reintentar solo vale si el problema es pasajero: límite de velocidad o cuota
 * (429), error del lado de Resend (5xx) o una petición igual en curso. Cualquier
 * otro 4xx es permanente (la clave no vale, el remitente no está verificado, el
 * destinatario es inválido): repetirlo gastaría la cuota sin cambiar nada.
 *
 * El código nunca lleva el mensaje del proveedor: puede repetir la dirección del
 * destinatario. Del cuerpo solo se usa el `name`, y solo si está en la lista.
 *
 * @param {number} status - Código HTTP.
 * @param {string|null} [nombre] - El `name` del error en el cuerpo, si vino.
 * @returns {{ok: boolean, reintentar: boolean, codigo: string|null}} Resultado.
 */
const clasificar = (status, nombre = null) => {
  if (status >= 200 && status < 300) return { ok: true, reintentar: false, codigo: null };
  if (typeof nombre === "string" && Object.hasOwn(ERRORES_CONOCIDOS, nombre)) {
    return { ok: false, ...ERRORES_CONOCIDOS[nombre] };
  }
  if (status === 429) return { ok: false, reintentar: true, codigo: "HTTP_429" };
  if (status >= 500) return { ok: false, reintentar: true, codigo: `HTTP_${status}` };
  return { ok: false, reintentar: false, codigo: `HTTP_${status}` };
};

/**
 * @description Lee el `name` del cuerpo de un error de Resend, sin fallar.
 * @param {Response} respuesta - Respuesta de fetch.
 * @returns {Promise<string|null>} El name, o null si no vino o no es JSON.
 */
const nombreDelError = async (respuesta) => {
  try {
    const cuerpo = await respuesta.json();
    return typeof cuerpo?.name === "string" ? cuerpo.name.slice(0, 64) : null;
  } catch {
    return null;
  }
};

/**
 * @description Lee del encabezado `x-resend-daily-quota` cuántos mails se usaron
 * hoy. Resend lo manda solo en el plan gratis.
 * @param {Response} respuesta - Respuesta de fetch.
 * @returns {number|null} Mails usados hoy, o null si no vino.
 */
const cuotaDiariaUsada = (respuesta) => {
  const valor = respuesta.headers?.get?.("x-resend-daily-quota");
  return /^\d{1,6}$/.test(valor ?? "") ? Number(valor) : null;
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
   * @returns {Promise<{ok: boolean, reintentar: boolean, codigo: string|null,
   *   cuotaDiaria: number|null}>} Resultado, y los mails usados hoy si Resend lo informó.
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
      const exito = respuesta.status >= 200 && respuesta.status < 300;
      const nombre = exito ? null : await nombreDelError(respuesta);
      return { ...clasificar(respuesta.status, nombre), cuotaDiaria: cuotaDiariaUsada(respuesta) };
    } catch (error) {
      const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      return {
        ok: false,
        reintentar: true,
        codigo: timeout ? "TIMEOUT" : "RED",
        cuotaDiaria: null,
      };
    }
  }
}

module.exports = { ResendTransporte, clasificar };
