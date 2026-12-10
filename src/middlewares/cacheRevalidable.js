/**
 * Excepción explícita al `Cache-Control: no-store` por defecto.
 *
 * `encabezadosSeguridad` marca toda respuesta como `no-store`: ni el navegador
 * ni un proxy la guardan. Es lo correcto para todo lo que tenga datos de una
 * persona (la página del pedido, el panel) y es el valor seguro para cualquier
 * ruta nueva, aunque nadie se acuerde de pensarlo.
 *
 * El catálogo público (categorías, productos, zonas de envío) no tiene datos
 * personales y se pide muchas veces. Para esas rutas, y solo para esas, se
 * permite guardar la respuesta con `no-cache`: el navegador la guarda pero
 * pregunta antes de usarla, y el servidor contesta `304` si no cambió (ETag).
 * Así no se muestra un precio viejo y se ahorra transferir lo que no cambió.
 *
 * Usarlo en una ruta con datos de una persona es un error: por eso se aplica
 * ruta por ruta y un test estructural lista cuáles lo tienen.
 */

/**
 * @description Permite que la respuesta se guarde en caché, revalidándola
 * siempre antes de usarla.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @param {import("express").NextFunction} next - Siguiente middleware.
 * @returns {void}
 */
const cacheRevalidable = (req, res, next) => {
  res.setHeader("Cache-Control", "no-cache");
  next();
};

module.exports = { cacheRevalidable };
