const { aCentavos, aImporte } = require("../../utils/dinero");

/**
 * Qué cambios del catálogo se registran y cómo (claude/diseno-permiso-precios.md,
 * P5, P8 y P9). Lógica pura: el repositorio la usa adentro de la transacción, con
 * la variante o el producto bloqueados, así el «antes» es el real.
 *
 * Se compara **ya normalizado** (P9): el precio en centavos y el peso como entero.
 * Así "100" y "100.00" no cuentan como un cambio, y un redondeo en coma flotante
 * no inventa uno. Se registra solo lo que cambió de verdad, y todo lo que cambió.
 */

/**
 * @description Normaliza un importe a su forma canónica ("7650.00") o null.
 * @param {*} valor - Importe como lo guarda o lo recibe la base.
 * @returns {string|null} Importe canónico.
 */
const importe = (valor) =>
  valor === null || valor === undefined ? null : aImporte(aCentavos(valor));

/**
 * @description Normaliza un peso a texto entero, o null.
 * @param {*} valor - Peso en gramos.
 * @returns {string|null} Peso canónico.
 */
const peso = (valor) =>
  valor === null || valor === undefined ? null : String(Math.trunc(Number(valor)));

/**
 * @description Normaliza un estado (MySQL devuelve 0/1) a "true"/"false".
 * @param {*} valor - Estado.
 * @returns {string|null} Estado canónico.
 */
const estado = (valor) => (valor === null || valor === undefined ? null : String(Boolean(valor)));

/** Campos de la variante que se registran: atributo del modelo → campo del registro. */
const CAMPOS_VARIANTE = Object.freeze([
  Object.freeze({ atributo: "precio", campo: "precio", normalizar: importe }),
  Object.freeze({ atributo: "precioAnterior", campo: "precio_anterior", normalizar: importe }),
  Object.freeze({ atributo: "pesoGramos", campo: "peso_gramos", normalizar: peso }),
  Object.freeze({ atributo: "activa", campo: "activa", normalizar: estado }),
]);

/**
 * @description Filas del registro para los cambios de una variante. Solo los
 * atributos presentes en `cambios` y cuyo valor normalizado difiere del de antes.
 * En un alta, `antes` es null y se registra cada valor que no sea null.
 * @param {Object} params - Datos del cambio.
 * @param {number} params.productoId - Id del producto.
 * @param {number} params.varianteId - Id de la variante.
 * @param {Object|null} params.antes - Variante antes del cambio (null en un alta).
 * @param {Object} params.cambios - Atributos que se escriben.
 * @param {number} params.usuarioId - Usuario de la sesión.
 * @returns {Array<Object>} Filas para `cambios_catalogo`.
 */
const filasDeVariante = ({ productoId, varianteId, antes, cambios, usuarioId }) => {
  const filas = [];
  for (const { atributo, campo, normalizar } of CAMPOS_VARIANTE) {
    if (!Object.hasOwn(cambios, atributo)) continue;
    const anterior = antes ? normalizar(antes[atributo]) : null;
    const nuevo = normalizar(cambios[atributo]);
    if (anterior === nuevo) continue;
    // Un alta que nace activa no es una «reactivación»: no se registra.
    if (!antes && campo === "activa") continue;
    filas.push({
      productoId,
      varianteId,
      campo,
      valorAnterior: anterior,
      valorNuevo: nuevo,
      usuarioId,
    });
  }
  return filas;
};

/**
 * @description Fila del registro para el cambio de estado de un producto, o
 * ninguna si el estado no cambió.
 * @param {Object} params - Datos del cambio.
 * @param {number} params.productoId - Id del producto.
 * @param {*} params.activoAntes - Estado anterior.
 * @param {boolean} params.activo - Estado nuevo.
 * @param {number} params.usuarioId - Usuario de la sesión.
 * @returns {Array<Object>} Cero o una fila.
 */
const filasDeProducto = ({ productoId, activoAntes, activo, usuarioId }) => {
  const anterior = estado(activoAntes);
  const nuevo = estado(activo);
  if (anterior === nuevo) return [];
  return [
    {
      productoId,
      varianteId: null,
      campo: "producto_activo",
      valorAnterior: anterior,
      valorNuevo: nuevo,
      usuarioId,
    },
  ];
};

/**
 * @description Todas las opciones de un set, sin importar la parte.
 * @param {Array<{opciones: number[]}>} partes - Partes del set.
 * @returns {Set<number>} Ids de las opciones.
 */
const opcionesDeSet = (partes) => new Set(partes.flatMap((p) => p.opciones));

/**
 * @description Total de unidades que entran en un set (la suma de lo que se elige
 * en cada parte).
 * @param {Array<{cantidad: number}>} partes - Partes del set.
 * @returns {number} Unidades.
 */
const unidadesDeSet = (partes) => partes.reduce((total, p) => total + p.cantidad, 0);

/**
 * @description Filas del registro para un cambio de configuración de un set (H8,
 * C11). Lo que importa para el precio: qué productos se pueden elegir y cuántas
 * unidades entran por el mismo importe. Una fila por opción que entra (antes null)
 * o sale (después null), comparando todas las partes juntas; y una fila si cambió
 * el total de unidades. El nombre de una parte no se registra: no cambia el precio.
 * @param {Object} params - Datos del cambio.
 * @param {number} params.productoId - Id del producto del set.
 * @param {number} params.varianteId - Id de la variante del set.
 * @param {Array<{cantidad: number, opciones: number[]}>} params.antes - Partes guardadas.
 * @param {Array<{cantidad: number, opciones: number[]}>} params.despues - Partes nuevas.
 * @param {number} params.usuarioId - Usuario de la sesión.
 * @returns {Array<Object>} Filas para `cambios_catalogo`.
 */
const filasDeSet = ({ productoId, varianteId, antes, despues, usuarioId }) => {
  const base = { productoId, varianteId, usuarioId };
  /**
   * @description Una fila del registro de este set.
   * @param {string} campo - combo_opcion o combo_unidades.
   * @param {string|null} valorAnterior - Antes.
   * @param {string|null} valorNuevo - Después.
   * @returns {Object} La fila.
   */
  const fila = (campo, valorAnterior, valorNuevo) => ({
    ...base,
    campo,
    valorAnterior,
    valorNuevo,
  });

  const opcionesAntes = opcionesDeSet(antes);
  const opcionesDespues = opcionesDeSet(despues);
  const filas = [];
  for (const id of [...new Set([...opcionesAntes, ...opcionesDespues])].sort((a, b) => a - b)) {
    const estaba = opcionesAntes.has(id);
    const esta = opcionesDespues.has(id);
    if (estaba && !esta) filas.push(fila("combo_opcion", String(id), null));
    if (!estaba && esta) filas.push(fila("combo_opcion", null, String(id)));
  }
  const unidadesAntes = unidadesDeSet(antes);
  const unidadesDespues = unidadesDeSet(despues);
  if (unidadesAntes !== unidadesDespues) {
    filas.push(fila("combo_unidades", String(unidadesAntes), String(unidadesDespues)));
  }
  return filas;
};

module.exports = { filasDeVariante, filasDeProducto, filasDeSet, CAMPOS_VARIANTE };
