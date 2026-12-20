const { literal } = require("sequelize");

/**
 * @description Alias de la tabla de categorías con los que se usan `padreActivo` y
 * `categoriaVisible`: `Categoria` cuando la consulta parte de las categorías y
 * `categoria` cuando la categoría es un include del producto. Es una lista cerrada
 * porque el alias va dentro de un `literal`, sin escape: un identificador que no
 * está acá no se interpola nunca.
 */
const ALIAS_CATEGORIA = Object.freeze(["Categoria", "categoria"]);

/**
 * @description Alias de la tabla de productos con los que se usa
 * `sqlCategoriaVisibleDeProducto`: `producto` cuando el producto es un include de la
 * variante (cotización) y `pr` en la consulta del checkout. Lista cerrada, por el
 * mismo motivo que `ALIAS_CATEGORIA`.
 */
const ALIAS_PRODUCTO = Object.freeze(["producto", "pr"]);

/**
 * @description Alias de la tabla de variantes con los que se usa `sqlEsSet`:
 * `Variante` cuando la consulta parte de las variantes con el ORM, `v` en el SQL a
 * mano, y `variantes` cuando vienen incluidas en un producto (la ficha del panel).
 * Lista cerrada, por el mismo motivo que `ALIAS_CATEGORIA`.
 */
const ALIAS_VARIANTE = Object.freeze(["Variante", "v", "variantes"]);

/**
 * @description Alias de la tabla de pedidos con los que se usa `sqlPedidoInconsistente`.
 */
const ALIAS_PEDIDO = Object.freeze(["Pedido"]);

/**
 * @description Corta si el alias no está en la lista. Compara con `includes`, que
 * no convierte tipos: un objeto con `toString` o un array con el alias no pasan.
 * @param {*} alias - Alias recibido.
 * @param {ReadonlyArray<string>} permitidos - Lista cerrada.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista.
 */
const exigirAlias = (alias, permitidos) => {
  if (!permitidos.includes(alias)) {
    throw new Error("ALIAS_NO_PERMITIDO");
  }
};

/**
 * @description SQL de «la categoría padre, si existe, está activa». Uso interno:
 * quien la llama ya validó el alias o usa uno fijo.
 * @param {string} alias - Alias de la tabla de categorías.
 * @returns {string} Condición SQL.
 */
const sqlPadreActivo = (alias) =>
  `(\`${alias}\`.\`padre_id\` IS NULL OR EXISTS (` +
  `SELECT 1 FROM categorias p WHERE p.id = \`${alias}\`.\`padre_id\` AND p.activa = 1))`;

/**
 * @description SQL de la regla «categoría visible»: activa, y con el padre activo
 * si tiene. Es **la** regla: el catálogo la usa para mostrar y el checkout para
 * vender, así que no pueden dejar de coincidir.
 *
 * **Supone dos niveles como máximo** (categoría y su padre): lo impone
 * `CategoriaAdminService#validarPadre`, que rechaza un tercer nivel con
 * `CATEGORIA_PADRE_INVALIDA`. Si algún día se permite un tercero, esta regla es el
 * único lugar que hay que cambiar.
 *
 * Uso interno: quien la llama ya validó el alias o usa uno fijo.
 * @param {string} alias - Alias de la tabla de categorías.
 * @returns {string} Condición SQL, que vale 1 o 0.
 */
const sqlCategoriaVisible = (alias) => `(\`${alias}\`.\`activa\` = 1 AND ${sqlPadreActivo(alias)})`;

/**
 * @description Condición que exige que la categoría padre, si existe, esté activa.
 *
 * Desactivar una categoría oculta todo lo que cuelga de ella: sus productos y
 * también sus hijas, con los productos de cada una. Sin esta condición, apagar
 * "Jabones" dejaría visibles sus tres colecciones.
 *
 * Falla cerrado: el alias se interpola en SQL, así que solo se aceptan los de
 * `ALIAS_CATEGORIA`. Hoy todas las llamadas usan esos textos fijos; la lista
 * evita que un cambio futuro pase un alias armado con datos de la request.
 *
 * @param {string} alias - Alias de la tabla de categorías en la consulta.
 * @returns {Object} Literal de Sequelize para usar dentro de un where.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista.
 */
const padreActivo = (alias) => {
  exigirAlias(alias, ALIAS_CATEGORIA);
  return literal(sqlPadreActivo(alias));
};

/**
 * @description Condición «la categoría está visible» (activa y con el padre
 * activo), para el where de una consulta que tiene la categoría con ese alias. Es
 * la que usa el catálogo.
 * @param {string} alias - Alias de la tabla de categorías en la consulta.
 * @returns {Object} Literal de Sequelize para usar dentro de un where.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista.
 */
const categoriaVisible = (alias) => {
  exigirAlias(alias, ALIAS_CATEGORIA);
  return literal(sqlCategoriaVisible(alias));
};

/**
 * @description Expresión SQL que vale 1 si la categoría del producto está visible
 * y 0 en cualquier otro caso, para leerla como columna en el checkout.
 *
 * El `COALESCE(..., 0)` hace que una categoría que no existe dé 0, no NULL: «no
 * está» es un bloqueo, no un dato que falta. El repositorio la convierte con
 * `=== 1`, y el cotizador exige un booleano.
 *
 * @param {string} aliasProducto - Alias de la tabla de productos en la consulta.
 * @returns {string} Expresión SQL.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista.
 */
const sqlCategoriaVisibleDeProducto = (aliasProducto) => {
  exigirAlias(aliasProducto, ALIAS_PRODUCTO);
  return (
    `COALESCE((SELECT ${sqlCategoriaVisible("cv")} FROM categorias \`cv\` ` +
    `WHERE \`cv\`.\`id\` = \`${aliasProducto}\`.\`categoria_id\`), 0)`
  );
};

/**
 * @description Expresión SQL que vale 1 si la variante es un **set** (tiene al
 * menos una parte a elegir) y 0 si no (claude/diseno-h8-combos.md). Es **la**
 * regla: el cotizador, el checkout, el catálogo y la configuración de sets la
 * usan, y ningún otro código deduce si algo es un set por su cuenta.
 *
 * El repositorio la convierte con `booleanoDeMysql`, y el cotizador exige un booleano.
 *
 * **`bloquear`, en el checkout:** la subconsulta lee con `FOR SHARE`. En REPEATABLE
 * READ, una lectura común ve la foto de la primera lectura común de la transacción,
 * aunque llegue después de un `FOR UPDATE`: si la variante se convirtió en set
 * mientras el checkout esperaba el bloqueo, la foto no lo muestra. Una lectura
 * bloqueante lee el último commit (revisión del #137). El `FOR SHARE` va en la
 * subconsulta porque el de la consulta de afuera no bloquea las tablas de adentro.
 *
 * @param {string} aliasVariante - Alias de la tabla de variantes en la consulta.
 * @param {Object} [opciones] - Cómo leer.
 * @param {boolean} [opciones.bloquear=false] - Leer con FOR SHARE (solo dentro de
 *   una transacción).
 * @returns {string} Expresión SQL.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista, u
 *   OPCION_INVALIDA si `bloquear` no es un booleano.
 */
const sqlEsSet = (aliasVariante, { bloquear = false } = {}) => {
  exigirAlias(aliasVariante, ALIAS_VARIANTE);
  if (typeof bloquear !== "boolean") throw new Error("OPCION_INVALIDA");
  return (
    "EXISTS (SELECT 1 FROM combo_partes `cpe` " +
    `WHERE \`cpe\`.\`combo_variante_id\` = \`${aliasVariante}\`.\`id\`` +
    `${bloquear ? " FOR SHARE" : ""})`
  );
};

/**
 * @description Expresión SQL que vale 1 si el pedido tiene **algún** ítem mal
 * guardado y 0 si no. Es el par en SQL de `esItemInconsistente`
 * (services/sets/itemsDelPedido.js): un set sin nada elegido, un ítem común con
 * elegidos, o `es_combo` que no es 0 ni 1. `scripts/probar-pedido-inconsistente.js`
 * comprueba contra MySQL que las dos digan lo mismo en cada caso (P7).
 * @param {string} aliasPedido - Alias de la tabla de pedidos en la consulta.
 * @returns {string} Expresión SQL.
 * @throws {Error} ALIAS_NO_PERMITIDO si el alias no está en la lista.
 */
const sqlPedidoInconsistente = (aliasPedido) => {
  exigirAlias(aliasPedido, ALIAS_PEDIDO);
  return (
    "EXISTS (SELECT 1 FROM pedido_items `pin` " +
    `WHERE \`pin\`.\`pedido_id\` = \`${aliasPedido}\`.\`id\` AND (` +
    "`pin`.`es_combo` IS NULL OR `pin`.`es_combo` NOT IN (0, 1) OR " +
    "(`pin`.`es_combo` = 1) <> EXISTS (SELECT 1 FROM pedido_item_componentes `pic` " +
    "WHERE `pic`.`pedido_item_id` = `pin`.`id`)))"
  );
};

/**
 * @description Convierte un booleano leído de MySQL **solo si es un valor conocido**:
 * `1` → true y `0` → false. Cualquier otra cosa (`"1"`, `null`, `true`, `undefined`)
 * da `undefined`, y quien lo usa tiene que cortar. Para los datos donde `false`
 * **habilita** algo (como `esSet`: «no es set» deja vender sin elegir), un `=== 1`
 * fallaría abierto ante un valor inesperado (revisión del #136).
 * @param {*} valor - Valor de la base.
 * @returns {boolean|undefined} true, false, o undefined si no es 1 ni 0.
 */
const booleanoDeMysql = (valor) => {
  if (valor === 1) return true;
  if (valor === 0) return false;
  return undefined;
};

/**
 * @description Escapa los comodines del `LIKE` de MySQL (`%` y `_`) y la barra
 * invertida, que es su carácter de escape. Sequelize ya escapa el valor contra
 * la inyección (comillas), pero no los comodines: sin esto, buscar `%` devuelve
 * todo y `_` coincide con cualquier carácter.
 *
 * Supone, como todo el escape de Sequelize en MySQL, que el servidor no usa
 * `NO_BACKSLASH_ESCAPES` en `sql_mode` (el modo por defecto no lo incluye). Con
 * ese modo la barra invertida deja de escapar, y no solo fallarían estas
 * búsquedas: las comillas que Sequelize escapa como `\'` cerrarían el texto en
 * cualquier consulta de la API, también en los `replacements`. Es una condición
 * de toda la API, no de esta función.
 *
 * @param {string} texto - Texto que escribió la persona.
 * @returns {string} El texto con `\`, `%` y `_` escapados.
 */
const escaparLike = (texto) => String(texto).replace(/[\\%_]/g, "\\$&");

/**
 * @description Patrón de `LIKE` para "contiene este texto", con los comodines
 * del texto escapados.
 * @param {string} texto - Texto que escribió la persona.
 * @returns {string} `%<texto escapado>%`.
 */
const contiene = (texto) => `%${escaparLike(texto)}%`;

module.exports = {
  ALIAS_CATEGORIA,
  ALIAS_PRODUCTO,
  ALIAS_VARIANTE,
  ALIAS_PEDIDO,
  sqlEsSet,
  sqlPedidoInconsistente,
  booleanoDeMysql,
  padreActivo,
  categoriaVisible,
  sqlCategoriaVisibleDeProducto,
  escaparLike,
  contiene,
};
