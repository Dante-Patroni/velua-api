/**
 * Una zona de envío atada a códigos postales (claude/diseno-e1-tienda-correo.md, D9,
 * condición C1 del mentor, 22/12).
 *
 * La zona la elige la clienta y la dirección la escribe ella: sin este control, se
 * elige «Río Cuarto» ($0) y se pone una dirección de Salta. La regla:
 *
 * - Una zona con `cpsPermitidos` solo acepta direcciones con uno de esos CP.
 * - **Una zona gratis tiene que tener la lista.** Si una zona de costo 0 no la tiene
 *   (la migración no corrió, o alguien carga una zona nueva), no cubre ningún CP:
 *   falla cerrado, y el error se ve en el primer pedido en vez de regalar envíos.
 * - Una lista mal escrita (un CP que no son 4 dígitos) tampoco cubre ningún CP.
 *
 * Lógica pura, sin base ni red.
 */

const CP_NUMERICO = /^\d{4}$/;
// CPA: letra de provincia, 4 dígitos y 3 letras (B1842ZAB). Se usan los 4 dígitos.
const CPA = /^[A-Z](\d{4})[A-Z]{3}$/;

/**
 * @description Lleva un código postal escrito por la clienta a sus 4 dígitos.
 * @param {unknown} cp - Lo que llegó en la dirección.
 * @returns {string|null} Los 4 dígitos, o null si no tiene una forma conocida.
 */
const normalizarCp = (cp) => {
  if (typeof cp !== "string") return null;
  const limpio = cp.trim().toUpperCase();
  if (CP_NUMERICO.test(limpio)) return limpio;
  const cpa = CPA.exec(limpio);
  return cpa ? cpa[1] : null;
};

/**
 * @description Lee la lista de CP de una zona.
 * @param {string|null|undefined} texto - `cps_permitidos` tal como está en la base:
 *   CP de 4 dígitos separados por comas.
 * @returns {{sinLista: boolean, cps: Set<string>}} `sinLista` si la zona no tiene
 *   lista; si la lista tiene algo mal escrito, `cps` vacío (no cubre ninguno).
 */
const leerCps = (texto) => {
  if (texto === null || texto === undefined) return { sinLista: true, cps: new Set() };
  if (typeof texto !== "string") return { sinLista: false, cps: new Set() };
  const partes = texto.split(",").map((p) => p.trim());
  if (partes.length === 0 || partes.some((p) => !CP_NUMERICO.test(p))) {
    return { sinLista: false, cps: new Set() };
  }
  return { sinLista: false, cps: new Set(partes) };
};

/**
 * @description Si una zona llega al código postal de una dirección.
 * @param {{costo: string, cpsPermitidos?: string|null}|null} zona - Zona ya buscada en
 *   la base; null si no se buscó (no cubre nada).
 * @param {unknown} cp - Código postal de la dirección.
 * @returns {boolean} true si se puede usar la zona con ese CP.
 */
const zonaCubreCp = (zona, cp) => {
  if (!zona) return false;
  const { sinLista, cps } = leerCps(zona.cpsPermitidos);
  if (sinLista) {
    // Una zona paga sin lista cubre todo el país, como hasta hoy. Una gratis, nada.
    return Number(zona.costo) > 0;
  }
  const normalizado = normalizarCp(cp);
  return normalizado !== null && cps.has(normalizado);
};

module.exports = { zonaCubreCp, normalizarCp, leerCps };
