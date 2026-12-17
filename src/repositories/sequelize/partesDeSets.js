/**
 * @description Lee la configuración de varios sets para venderlos (H8-2): cada parte
 * con su cantidad y su lista. Una sola consulta, la misma para la cotización y el
 * checkout. En el checkout corre después del FOR UPDATE de las variantes: un cambio
 * de configuración bloquea la misma fila del set (SequelizeComboRepository), así que
 * lo que se lee acá es la configuración vigente al vender.
 * @param {import("sequelize").Sequelize} sequelize - Conexión.
 * @param {number[]} ids - Variantes de los sets.
 * @param {import("sequelize").Transaction} [transaction] - Transacción, si hay.
 * @returns {Promise<Map<number, Array<{id: number, nombre: string, cantidad: number,
 *   opciones: Set<number>}>>>} Las partes de cada set, en orden. Un set sin partes no
 *   aparece.
 */
const leerPartesDeSets = async (sequelize, ids, transaction) => {
  const porSet = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return porSet;

  const filas = await sequelize.query(
    `SELECT cp.id, cp.combo_variante_id AS setId, cp.nombre, cp.cantidad,
            co.componente_variante_id AS opcion
       FROM combo_partes cp
       JOIN combo_opciones co ON co.parte_id = cp.id
      WHERE cp.combo_variante_id IN (:ids)
      ORDER BY cp.combo_variante_id, cp.orden, co.componente_variante_id`,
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
