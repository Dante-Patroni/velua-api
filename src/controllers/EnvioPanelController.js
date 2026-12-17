const { matchedData } = require("express-validator");

const { manejarErrorHttp } = require("../middlewares/errorMapper");

/**
 * @description Controlador de la cotización de envíos desde el panel (E1a-1).
 */
class EnvioPanelController {
  /**
   * @description Inicializa el controlador.
   * @param {Object} servicio - Instancia de CotizacionCorreoService.
   */
  constructor(servicio) {
    this.servicio = servicio;
  }

  /**
   * @description Cotiza un envío. Lee el cuerpo con matchedData: solo lo validado
   * llega al servicio. Solo lectura.
   * @param {import("express").Request} req - Request validada.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  cotizar = async (req, res) => {
    try {
      const datos = matchedData(req, { locations: ["body"] });
      res.status(200).json(await this.servicio.cotizar(datos));
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };
}

module.exports = EnvioPanelController;
