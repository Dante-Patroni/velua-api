/**
 * Encabezados de seguridad de la API.
 *
 * La API responde JSON y no sirve páginas, así que alcanza con pocos
 * encabezados y sin dependencias nuevas (no `helmet`): cada uno está acá con el
 * motivo por el que está.
 *
 * - `X-Content-Type-Options: nosniff`: el navegador respeta el `Content-Type`.
 *   Un JSON con texto de una clienta nunca se interpreta como HTML o script.
 * - `Content-Security-Policy: frame-ancestors 'none'`: ninguna respuesta de la
 *   API se puede mostrar dentro de un marco (`<iframe>`, `<object>`) de ningún
 *   sitio. Es la forma vigente de lo que hace `X-Frame-Options`.
 * - `X-Frame-Options: DENY`: lo mismo para navegadores que no entienden
 *   `frame-ancestors` (encabezado heredado; se mantiene por compatibilidad).
 * - `Referrer-Policy: no-referrer`: si alguna vez una respuesta de la API lleva
 *   a otro sitio, no le pasa la URL de la API (que puede incluir un número de
 *   pedido).
 *
 * La CSP tiene solo `frame-ancestors`: no limita scripts ni estilos, así que
 * la documentación interactiva de desarrollo (`/api-docs`) sigue funcionando.
 * Una política completa no aporta en una API que no sirve HTML. HSTS queda para
 * el borde de Railway, que es el que termina TLS: se verifica con `curl -I`
 * (caso D1 de la t46) y, si no está, se agrega acá.
 *
 * `Cache-Control: no-store` ya lo pone `crearAuthMiddleware` en toda respuesta
 * con sesión; el de las rutas públicas va en otro PR.
 */
const ENCABEZADOS = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
});

/**
 * @description Pone los encabezados de seguridad en todas las respuestas,
 * incluidas las de error (404, CORS rechazado, JSON inválido): por eso se monta
 * primero en `app.js`.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @param {import("express").NextFunction} next - Siguiente middleware.
 * @returns {void}
 */
const encabezadosSeguridad = (req, res, next) => {
  for (const [nombre, valor] of Object.entries(ENCABEZADOS)) {
    res.setHeader(nombre, valor);
  }
  next();
};

module.exports = { encabezadosSeguridad, ENCABEZADOS };
