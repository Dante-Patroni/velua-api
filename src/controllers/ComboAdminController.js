const { matchedData } = require("express-validator");

const { manejarErrorHttp } = require("../middlewares/errorMapper");

/**
 * @description Controlador de la configuración de sets (H8-1).
 */
class ComboAdminController {
  /**
   * @description Inicializa el controlador.
   * @param {Object} servicio - Instancia de ComboAdminService.
   */
  constructor(servicio) {
    this.servicio = servicio;
  }

  /**
   * @description Devuelve la configuración de un set.
   * @param {import("express").Request} req - Request validada.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  obtener = async (req, res) => {
    try {
      const { id, varianteId } = matchedData(req, { locations: ["params"] });
      res.status(200).json(await this.servicio.obtener(id, varianteId));
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Reemplaza la configuración de un set. El usuario sale de la sesión.
   * @param {import("express").Request} req - Request validada.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  reemplazar = async (req, res) => {
    try {
      const { id, varianteId } = matchedData(req, { locations: ["params"] });
      const { partes } = matchedData(req, { locations: ["body"] });
      res
        .status(200)
        .json(
          await this.servicio.reemplazar(id, varianteId, partes, { usuarioId: req.usuario.id })
        );
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };
}

module.exports = ComboAdminController;
