const express = require("express");
const { body } = require("express-validator");

const db = require("../models");
const SequelizePedidoRepository = require("../repositories/sequelize/SequelizePedidoRepository");
const { CheckoutService } = require("../services/CheckoutService");
const { Cotizador, TOPE_ITEMS } = require("../services/cotizador");
const SequelizeCotizacionRepository = require("../repositories/sequelize/SequelizeCotizacionRepository");
const { obtenerEnvioCorreoService } = require("../services/envios/clienteCompartido");
const { configEnvioTienda } = require("../config/envioTienda");
const { reglasCorreoEnPedido } = require("../validators/envioCorreo");
const PedidoController = require("../controllers/PedidoController");
const { manejarErroresValidacion } = require("../middlewares/validacion");
const { configTransferencia, cupoTransferencia } = require("../config/transferencia");
const {
  limitadorPedidos,
  limitadorAvisos,
  limitadorConsultaPedidos,
  limitadorEnvioCorreo,
} = require("../middlewares/rateLimitMiddleware");
const { procesadorPagos } = require("../pagos/procesadorCompartido");
const { configMeta } = require("../config/meta");
const { PedidoEstadoService } = require("../services/PedidoEstadoService");
const { PagoWebhookService } = require("../services/PagoWebhookService");
const pedidoRepository = new SequelizePedidoRepository(db);
const pedidoEstadoService = new PedidoEstadoService(pedidoRepository);

const configComercial = {
  umbralEnvioGratis: process.env.ENVIO_GRATIS_DESDE || null,
  descuentoTransferencia: configTransferencia.descuento,
};

const controller = new PedidoController(
  new CheckoutService(
    pedidoRepository,
    {
      ...configComercial,
      transferenciaHabilitada: configTransferencia.habilitada,
      transferenciaPendientesMax: cupoTransferencia.maximo,
      datosTransferencia: configTransferencia.datos,
      // Con la compra para Meta encendida, el pedido guarda el navegador (C13).
      guardarUserAgent: configMeta.habilitado,
      // Envío por Correo en la tienda (diseno-e1-tienda-correo.md, D8): apagado por defecto.
      envioCorreoTienda: configEnvioTienda.encendido,
    },
    undefined,
    procesadorPagos,
    undefined,
    {
      // Para el reintento de pago: aplicar un pago aprobado y marcar revisiones,
      // con el mismo armado que el webhook y el job de vencimientos
      pagoService: new PagoWebhookService({
        procesadorPagos,
        pedidoRepository,
        pedidoEstadoService,
      }),
      pedidoEstadoService,
      // Cotiza el envío por Correo antes de abrir la transacción del pedido (C2), con
      // la misma configuración comercial y el servicio compartido (caché y tope).
      cotizadorPrevio: configEnvioTienda.encendido
        ? new Cotizador(new SequelizeCotizacionRepository(db), {
            ...configComercial,
            envioCorreo: obtenerEnvioCorreoService(),
          })
        : null,
    }
  )
);

const router = express.Router();

/**
 * @description Regla de texto opcional con largo máximo.
 *
 * Los máximos son los de las columnas de la base. Si un texto los supera, MySQL lo
 * rechaza y eso sería un 500; validándolo acá es un 400 que dice qué campo sobra.
 *
 * @param {string} campo - Ruta del campo en el cuerpo.
 * @param {number} maximo - Largo máximo de la columna.
 * @returns {Object} Cadena de validación nueva.
 */
const textoOpcional = (campo, maximo) =>
  body(campo)
    .optional({ values: "null" })
    .isString()
    .trim()
    .isLength({ max: maximo })
    .withMessage(`Hasta ${maximo} caracteres`);

const validarPedido = [
  body("items")
    .isArray({ min: 1, max: TOPE_ITEMS })
    .withMessage(`El carrito admite entre 1 y ${TOPE_ITEMS} productos`),

  body("cliente.nombre")
    .isString()
    .trim()
    .isLength({ min: 2, max: 140 })
    .withMessage("Escribí tu nombre"),
  body("cliente.email")
    .isString()
    .trim()
    .isEmail()
    .withMessage("Revisá el mail")
    .isLength({ max: 180 }),
  body("cliente.telefono")
    .isString()
    .trim()
    .isLength({ min: 6, max: 40 })
    .withMessage("Escribí un teléfono de contacto"),
  textoOpcional("cliente.documento", 20),

  body("entrega.metodo")
    .isIn(["envio", "retiro", "correo"])
    .withMessage("Elegí envío, retiro o envío por Correo"),
  ...reglasCorreoEnPedido(),
  body("entrega.zonaEnvioId")
    .optional({ values: "null" })
    .isInt({ min: 1 })
    .withMessage("Zona de envío inválida")
    .toInt(),
  textoOpcional("entrega.direccion.calle", 180),
  textoOpcional("entrega.direccion.numero", 20),
  textoOpcional("entrega.direccion.extra", 120),
  textoOpcional("entrega.direccion.ciudad", 120),
  textoOpcional("entrega.direccion.provincia", 80),
  textoOpcional("entrega.direccion.cp", 20),

  body("medioPago").isIn(["mercadopago", "transferencia"]).withMessage("Elegí cómo vas a pagar"),
  body("totalEsperado")
    .isString()
    .withMessage("Falta el total que se mostró")
    .matches(/^\d{1,12}([.,]\d{1,2})?$/)
    .withMessage("Tiene que ser un importe"),
  textoOpcional("notas", 500),

  // Consentimiento del aviso de privacidad (claude/diseno-capi-meta-etapa1.md). Solo
  // el tipo da 400: `"true"` como texto no es un booleano (C14). El valor lo decide
  // el servicio, y una versión vieja o desconocida queda como «no consintió», nunca
  // un error que frene la compra (condición 1 del mentor).
  body("consentimientoMeta")
    .optional()
    .custom((v) => typeof v === "boolean")
    .withMessage("Tiene que ser true o false"),
  body("versionPrivacidad")
    .optional()
    .custom((v) => typeof v === "string")
    .withMessage("Tiene que ser texto"),

  manejarErroresValidacion,
];

/**
 * @openapi
 * /pedidos:
 *   post:
 *     tags: [Pedidos]
 *     summary: Crear un pedido
 *     description: >
 *       Convierte el carrito en un pedido con el stock apartado. Todo pasa en una
 *       transaccion: si algo falla, no queda nada.
 *
 *
 *       Es mas estricto que /cotizar: **nunca cobra algo distinto de lo que la
 *       clienta vio**. Si algo del carrito cambio (stock, producto despublicado,
 *       tope), responde CARRITO_DESACTUALIZADO. Si el total no coincide con
 *       `totalEsperado`, responde TOTAL_CAMBIO. En los dos casos el frontend tiene
 *       que volver a cotizar y mostrarle a la clienta que cambio.
 *
 *
 *       El stock queda apartado 1 hora con Mercado Pago y, con transferencia, el
 *       plazo configurado (TRANSFERENCIA_RESERVA_HORAS, 2 horas por defecto); la
 *       fecha exacta viene en expiraEn. Limitado a 10 pedidos por hora por IP: crear pedidos aparta
 *       stock, y sin limite alguien podria agotar el catalogo con pedidos falsos.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PedidoEntrada'
 *     responses:
 *       201:
 *         description: Pedido creado, con pago pendiente
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PedidoCreado'
 *       400:
 *         description: >
 *           DATOS_INVALIDOS, CARRITO_SIN_ITEMS_VALIDOS o ZONA_INVALIDA.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       409:
 *         description: >
 *           CARRITO_DESACTUALIZADO, TOTAL_CAMBIO o STOCK_INSUFICIENTE. El estado
 *           cambio desde que la clienta miro el carrito: hay que volver a cotizar.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: TOTAL_CAMBIO
 *       503:
 *         description: >
 *           PROCESADOR_NO_CONFIGURADO: se eligió Mercado Pago y no está
 *           configurado. MEDIO_PAGO_NO_DISPONIBLE: se eligió transferencia y
 *           no hay datos bancarios válidos, o ya hay en la tienda el máximo de
 *           pedidos por transferencia sin pagar (TRANSFERENCIA_PENDIENTES_MAX, 3
 *           por defecto; no dice cuántos). ENVIO_NO_DISPONIBLE: con envío por
 *           Correo, si está apagado o el Correo no cotiza (`details.motivo`; el
 *           frontend ofrece retiro). Si el motivo es del pedido (sin peso, no entra,
 *           sucursal inválida), 422. En todos los casos no se crea el pedido ni se
 *           aparta stock; con un medio de pago, el frontend ofrece el otro.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: PROCESADOR_NO_CONFIGURADO
 *       429:
 *         description: Demasiados pedidos desde la misma direccion
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: LIMITE_SUPERADO
 */
router.post("/pedidos", limitadorPedidos, limitadorEnvioCorreo, validarPedido, controller.crear);

/**
 * @openapi
 * /pedidos/{numero}:
 *   get:
 *     tags: [Pedidos]
 *     summary: Consultar el estado de un pedido
 *     description: >
 *       Publico y sin sesion: lo usa la pagina de resultado del pago. El numero es
 *       imposible de adivinar y funciona como llave, y la respuesta **no incluye
 *       ningun dato personal**: ni nombre, ni mail, ni telefono, ni direccion.
 *     parameters:
 *       - name: numero
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           example: VEL-4K7Q2X
 *     responses:
 *       200:
 *         description: Estado del pedido
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PedidoPublico'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       429:
 *         description: >
 *           Demasiadas consultas de numeros inexistentes desde la misma direccion.
 *           Solo cuentan las fallidas: consultar un pedido propio no suma.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: LIMITE_SUPERADO
 */
router.get("/pedidos/:numero", limitadorConsultaPedidos, controller.consultar);

/**
 * @openapi
 * /pedidos/{numero}/pago:
 *   post:
 *     tags: [Pedidos]
 *     summary: Generar un link de pago de Mercado Pago
 *     description: >
 *       Para un pedido de Mercado Pago con el pago pendiente o rechazado y la
 *       reserva vigente. Se usa si al crear el pedido Mercado Pago no respondio
 *       (urlPago null), o para reintentar despues de un rechazo. Publico: el numero
 *       funciona como llave. Comparte el limite de 10 por hora por IP con la
 *       creacion de pedidos.
 *
 *       Antes de dar el link consulta a Mercado Pago si el pedido ya tiene pagos:
 *       si hay uno aprobado lo registra y responde PEDIDO_YA_PAGADO, y si hay uno en
 *       curso responde PAGO_EN_PROCESO. Si no puede consultar, no da link. Reusa la
 *       preferencia del pedido mientras siga vigente, asi que dos llamadas seguidas
 *       devuelven el mismo link.
 *     parameters:
 *       - name: numero
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           example: VEL-4K7Q2X
 *     responses:
 *       200:
 *         description: Link de pago
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PagoIniciado'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (otro medio de pago, o ya aprobado o cancelado),
 *           PEDIDO_VENCIDO (la reserva vencio), PEDIDO_YA_PAGADO (Mercado Pago ya
 *           tiene un pago aprobado; el pedido queda aprobado, recargar el pedido),
 *           PAGO_EN_PROCESO (hay un pago pendiente; no ofrecer otro pago, esperar o
 *           escribir a la tienda) o PEDIDO_EN_REVISION (la tienda lo esta revisando;
 *           no ofrecer otro pago).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       502:
 *         description: >
 *           PROCESADOR_NO_DISPONIBLE. Mercado Pago no respondio, o no se pudo
 *           verificar si el pedido ya tenia un pago. Reintentar en unos minutos.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post("/pedidos/:numero/pago", limitadorPedidos, controller.iniciarPago);

/**
 * @openapi
 * /pedidos/{numero}/comprobante:
 *   post:
 *     tags: [Pedidos]
 *     summary: Avisar que se hizo la transferencia ("Ya transferí")
 *     description: >
 *       Para un pedido por transferencia con el pago pendiente o rechazado y la
 *       reserva vigente. Extiende la reserva una sola vez: el plazo configurado
 *       desde el aviso (TRANSFERENCIA_AVISO_HORAS, 24 horas por defecto; expiraEn cambia). Si vence sin que la dueña confirme el pago, el
 *       pedido no se cancela solo: espera su decisión. Un pedido sin plazo (venta en persona
 *       desde el panel) sigue sin plazo: el aviso se registra pero no le pone vencimiento. No aprueba el pago. Sin cuerpo: el comprobante se
 *       manda por WhatsApp. Publico: el numero funciona como llave. Tiene su
 *       propio limite, 20 por hora por IP, separado del de crear y pagar.
 *
 *       Repetir el aviso responde lo mismo y no cambia nada.
 *     parameters:
 *       - name: numero
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           example: VEL-4K7Q2X
 *     responses:
 *       200:
 *         description: Aviso registrado, o ya estaba registrado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AvisoTransferencia'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (no es por transferencia, o esta cancelado o
 *           devuelto), PEDIDO_YA_PAGADO (la dueña ya confirmo el pago) o
 *           PEDIDO_VENCIDO (la reserva vencio sin aviso).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       429:
 *         description: Demasiados avisos desde la misma direccion
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: LIMITE_SUPERADO
 */
router.post("/pedidos/:numero/comprobante", limitadorAvisos, controller.informarComprobante);

module.exports = router;
