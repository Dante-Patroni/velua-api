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
 * - `Cache-Control: no-store`: ni el navegador ni un proxy guardan la
 *   respuesta. Es el valor por defecto de toda ruta, incluidas las públicas con
 *   datos de una persona (`GET /pedidos/:numero`). Las que pueden guardarse (el
 *   catálogo) lo cambian con `cacheRevalidable`, de a una y a propósito.
 * - `Strict-Transport-Security: max-age=31536000`: el navegador que ya habló
 *   con la API por HTTPS no vuelve a intentar HTTP durante un año, ni acepta
 *   saltear un certificado inválido. El borde de Railway no lo manda (verificado
 *   con `curl -I` el 10/12/2026). Sin `includeSubDomains`: vale solo para el
 *   host de la API. Si llega por HTTP (desarrollo local), el navegador lo ignora.
 *
 * La CSP tiene solo `frame-ancestors`: no limita scripts ni estilos, así que
 * la documentación interactiva de desarrollo (`/api-docs`) sigue funcionando.
 * Una política completa no aporta en una API que no sirve HTML.
 *
 * `crearAuthMiddleware` también pone `no-store` en toda respuesta con sesión:
 * queda como segunda línea, por si alguna vez una ruta del panel cambia el valor.
 */
const ENCABEZADOS = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "Cache-Control": "no-store",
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
