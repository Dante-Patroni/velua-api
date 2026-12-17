/**
 * @description Lee la configuración de varios sets para venderlos (H8-2): cada parte
 * con su cantidad y su lista. Una sola consulta, la misma para la cotización y el
 * checkout.
 *
 * **En el checkout lee con `FOR SHARE`** (`bloquear`). Corre después del FOR UPDATE
 * de las variantes, y un cambio de configuración bloquea la misma fila del set
 * (SequelizeComboRepository): cuando el checkout pasa, el cambio ya confirmó. Pero
 * en REPEATABLE READ eso no alcanza con una lectura común: ve la foto de la primera
 * lectura común de la transacción, que en el checkout por transferencia es el
 * conteo del cupo, **antes** del bloqueo. Una lectura bloqueante lee el último
 * commit (revisión del #137; lo prueba scripts/probar-venta-sets.js, paso 8).
 * @param {import("sequelize").Sequelize} sequelize - Conexión.
 * @param {number[]} ids - Variantes de los sets.
 * @param {Object} [opciones] - Cómo leer.
 * @param {import("sequelize").Transaction} [opciones.transaction] - Transacción, si hay.
 * @param {boolean} [opciones.bloquear=false] - Leer con FOR SHARE. Exige transacción.
 * @returns {Promise<Map<number, Array<{id: number, nombre: string, cantidad: number,
 *   opciones: Set<number>}>>>} Las partes de cada set, en orden. Un set sin partes no
 *   aparece.
 */
const leerPartesDeSets = async (sequelize, ids, { transaction, bloquear = false } = {}) => {
  if (typeof bloquear !== "boolean" || (bloquear && !transaction)) {
    throw new Error("OPCION_INVALIDA");
  }
  const porSet = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return porSet;

  const filas = await sequelize.query(
    `SELECT cp.id, cp.combo_variante_id AS setId, cp.nombre, cp.cantidad,
            co.componente_variante_id AS opcion
       FROM combo_partes cp
       JOIN combo_opciones co ON co.parte_id = cp.id
      WHERE cp.combo_variante_id IN (:ids)
      ORDER BY cp.combo_variante_id, cp.orden, co.componente_variante_id
      ${bloquear ? "FOR SHARE" : ""}`,
    { type: sequelize.QueryTypes.SELECT, replacements: { ids }, transaction }
  );

  const porParte = new Map();
  for (const f of filas) {
    if (!porParte.has(f.id)) {
      const parte = { id: f.id, nombre: f.nombre, cantidad: f.cantidad, opciones: new Set() };
      porParte.set(f.id, parte);
      if (!porSet.has(f.setId)) porSet.set(f.setId, []);
      porSet.get(f.setId).push(parte);
    }
    porParte.get(f.id).opciones.add(f.opcion);
  }
  return porSet;
};

module.exports = { leerPartesDeSets };
