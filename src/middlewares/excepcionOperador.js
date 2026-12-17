const { soloPermisos } = require("./roleMiddleware");
const { PERMISOS } = require("../config/permisos");

/**
 * Las pocas cosas del catálogo que el operador puede hacer sin `CATALOGO_EDITAR`.
 * Diseño del PR B: claude/diseno-pr-b-catalogo.md, aprobado por el mentor (17/12).
 *
 * **Regla final:** el operador puede sacar de la venta, pero no poner en venta, ni
 * cambiar lo que cuesta, ni cambiar qué es lo que se vende. **Excepción consciente:**
 * puede reponer stock, y reponer vuelve a poner en venta lo que estaba agotado. Es su
 * trabajo; no la «arregles» sacándole el stock.
 *
 * Cada excepción es una **lista blanca** del cuerpo: si trae cualquier otra clave
 * (un `precio`, un `nombre`, una inventada) o un valor que no es el exacto, la ruta
 * exige `CATALOGO_EDITAR`, que solo tiene el admin. Corre **antes de validar**, así
 * el 403 no depende del contenido. Va después de `proteger`, que ya exigió el
 * permiso angosto (`CATALOGO_STOCK` o `CATALOGO_DESACTIVAR`).
 */

/** Excepciones que salieron de esta fábrica, con su descripción (para el inventario de rutas). */
const fabricadas = new WeakMap();

const exigirEditar = soloPermisos(PERMISOS.CATALOGO_EDITAR);

/**
 * @description Claves propias de un cuerpo que es un objeto común; null si no lo es.
 * @param {*} cuerpo - req.body.
 * @returns {string[]|null} Las claves, o null.
 */
const clavesDe = (cuerpo) =>
  typeof cuerpo === "object" && cuerpo !== null && !Array.isArray(cuerpo)
    ? Object.keys(cuerpo)
    : null;

/**
 * @description Fabrica una excepción: si el cuerpo cumple la condición, sigue; si no,
 * exige `CATALOGO_EDITAR`.
 * @param {string} descripcion - Qué deja hacer sin CATALOGO_EDITAR.
 * @param {(cuerpo: *) => boolean} permite - true solo con el cuerpo exacto.
 * @returns {import("express").RequestHandler} El middleware.
 */
const fabricar = (descripcion, permite) => {
  /**
   * @description Sigue si el cuerpo es el exacto; si no, exige CATALOGO_EDITAR.
   * @param {import("express").Request} req - Request.
   * @param {import("express").Response} res - Response.
   * @param {import("express").NextFunction} next - Siguiente middleware.
   * @returns {void}
   */
  const middleware = (req, res, next) =>
    permite(req.body) ? next() : exigirEditar(req, res, next);
  fabricadas.set(middleware, descripcion);
  return middleware;
};

/**
 * Edición de una variante con **solo** `stock`. Un cuerpo vacío, o con stock y algo
 * más, exige CATALOGO_EDITAR.
 */
const salvoSoloStock = fabricar("salvo solo stock", (cuerpo) => {
  const claves = clavesDe(cuerpo);
  return claves !== null && claves.length === 1 && claves[0] === "stock";
});

/**
 * @description Cambio de estado con **solo** la clave indicada y exactamente `false`.
 * `"false"`, `0`, `null`, `true`, la clave ausente o cualquier clave de más exigen
 * CATALOGO_EDITAR. Desactivar es el lado seguro; activar pone en venta.
 * @param {"activo"|"activa"} campo - La clave de estado de la ruta.
 * @returns {import("express").RequestHandler} El middleware.
 */
const salvoDesactivar = (campo) =>
  fabricar(`salvo solo ${campo}: false`, (cuerpo) => {
    const claves = clavesDe(cuerpo);
    return claves !== null && claves.length === 1 && claves[0] === campo && cuerpo[campo] === false;
  });

/**
 * @description Qué excepción es un middleware, si salió de esta fábrica. Sirve para
 * que el inventario de rutas verifique las rutas reales.
 * @param {Function} middleware - Un middleware cualquiera.
 * @returns {string|null} La descripción, o null.
 */
const excepcionDe = (middleware) => fabricadas.get(middleware) ?? null;

module.exports = { salvoSoloStock, salvoDesactivar, excepcionDe };
