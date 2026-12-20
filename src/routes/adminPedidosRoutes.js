const express = require("express");
const { body, param, query } = require("express-validator");

const db = require("../models");
const SequelizePedidoRepository = require("../repositories/sequelize/SequelizePedidoRepository");
const { PedidoAdminService } = require("../services/PedidoAdminService");
const {
  PedidoEstadoService,
  AVANCES_PREPARACION,
  SEGUIMIENTO_VALIDO,
  sinPuntosFinales,
} = require("../services/PedidoEstadoService");
const PedidoAdminController = require("../controllers/PedidoAdminController");
const { proteger } = require("../middlewares/proteger");
const { manejarErroresValidacion } = require("../middlewares/validacion");
const { normalizarOperacion } = require("../utils/operacionBanco");
const { PERMISOS } = require("../config/permisos");
const { TRANSICIONES_PAGO, TRANSICIONES_PREPARACION } = require("../services/transicionesPedido");

const router = express.Router();

const repositorio = new SequelizePedidoRepository(db);
const controller = new PedidoAdminController(
  new PedidoAdminService(repositorio),
  new PedidoEstadoService(repositorio)
);

/** Máximo de pedidos por página: nadie puede pedir todos los pedidos de una vez. */
const LIMITE_MAXIMO = 50;

const validarListado = [
  query("estadoPago")
    .optional()
    .isIn(Object.keys(TRANSICIONES_PAGO))
    .withMessage("Estado de pago no reconocido"),
  query("estadoPedido")
    .optional()
    .isIn(Object.keys(TRANSICIONES_PREPARACION))
    .withMessage("Estado de preparación no reconocido"),
  // Lista cerrada de un solo valor: "true" activa el filtro. Cualquier otro valor
  // ("false", "1", "TRUE") es un 400, no un filtro apagado en silencio. Repetido
  // (?avisoVencido=true&avisoVencido=true) llega como lista, e isIn valida cada
  // elemento: por eso primero se exige un solo texto.
  query("avisoVencido")
    .optional()
    .custom((valor) => typeof valor === "string")
    .withMessage("avisoVencido va una sola vez")
    .bail()
    .isIn(["true"])
    .withMessage('avisoVencido solo admite "true"'),
  query("pagina").optional().isInt({ min: 1, max: 10000 }).withMessage("Página inválida").toInt(),
  query("limite")
    .optional()
    .isInt({ min: 1, max: LIMITE_MAXIMO })
    .withMessage(`El límite va de 1 a ${LIMITE_MAXIMO}`)
    .toInt(),
  manejarErroresValidacion,
];

const idRuta = param("id").isInt({ min: 1 }).withMessage("Id inválido").toInt();

const validarId = [idRuta, manejarErroresValidacion];

const validarPreparacion = [
  idRuta,
  body("estado")
    .isString()
    .bail()
    .isIn(AVANCES_PREPARACION)
    .withMessage("Estado de preparación no permitido"),
  body("seguimiento")
    .optional()
    .isString()
    .bail()
    .trim()
    .matches(SEGUIMIENTO_VALIDO)
    .withMessage("El seguimiento lleva de 6 a 40 letras, números o guiones"),
  manejarErroresValidacion,
];

const validarCancelacion = [
  idRuta,
  body("motivo")
    .isString()
    .withMessage("El motivo es obligatorio")
    .bail()
    .trim()
    // El largo máximo va ANTES de cualquier limpieza: ningún procesamiento
    // corre sobre un body gigante.
    .isLength({ max: 500 })
    .withMessage("El motivo lleva de 5 a 500 caracteres")
    .bail()
    .customSanitizer(sinPuntosFinales)
    .isLength({ min: 5 })
    .withMessage("El motivo lleva de 5 a 500 caracteres"),
  body("confirmaSinPago")
    .optional()
    .custom((valor) => typeof valor === "boolean")
    .withMessage("confirmaSinPago tiene que ser true o false"),
  manejarErroresValidacion,
];

// Solo los dos medios de la venta en persona; el servicio vuelve a verificarlo.
const validarCambioMedio = [
  idRuta,
  body("medioPago")
    .isString()
    .bail()
    .isIn(["efectivo", "transferencia"])
    .withMessage("El medio de pago es efectivo o transferencia"),
  body("confirmaSinPago")
    .optional()
    .custom((valor) => typeof valor === "boolean")
    .withMessage("confirmaSinPago tiene que ser true o false"),
  manejarErroresValidacion,
];

// Solo el booleano true y el importe con el formato del contrato (no Number(),
// que acepta "1e3" o " 7650 "). El servicio vuelve a verificar los dos.
const validarCobroEfectivo = [
  idRuta,
  body("cobroConfirmado")
    .custom((valor) => valor === true)
    .withMessage("Hay que confirmar que se cobró en efectivo"),
  body("totalVisto")
    .custom((valor) => typeof valor === "string" && /^\d{1,10}\.\d{2}$/.test(valor))
    .withMessage("totalVisto: importe con dos decimales, como lo muestra el pedido"),
  manejarErroresValidacion,
];

// Mismas reglas que el motivo de la cancelación: es texto para el historial.
const validarResolucionRevision = [
  idRuta,
  body("motivo")
    .isString()
    .withMessage("El motivo es obligatorio")
    .bail()
    .trim()
    .isLength({ max: 500 })
    .withMessage("El motivo lleva de 5 a 500 caracteres")
    .bail()
    .customSanitizer(sinPuntosFinales)
    .isLength({ min: 5 })
    .withMessage("El motivo lleva de 5 a 500 caracteres"),
  manejarErroresValidacion,
];

const validarConfirmacionPago = [
  idRuta,
  // Solo el booleano true: ni "true", ni 1. Es la dueña afirmando que miró el banco.
  body("verificadoEnBanco")
    .custom((valor) => valor === true)
    .withMessage("Hay que confirmar que se verificó el ingreso en el banco"),
  // El número de operación del banco: texto, con un tope antes de cualquier
  // procesamiento, y que se pueda normalizar (utils/operacionBanco.js). La ruta lo
  // pasa tal cual: el servicio lo normaliza de nuevo antes de usarlo.
  body("numeroOperacion")
    .isString()
    .withMessage("Falta el número de operación del banco")
    .bail()
    .isLength({ max: 60 })
    .withMessage("El número de operación lleva de 4 a 40 letras o números")
    .bail()
    .custom((valor) => normalizarOperacion(valor) !== null)
    .withMessage("El número de operación lleva de 4 a 40 letras o números"),
  // Opcional. Si viene, solo el booleano true: la dueña ya vio los otros pedidos del
  // número (el 409 OPERACION_YA_USADA) y afirma que la transferencia cubre este.
  body("pagoCompartido")
    .optional()
    .custom((valor) => valor === true)
    .withMessage("pagoCompartido solo vale true"),
  // La huella del 409 (TOCTOU, mentor 03/12): con pagoCompartido son obligatorios, sin
  // él están prohibidos. Primero el tipo, después el valor: un id "5" (texto) no pasa.
  body("pedidosVistos")
    .custom((valor, { req }) => {
      if (req.body.pagoCompartido !== true) return valor === undefined;
      return (
        Array.isArray(valor) &&
        valor.length >= 1 &&
        valor.length <= 50 &&
        valor.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0) &&
        new Set(valor).size === valor.length
      );
    })
    .withMessage(
      "pedidosVistos: de 1 a 50 ids enteros positivos, sin repetir, solo con pagoCompartido"
    ),
  body("sumaVista")
    .custom((valor, { req }) => {
      if (req.body.pagoCompartido !== true) return valor === undefined;
      return typeof valor === "string" && /^\d{1,10}\.\d{2}$/.test(valor);
    })
    .withMessage("sumaVista: importe con dos decimales, solo con pagoCompartido"),
  manejarErroresValidacion,
];
/**
 * @openapi
 * /admin/pedidos:
 *   get:
 *     tags: [Admin - Pedidos]
 *     summary: Listar los pedidos
 *     description: >
 *       Del más nuevo al más viejo. La lista muestra solo lo necesario para
 *       ubicar un pedido: los datos de contacto y la dirección van en el detalle.
 *       Máximo 50 por página. Con avisoVencido=true, solo los pedidos que esperan
 *       la decisión de la dueña: el panel los pide aparte y los muestra arriba,
 *       así aparecen aunque haya más pedidos que el tamaño de la página.
 *     security:
 *       - cookieAuth: []
  *     parameters:
 *       - in: query
 *         name: estadoPago
 *         schema:
 *           $ref: '#/components/schemas/EstadoPago'
 *       - in: query
 *         name: estadoPedido
 *         schema:
 *           $ref: '#/components/schemas/EstadoPedido'
 *       - in: query
 *         name: avisoVencido
 *         description: >
 *           Solo los pedidos con aviso de transferencia cuyo plazo (TRANSFERENCIA_AVISO_HORAS,
 *           24 horas por defecto) venció, sin confirmar ni cancelar. Cualquier otro valor que "true" es 400.
 *         schema:
 *           type: string
 *           enum: ["true"]
 *       - $ref: '#/components/parameters/Pagina'
 *       - $ref: '#/components/parameters/Limite'
 *     responses:
 *       200:
 *         description: Página de pedidos
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [datos, meta]
 *               properties:
 *                 datos:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/PedidoAdminFila'
 *                 meta:
 *                   $ref: '#/components/schemas/Meta'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 */
router.get(
  "/admin/pedidos",
  proteger(PERMISOS.PEDIDOS_VER),
  validarListado,
  controller.listar
);

/**
 * @openapi
 * /admin/pedidos/{id}:
 *   get:
 *     tags: [Admin - Pedidos]
 *     summary: Detalle de un pedido
 *     description: >
 *       Contacto, entrega, totales con sus descuentos, pago, ítems e historial de
 *       eventos. No incluye datos internos del procesador de pagos.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     responses:
 *       200:
 *         description: El pedido
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PedidoAdminDetalle'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 */
router.get(
  "/admin/pedidos/:id",
  proteger(PERMISOS.PEDIDOS_VER),
  validarId,
  controller.detalle
);

/**
 * @openapi
 * /admin/pedidos/{id}/preparacion:
 *   patch:
 *     tags: [Admin - Pedidos]
 *     summary: Avanzar la preparación de un pedido
 *     description: >
 *       Preparar, despachar o marcar como entregado, de a un paso y solo con el
 *       pago aprobado. Para despachar un envío hace falta el código de seguimiento,
 *       y al despacharlo se encola un mail a la clienta. Lo pueden hacer el admin
 *       y el operador. Queda en el historial con el usuario de la sesión.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/PreparacionEntrada'
 *     responses:
 *       200:
 *         description: Estado actualizado, o sin cambios si ya estaba en ese estado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/PreparacionResultado'
 *       400:
 *         description: >
 *           DATOS_INVALIDOS (con details), TRANSICION_INVALIDA (salto de estado),
 *           PAGO_NO_APROBADO o SEGUIMIENTO_REQUERIDO.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: PAGO_NO_APROBADO
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           REVISION_DE_PAGO_PENDIENTE: un pago de Mercado Pago dejó el cobro en duda
 *           (revisionPagoDesde). No se prepara ni se despacha hasta que un admin
 *           resuelva la revisión. PEDIDO_INCONSISTENTE: algún ítem está mal guardado
 *           (un set sin nada elegido o un ítem común con elegidos); no se prepara,
 *           no se despacha y no se entrega, sea cual sea el destino.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: REVISION_DE_PAGO_PENDIENTE
 */
router.patch(
  "/admin/pedidos/:id/preparacion",
  proteger(PERMISOS.PEDIDOS_GESTIONAR),
  validarPreparacion,
  controller.cambiarPreparacion
);

/**
 * @openapi
 * /admin/pedidos/{id}/cancelacion:
 *   post:
 *     tags: [Admin - Pedidos]
 *     summary: Cancelar un pedido sin pagar
 *     description: >
 *       Solo el admin. Solo pedidos nuevos con el pago pendiente o rechazado: uno
 *       pagado se devuelve primero. Devuelve el stock una sola vez y encola un mail
 *       a la clienta, sin el motivo. Si la clienta informó una transferencia, hace
 *       falta confirmaSinPago en true. Cancelar dos veces no es un error.
 *       Un pedido con link de Mercado Pago no se cancela a mano: lo cancela el job
 *       al vencer, después de consultar a Mercado Pago.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CancelacionEntrada'
 *     responses:
 *       200:
 *         description: Pedido cancelado, o sin cambios si ya estaba cancelado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CancelacionResultado'
 *       400:
 *         description: >
 *           DATOS_INVALIDOS (con details) o TRANSICION_INVALIDA (pedido devuelto
 *           o que ya no está en nuevo).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             example:
 *               error: DATOS_INVALIDOS
 *               details:
 *                 motivo: El motivo lleva de 5 a 500 caracteres
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_INCONSISTENTE (algún ítem está mal guardado: no se sabe qué
 *           stock devolver; se revisa a mano), PEDIDO_PAGADO (primero hay que devolver
 *           el pago), COMPROBANTE_INFORMADO (falta confirmaSinPago) o PAGO_EN_CURSO
 *           (el pedido tiene link de Mercado Pago: lo cancela el job).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *             examples:
 *               inconsistente:
 *                 value:
 *                   error: PEDIDO_INCONSISTENTE
 *               pagado:
 *                 value:
 *                   error: PEDIDO_PAGADO
 *               comprobante:
 *                 value:
 *                   error: COMPROBANTE_INFORMADO
 *               enCurso:
 *                 value:
 *                   error: PAGO_EN_CURSO
 */
router.post(
  "/admin/pedidos/:id/cancelacion",
  proteger(PERMISOS.PEDIDOS_CANCELAR),
  validarCancelacion,
  controller.cancelar
);

/**
 * @openapi
 * /admin/pedidos/{id}/revision-pago/resolucion:
 *   post:
 *     tags: [Admin - Pedidos]
 *     summary: Resolver una revisión de pago
 *     description: >
 *       Solo el admin (PAGOS_CONFIRMAR). Saca el bloqueo que pone una revisión de
 *       pago (revisionPagoDesde) para que el pedido se pueda preparar. No cambia el
 *       estado del pago: cancelar o devolver la plata son acciones aparte. El motivo
 *       queda en el historial con quién lo resolvió. Si el pedido no tenía una
 *       revisión pendiente, responde 200 con resuelto en false.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ResolucionRevisionEntrada'
 *     responses:
 *       200:
 *         description: Revisión resuelta, o sin cambios si no había una pendiente
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ResolucionRevisionResultado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 */
router.post(
  "/admin/pedidos/:id/revision-pago/resolucion",
  proteger(PERMISOS.PAGOS_CONFIRMAR),
  validarResolucionRevision,
  controller.resolverRevisionPago
);

/**
 * @openapi
 * /admin/pedidos/{id}/aviso:
 *   post:
 *     tags: [Admin - Pedidos]
 *     summary: Registrar que la clienta avisó una transferencia
 *     description: >
 *       Solo el admin (PAGOS_CONFIRMAR). Para cuando la clienta manda el
 *       comprobante por WhatsApp sin apretar "Ya transferí". Frena el vencimiento
 *       mientras la dueña revisa el banco; no aprueba el pago. A diferencia del
 *       aviso de la clienta, vale con la reserva vencida, mientras el pedido no
 *       esté cancelado. Sin cuerpo. Repetirlo no cambia nada.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     responses:
 *       200:
 *         description: Aviso registrado, o sin cambios si ya estaba avisado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AvisoRegistrado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (no es por transferencia, o está cancelado o
 *           devuelto) o PEDIDO_YA_PAGADO.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  "/admin/pedidos/:id/aviso",
  proteger(PERMISOS.PAGOS_CONFIRMAR),
  validarId,
  controller.registrarAviso
);

/**
 * @openapi
 * /admin/pedidos/{id}/medio-pago:
 *   patch:
 *     tags: [Admin - Pedidos]
 *     summary: Cambiar el medio de pago de una venta en persona sin cobrar
 *     description: >
 *       Solo el admin (PAGOS_CONFIRMAR). Solo ventas del panel (canal panel), entre
 *       efectivo y transferencia, con el pago pendiente y sin cancelar. Cambia solo
 *       el medio: el total y los ajustes no se recalculan, porque el precio se
 *       acordó en persona al cargar la venta. Queda un evento con los dos medios,
 *       el total y el usuario. Al sacar de transferencia una venta en la que la
 *       compradora avisó, hace falta confirmaSinPago en true; en la otra dirección
 *       no se pide. Pedir el medio que ya tiene no cambia nada.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CambioMedioEntrada'
 *     responses:
 *       200:
 *         description: Medio cambiado, o sin cambios si ya tenía ese medio
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CambioMedioResultado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (no es una venta del panel en efectivo o
 *           transferencia, ya se cobró o está cancelada) o COMPROBANTE_INFORMADO
 *           (hubo aviso de transferencia y falta confirmaSinPago).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       503:
 *         description: MEDIO_PAGO_NO_DISPONIBLE (el medio nuevo no está habilitado en el panel).
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.patch(
  "/admin/pedidos/:id/medio-pago",
  proteger(PERMISOS.PAGOS_CONFIRMAR),
  validarCambioMedio,
  controller.cambiarMedioPago
);

/**
 * @openapi
 * /admin/pedidos/{id}/cobro-efectivo:
 *   post:
 *     tags: [Admin - Pedidos]
 *     summary: Registrar el cobro en efectivo de una venta en persona
 *     description: >
 *       Solo el admin (PAGOS_CONFIRMAR). Para una venta del panel en efectivo que
 *       quedó pendiente y se cobró después. Solo con el pago pendiente y sin
 *       cancelar. La vendedora confirma el cobro y manda el total que vio
 *       (totalVisto): si no coincide con el del pedido, responde TOTAL_CAMBIO con
 *       el total actual y no aprueba. Tiene los mismos efectos que toda
 *       aprobación: el pago pasa a aprobado, queda un evento con el usuario y el
 *       total, y se encola el mail de pago confirmado si la compradora tiene
 *       email. Registrar dos veces no es un error.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CobroEfectivoEntrada'
 *     responses:
 *       200:
 *         description: Cobro registrado, o sin cambios si ya estaba cobrada
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CobroEfectivoResultado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (no es una venta del panel en efectivo, o está
 *           cancelada), TOTAL_CAMBIO (details.totalActual) o CONFLICTO_REINTENTABLE.
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  "/admin/pedidos/:id/cobro-efectivo",
  proteger(PERMISOS.PAGOS_CONFIRMAR),
  validarCobroEfectivo,
  controller.registrarCobroEfectivo
);

/**
 * @openapi
 * /admin/pedidos/{id}/pago-confirmado:
 *   post:
 *     tags: [Admin - Pedidos]
 *     summary: Confirmar que el dinero de una transferencia entró
 *     description: >
 *       Solo el admin (PAGOS_CONFIRMAR). Es la única forma de aprobar una
 *       transferencia: el aviso de la clienta no alcanza. No hace falta que haya
 *       aviso. Solo pedidos por transferencia con el pago pendiente o rechazado y
 *       sin cancelar, aunque la reserva haya vencido. Tiene los mismos efectos que
 *       una aprobación de Mercado Pago: el pedido deja de vencer, queda en el
 *       historial con el usuario y se encola el mail de pago confirmado.
 *       Confirmar dos veces no es un error. Exige el número de operación del
 *       banco, que se normaliza (sin espacios, guiones ni puntos, en mayúsculas y
 *       sin ceros a la izquierda). Si otros pedidos ya usan ese número (una
 *       transferencia que paga varios pedidos), el primer intento responde 409
 *       OPERACION_YA_USADA con esos pedidos y la suma; solo un segundo intento con
 *       pagoCompartido en true lo confirma, y queda un evento en cada pedido del
 *       grupo. El segundo intento lleva la huella de lo que vio la dueña
 *       (pedidosVistos y sumaVista): si el grupo cambió entre el 409 y la
 *       confirmación, responde 409 GRUPO_CAMBIO con el grupo actual y no confirma.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ConfirmacionPagoEntrada'
 *     responses:
 *       200:
 *         description: Pago confirmado, o sin cambios si ya estaba confirmado
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ConfirmacionPagoResultado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         $ref: '#/components/responses/NoEncontrado'
 *       409:
 *         description: >
 *           PEDIDO_NO_PAGABLE (no es por transferencia, o está cancelado o
 *           devuelto); OPERACION_YA_USADA (otros pedidos ya usan ese número y no vino
 *           pagoCompartido: details.pedidos con id, número, total y estados de cada
 *           uno, y details.sumaConEste, sin contar los devueltos; esquema
 *           ErrorOperacionYaUsada); REVISION_DE_PAGO_PENDIENTE (otro pedido del grupo
 *           tiene una revisión de pago sin resolver; details.pedido); GRUPO_CAMBIO
 *           (con pagoCompartido, el grupo ya no es el de pedidosVistos y sumaVista:
 *           los mismos details que OPERACION_YA_USADA, con el grupo actual); o
 *           CONFLICTO_REINTENTABLE (dos confirmaciones chocaron en la base: volver a
 *           intentar).
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/ErrorOperacionYaUsada'
 *                 - $ref: '#/components/schemas/Error'
 *             examples:
 *               noPagable:
 *                 value:
 *                   error: PEDIDO_NO_PAGABLE
 *               operacionUsada:
 *                 value:
 *                   error: OPERACION_YA_USADA
 *                   details:
 *                     pedidos:
 *                       - id: 41
 *                         numero: VEL-4K7Q2X
 *                         total: "18500.00"
 *                         estadoPago: aprobado
 *                         estadoPedido: nuevo
 *                     sumaConEste: "31200.00"
 *               revisionPendiente:
 *                 value:
 *                   error: REVISION_DE_PAGO_PENDIENTE
 *                   details:
 *                     pedido: VEL-4K7Q2X
 *               grupoCambio:
 *                 value:
 *                   error: GRUPO_CAMBIO
 *                   details:
 *                     pedidos:
 *                       - id: 41
 *                         numero: VEL-4K7Q2X
 *                         total: "18500.00"
 *                         estadoPago: aprobado
 *                         estadoPedido: nuevo
 *                       - id: 44
 *                         numero: VEL-9PQ3RT
 *                         total: "5000.00"
 *                         estadoPago: aprobado
 *                         estadoPedido: nuevo
 *                     sumaConEste: "36200.00"
 *               reintentar:
 *                 value:
 *                   error: CONFLICTO_REINTENTABLE
 */
router.post(
  "/admin/pedidos/:id/pago-confirmado",
  proteger(PERMISOS.PAGOS_CONFIRMAR),
  validarConfirmacionPago,
  controller.confirmarPago
);

module.exports = router;
