const { matchedData } = require("express-validator");
const { manejarErrorHttp } = require("../middlewares/errorMapper");

/**
 * @description Error de envío por Correo no disponible, con el motivo.
 * @param {string} motivo - Código propio.
 * @returns {Error} ENVIO_NO_DISPONIBLE con `details.motivo`.
 */
const envioNoDisponible = (motivo) =>
  Object.assign(new Error("ENVIO_NO_DISPONIBLE"), { details: { motivo } });

/**
 * @description Controlador público del envío por Correo en la tienda: las sucursales
 * donde se puede retirar (E2, claude/diseno-e1-tienda-correo.md).
 */
class EnvioTiendaController {
  /**
   * @description Inicializa el controlador.
   * @param {Object} deps - Dependencias.
   * @param {{sucursales: Function}|null} deps.envioCorreo - EnvioCorreoService, o null si
   *   el envío por Correo en la tienda está apagado (D8).
   */
  constructor({ envioCorreo }) {
    this.envioCorreo = envioCorreo;
  }

  /**
   * @description Sucursales de una provincia donde se puede retirar. Solo lo que la
   * tienda muestra (T8): código, nombre, calle, número y localidad. Ni el CP ni los
   * datos de contacto de la sucursal: el CP lo usa el servidor para cotizar (M1).
   * @param {import("express").Request} req - Request con `provincia` en la query.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  sucursales = async (req, res) => {
    try {
      if (this.envioCorreo === null) throw envioNoDisponible("DESHABILITADO");
      // Express 5: lo validado se lee de matchedData, no de req.query.
      const { provincia } = matchedData(req, { locations: ["query"] });
      const resultado = await this.envioCorreo.sucursales(provincia, "tienda");
      if (!resultado.ok) throw envioNoDisponible(resultado.motivo);
      res.status(200).json({
        datos: resultado.sucursales.map((s) => ({
          codigo: s.codigo,
          nombre: s.nombre,
          calle: s.calle,
          numero: s.numero,
          localidad: s.localidad,
        })),
      });
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };
}

module.exports = EnvioTiendaController;
