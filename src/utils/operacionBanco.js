/**
 * Número de operación del banco con el que la dueña confirma una transferencia
 * (threat model de pagos, fila 5; diseño aprobado por el mentor el 01/12).
 *
 * El índice único de la base compara bytes, no significados: `123-456`, `123456` y
 * `000123456` son tres valores distintos para MySQL. Por eso, antes de guardarlo o
 * de buscar si ya se usó, el número pasa siempre por la misma normalización:
 *
 * 1. Se sacan los espacios, guiones y puntos ASCII (separadores que los bancos y las
 *    personas escriben distinto).
 * 2. Lo que queda tiene que ser ASCII, letras y dígitos, de 4 a 40 caracteres. Se
 *    comprueba **antes** de pasar a mayúsculas: en JavaScript, `"ı".toUpperCase()`
 *    da `"I"` y `"ß".toUpperCase()` da `"SS"`, así que una letra de otro alfabeto
 *    podría "convertirse" en una válida. Cualquier otro carácter (un dígito de ancho
 *    completo, una letra cirílica parecida, un espacio que no es ASCII) se rechaza,
 *    no se elimina.
 * 3. Se pasa a mayúsculas.
 * 4. Se sacan los ceros a la izquierda: `000123` y `123` son el mismo número. Si el
 *    banco a veces los muestra y a veces no, contarlos distinto sería una forma de
 *    esquivar el control sin querer. El costo: dos operaciones reales que solo
 *    difieran en ceros a la izquierda chocarían; es improbable y falla cerrado (la
 *    dueña ve el 409 y lo revisa).
 *
 * Supuesto (01/12/2026): **una sola cuenta bancaria** (las variables
 * `TRANSFERENCIA_*`). Con dos cuentas, dos bancos distintos podrían dar el mismo
 * número y el control bloquearía una confirmación legítima: habría que incluir la
 * cuenta en la unicidad.
 */

/** Separadores que se sacan antes de validar. Solo ASCII. */
const SEPARADORES = /[ .-]/g;

/** Lo que tiene que quedar después de sacar los separadores. Solo ASCII. */
const FORMATO = /^[A-Za-z0-9]{4,40}$/;

/**
 * @description Normaliza un número de operación del banco.
 * @param {*} valor - Lo que escribió la dueña.
 * @returns {string|null} El número normalizado, o null si no es válido.
 */
const normalizarOperacion = (valor) => {
  if (typeof valor !== "string") return null;
  const sinSeparadores = valor.replace(SEPARADORES, "");
  if (!FORMATO.test(sinSeparadores)) return null;
  const sinCeros = sinSeparadores.toUpperCase().replace(/^0+/, "");
  return sinCeros.length > 0 ? sinCeros : null;
};

module.exports = { normalizarOperacion };
