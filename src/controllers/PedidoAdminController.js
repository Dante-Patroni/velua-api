const { matchedData } = require("express-validator");

const { manejarErrorHttp } = require("../middlewares/errorMapper");

/**
 * @description Controlador de los pedidos del panel: consulta y cambios de estado.
 */
class PedidoAdminController {
  /**
   * @description Inicializa el controlador inyectando los servicios.
   * @param {Object} pedidoAdminService - Instancia de PedidoAdminService.
   * @param {Object} [pedidoEstadoService] - Instancia de PedidoEstadoService.
   */
  constructor(pedidoAdminService, pedidoEstadoService) {
    this.servicio = pedidoAdminService;
    this.estados = pedidoEstadoService;
  }

  /**
   * @description Lista los pedidos con filtros y paginación ya validados.
   * @param {import("express").Request} req - Request con los filtros en la query.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  listar = async (req, res) => {
    try {
      const { estadoPago, estadoPedido, avisoVencido, pagina, limite } = matchedData(req, {
        locations: ["query"],
      });
      res.status(200).json(
        await this.servicio.listar({
          estadoPago,
          estadoPedido,
          avisoVencido: avisoVencido === "true",
          pagina,
          limite,
        })
      );
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Devuelve el detalle de un pedido.
   * @param {import("express").Request} req - Request con el id en la ruta.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  detalle = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      res.status(200).json(await this.servicio.detalle(id));
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };


  /**
   * @description Avanza la preparación de un pedido. Quién lo hace sale de la
   * sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id y el estado nuevo.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  cambiarPreparacion = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { estado, seguimiento } = matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.cambiarEstadoPreparacion(id, {
        hacia: estado,
        seguimiento: seguimiento ?? null,
        usuarioId: req.usuario.id,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Cancela a mano un pedido sin pagar. Quién lo hace sale de la
   * sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id, el motivo y la confirmación.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  cancelar = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { motivo, confirmaSinPago } = matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.cancelarManual(id, {
        motivo,
        confirmaSinPago: confirmaSinPago === true,
        usuarioId: req.usuario.id,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Resuelve una revisión de pago: saca el bloqueo de la preparación.
   * Quién lo hace sale de la sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id y el motivo.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  resolverRevisionPago = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { motivo } = matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.resolverRevisionPago(id, {
        motivo,
        usuarioId: req.usuario.id,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Registra desde el panel que la clienta avisó una transferencia,
   * por ejemplo por WhatsApp. Quién lo hace sale de la sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id del pedido.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  registrarAviso = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const resultado = await this.estados.registrarAviso(id, {
        origen: "panel",
        usuarioId: req.usuario.id,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Cambia el medio de pago de una venta en persona sin cobrar. Quién
   * lo hace sale de la sesión, nunca del body. Los importes no cambian.
   * @param {import("express").Request} req - Request con el id, el medio y la confirmación.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  cambiarMedioPago = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { medioPago, confirmaSinPago } = matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.cambiarMedioPago(id, {
        medioPago,
        confirmaSinPago: confirmaSinPago === true,
        usuarioId: req.usuario.id,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Registra el cobro en efectivo de una venta en persona pendiente.
   * Quién lo hace sale de la sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id, la confirmación y el total visto.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  registrarCobroEfectivo = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { cobroConfirmado, totalVisto } = matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.registrarCobroEfectivo(id, {
        usuarioId: req.usuario.id,
        cobroConfirmado,
        totalVisto,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };

  /**
   * @description Confirma que el dinero de una transferencia entró. Quién lo hace
   * sale de la sesión, nunca del body.
   * @param {import("express").Request} req - Request con el id y la verificación.
   * @param {import("express").Response} res - Response de Express.
   * @returns {Promise<void>}
   */
  confirmarPago = async (req, res) => {
    try {
      const { id } = matchedData(req, { locations: ["params"] });
      const { verificadoEnBanco, numeroOperacion, pagoCompartido, pedidosVistos, sumaVista } =
        matchedData(req, { locations: ["body"] });
      const resultado = await this.estados.confirmarPagoTransferencia(id, {
        usuarioId: req.usuario.id,
        verificadoEnBanco,
        numeroOperacion,
        pagoCompartido,
        pedidosVistos,
        sumaVista,
      });
      res.status(200).json(resultado);
    } catch (error) {
      manejarErrorHttp(error, res);
    }
  };
}

module.exports = PedidoAdminController;
