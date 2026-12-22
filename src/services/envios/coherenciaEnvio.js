/**
 * Invariante de cómo se guarda la entrega de un pedido (claude/diseno-e1-tienda-correo.md,
 * D5; condición del mentor en la revisión del PR 2).
 *
 * Desde el envío por Correo, `metodo_entrega = envio` con `zona_envio_id` en null es un
 * pedido legítimo. Antes, «sin zona» quería decir «retiro»: cualquier lugar que
 * interprete ese null a la vieja usanza (recotizar un pedido guardado, un informe)
 * podría tratar un envío por Correo como un retiro gratis. Por eso la combinación se
 * exige de forma explícita antes de guardar:
 *
 * - `envio`: con zona y origen `zona`, **o** sin zona y origen `correo`.
 * - `retiro` y `en_mano`: sin zona y sin origen.
 *
 * Cualquier otra combinación es un error nuestro: ENVIO_INCOHERENTE, que no está en el
 * mapa de errores HTTP (500 y al log), y el pedido no se guarda.
 */

/**
 * @description Exige que método, zona y origen del envío sean una combinación válida.
 * @param {{metodoEntrega: string, zonaEnvioId: number|null|undefined,
 *   envioOrigen: string|null|undefined}} entrega - Lo que se va a guardar.
 * @returns {void}
 * @throws {Error} ENVIO_INCOHERENTE.
 */
const exigirEnvioCoherente = ({ metodoEntrega, zonaEnvioId, envioOrigen }) => {
  const conZona = zonaEnvioId !== null && zonaEnvioId !== undefined;
  const origen = envioOrigen ?? null;

  let valida = false;
  if (metodoEntrega === "envio") {
    valida = (conZona && origen === "zona") || (!conZona && origen === "correo");
  } else if (metodoEntrega === "retiro" || metodoEntrega === "en_mano") {
    valida = !conZona && origen === null;
  }
  if (!valida) throw new Error("ENVIO_INCOHERENTE");
};

module.exports = { exigirEnvioCoherente };
