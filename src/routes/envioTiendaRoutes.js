const express = require("express");
const { query } = require("express-validator");

const EnvioTiendaController = require("../controllers/EnvioTiendaController");
const { obtenerEnvioCorreoService } = require("../services/envios/clienteCompartido");
const { PROVINCIAS } = require("../services/envios/clienteMiCorreo");
const { configEnvioTienda } = require("../config/envioTienda");
const { limitadorEnvioCorreo } = require("../middlewares/rateLimitMiddleware");
const { manejarErroresValidacion } = require("../middlewares/validacion");

const router = express.Router();

const controller = new EnvioTiendaController({
  envioCorreo: configEnvioTienda.encendido ? obtenerEnvioCorreoService() : null,
});

/**
 * @openapi
 * /envios/sucursales:
 *   get:
 *     tags: [Carrito]
 *     summary: Sucursales del Correo donde se puede retirar
 *     description: >
 *       Para el envío por Correo a sucursal. Solo sucursales activas que entregan
 *       paquetes, de la provincia pedida (código de una letra del Correo, sin I, O ni
 *       Ñ). La lista se guarda 24 horas. Comparte el límite de 20 cada 5 minutos por IP
 *       con la cotización por Correo.
 *
 *
 *       Con el envío por Correo apagado en la tienda, o si el Correo no responde, 503
 *       ENVIO_NO_DISPONIBLE con `details.motivo`.
 *     parameters:
 *       - in: query
 *         name: provincia
 *         required: true
 *         schema:
 *           type: string
 *           enum: [A, B, C, D, E, F, G, H, J, K, L, M, N, P, Q, R, S, T, U, V, W, X, Y, Z]
 *     responses:
 *       200:
 *         description: Sucursales
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [datos]
 *               properties:
 *                 datos:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/SucursalCorreo'
 *       400:
 *         description: DATOS_INVALIDOS si la provincia no es una de las 24
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         description: Demasiadas peticiones
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: ENVIO_NO_DISPONIBLE, con `details.motivo`
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: ENVIO_NO_DISPONIBLE
 *               details: { motivo: DESHABILITADO }
 */
router.get(
  "/envios/sucursales",
  limitadorEnvioCorreo,
  query("provincia").isIn(PROVINCIAS).withMessage("Elegí la provincia"),
  manejarErroresValidacion,
  controller.sucursales
);

module.exports = router;
