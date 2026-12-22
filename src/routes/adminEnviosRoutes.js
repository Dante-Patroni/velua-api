const express = require("express");

const db = require("../models");
const SequelizeEnvioRepository = require("../repositories/sequelize/SequelizeEnvioRepository");
const { CotizacionCorreoService } = require("../services/envios/CotizacionCorreoService");
const { obtenerClienteDelPanel } = require("../services/envios/clienteCompartido");
const EnvioPanelController = require("../controllers/EnvioPanelController");
const { proteger } = require("../middlewares/proteger");
const { limitadorCotizacionEnvio } = require("../middlewares/rateLimitMiddleware");
const { validarCotizacionEnvio } = require("../validators/cotizacionEnvio");
const { PERMISOS } = require("../config/permisos");

const router = express.Router();

const controller = new EnvioPanelController(
  new CotizacionCorreoService({
    repositorio: new SequelizeEnvioRepository(db),
    // El cliente compartido, gastando del canal del panel (C3): el tope que llena la
    // tienda no deja a la dueña sin cotizar.
    cliente: obtenerClienteDelPanel(),
  })
);

/**
 * @openapi
 * /admin/envios/cotizacion:
 *   post:
 *     tags: [Admin - Envios]
 *     summary: Cotizar un envío con el Correo
 *     description: >
 *       Solo el admin (VENTAS_REGISTRAR). Con los productos y el CP, calcula la caja y
 *       el peso (de la base, nunca del navegador) y pide al Correo el precio del
 *       Clásico a domicilio y a sucursal. **No crea ni guarda nada.**
 *
 *
 *       Si no se puede cotizar (Correo apagado, sin peso cargado, el pedido no entra en
 *       una caja, el Correo no responde), 200 con disponible false y el motivo: nunca
 *       un precio supuesto. 30 cotizaciones cada 15 minutos por usuario.
 *     security:
 *       - cookieAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [items, cp]
 *             properties:
 *               items:
 *                 type: array
 *                 minItems: 1
 *                 maxItems: 30
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   required: [varianteId, cantidad]
 *                   properties:
 *                     varianteId: { type: integer, minimum: 1 }
 *                     cantidad: { type: integer, minimum: 1, maximum: 999 }
 *               cp:
 *                 type: string
 *                 pattern: '^\d{4}$'
 *                 example: "5800"
 *               cajaMinimaGrande:
 *                 type: boolean
 *                 description: >
 *                   Usa la caja grande. Solo puede agrandar la caja, nunca achicarla.
 *                   Un set ya va solo a la caja grande (el servidor sabe qué es un set):
 *                   este campo queda hasta sacarlo junto con la pantalla del panel.
 *     responses:
 *       200:
 *         description: Cotización, o por qué no se pudo cotizar
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [disponible, motivo, paquete, tarifas, validoHasta, avisos]
 *               properties:
 *                 disponible: { type: boolean }
 *                 motivo:
 *                   type: string
 *                   nullable: true
 *                   description: >
 *                     Con disponible false: DESHABILITADO, PESO_INVALIDO, NO_ENTRA,
 *                     EXCEDE_LIMITES, SIN_TARIFA, CREDENCIAL_RECHAZADA, TIMEOUT, RED,
 *                     RESPUESTA_INVALIDA, ERROR_CORREO, HTTP_ y el código, o
 *                     TOPE_LLENO (se usó todo el tope de llamadas al Correo del minuto).
 *                 paquete:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     caja: { type: string, example: grande }
 *                     pesoGramos: { type: integer }
 *                     altoCm: { type: integer }
 *                     anchoCm: { type: integer }
 *                     largoCm: { type: integer }
 *                 tarifas:
 *                   type: object
 *                   nullable: true
 *                   properties:
 *                     domicilio: { $ref: '#/components/schemas/TarifaEnvio' }
 *                     sucursal: { $ref: '#/components/schemas/TarifaEnvio' }
 *                 validoHasta: { type: string, format: date-time, nullable: true }
 *                 avisos:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       varianteId: { type: integer }
 *                       codigo:
 *                         type: string
 *                         enum: [NO_SE_VENDE, SIN_PESO]
 *       400:
 *         description: DATOS_INVALIDOS (con el campo), también si viene un campo de más.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       429:
 *         description: LIMITE_SUPERADO
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 * components:
 *   schemas:
 *     TarifaEnvio:
 *       type: object
 *       nullable: true
 *       properties:
 *         precio: { type: string, example: "5754.00" }
 *         demoraMinDias: { type: integer }
 *         demoraMaxDias: { type: integer }
 */
router.post(
  "/admin/envios/cotizacion",
  proteger(PERMISOS.VENTAS_REGISTRAR),
  limitadorCotizacionEnvio,
  validarCotizacionEnvio,
  controller.cotizar
);

module.exports = router;
