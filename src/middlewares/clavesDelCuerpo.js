/**
 * Claves del cuerpo que ninguna validación conoce (claude/diseno-claves-desconocidas.md).
 *
 * Hoy, una clave de más se ignora y la respuesta es 2xx: el cliente cree que guardó
 * algo que no guardó (Z1). Fase 1: se **registra** (ruta y nombre de la clave, nunca
 * el valor) sin cambiar la respuesta. Las rutas que ya pasaron la revisión se
 * vuelven **estrictas** y responden 400.
 *
 * Las claves conocidas salen de las mismas reglas de express-validator de la ruta
 * (`matchedData`): no hay una segunda lista que se pueda desincronizar.
 *
 * El nombre de la clave también es entrada de quien llama (Z6): se registra solo si
 * es un identificador simple y corto, y si no, como `<otra>`. Recordar qué ya se
 * registró tiene un tope (Z5): con claves distintas en cada request, la memoria no
 * crece más allá de ese tope.
 */
const { matchedData } = require("express-validator");

/** Identificador simple: empieza con letra, hasta 40 caracteres. Lo demás es `<otra>`. */
const NOMBRE_SIMPLE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const OTRA = "<otra>";
/** Cuántas claves de más se miran por request; si hay más, se anota `<más>`. */
const MAXIMO_POR_REQUEST = 10;
const MAS = "<más>";
/** Cuántos pares ruta y clave se recuerdan por hora, como máximo (Z5). */
const TOPE_RECORDADAS = 1000;
const VENTANA_MS = 60 * 60 * 1000;

/**
 * @description El nombre de una clave, listo para el log o la respuesta (Z6, Z7).
 * @param {string} clave - Nombre tal como llegó.
 * @returns {string} El nombre si es un identificador simple; si no, `<otra>`.
 */
const nombreSeguro = (clave) => (NOMBRE_SIMPLE.test(clave) ? clave : OTRA);

/**
 * @description Las claves de primer nivel del cuerpo que ninguna regla de la ruta
 * valida. Lo anidado (ítems, elecciones) lo revisa la validación de cada ruta.
 * @param {import("express").Request} req - Request, después de las reglas.
 * @returns {string[]} Nombres seguros, sin repetir, hasta 10 (y `<más>` si hay más).
 */
const clavesDeMas = (req) => {
  const cuerpo = req.body;
  if (cuerpo === null || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return [];
  const conocidas = new Set(
    Object.keys(
      matchedData(req, { locations: ["body"], includeOptionals: true, onlyValidData: false })
    )
  );
  const deMas = Object.keys(cuerpo).filter((clave) => !conocidas.has(clave));
  const nombres = [...new Set(deMas.slice(0, MAXIMO_POR_REQUEST).map(nombreSeguro))];
  return deMas.length > MAXIMO_POR_REQUEST ? [...nombres, MAS] : nombres;
};

/**
 * @description Crea el registro de claves de más: una línea por ruta y clave por
 * hora, con un tope de pares recordados (Z5). Pasado el tope, cuenta sin recordar y
 * escribe un resumen al empezar la hora siguiente.
 * @param {Object} [opciones] - Reloj, salida y tope.
 * @param {() => number} [opciones.ahora] - Reloj (para los tests).
 * @param {(linea: string) => void} [opciones.escribir] - Dónde escribir.
 * @param {number} [opciones.tope] - Máximo de pares recordados por hora.
 * @returns {{registrar: (ruta: string, nombres: string[]) => void, recordadas: () => number}}
 *   El registro, y cuántos pares recuerda (para los tests).
 */
const crearRegistro = ({
  ahora = () => Date.now(),
  escribir = (linea) => console.warn(linea),
  tope = TOPE_RECORDADAS,
} = {}) => {
  let desde = ahora();
  const vistas = new Set();
  let sinDetalle = 0;

  /**
   * @description Registra las claves de más de una request.
   * @param {string} ruta - Plantilla de la ruta (rutaDe).
   * @param {string[]} nombres - Nombres ya saneados.
   * @returns {void}
   */
  const registrar = (ruta, nombres) => {
    if (ahora() - desde >= VENTANA_MS) {
      if (sinDetalle > 0) {
        escribir(
          `[claves-de-mas] ${sinDetalle} claves de más sin detalle en la hora anterior (tope de ${tope})`
        );
      }
      vistas.clear();
      sinDetalle = 0;
      desde = ahora();
    }
    for (const nombre of nombres) {
      const par = `${ruta} ${nombre}`;
      if (vistas.has(par)) continue;
      if (vistas.size >= tope) {
        sinDetalle += 1;
        continue;
      }
      vistas.add(par);
      escribir(`[claves-de-mas] ${ruta}: ${nombre}`);
    }
  };

  /**
   * @description Cuántos pares ruta y clave recuerda ahora.
   * @returns {number} Cantidad.
   */
  const recordadas = () => vistas.size;

  return { registrar, recordadas };
};

const registroCompartido = crearRegistro();

/**
 * @description La ruta como plantilla (sin ids ni números de pedido): método, base y path.
 * @param {import("express").Request} req - Request.
 * @returns {string} Por ejemplo `PATCH /api/v1/admin/productos/:id`.
 */
const rutaDe = (req) => `${req.method} ${req.baseUrl ?? ""}${req.route?.path ?? "?"}`;

module.exports = {
  clavesDeMas,
  crearRegistro,
  nombreSeguro,
  registroCompartido,
  rutaDe,
  MAXIMO_POR_REQUEST,
  TOPE_RECORDADAS,
};
