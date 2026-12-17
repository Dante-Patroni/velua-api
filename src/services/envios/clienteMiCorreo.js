const { aCentavos } = require("../../utils/dinero");
const { LIMITES } = require("../../config/paquetes");

/**
 * Cliente de la API de MiCorreo (Correo Argentino): token, cotización y sucursales.
 * Diseño: claude/diseno-envios-correo.md §3.1; amenazas: claude/threat-model-envios.md.
 *
 * Lo que garantiza:
 * - **Lista cerrada de rutas** (fila 13, M4): solo `/token`, `/rates` y `/agencies`.
 *   Nunca `/users/validate` ni `/register`, y la importación y el seguimiento (E3, E4)
 *   no están: la credencial expuesta no se puede rotar, y lo que el código no llama
 *   no se puede abusar por un error nuestro.
 * - **URL base fija** (fila 13): sale de config/correo.js; ningún dato de una
 *   petición la cambia. Los parámetros de entrada se validan antes de llamar.
 * - **Token y credencial solo en memoria, en campos privados** (fila 12): no se
 *   devuelven, no se loguean, no se guardan, y no salen si alguien imprime el cliente.
 * - **Toda respuesta se valida** (fila 5, M6): un 200 con `error` o `code`, un JSON
 *   roto, un precio 0, negativo o desmesurado, son errores. Lo que no cumple el
 *   esquema no llega al cotizador.
 * - **Nunca lanza y nunca reintenta** salvo una vez ante un 401 (token vencido):
 *   devuelve `{ ok: false, codigo }` y el cotizador decide (fila 22). En el checkout
 *   no se espera más de TIMEOUT_MS por llamada (fila 6).
 * - **Corta el circuito** ante una credencial rechazada: 15 minutos sin volver a
 *   autenticarse, con un solo aviso. Si no, la tienda pública sería una máquina de
 *   logins fallidos contra la cuenta de la dueña.
 * - **Lee con límite:** una respuesta de más de 2 MB no se carga en memoria.
 * - **No loguea:** el código de error nunca lleva el mensaje del Correo (puede repetir
 *   el customerId); quien llama decide qué registrar.
 */

/** Las únicas rutas que este cliente llama. */
const RUTAS = Object.freeze({ token: "/token", tarifas: "/rates", sucursales: "/agencies" });

/** Cuánto se espera al Correo por llamada (en el checkout, la clienta está esperando). */
const TIMEOUT_MS = 3000;

/** El token se renueva un minuto antes de que venza. */
const MARGEN_TOKEN_MS = 60_000;

/**
 * Tope propio de vida del token: el manual no dice en qué zona horaria viene
 * `expires`. Si lo leemos mal, en una hora como mucho se pide otro; y un 401 lo
 * renueva igual.
 */
const VIDA_MAXIMA_TOKEN_MS = 60 * 60 * 1000;

/** Tope de un precio de envío: $100.000. Más que eso es un error del Correo, no una tarifa. */
const PRECIO_MAXIMO_CENTAVOS = 10_000_000;

/**
 * Después de una credencial rechazada, cuánto se espera antes de volver a intentar:
 * 15 minutos. Ver `#cortar`.
 */
const ESPERA_TRAS_RECHAZO_MS = 15 * 60 * 1000;

/** Respuestas más grandes que esto no se procesan (la lista de sucursales de una provincia grande entra holgada). */
const TAMANO_MAXIMO_RESPUESTA = 2 * 1024 * 1024;

/** Códigos de provincia del manual: 24 letras, sin I, O ni Ñ. */
const PROVINCIAS = Object.freeze([..."ABCDEFGHJKLMNPQRSTUVWXYZ"]);

/** CP de 4 dígitos, o CPA (letra, 4 dígitos, 3 letras), que es como el Correo informa sus sucursales. */
const CP_O_CPA = /^(\d{4}|[A-Z]\d{4}[A-Z]{3})$/;

/** Forma de un JWT: tres partes en base64url. */
const FORMA_JWT = /^[\w-]+\.[\w-]+\.[\w-]+$/;

/** Precio como lo manda el Correo (498.06): hasta 7 dígitos enteros y 2 decimales. */
const FORMA_PRECIO = /^\d{1,7}(\.\d{1,2})?$/;

/**
 * @description Resultado de error. El código nunca lleva texto del Correo.
 * @param {string} codigo - Código propio.
 * @returns {{ok: false, codigo: string}} El error.
 */
const error = (codigo) => ({ ok: false, codigo });

/**
 * @description Indica si un valor es un objeto común (no null, no un array).
 * @param {*} valor - Valor a revisar.
 * @returns {boolean} true si es un objeto.
 */
const esObjeto = (valor) => typeof valor === "object" && valor !== null && !Array.isArray(valor);

/**
 * @description Texto corto y limpio, o null si no lo es: sin caracteres de control y
 * con un largo máximo. Para los textos del Correo que se muestran a la clienta.
 * @param {*} valor - Valor a revisar.
 * @param {number} maximo - Largo máximo.
 * @returns {string|null} El texto, o null.
 */
const textoLimpio = (valor, maximo) =>
  typeof valor === "string" &&
  valor.trim().length > 0 &&
  valor.length <= maximo &&
  !/[\p{Cc}]/u.test(valor)
    ? valor.trim()
    : null;

/**
 * @description Entero no negativo chico, que el Correo manda como texto ("2") o número.
 * @param {*} valor - Valor a revisar.
 * @returns {number|null} El número de días, o null si no es válido.
 */
const dias = (valor) => {
  const texto = typeof valor === "number" || typeof valor === "string" ? String(valor) : "";
  return /^\d{1,2}$/.test(texto) ? Number(texto) : null;
};

/**
 * @description Convierte el precio del Correo a centavos, sin punto flotante.
 * @param {*} valor - El `price` de la respuesta.
 * @returns {number|null} Centavos, o null si no es un precio válido (0 incluido).
 */
const precioEnCentavos = (valor) => {
  if (typeof valor !== "number" && typeof valor !== "string") return null;
  const texto = String(valor);
  if (!FORMA_PRECIO.test(texto)) return null;
  const centavos = aCentavos(texto);
  return centavos > 0 && centavos <= PRECIO_MAXIMO_CENTAVOS ? centavos : null;
};

/**
 * @description Lee el `expires` del token ("2022-04-26 21:16:20"). El manual no dice
 * la zona horaria: se toma la de Argentina, y el tope de VIDA_MAXIMA_TOKEN_MS acota
 * el error si no lo es.
 * @param {*} valor - El `expires` de la respuesta.
 * @returns {number|null} Milisegundos desde 1970, o null si no se puede leer.
 */
const leerVencimientoToken = (valor) => {
  if (typeof valor !== "string") return null;
  const partes = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(valor);
  if (!partes) return null;
  const ms = Date.parse(`${partes[1]}T${partes[2]}-03:00`);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * @description Indica si el cuerpo de una respuesta 200 es en realidad un error del
 * Correo (M6: el manual tiene errores que llegan con 200 y `error` o `code`).
 * @param {*} cuerpo - Cuerpo ya parseado.
 * @returns {boolean} true si es un error.
 */
const esErrorDisfrazado = (cuerpo) =>
  esObjeto(cuerpo) && (Object.hasOwn(cuerpo, "error") || Object.hasOwn(cuerpo, "code"));

/**
 * @description Normaliza una tarifa de `/rates`.
 * @param {*} tarifa - Un elemento de `rates`.
 * @returns {Object|null} La tarifa normalizada, o null si no cumple el esquema.
 */
const normalizarTarifa = (tarifa) => {
  if (!esObjeto(tarifa)) return null;
  const tipo = tarifa.deliveredType;
  const producto = tarifa.productType;
  const precioCentavos = precioEnCentavos(tarifa.price);
  const demoraMinDias = dias(tarifa.deliveryTimeMin);
  const demoraMaxDias = dias(tarifa.deliveryTimeMax);

  if (tipo !== "D" && tipo !== "S") return null;
  if (typeof producto !== "string" || !/^[A-Z]{1,4}$/.test(producto)) return null;
  if (precioCentavos === null || demoraMinDias === null || demoraMaxDias === null) return null;
  if (demoraMinDias > demoraMaxDias) return null;

  return Object.freeze({
    tipo,
    producto,
    nombre: textoLimpio(tarifa.productName, 80),
    precioCentavos,
    demoraMinDias,
    demoraMaxDias,
  });
};

/**
 * @description Normaliza una sucursal de `/agencies`. Se queda solo con lo que la
 * tienda muestra: no copia el responsable, el mail ni el teléfono de la sucursal.
 * @param {*} sucursal - Un elemento de la lista.
 * @param {string} provincia - Código de provincia pedido.
 * @returns {Object|null} La sucursal, o null si no sirve para retirar o no cumple el esquema.
 */
const normalizarSucursal = (sucursal, provincia) => {
  if (!esObjeto(sucursal) || !esObjeto(sucursal.services) || !esObjeto(sucursal.location)) {
    return null;
  }
  // M1: solo sucursales activas y que entregan paquetes. Estricto: `"true"` no es true.
  if (sucursal.status !== "ACTIVE" || sucursal.services.pickupAvailability !== true) return null;

  const direccion = sucursal.location.address;
  if (!esObjeto(direccion)) return null;

  const codigo =
    typeof sucursal.code === "string" && /^[A-Z0-9]{1,10}$/.test(sucursal.code)
      ? sucursal.code
      : null;
  const cp =
    typeof direccion.postalCode === "string" && CP_O_CPA.test(direccion.postalCode)
      ? direccion.postalCode
      : null;
  const nombre = textoLimpio(sucursal.name, 100);
  const calle = textoLimpio(direccion.streetName, 100);
  const localidad = textoLimpio(direccion.locality, 100);

  // Una sucursal de otra provincia en la respuesta es un error del Correo: no se ofrece.
  if (direccion.provinceCode !== provincia) return null;
  if (!codigo || !cp || !nombre || !calle || !localidad) return null;

  return Object.freeze({
    codigo,
    nombre,
    calle,
    numero: textoLimpio(direccion.streetNumber, 10),
    localidad,
    provincia,
    cp,
  });
};

/**
 * @description Valida el paquete contra los límites más estrictos de los dos manuales.
 * @param {*} paquete - `{ alto, ancho, largo, peso }` en centímetros y gramos.
 * @returns {boolean} true si se puede cotizar.
 */
const paqueteValido = (paquete) => {
  if (!esObjeto(paquete)) return false;
  const { alto, ancho, largo, peso } = paquete;
  const lados = [alto, ancho, largo];
  const enteros = [...lados, peso].every((n) => typeof n === "number" && Number.isInteger(n));
  if (!enteros) return false;
  if (peso < 1 || peso > LIMITES.pesoMaximoGramos) return false;
  if (lados.some((lado) => lado < 1 || lado > LIMITES.ladoMaximoCm)) return false;
  return alto + ancho + largo <= LIMITES.sumaLadosMaximaCm;
};

/**
 * @description Elige la tarifa del Correo Clásico para un tipo de entrega (M2): por
 * tipo **y** producto exactos, nunca la primera ni la más barata. Si no hay una sola
 * que cumpla, no hay tarifa (fila 22).
 * @param {ReadonlyArray<Object>} tarifas - Tarifas normalizadas.
 * @param {"D"|"S"} tipo - Domicilio o sucursal.
 * @returns {Object|null} La tarifa, o null.
 */
const elegirTarifa = (tarifas, tipo) => {
  const candidatas = tarifas.filter((t) => t.tipo === tipo && t.producto === "CP");
  return candidatas.length === 1 ? candidatas[0] : null;
};

class ClienteMiCorreo {
  /**
   * @description Instancia el cliente.
   * @param {Object} opciones - Opciones.
   * @param {ReturnType<import("../../config/correo").leerConfigCorreo>} opciones.config -
   *   Configuración ya validada.
   * @param {typeof fetch} [opciones.fetch] - Implementación de fetch. Los tests inyectan
   *   un servidor falso: nunca se llama al Correo desde un test.
   * @param {() => number} [opciones.ahora] - Reloj, en milisegundos.
   * @param {number} [opciones.timeoutMs] - Tiempo máximo por llamada.
   * @param {(aviso: {codigo: string, hastaMs: number}) => void} [opciones.alCortar] -
   *   Se llama una sola vez cuando el circuito se corta por una credencial rechazada,
   *   para que quien usa el cliente deje un aviso en el log. Nunca recibe la credencial.
   */
  constructor({
    config,
    fetch: fetchImpl = globalThis.fetch,
    ahora = Date.now,
    timeoutMs = TIMEOUT_MS,
    alCortar = () => {},
  }) {
    // Del config se copia solo lo que no es secreto. La credencial queda en un campo
    // privado, ya armada como encabezado: util.inspect y JSON.stringify no la muestran
    // si alguien imprime el cliente (revisión del #133).
    this.config = Object.freeze({
      habilitado: config?.habilitado === true,
      urlBase: config?.urlBase ?? null,
      customerId: config?.customerId ?? null,
      cpOrigen: config?.cpOrigen ?? null,
    });
    this.#basico = this.config.habilitado
      ? `Basic ${Buffer.from(`${config.usuario}:${config.password}`).toString("base64")}`
      : null;
    this.fetch = fetchImpl;
    this.ahora = ahora;
    this.timeoutMs = timeoutMs;
    this.alCortar = alCortar;
  }

  /** Encabezado Basic con la credencial. Privado: no sale del cliente. */
  #basico;

  /** @type {{valor: string, venceMs: number}|null} Token vigente, solo en memoria y privado. */
  #token = null;

  /** @type {Promise<Object>|null} Pedido de token en curso, compartido entre llamadas simultáneas. */
  #tokenEnCurso = null;

  /** Hasta cuándo no se vuelve a pedir token después de una credencial rechazada (ms). */
  #cortadoHastaMs = 0;

  /**
   * @description Lee el cuerpo sin pasar de TAMANO_MAXIMO_RESPUESTA bytes: si el
   * Content-Length ya lo supera, no lee nada; si no viene, lee en partes y corta la
   * lectura apenas se pasa (revisión del #133: el límite tiene que evitar la carga en
   * memoria, no descartarla después).
   * @param {Response} respuesta - Respuesta de fetch.
   * @returns {Promise<string|null>} El texto, o null si se pasó del límite.
   */
  static async leerConLimite(respuesta) {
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
  }

  /**
   * @description Hace una llamada y devuelve el cuerpo parseado. Nunca lanza.
   * @param {string} ruta - Una de RUTAS.
   * @param {Object} opciones - Qué mandar.
   * @param {string} opciones.method - Método HTTP.
   * @param {Object} [opciones.headers] - Encabezados.
   * @param {string} [opciones.body] - Cuerpo, ya en JSON.
   * @param {Object<string, string>} [opciones.query] - Parámetros de la URL.
   * @returns {Promise<{ok: true, status: number, cuerpo: *}|{ok: false, codigo: string}>} El cuerpo parseado, o el error.
   */
  async llamar(ruta, { method, headers, body, query }) {
    if (!Object.values(RUTAS).includes(ruta)) return error("RUTA_NO_PERMITIDA");
    const url = new URL(this.config.urlBase + ruta);
    for (const [clave, valor] of Object.entries(query ?? {})) url.searchParams.set(clave, valor);

    let respuesta;
    try {
      respuesta = await this.fetch(url.toString(), {
        method,
        headers: { Accept: "application/json", ...headers },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
      return error(timeout ? "TIMEOUT" : "RED");
    }

    if (respuesta.status < 200 || respuesta.status >= 300) {
      // El cuerpo de un error no se usa (puede repetir el customerId): no se lee.
      await respuesta.body?.cancel().catch(() => {});
      return error(`HTTP_${respuesta.status}`);
    }

    let texto;
    try {
      texto = await ClienteMiCorreo.leerConLimite(respuesta);
    } catch (e) {
      const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
      return error(timeout ? "TIMEOUT" : "RED");
    }
    if (texto === null) return error("RESPUESTA_INVALIDA");

    try {
      return { ok: true, status: respuesta.status, cuerpo: JSON.parse(texto) };
    } catch {
      return error("RESPUESTA_INVALIDA");
    }
  }

  /**
   * @description Corta el circuito: durante ESPERA_TRAS_RECHAZO_MS no se vuelve a
   * pedir token, y se avisa una sola vez. Sin esto, cada cotización de la tienda (que es
   * pública) sería un login fallido contra la cuenta de la dueña: cualquiera podría
   * bloquearla usando la tienda (revisión del #133).
   * @returns {{ok: false, codigo: string}} CREDENCIAL_RECHAZADA.
   */
  #cortar() {
    const yaCortado = this.#cortadoHastaMs > this.ahora();
    this.#cortadoHastaMs = this.ahora() + ESPERA_TRAS_RECHAZO_MS;
    this.#token = null;
    if (!yaCortado) {
      try {
        this.alCortar({ codigo: "CREDENCIAL_RECHAZADA", hastaMs: this.#cortadoHastaMs });
      } catch {
        // El aviso es informativo: si falla, el corte sigue igual.
      }
    }
    return error("CREDENCIAL_RECHAZADA");
  }

  /**
   * @description Pide un token nuevo con Basic Auth. Privado: el corte está en
   * `tokenVigente`, y una segunda puerta pública lo podría saltear (revisión del #133).
   * @returns {Promise<{ok: true, valor: string}|{ok: false, codigo: string}>} El token, o el error.
   */
  async #pedirToken() {
    const resultado = await this.llamar(RUTAS.token, {
      method: "POST",
      headers: { Authorization: this.#basico },
    });
    if (!resultado.ok) {
      return resultado.codigo === "HTTP_401" ? this.#cortar() : resultado;
    }

    const { cuerpo } = resultado;
    if (esErrorDisfrazado(cuerpo)) return error("ERROR_CORREO");
    if (!esObjeto(cuerpo) || typeof cuerpo.token !== "string" || cuerpo.token.length > 4096) {
      return error("RESPUESTA_INVALIDA");
    }
    if (!FORMA_JWT.test(cuerpo.token)) return error("RESPUESTA_INVALIDA");

    const ahora = this.ahora();
    const vence = leerVencimientoToken(cuerpo.expires);
    const venceMs = Math.min(vence ?? ahora, ahora + VIDA_MAXIMA_TOKEN_MS) - MARGEN_TOKEN_MS;
    // Sin vencimiento legible (o ya vencido), el token sirve para esta llamada y no se guarda.
    this.#token = venceMs > ahora ? { valor: cuerpo.token, venceMs } : null;
    return { ok: true, valor: cuerpo.token };
  }

  /**
   * @description Devuelve un token vigente: el guardado, o uno nuevo. Dos llamadas
   * simultáneas sin token comparten el mismo pedido (no gastan dos). Con el circuito
   * cortado, no llama al Correo.
   * @returns {Promise<{ok: true, valor: string}|{ok: false, codigo: string}>} El token, o el error.
   */
  tokenVigente() {
    if (this.#cortadoHastaMs > this.ahora()) {
      return Promise.resolve(error("CREDENCIAL_RECHAZADA"));
    }
    if (this.#token && this.#token.venceMs > this.ahora()) {
      return Promise.resolve({ ok: true, valor: this.#token.valor });
    }
    if (!this.#tokenEnCurso) {
      this.#tokenEnCurso = this.#pedirToken().finally(() => {
        this.#tokenEnCurso = null;
      });
    }
    return this.#tokenEnCurso;
  }

  /**
   * @description Llama a una ruta con el token. Ante un 401, descarta el token, pide
   * otro y reintenta una sola vez; un segundo 401 corta el circuito.
   * @param {string} ruta - Una de RUTAS.
   * @param {Object} opciones - Método, cuerpo y query.
   * @returns {Promise<Object>} Resultado de `llamar`.
   */
  async llamarConToken(ruta, opciones) {
    for (let intento = 0; intento < 2; intento += 1) {
      const token = await this.tokenVigente();
      if (!token.ok) return token;
      const resultado = await this.llamar(ruta, {
        ...opciones,
        headers: { Authorization: `Bearer ${token.valor}`, ...opciones.headers },
      });
      if (resultado.ok || resultado.codigo !== "HTTP_401") return resultado;
      this.#token = null;
    }
    return this.#cortar();
  }

  /**
   * @description Cotiza un envío (E1). No elige la tarifa: devuelve todas las válidas,
   * y `elegirTarifa` aplica la regla de M2.
   * @param {Object} pedido - Qué cotizar.
   * @param {string} pedido.cpDestino - CP de 4 dígitos, o el CPA de una sucursal.
   * @param {"D"|"S"} [pedido.tipo] - Domicilio o sucursal; sin él, el Correo cotiza los dos.
   * @param {{alto: number, ancho: number, largo: number, peso: number}} pedido.paquete -
   *   Las dimensiones que arma `calcularPaquete`.
   * @returns {Promise<{ok: true, tarifas: ReadonlyArray<Object>, validoHastaMs: number}|
   *   {ok: false, codigo: string}>} Las tarifas válidas y su vigencia, o el error.
   */
  async cotizar({ cpDestino, tipo, paquete } = {}) {
    if (!this.config?.habilitado) return error("DESHABILITADO");
    if (typeof cpDestino !== "string" || !CP_O_CPA.test(cpDestino)) return error("DATOS_INVALIDOS");
    if (tipo !== undefined && tipo !== "D" && tipo !== "S") return error("DATOS_INVALIDOS");
    if (!paqueteValido(paquete)) return error("DATOS_INVALIDOS");

    const resultado = await this.llamarConToken(RUTAS.tarifas, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerId: this.config.customerId,
        postalCodeOrigin: this.config.cpOrigen,
        postalCodeDestination: cpDestino,
        ...(tipo ? { deliveredType: tipo } : {}),
        dimensions: {
          weight: paquete.peso,
          height: paquete.alto,
          width: paquete.ancho,
          length: paquete.largo,
        },
      }),
    });
    if (!resultado.ok) return resultado;

    const { cuerpo } = resultado;
    if (esErrorDisfrazado(cuerpo)) return error("ERROR_CORREO");
    if (!esObjeto(cuerpo) || !Array.isArray(cuerpo.rates)) return error("RESPUESTA_INVALIDA");
    if (cuerpo.rates.length === 0 || cuerpo.rates.length > 20) return error("RESPUESTA_INVALIDA");

    const validoHastaMs = typeof cuerpo.validTo === "string" ? Date.parse(cuerpo.validTo) : NaN;
    if (!Number.isFinite(validoHastaMs)) return error("RESPUESTA_INVALIDA");

    const tarifas = cuerpo.rates.map(normalizarTarifa);
    // Una sola tarifa rota invalida toda la respuesta: si el Correo manda basura en
    // una, no hay por qué creerle a las otras.
    if (tarifas.some((t) => t === null)) return error("RESPUESTA_INVALIDA");

    return { ok: true, tarifas: Object.freeze(tarifas), validoHastaMs };
  }

  /**
   * @description Lista las sucursales de una provincia donde se puede retirar (E2).
   * @param {Object} pedido - Qué listar.
   * @param {string} pedido.provincia - Código de una letra del manual.
   * @returns {Promise<{ok: true, sucursales: ReadonlyArray<Object>}|{ok: false, codigo: string}>} Las sucursales donde se puede retirar, o el error.
   */
  async sucursales({ provincia } = {}) {
    if (!this.config?.habilitado) return error("DESHABILITADO");
    if (!PROVINCIAS.includes(provincia)) return error("DATOS_INVALIDOS");

    const resultado = await this.llamarConToken(RUTAS.sucursales, {
      method: "GET",
      query: { customerId: this.config.customerId, provinceCode: provincia },
    });
    if (!resultado.ok) return resultado;

    const { cuerpo } = resultado;
    if (esErrorDisfrazado(cuerpo)) return error("ERROR_CORREO");
    if (!Array.isArray(cuerpo) || cuerpo.length > 5000) return error("RESPUESTA_INVALIDA");

    // Acá, a diferencia de las tarifas, una sucursal rota se descarta sola: ofrecer una
    // sucursal menos es seguro; cobrar un precio dudoso no.
    const sucursales = cuerpo
      .map((s) => normalizarSucursal(s, provincia))
      .filter((s) => s !== null);
    return { ok: true, sucursales: Object.freeze(sucursales) };
  }
}

module.exports = {
  ClienteMiCorreo,
  ESPERA_TRAS_RECHAZO_MS,
  TAMANO_MAXIMO_RESPUESTA,
  elegirTarifa,
  RUTAS,
  PROVINCIAS,
  PRECIO_MAXIMO_CENTAVOS,
};
