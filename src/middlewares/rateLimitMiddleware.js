const rateLimit = require("express-rate-limit");

/**
 * @description Handler unico para limite superado. Respeta el contrato de error del proyecto.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @returns {import("express").Response} Respuesta 429 con codigo de dominio.
 */
const handlerLimiteSuperado = (req, res) => {
  // El registro de peticiones lee el código de acá. Este handler responde sin pasar
  // por manejarErrorHttp: sin esta línea, el 429 quedaría registrado con error null.
  res.locals.codigoError = "LIMITE_SUPERADO";
  return res.status(429).json({ error: "LIMITE_SUPERADO" });
};

/**
 * @description Limite estricto para el login del panel. Frena fuerza bruta. 
 * Fuera de producción el tope es 1000, para que la colección de Newman no se bloquee a sí misma.
 */
const limitadorLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 10 : 1000,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Limite general para toda la API. Segunda capa contra scrapers.
 */
const limitadorGlobal = rateLimit({
  limit: process.env.NODE_ENV === "production" ? 100 : 10000,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Límite para crear pedidos. Crear un pedido aparta stock: sin límite,
 * alguien podría crear cien pedidos falsos y dejar el catálogo agotado durante una
 * hora. Una clienta real nunca llega a diez por hora.
 *
 * Fuera de producción el límite es alto, para que correr Newman varias veces
 * seguidas no se bloquee solo.
 */
const limitadorPedidos = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 10 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Límite propio para "Ya transferí". Separado del de crear y pagar:
 * detrás de una IP compartida de operadora móvil, varias clientas que compran
 * gastaban el cupo de las que solo querían avisar, y un 429 en ese botón es el
 * peor momento para fallar. El aviso no aparta stock y es idempotente (escribe a
 * lo sumo una vez por pedido); el límite sigue frenando a quien prueba números al
 * azar, que entre casi 900 millones de combinaciones (31^6) no llega a ningún lado.
 */
const limitadorAvisos = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 20 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Límite para el formulario de arrepentimiento. Es público y encola
 * mails: sin límite, alguien podría llenar la bandeja de salida y la casilla de la
 * dueña con solicitudes falsas. Una clienta real manda una, a lo sumo dos.
 */
const limitadorArrepentimiento = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 5 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Límite para consultar un pedido por su número. Cuenta solo las
 * consultas que fallan (número inexistente): una clienta consulta su propio
 * pedido, que existe, y nunca llega al límite aunque la página de resultado
 * consulte cada pocos segundos. Quien prueba números al azar falla casi siempre y
 * se frena enseguida.
 */
const limitadorConsultaPedidos = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 20 : 1000,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Clave del contador del cambio de contraseña: la usuaria de la sesión, no la IP.
 * @param {import("express").Request} req - Request con req.usuario cargado por authMiddleware.
 * @returns {string} Clave del contador.
 */
const clavePorUsuaria = (req) => `usuario:${req.usuario.id}`;

/**
 * @description Solo suma al contador el intento con la contraseña actual incorrecta.
 * @param {import("express").Request} _req - Request de Express.
 * @param {import("express").Response} res - Response, con la marca que deja el controlador.
 * @returns {boolean} true si el intento no tiene que sumar al contador.
 */
const noFueContrasenaIncorrecta = (_req, res) => !res.locals.contrasenaActualIncorrecta;

/**
 * @description Cambio de contraseña: 5 intentos con la contraseña actual incorrecta
 * cada 15 minutos, por usuaria y no por IP (con una sesión robada, cambiar de IP
 * no reinicia el contador). Los demás rechazos no cuentan: a la política de la
 * contraseña nueva solo se llega con la actual correcta. Va después de authMiddleware.
 */
const limitadorCambioContrasena = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 5 : 1000,
  keyGenerator: clavePorUsuaria,
  skipSuccessfulRequests: true,
  requestWasSuccessful: noFueContrasenaIncorrecta,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Cotizar un envío con el Correo desde el panel (E1a): 30 cada 15 minutos
 * por usuario, no por IP. A unos 10 envíos por día sobra; frena un bucle del front o
 * una sesión de admin robada que use la cuenta de MiCorreo de la dueña. Va después de
 * la sesión. El tope global por IP es para el checkout público (E1b).
 */
const limitadorCotizacionEnvio = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 30 : 1000,
  keyGenerator: clavePorUsuaria,
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

/**
 * @description Indica si una petición usa el envío por Correo: `/cotizar` con `correo`,
 * `POST /pedidos` con `entrega.metodo: "correo"`, o las sucursales.
 * @param {import("express").Request} req - Request de Express.
 * @returns {boolean} true si usa el Correo.
 */
const usaCorreo = (req) =>
  req.path === "/envios/sucursales" ||
  (req.body?.correo !== undefined && req.body?.correo !== null) ||
  req.body?.entrega?.metodo === "correo";

/**
 * Límite por IP de lo que llama al Correo desde la tienda (diseno-e1-tienda-correo.md,
 * D3): 20 cada 5 minutos. **Una sola instancia** en `/cotizar`, `POST /pedidos` y las
 * sucursales, así comparten la cuenta (C3: la recotización del pedido también cuenta).
 * Lo que no usa el Correo no gasta: el carrito con retiro o con zona cotiza como hoy.
 * Es la primera barrera; la de la cuenta de la dueña es el tope global por canal
 * (presupuestoCorreo.js), que vale aunque el atacante rote IPs.
 */
const limitadorEnvioCorreo = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: process.env.NODE_ENV === "production" ? 20 : 1000,
  /**
   * @description Lo que no usa el Correo no cuenta.
   * @param {import("express").Request} req - Request de Express.
   * @returns {boolean} true si se saltea.
   */
  skip: (req) => !usaCorreo(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: handlerLimiteSuperado,
});

module.exports = {
  handlerLimiteSuperado,
  limitadorEnvioCorreo,
  usaCorreo,
  limitadorCotizacionEnvio,
  limitadorLogin,
  limitadorGlobal,
  limitadorPedidos,
  limitadorAvisos,
  limitadorCambioContrasena,
  limitadorArrepentimiento,
  limitadorConsultaPedidos,
  clavePorUsuaria,
  noFueContrasenaIncorrecta,
};
