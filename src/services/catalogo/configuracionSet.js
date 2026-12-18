/**
 * Reglas de la configuración de un set (H8-1, claude/diseno-h8-combos.md). Lógica
 * pura: el repositorio la llama adentro de la transacción, con las variantes ya
 * bloqueadas, así lo que se valida es lo que se guarda.
 *
 * Lo que garantiza:
 * - **C12:** un set no puede estar adentro de otro set. Ni como opción (la opción no
 *   puede ser un set), ni al revés (una variante que está en la lista de otro set
 *   no puede convertirse en set). Tampoco puede ser opción de sí mismo.
 * - **C17:** cada parte tiene al menos una opción. Una parte vacía no se guarda.
 * - **K7 y C6 al configurar:** cada opción existe y se vende hoy (activa, producto
 *   publicado, categoría visible). La lista copiada de una categoría pasa por acá
 *   igual que una cargada a mano: el panel arma la lista, la API la valida.
 * - Topes: hasta 5 partes, 1 a 10 por parte, 1 a 50 opciones por parte, sin repetir.
 *
 * El precio del set no depende de lo elegido: la lista es lo único que limita qué
 * se entrega por ese importe (C1). Por eso configurar es de admin (CATALOGO_EDITAR)
 * y queda registrado (C11).
 */

const LIMITES_SET = Object.freeze({
  partes: 5,
  cantidadPorParte: 10,
  opcionesPorParte: 50,
  largoNombre: 60,
});

/**
 * @description Error de datos con el detalle, como el resto de la API.
 * @param {string} mensaje - Qué está mal, para la dueña.
 * @returns {Error} DATOS_INVALIDOS con `details.partes`.
 */
const invalido = (mensaje) =>
  Object.assign(new Error("DATOS_INVALIDOS"), { details: { partes: mensaje } });

/**
 * @description DATOS_INVALIDOS por una opción en particular: además del mensaje,
 * dice cuál es y por qué, para que el panel la marque en la lista (revisión del
 * mentor, diseño del panel de sets). Los valores de `details` son texto, como en el
 * resto de la API.
 * @param {string} mensaje - Mensaje para la dueña.
 * @param {*} varianteId - Id de la opción que falló.
 * @param {string} codigo - Motivo: OPCION_ES_EL_SET, OPCION_INEXISTENTE,
 *   OPCION_ES_SET u OPCION_NO_SE_VENDE.
 * @returns {Error} El error.
 */
const invalidoOpcion = (mensaje, varianteId, codigo) =>
  Object.assign(new Error("DATOS_INVALIDOS"), {
    details: { partes: mensaje, opcion: String(varianteId), motivoOpcion: codigo },
  });

/**
 * @description Indica si una variante se vende hoy: activa, con el producto
 * publicado y la categoría visible. Estricto: solo `true` cuenta.
 * @param {{activa: *, productoActivo: *, categoriaVisible: *}} variante - Datos leídos.
 * @returns {boolean} true si se vende.
 */
const seVende = (variante) =>
  variante.activa === true &&
  variante.productoActivo === true &&
  variante.categoriaVisible === true;

/**
 * @description Valida y normaliza la configuración que se va a guardar.
 * @param {Object} datos - Lo pedido y lo leído con las variantes bloqueadas.
 * @param {number} datos.comboVarianteId - La variante que pasa a ser (o deja de ser) set.
 * @param {Array<{nombre: string, cantidad: number, opciones: number[]}>} datos.partes -
 *   Lo pedido. Una lista vacía saca la configuración: la variante deja de ser set.
 * @param {Map<number, {activa: boolean, productoActivo: boolean, categoriaVisible: boolean,
 *   esSet: boolean}>} datos.componentes - Cada opción pedida que existe, leída en la transacción.
 * @param {boolean} datos.esOpcionDeOtroSet - true si la variante está en la lista de otro set.
 * @returns {Array<{nombre: string, cantidad: number, orden: number, opciones: number[]}>}
 *   Las partes normalizadas, con su orden y las opciones ordenadas.
 * @throws {Error} DATOS_INVALIDOS con el detalle.
 */
const validarConfiguracion = ({ comboVarianteId, partes, componentes, esOpcionDeOtroSet }) => {
  if (!Array.isArray(partes) || partes.length > LIMITES_SET.partes) {
    throw invalido(`Un set tiene hasta ${LIMITES_SET.partes} partes`);
  }
  if (partes.length > 0 && esOpcionDeOtroSet) {
    throw invalido(
      "Este producto está en la lista de otro set: un set no puede ir adentro de otro"
    );
  }

  return partes.map((parte, indice) => {
    const numero = indice + 1;
    const nombre = typeof parte?.nombre === "string" ? parte.nombre.trim() : "";
    if (nombre.length === 0 || nombre.length > LIMITES_SET.largoNombre || /\p{Cc}/u.test(nombre)) {
      throw invalido(
        `La parte ${numero} necesita un nombre de hasta ${LIMITES_SET.largoNombre} letras`
      );
    }

    const { cantidad, opciones } = parte;
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > LIMITES_SET.cantidadPorParte) {
      throw invalido(`En «${nombre}» se eligen de 1 a ${LIMITES_SET.cantidadPorParte}`);
    }
    if (
      !Array.isArray(opciones) ||
      opciones.length === 0 ||
      opciones.length > LIMITES_SET.opcionesPorParte
    ) {
      throw invalido(
        `«${nombre}» necesita de 1 a ${LIMITES_SET.opcionesPorParte} productos para elegir`
      );
    }
    if (!opciones.every((id) => Number.isInteger(id) && id > 0)) {
      throw invalido(`«${nombre}» tiene un producto inválido`);
    }
    if (new Set(opciones).size !== opciones.length) {
      throw invalido(`«${nombre}» tiene un producto repetido`);
    }

    for (const id of opciones) {
      if (id === comboVarianteId) {
        throw invalidoOpcion(
          `«${nombre}»: el set no puede ser una opción de sí mismo`,
          id,
          "OPCION_ES_EL_SET"
        );
      }
      const componente = componentes.get(id);
      if (!componente) {
        throw invalidoOpcion(
          `«${nombre}»: hay un producto que no existe`,
          id,
          "OPCION_INEXISTENTE"
        );
      }
      if (componente.esSet !== false) {
        throw invalidoOpcion(
          `«${nombre}»: un set no puede ir adentro de otro set`,
          id,
          "OPCION_ES_SET"
        );
      }
      if (!seVende(componente)) {
        throw invalidoOpcion(
          `«${nombre}»: hay un producto que no está a la venta`,
          id,
          "OPCION_NO_SE_VENDE"
        );
      }
    }

    return { nombre, cantidad, orden: numero, opciones: [...opciones].sort((a, b) => a - b) };
  });
};

module.exports = { validarConfiguracion, seVende, LIMITES_SET };
