/**
 * Cliente de la API de Conversiones de Meta (claude/diseno-capi-meta-etapa1.md).
 *
 * Manda **un evento por llamada** (C9): si Meta rechazara el lote, no arrastra a
 * otras compras. Nunca lanza: devuelve un resultado con un código, para que el
 * enviador decida si reintenta. Del cuerpo de un error lee solo el código numérico
 * de Meta; ni la respuesta ni el token llegan al log (C4).
 */

/** Espera máxima por llamada. */
const TIMEOUT_MS = 5000;

/** Tamaño máximo de la respuesta que se lee (C11): una respuesta normal tiene decenas de bytes. */
const TAMANO_MAXIMO_RESPUESTA = 64 * 1024;

/**
 * @description Indica si un código de Meta dice que el token no sirve o no tiene
 * permiso: abre el interruptor del enviador (C11). 190: token inválido o vencido;
 * 102: sesión; 10 y 200–299: permisos.
 * @param {number|null} codigo - Código de Meta.
 * @returns {boolean} True si es de credencial.
 */
const esCodigoDeCredencial = (codigo) =>
  codigo === 190 || codigo === 102 || codigo === 10 || (codigo >= 200 && codigo <= 299);

/** Códigos de Meta pasajeros: límite de llamadas o error temporal. */
const CODIGOS_PASAJEROS = Object.freeze([1, 2, 4, 17, 32, 341, 613]);

/**
 * @description Resultado de error.
 * @param {string} codigo - Código sin datos.
 * @param {{reintentar?: boolean, credencial?: boolean}} [tipo] - Qué hacer.
 * @returns {{ok: false, codigo: string, reintentar: boolean, credencial: boolean}} El error.
 */
const error = (codigo, { reintentar = false, credencial = false } = {}) => ({
  ok: false,
  codigo,
  reintentar,
  credencial,
});

/**
 * @description Lee el cuerpo sin pasar de TAMANO_MAXIMO_RESPUESTA bytes: si el
 * Content-Length ya lo supera no lee nada, y si no viene corta la lectura apenas se
 * pasa. Es el mismo criterio que ClienteMiCorreo.leerConLimite (revisión del #133).
 * @param {Response} respuesta - Respuesta de fetch.
 * @returns {Promise<string|null>} El texto, o null si se pasó del límite.
 */
const leerConLimite = async (respuesta) => {
  const declarado = Number(respuesta.headers?.get?.("content-length"));
  if (Number.isFinite(declarado) && declarado > TAMANO_MAXIMO_RESPUESTA) {
    await respuesta.body?.cancel().catch(() => {});
    return null;
  }
  if (!respuesta.body) return "";

  const lector = respuesta.body.getReader();
  const partes = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > TAMANO_MAXIMO_RESPUESTA) {
      await lector.cancel().catch(() => {});
      return null;
    }
    partes.push(value);
  }
  return Buffer.concat(partes).toString("utf8");
};

/**
 * @description Código numérico de un error de Meta, o null. No devuelve nada más
 * del cuerpo: el mensaje y el fbtrace_id no se guardan.
 * @param {string|null} texto - Cuerpo leído.
 * @returns {number|null} El código.
 */
const codigoDeMeta = (texto) => {
  if (typeof texto !== "string" || texto === "") return null;
  try {
    const codigo = JSON.parse(texto)?.error?.code;
    return Number.isSafeInteger(codigo) ? codigo : null;
  } catch {
    return null;
  }
};

class ClienteMeta {
  /**
   * @description Instancia el cliente.
   * @param {Object} deps - Dependencias.
   * @param {Readonly<{urlEventos: string, token: string, codigoPrueba: string|null}>} deps.config -
   *   Configuración habilitada (config/meta.js).
   * @param {typeof fetch} [deps.fetchImpl] - fetch (para probar contra un servidor falso).
   * @param {number} [deps.timeoutMs] - Espera máxima.
   */
  constructor({ config, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
    this.urlEventos = config.urlEventos;
    this.#token = config.token;
    this.codigoPrueba = config.codigoPrueba;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  /** El token: privado, no sale del cliente ni se loguea. */
  #token;

  /**
   * @description Manda un evento.
   * @param {Object} evento - Armado por armarEventoCompra.
   * @returns {Promise<{ok: true}|{ok: false, codigo: string, reintentar: boolean,
   *   credencial: boolean}>} El resultado.
   */
  async enviar(evento) {
    // El token va en el cuerpo, nunca en la URL: las URLs terminan en logs (C4).
    const cuerpo = { data: [evento], access_token: this.#token };
    if (this.codigoPrueba) cuerpo.test_event_code = this.codigoPrueba;

    let respuesta;
    try {
      respuesta = await this.fetch(this.urlEventos, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(cuerpo),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
      return error(timeout ? "TIMEOUT" : "RED", { reintentar: true });
    }

    let texto;
    try {
      texto = await leerConLimite(respuesta);
    } catch (e) {
      const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
      return error(timeout ? "TIMEOUT" : "RED", { reintentar: true });
    }

    if (respuesta.status >= 200 && respuesta.status < 300) {
      if (texto === null) return error("RESPUESTA_INVALIDA");
      try {
        return JSON.parse(texto)?.events_received === 1 ? { ok: true } : error("NO_RECIBIDO");
      } catch {
        return error("RESPUESTA_INVALIDA");
      }
    }

    const codigo = codigoDeMeta(texto);
    if (respuesta.status === 401 || respuesta.status === 403 || esCodigoDeCredencial(codigo)) {
      return error(codigo === null ? `HTTP_${respuesta.status}` : `META_${codigo}`, {
        credencial: true,
      });
    }
    if (respuesta.status === 429 || respuesta.status >= 500 || CODIGOS_PASAJEROS.includes(codigo)) {
      return error(codigo === null ? `HTTP_${respuesta.status}` : `META_${codigo}`, {
        reintentar: true,
      });
    }
    return error(codigo === null ? `HTTP_${respuesta.status}` : `META_${codigo}`);
  }
}

module.exports = { ClienteMeta, leerConLimite, TIMEOUT_MS, TAMANO_MAXIMO_RESPUESTA };
