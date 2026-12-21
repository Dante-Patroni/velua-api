const {
  ESTADOS_PAGO_VENCIBLES,
  esTransicionValida,
  validarTransicion,
} = require("./transicionesPedido");
const { encolarParaClienta } = require("./mailsClienta");
const { encolarParaDuena } = require("./mailsDuena");
const { normalizarOperacion } = require("../utils/operacionBanco");
const { esItemInconsistente } = require("./sets/itemsDelPedido");
const { aCentavos, aImporte } = require("../utils/dinero");
const { plazosTransferencia } = require("../config/transferencia");
const { configVentaPanel } = require("../config/ventaPanel");
const { configMeta } = require("../config/meta");
const { encolarEventoMeta } = require("./eventosMeta");

/**
 * @description Indica si un cambio se le avisa a la dueña: todo lo que no hizo
 * ella desde el panel. Se excluye lo conocido en vez de listar los orígenes que
 * avisan: un origen nuevo avisa de más antes que quedarse callado (mentor, 06/12).
 * @param {string} origen - Origen del evento.
 * @returns {boolean} true si hay que avisarle.
 */
const seLeAvisa = (origen) => origen !== "panel";

/**
 * @description Encola el aviso de pago para revisar, con lo mínimo: número,
 * total y la causa. El detalle (pagos, motivo) está en el historial del panel.
 * @param {Object} tx - Repositorio transaccional.
 * @param {Object} pedido - Pedido bloqueado.
 * @param {"cobro_duplicado"|"pago_sobre_cancelado"|"pago_en_duda"|"revision"} causa - Por qué.
 * @returns {Promise<boolean>} true si lo encoló.
 */
const avisarRevision = (tx, pedido, causa) =>
  encolarParaDuena(tx, {
    pedidoId: pedido.id,
    tipo: "aviso_revision_pago",
    datos: { numero: pedido.numero, total: pedido.total, causa },
  });

/** Resultados del procesador que mueven el estado de pago. */
const RESULTADOS_PAGO = Object.freeze(["aprobado", "rechazado"]);

/** Desde dónde se puede avisar una transferencia: la clienta o la dueña. */
const ORIGENES_AVISO = Object.freeze(["cliente", "panel"]);

/**
 * Plazo que abre el aviso de transferencia: cuánto espera el pedido, desde el
 * aviso, a que la dueña mire el banco y decida. Configurable
 * (TRANSFERENCIA_AVISO_HORAS, 24 por defecto; antes 72). Es un plazo para
 * decidir, no para cancelar: el job nunca cancela un pedido avisado (ver
 * avisoVencido). Al vencer, el pedido pasa a «aviso vencido» y el panel lo
 * muestra primero; el stock sigue apartado hasta que la dueña decide.
 */
const PLAZO_AVISO_HORAS = plazosTransferencia.avisoHoras;

/** Estados de preparación a los que se avanza a mano desde el panel. */
const AVANCES_PREPARACION = Object.freeze(["en_preparacion", "enviado", "entregado"]);


/** Código de seguimiento del correo: letras, números y guiones. La columna admite 120. */
const SEGUIMIENTO_VALIDO = /^[A-Za-z0-9-]{6,40}$/;


/**
 * @description Saca los puntos y espacios del final de un texto.
 *
 * Sin expresiones regulares a propósito: con /\.+$/, una tirada larga de puntos
 * seguida de otro carácter ("....x") hace que el motor pruebe cada posición y
 * recorra todos los puntos desde cada una. El costo crece con el cuadrado del
 * largo (ReDoS). Recorrer desde el final es lineal para cualquier entrada.
 *
 * @param {string} texto - Texto a limpiar.
 * @returns {string} El texto sin puntos ni espacios al final.
 */
const sinPuntosFinales = (texto) => {
  let fin = texto.length;
  while (fin > 0 && (texto[fin - 1] === "." || texto[fin - 1].trim() === "")) {
    fin -= 1;
  }
  return texto.slice(0, fin);
};

/** Estados de pago en los que se puede cancelar a mano. Un pago aprobado se devuelve (t13c). */
const PAGOS_CANCELABLES = Object.freeze(["pendiente", "rechazado"]);

/**
 * @description Corta si el pedido tiene algún ítem mal guardado (D1 de
 * claude/diseno-pedido-sets-panel.md). Lee los ítems **dentro de la transacción**,
 * con el pedido ya bloqueado, y decide con esos datos: no confía en ninguna marca
 * que venga de afuera. Va en cada transición que mueve el pedido (preparar,
 * despachar, entregar, cancelar), porque con un ítem roto no se sabe qué armar ni
 * qué stock devolver.
 * @param {Object} tx - Repositorio transaccional.
 * @param {number} pedidoId - Id del pedido (ya bloqueado).
 * @returns {Promise<void>}
 * @throws {Error} PEDIDO_INCONSISTENTE si algún ítem está mal guardado.
 */
const exigirPedidoConsistente = async (tx, pedidoId) => {
  const items = await tx.listarItems(pedidoId);
  if (items.some(esItemInconsistente)) {
    throw new Error("PEDIDO_INCONSISTENTE");
  }
};

/**
 * @description Devuelve al stock las unidades de un pedido, en orden de variante,
 * igual que el checkout bloquea, para que dos transacciones no se traben.
 *
 * **Sets (H8-2, K1, C9):** decide con `esCombo`, congelado en el checkout, y no con
 * la configuración actual del set (que pudo cambiar):
 * - `esCombo` false: repone la variante del ítem, como siempre.
 * - `esCombo` true: repone cada producto elegido (`cantidad × cantidadPorSet`) y
 *   **nunca** la variante del set, que no se descontó.
 * - `esCombo` true sin componentes, o un `esCombo` que no es booleano: el pedido
 *   está corrupto. Corta con un error y la transacción vuelve atrás entera: el
 *   estado no cambia y no se repone de más ni de menos.
 *
 * Un ítem cuya variante se borró (varianteId null) no repone nada, como siempre.
 *
 * @param {Object} tx - Repositorio transaccional.
 * @param {number} pedidoId - Id del pedido.
 * @returns {Promise<void>}
 * @throws {Error} PEDIDO_INCONSISTENTE si un ítem de set no tiene lo elegido.
 */
const reponerStockDelPedido = async (tx, pedidoId) => {
  const aReponer = new Map();
  /**
   * @description Suma unidades a reponer de una variante.
   * @param {*} varianteId - Variante (si no es un entero, se ignora).
   * @param {number} cantidad - Unidades.
   * @returns {void}
   */
  const sumar = (varianteId, cantidad) => {
    if (!Number.isInteger(varianteId)) return;
    aReponer.set(varianteId, (aReponer.get(varianteId) ?? 0) + cantidad);
  };

  for (const item of await tx.listarItems(pedidoId)) {
    // La misma regla que el panel y cada transición (esItemInconsistente).
    if (esItemInconsistente(item)) {
      throw new Error("PEDIDO_INCONSISTENTE");
    }
    if (item.esCombo) {
      for (const c of item.componentes) sumar(c.varianteId, item.cantidad * c.cantidadPorSet);
    } else {
      sumar(item.varianteId, item.cantidad);
    }
  }

  for (const [varianteId, cantidad] of [...aReponer].sort((a, b) => a[0] - b[0])) {
    await tx.reponerStock(varianteId, cantidad);
  }
};

/**
 * @description Indica si la reserva de un pedido está vencida y se puede cancelar.
 *
 * Las tres condiciones tienen que cumplirse a la vez:
 * - el pago sigue sin aprobarse (pendiente o rechazado);
 * - el plazo ya pasó;
 * - la clienta no avisó que transfirió. Si avisó, el pedido espera a que la dueña
 *   confirme o cancele a mano desde el panel.
 *
 * @param {Object} pedido - Pedido con estadoPago, expiraEn y comprobanteInformadoEn.
 * @param {Date} ahora - Momento de referencia.
 * @returns {boolean} true si corresponde cancelarlo.
 */
const estaVencido = (pedido, ahora) =>
  ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago) &&
  Boolean(pedido.expiraEn) &&
  new Date(pedido.expiraEn).getTime() <= ahora.getTime() &&
  !pedido.comprobanteInformadoEn;

/**
 * @description Indica si un pedido avisado se quedó sin plazo y espera que la dueña
 * decida: confirmar el pago (miró el banco y entró) o cancelarlo (no entró).
 *
 * El job no cancela estos pedidos: pueden estar pagados, y cancelar es
 * irreversible (el stock liberado se puede vender a otra clienta). Por eso el plazo
 * del aviso solo marca el pedido; la decisión la toma una persona
 * (docs/h4-checkout.md, refinamiento del 01/12).
 *
 * Es un dato calculado, sin columna: deja de valer solo cuando la dueña confirma o
 * cancela. Usa la misma comparación de `expiraEn` que estaVencido (vencido en el
 * mismo instante), y la misma que el filtro del panel
 * (SequelizePedidoRepository.listarParaPanel).
 *
 * @param {Object} pedido - Pedido con estadoPago, estadoPedido, expiraEn y
 *   comprobanteInformadoEn.
 * @param {Date} ahora - Momento de referencia.
 * @returns {boolean} true si requiere la decisión de la dueña.
 */
const avisoVencido = (pedido, ahora) =>
  ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago) &&
  pedido.estadoPedido !== "cancelado" &&
  Boolean(pedido.comprobanteInformadoEn) &&
  Boolean(pedido.expiraEn) &&
  new Date(pedido.expiraEn).getTime() <= ahora.getTime();

/**
 * @description Plazo de un pedido después del aviso: PLAZO_AVISO_HORAS desde el
 * aviso, o el plazo que ya tenía si es mayor. El aviso nunca acorta una reserva.
 *
 * Un pedido **sin plazo** sigue sin plazo: el aviso no crea un vencimiento donde
 * no lo había. Pasa con las ventas del panel (no vencen: la dueña le da a la
 * compradora el tiempo que quiera) y con un pedido en revisión (dejó de vencer
 * hasta que alguien decida). Si el aviso les pusiera un plazo, al pasar quedarían
 * como «aviso vencido» y empujarían a cancelar una venta ya entregada (revisión
 * del mentor del 12/12, AT3).
 * @param {Date|string|null} expiraEn - Plazo actual del pedido.
 * @param {Date} ahora - Momento del aviso.
 * @returns {Date|null} El plazo nuevo, o null si el pedido no tenía plazo.
 */
const plazoTrasAviso = (expiraEn, ahora) => {
  if (!expiraEn) return null;
  const conAviso = ahora.getTime() + PLAZO_AVISO_HORAS * 60 * 60 * 1000;
  return new Date(Math.max(conAviso, new Date(expiraEn).getTime()));
};

/** Medios entre los que se puede cambiar una venta del panel. Nunca Mercado Pago. */
const MEDIOS_CAMBIABLES = Object.freeze(["efectivo", "transferencia"]);

/**
 * Resultado de una confirmación que no cambia nada (el doble clic). Se lanza dentro
 * de la transacción para que se deshaga lo que se escribió al bloquear (la fila de
 * la operación) y se devuelve afuera como un resultado normal.
 */
class SinCambios extends Error {
  /**
   * @description Guarda el resultado para devolverlo fuera de la transacción.
   * @param {Object} resultado - Lo que se le responde al panel.
   */
  constructor(resultado) {
    super("SIN_CAMBIOS");
    this.resultado = resultado;
  }
}

/** Tope de pedidos en la huella de un pago compartido (los grupos reales son de 2 o 3). */
const MAX_PEDIDOS_VISTOS = 50;

/** Formato de un importe tal como lo devuelve la API (aImporte): sin miles ni signo. */
const FORMATO_IMPORTE = /^\d{1,10}\.\d{2}$/;

/**
 * @description Valida la huella de un pago compartido: lo que vio la dueña en el
 * 409 (los id de los otros pedidos y la suma). Primero el tipo, después el valor:
 * un id tiene que ser un número entero seguro y positivo, no un texto que lo
 * parezca.
 * @param {*} pedidosVistos - Ids de los pedidos que vio.
 * @param {*} sumaVista - Suma que vio.
 * @returns {Object|null} details por campo si algo no vale; null si la huella es válida.
 */
const erroresDeHuella = (pedidosVistos, sumaVista) => {
  const details = {};
  const idsValidos =
    Array.isArray(pedidosVistos) &&
    pedidosVistos.length >= 1 &&
    pedidosVistos.length <= MAX_PEDIDOS_VISTOS &&
    pedidosVistos.every((v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0) &&
    new Set(pedidosVistos).size === pedidosVistos.length;
  if (!idsValidos) {
    details.pedidosVistos = `De 1 a ${MAX_PEDIDOS_VISTOS} ids enteros positivos, sin repetir`;
  }
  if (typeof sumaVista !== "string" || !FORMATO_IMPORTE.test(sumaVista)) {
    details.sumaVista = "Importe con dos decimales, como sumaConEste";
  }
  return Object.keys(details).length > 0 ? details : null;
};

/**
 * @description Si lo que vio la dueña coincide con el grupo bloqueado: el mismo
 * conjunto de pedidos (sin importar el orden) y la misma suma, comparada en
 * centavos. Un grupo vacío nunca coincide (la huella tiene al menos un id).
 * @param {{pedidosVistos: number[], sumaVista: string}} huella - Lo que vio.
 * @param {Array<Object>} otros - El grupo actual, sin el pedido que se confirma.
 * @param {string} sumaConEste - La suma actual (detalleDelGrupo).
 * @returns {boolean} true si nada cambió.
 */
const coincideHuella = ({ pedidosVistos, sumaVista }, otros, sumaConEste) => {
  const actuales = new Set(otros.map((p) => p.id));
  const mismosPedidos =
    actuales.size === pedidosVistos.length && pedidosVistos.every((id) => actuales.has(id));
  return mismosPedidos && aCentavos(sumaVista) === aCentavos(sumaConEste);
};

/** Estados del pago de otro pedido del grupo cuyo total no suma: la plata volvió. */
const PAGOS_QUE_NO_SUMAN = Object.freeze(["devuelto"]);

/**
 * @description Lo que ve la dueña antes de aceptar un pago compartido: cada pedido
 * que ya usa el número, con su estado y su total, y la suma con el que confirma.
 * Los pedidos devueltos aparecen, pero no suman.
 * @param {Array<Object>} otros - Pedidos que ya usan el número.
 * @param {Object} pedido - El que se está confirmando.
 * @returns {{pedidos: Array<Object>, sumaConEste: string}} details del 409. Cada pedido
 *   lleva su id para que el panel enlace a su detalle (solo admin ve este 409).
 */
const detalleDelGrupo = (otros, pedido) => {
  const suman = otros.filter((p) => !PAGOS_QUE_NO_SUMAN.includes(p.estadoPago));
  const centavos = suman.reduce((acc, p) => acc + aCentavos(String(p.total)), 0);
  return {
    pedidos: otros.map((p) => ({
      id: p.id,
      numero: p.numero,
      total: aImporte(aCentavos(String(p.total))),
      estadoPago: p.estadoPago,
      estadoPedido: p.estadoPedido,
    })),
    sumaConEste: aImporte(centavos + aCentavos(String(pedido.total))),
  };
};

/**
 * @description Cambia el estado de los pedidos pasando por la máquina de estados.
 *
 * Ninguna transición se hace con un update suelto: cada una valida que sea legal y
 * ejecuta sus efectos (stock, bitácora, mail) dentro de una sola transacción.
 * Implementa la cancelación por vencimiento y el resultado de un pago online;
 * las transiciones manuales llegan con el panel de pedidos.
 */
class PedidoEstadoService {
  /**
   * @description Instancia el servicio.
   * @param {import("../repositories/PedidoRepository").PedidoRepository} pedidoRepository - Repositorio de pedidos.
   * @param {() => Date} [ahora] - Reloj. Se inyecta para poder fijar la hora en los tests.
   * @param {{efectivo: boolean, transferencia: boolean}} [mediosPanel] - Medios
   *   habilitados en las ventas del panel (config/ventaPanel.js).
   * @param {{habilitado: boolean}} [meta] - Si se encolan las compras para Meta
   *   (config/meta.js). Apagado por defecto fuera de producción.
   */
  constructor(
    pedidoRepository,
    ahora = () => new Date(),
    mediosPanel = configVentaPanel.mediosDisponibles,
    meta = configMeta
  ) {
    this.repositorio = pedidoRepository;
    this.ahora = ahora;
    this.mediosPanel = mediosPanel;
    this.meta = meta;
  }

  /**
   * @description Cancela un pedido cuya reserva venció y devuelve su stock.
   *
   * El pedido se vuelve a leer con candado adentro de la transacción y se revisa de
   * nuevo si sigue vencido. Entre que el job lo encontró y este momento pudo llegar
   * el pago, o la clienta pudo avisar que transfirió: en ese caso no se toca nada.
   *
   * Por la misma razón el stock se repone una sola vez: si dos llamadas compiten por
   * el mismo pedido, la segunda espera el candado, lo encuentra cancelado y sale.
   *
   * @param {number} pedidoId - Id del pedido.
   * @returns {Promise<{cancelado: boolean, numero?: string, motivo?: string}>}
   *   cancelado en true si lo canceló; si no, el motivo.
   * @throws {Error} TRANSICION_INVALIDA si el estado de preparación no admite cancelar.
   */
  async cancelarVencido(pedidoId) {
    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { cancelado: false, motivo: "NO_EXISTE" };
      }
      if (!estaVencido(pedido, this.ahora())) {
        return { cancelado: false, motivo: "YA_NO_CORRESPONDE" };
      }
      // Explícito (D1): con un ítem roto no se sabe qué stock devolver. El job lo
      // registra como error en cada vuelta y el pedido queda para revisar a mano
      // (procedimiento en claude/diseno-pedido-sets-panel.md).
      await exigirPedidoConsistente(tx, pedido.id);

      validarTransicion("pago", pedido.estadoPago, "cancelado");
      validarTransicion("preparacion", pedido.estadoPedido, "cancelado");

      await reponerStockDelPedido(tx, pedido.id);

      await tx.actualizarEstados(pedido.id, {
        estadoPago: "cancelado",
        estadoPedido: "cancelado",
      });

      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: "cancelado",
        origen: "job",
        detalle: "Reserva vencida, stock devuelto",
      });
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "preparacion",
        estadoAnterior: pedido.estadoPedido,
        estadoNuevo: "cancelado",
        origen: "job",
      });

      // Si el encolado falla, falla todo: la cancelación se reintenta en la próxima
      // vuelta del job, con su mail.
      await encolarParaClienta(tx, {
        pedidoId: pedido.id,
        tipo: "pedido_cancelado",
        destinatario: pedido.clienteEmail,
        datos: {
          numero: pedido.numero,
          nombre: pedido.clienteNombre,
          medioPago: pedido.medioPago,
          motivo: "vencimiento",
        },
      });

      return { cancelado: true, numero: pedido.numero };
    });

    return resultado;
  }

  /**
   * @description Registra el resultado de un pago online: aprobado o rechazado.
   *
   * Es idempotente: el procesador puede avisar varias veces lo mismo, y repetir un
   * resultado ya registrado no vuelve a encolar el mail ni a escribir nada.
   *
   * Nunca lanza por un aviso que no corresponde, porque el webhook lo reintentaría
   * para siempre. Devuelve el motivo:
   * - YA_REGISTRADO: el pedido ya estaba en ese estado.
   * - FUERA_DE_ORDEN: un rechazo que llega después de la aprobación. Se ignora.
   * - REQUIERE_REVISION: un pago aprobado sobre un pedido cancelado. Se cobró sin
   *   pedido: queda en la bitácora para que la dueña lo devuelva a mano.
   * - PAGO_DUPLICADO: un pago aprobado distinto del que ya aprobó el pedido. Se
   *   anota con los dos ids; no se vuelve a aprobar.
   *
   * Las dos anotaciones le avisan a la dueña (hay plata para devolver) y son
   * idempotentes: el mismo pago repetido no anota ni avisa de nuevo.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} pago - Resultado del procesador.
   * @param {"aprobado"|"rechazado"} pago.estado - Resultado.
   * @param {string} pago.pagoId - Id del pago en el procesador.
   * @param {string|null} [pago.metodo] - Medio usado, por ejemplo "visa".
   * @param {string} [pago.origen] - Quién lo registra, para la bitácora: "webhook"
   * (por defecto), "job" (reconciliación) o "cliente" (al pedir un link nuevo).
   * @returns {Promise<{cambiado: boolean, numero?: string, motivo?: string}>}
   *   cambiado en true si movió el estado; si no, el motivo.
   * @throws {Error} Si el estado no es aprobado ni rechazado: error de programación.
   */
  async registrarResultadoPago(pedidoId, { estado, pagoId, metodo = null, origen = "webhook" }) {
    if (!RESULTADOS_PAGO.includes(estado)) {
      throw new Error(`Resultado de pago desconocido: ${estado}`);
    }

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { cambiado: false, motivo: "NO_EXISTE" };
      }
      const { numero } = pedido;

      if (pedido.estadoPago === estado) {
        // Aprobado con OTRO pago: la clienta pudo haber pagado dos veces (por ejemplo,
        // reintentó antes de ver la confirmación). No se aplica de nuevo: se anota
        // con los dos ids para que la dueña revise y devuelva uno.
        const otroPago =
          estado === "aprobado" &&
          pedido.mpPaymentId &&
          String(pedido.mpPaymentId) !== String(pagoId);
        if (otroPago) {
          const detalle = `Posible cobro duplicado: pago ${pagoId} aprobado y el pedido ya estaba aprobado con el pago ${pedido.mpPaymentId}. Revisar y devolver uno`;
          // Decidido con el pedido bloqueado: el mismo aviso repetido no anota ni
          // avisa de nuevo.
          if (!(await tx.existeEvento(pedido.id, detalle))) {
            await tx.registrarEvento({
              pedidoId: pedido.id,
              campo: "pago",
              estadoAnterior: pedido.estadoPago,
              estadoNuevo: pedido.estadoPago,
              origen,
              detalle,
            });
            await avisarRevision(tx, pedido, "cobro_duplicado");
          }
          return { cambiado: false, numero, motivo: "PAGO_DUPLICADO" };
        }
        return { cambiado: false, numero, motivo: "YA_REGISTRADO" };
      }

      if (!esTransicionValida("pago", pedido.estadoPago, estado)) {
        if (estado !== "aprobado") {
          return { cambiado: false, numero, motivo: "FUERA_DE_ORDEN" };
        }
        // Plata cobrada sobre un pedido que ya no existe para la tienda: el stock
        // se devolvió y el pedido no se prepara. No se reabre solo; lo decide la dueña.
        // El mismo aviso repetido no anota ni avisa de nuevo.
        const detalle = `Pago ${pagoId} aprobado sobre un pedido ${pedido.estadoPago}: revisar y devolver el dinero`;
        if (!(await tx.existeEvento(pedido.id, detalle))) {
          await tx.registrarEvento({
            pedidoId: pedido.id,
            campo: "pago",
            estadoAnterior: pedido.estadoPago,
            estadoNuevo: pedido.estadoPago,
            origen,
            detalle,
          });
          await avisarRevision(tx, pedido, "pago_sobre_cancelado");
        }
        return { cambiado: false, numero, motivo: "REQUIERE_REVISION" };
      }

      const datosPago = { mpPaymentId: String(pagoId), mpMetodo: metodo };
      const detalle = `Pago ${pagoId}${metodo ? ` (${metodo})` : ""}`;

      // Si el encolado del mail falla, falla todo y el procesador vuelve a avisar.
      if (estado === "aprobado") {
        await this.#aplicarAprobacion(tx, pedido, { origen, detalle, datosPago });
        return { cambiado: true, numero };
      }

      // Rechazado: sigue el plazo original, así la clienta puede reintentar
      // mientras el stock esté apartado.
      await tx.actualizarEstados(pedido.id, { estadoPago: estado });
      await tx.guardarDatosPago(pedido.id, datosPago);
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: estado,
        origen,
        detalle,
      });
      await encolarParaClienta(tx, {
        pedidoId: pedido.id,
        tipo: "pago_rechazado",
        destinatario: pedido.clienteEmail,
        datos: {
          numero,
          nombre: pedido.clienteNombre,
          total: pedido.total,
          ...(pedido.expiraEn ? { expiraEn: new Date(pedido.expiraEn).toISOString() } : {}),
        },
      });

      return { cambiado: true, numero };
    });

    return resultado;
  }

  /**
   * @description Posterga el vencimiento de un pedido que tiene un pago en curso.
   *
   * Lo usa la reconciliación cuando Mercado Pago tiene un pago que todavía puede
   * aprobarse: el stock sigue apartado y el pedido se vuelve a mirar más tarde.
   * Igual que cancelarVencido, relee el pedido con candado: si mientras tanto se
   * aprobó, no le vuelve a poner un vencimiento.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} opciones - Datos de la postergación.
   * @param {Date} opciones.hasta - Nuevo vencimiento.
   * @param {string} opciones.motivo - Por qué se posterga, para la bitácora.
   * @returns {Promise<{postergado: boolean, numero?: string, motivo?: string}>}
   *   postergado en true si movió el vencimiento; si no, el motivo.
   */
  async postergarVencimiento(pedidoId, { hasta, motivo }) {
    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { postergado: false, motivo: "NO_EXISTE" };
      }
      if (!estaVencido(pedido, this.ahora())) {
        return { postergado: false, numero: pedido.numero, motivo: "YA_NO_CORRESPONDE" };
      }

      await tx.guardarDatosPago(pedido.id, { expiraEn: hasta });
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen: "job",
        detalle: `Vencimiento postergado hasta ${hasta.toISOString()}: ${motivo}`,
      });

      return { postergado: true, numero: pedido.numero };
    });

    return resultado;
  }

  /**
   * @description Efectos de toda aprobación de pago, la registre Mercado Pago o la
   * dueña: el pago pasa a aprobado, el pedido deja de vencer, queda el evento y se
   * encola el mail de pago confirmado. Si no aprobó la dueña, se le avisa. Si
   * corresponde, encola la compra para Meta.
   * Viven en un solo lugar para que las dos
   * aprobaciones no se comporten distinto con el tiempo. Se llama siempre adentro
   * de una transacción, con el pedido ya bloqueado y validado.
   * @param {Object} tx - Repositorio transaccional.
   * @param {Object} pedido - Pedido bloqueado.
   * @param {Object} aprobacion - Quién aprueba y con qué datos.
   * @param {string} aprobacion.origen - Origen del evento: webhook, job, cliente o panel.
   * @param {number} [aprobacion.usuarioId] - Usuario de la sesión, solo desde el panel.
   * @param {string} aprobacion.detalle - Texto del evento.
   * @param {Object} [aprobacion.datosPago] - Datos del procesador (mpPaymentId,
   *   mpMetodo). Vacío en una transferencia.
   * @returns {Promise<void>}
   */
  async #aplicarAprobacion(tx, pedido, { origen, usuarioId, detalle, datosPago = {} }) {
    await tx.actualizarEstados(pedido.id, { estadoPago: "aprobado" });
    await tx.guardarDatosPago(pedido.id, { ...datosPago, expiraEn: null });
    await tx.registrarEvento({
      pedidoId: pedido.id,
      campo: "pago",
      estadoAnterior: pedido.estadoPago,
      estadoNuevo: "aprobado",
      origen,
      ...(usuarioId === undefined ? {} : { usuarioId }),
      detalle,
    });
    await encolarParaClienta(tx, {
      pedidoId: pedido.id,
      tipo: "pago_confirmado",
      destinatario: pedido.clienteEmail,
      datos: { numero: pedido.numero, nombre: pedido.clienteNombre, total: pedido.total },
    });
    // Solo corre en la transición a aprobado: un webhook repetido no llega acá.
    if (seLeAvisa(origen)) {
      await encolarParaDuena(tx, {
        pedidoId: pedido.id,
        tipo: "aviso_pago_aprobado",
        datos: { numero: pedido.numero, total: pedido.total, medioPago: pedido.medioPago },
      });
    }
    // La compra para Meta: solo una fila en la misma transacción. El envío lo hace
    // el job, afuera: si Meta no responde, el pago se aprueba igual (C1). Las
    // condiciones (tienda, encendido, user agent) viven en eventosMeta (C3).
    await encolarEventoMeta(tx, pedido, {
      habilitado: this.meta?.habilitado,
      ahora: this.ahora(),
    });
  }

  /**
   * @description Registra que la clienta avisó que transfirió. Frena el
   * vencimiento, pero no aprueba el pago: eso lo hace la dueña después de mirar
   * el banco (docs/h4-checkout.md, decisiones del 31/10).
   *
   * El aviso extiende el plazo **una sola vez**: 72 horas desde el aviso (o el
   * plazo que ya tenía, si es mayor). Un segundo aviso no escribe nada, así que no
   * lo vuelve a mover. Cuando vence, el pedido queda como avisoVencido: no se
   * cancela solo, decide la dueña.
   *
   * Lo usan los dos caminos: "Ya transferí" de la clienta (origen cliente) y el
   * aviso que registra la dueña desde el panel (origen panel). Las reglas viven
   * solo acá, y todo se decide con el pedido bloqueado.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} aviso - Quién avisa.
   * @param {"cliente"|"panel"} aviso.origen - Desde dónde llega el aviso.
   * @param {number|null} [aviso.usuarioId] - Usuario de la sesión. Obligatorio
   *   con origen panel; con origen cliente se ignora y queda null.
   * @returns {Promise<{registrado: boolean, numero: string, motivo?: string}>}
   *   registrado en false si ya estaba avisado (motivo YA_INFORMADO).
   * @throws {Error} NO_ENCONTRADO, PEDIDO_NO_PAGABLE, PEDIDO_YA_PAGADO o
   *   PEDIDO_VENCIDO (solo la clienta: la dueña puede avisar un pedido vencido
   *   mientras no esté cancelado).
   */
  async registrarAviso(pedidoId, { origen, usuarioId = null }) {
    if (!ORIGENES_AVISO.includes(origen)) {
      throw new Error(`registrarAviso: origen desconocido (${origen})`);
    }
    if (origen === "panel" && !Number.isInteger(usuarioId)) {
      throw new Error("registrarAviso: el aviso desde el panel necesita el usuario");
    }
    const quien = origen === "panel" ? usuarioId : null;

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        throw new Error("NO_ENCONTRADO");
      }
      const { numero } = pedido;

      if (pedido.medioPago !== "transferencia") {
        throw new Error("PEDIDO_NO_PAGABLE");
      }
      if (pedido.estadoPago === "aprobado") {
        throw new Error("PEDIDO_YA_PAGADO");
      }
      const pagable =
        ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago) && pedido.estadoPedido !== "cancelado";
      if (!pagable) {
        throw new Error("PEDIDO_NO_PAGABLE");
      }
      // Antes que el vencimiento: un segundo aviso no escribe nada, aunque el plazo
      // ya haya pasado. Así el plazo se extiende una sola vez, y un pedido avisado
      // nunca vuelve a "sin aviso" (el job no lo cancela).
      if (pedido.comprobanteInformadoEn) {
        return { registrado: false, numero, motivo: "YA_INFORMADO" };
      }

      const ahora = this.ahora();
      if (origen === "cliente" && estaVencido(pedido, ahora)) {
        throw new Error("PEDIDO_VENCIDO");
      }

      await tx.guardarAviso(pedido.id, ahora, plazoTrasAviso(pedido.expiraEn, ahora));
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "aviso",
        estadoAnterior: null,
        estadoNuevo: "comprobante_informado",
        origen,
        usuarioId: quien,
      });
      // Solo el primer aviso llega acá (YA_INFORMADO sale antes, con el pedido bloqueado).
      if (seLeAvisa(origen)) {
        await encolarParaDuena(tx, {
          pedidoId: pedido.id,
          tipo: "aviso_transferencia_informada",
          datos: { numero, total: pedido.total, medioPago: pedido.medioPago },
        });
      }

      return { registrado: true, numero };
    });

    return resultado;
  }

  /**
   * @description La dueña confirma desde el panel que el dinero de una
   * transferencia entró. Es la única forma de aprobar una transferencia: el aviso
   * de la clienta no alcanza (docs/h4-checkout.md, decisiones del 31/10). No hace
   * falta que haya aviso: la clienta puede transferir y no avisar.
   *
   * Usa los mismos efectos que una aprobación de Mercado Pago, sin sus datos.
   * Se puede confirmar con la reserva vencida, mientras el pedido no esté cancelado.
   *
   * Exige el número de operación del banco (threat model de pagos, fila 5; opción 2
   * aprobada por el mentor el 01/12), normalizado (utils/operacionBanco.js). Un
   * número que ya usaron otros pedidos (una transferencia que paga varios pedidos)
   * nunca se acepta en el primer intento: responde OPERACION_YA_USADA con esos
   * pedidos, sus estados, sus totales y la suma con este. Solo con `pagoCompartido`
   * en true se confirma, y queda un evento en cada pedido del grupo.
   *
   * **Orden de bloqueos** (regla de todo el sistema, docs/maquina-estados.md):
   * primero la operación (operaciones_banco), después los pedidos del grupo en orden
   * de id, y al final este pedido. Si InnoDB igual elige esta transacción en un
   * deadlock, ya la deshizo entera: se repite una vez; si vuelve a pasar,
   * CONFLICTO_REINTENTABLE.
   *
   * Todo lo que no confirma (también el doble clic) termina lanzando un error dentro
   * de la transacción, para que se deshaga la fila de la operación que se creó al
   * bloquearla.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} confirmacion - Quién confirma.
   * @param {number} confirmacion.usuarioId - Usuario de la sesión.
   * @param {boolean} confirmacion.verificadoEnBanco - Tiene que ser exactamente true:
   *   la dueña afirma que miró el banco.
   * @param {string} confirmacion.numeroOperacion - Número de operación del banco.
   * @param {boolean} [confirmacion.pagoCompartido] - true solo en el segundo intento,
   *   después de ver los otros pedidos: la dueña afirma que la transferencia cubre
   *   también este pedido. No se guarda: vale para esta confirmación.
   * @param {number[]} [confirmacion.pedidosVistos] - Con pagoCompartido, obligatorio:
   *   los id de los pedidos que vio la dueña en el 409.
   * @param {string} [confirmacion.sumaVista] - Con pagoCompartido, obligatorio: la
   *   sumaConEste que vio.
   * @returns {Promise<{confirmado: boolean, numero: string, motivo?: string,
   *   compartidaCon?: string[]}>} confirmado en false si ya estaba aprobado (motivo
   *   YA_CONFIRMADO); compartidaCon, los números de los otros pedidos del grupo.
   * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO, PEDIDO_NO_PAGABLE,
   *   OPERACION_YA_USADA (details.pedidos y details.sumaConEste),
   *   REVISION_DE_PAGO_PENDIENTE (otro pedido del grupo en revisión, details.pedido),
   *   GRUPO_CAMBIO (el grupo no es el que vio la dueña; los mismos details que
   *   OPERACION_YA_USADA, con el grupo actual) o CONFLICTO_REINTENTABLE (dos deadlocks
   *   seguidos).
   */
  async confirmarPagoTransferencia(
    pedidoId,
    { usuarioId, verificadoEnBanco, numeroOperacion, pagoCompartido, pedidosVistos, sumaVista }
  ) {
    if (!Number.isInteger(usuarioId)) {
      throw new Error("confirmarPagoTransferencia: falta el usuario de la sesión");
    }
    if (verificadoEnBanco !== true) {
      throw new Error("DATOS_INVALIDOS");
    }
    if (pagoCompartido !== undefined && pagoCompartido !== true) {
      throw Object.assign(new Error("DATOS_INVALIDOS"), {
        details: { pagoCompartido: "Solo vale true" },
      });
    }
    // La huella va con pagoCompartido y solo con él.
    if (pagoCompartido === true) {
      const details = erroresDeHuella(pedidosVistos, sumaVista);
      if (details) throw Object.assign(new Error("DATOS_INVALIDOS"), { details });
    } else if (pedidosVistos !== undefined || sumaVista !== undefined) {
      throw Object.assign(new Error("DATOS_INVALIDOS"), {
        details: { pagoCompartido: "pedidosVistos y sumaVista van solo con pagoCompartido" },
      });
    }
    const operacion = normalizarOperacion(numeroOperacion);
    if (!operacion) {
      throw Object.assign(new Error("DATOS_INVALIDOS"), {
        details: { numeroOperacion: "Número de operación inválido" },
      });
    }

    /**
     * @description Abre la transacción y confirma adentro.
     * @returns {Promise<Object>} El resultado de la confirmación.
     */
    const confirmar = () =>
      this.repositorio.transaccion((tx) =>
        this.#confirmarEnTransaccion(tx, pedidoId, {
          usuarioId,
          operacion,
          huella: pagoCompartido === true ? { pedidosVistos, sumaVista } : null,
        })
      );

    try {
      return await this.#conUnReintento(confirmar);
    } catch (error) {
      // El doble clic no es un error, pero se lanzó para deshacer la transacción
      if (error instanceof SinCambios) return error.resultado;
      throw error;
    }
  }

  /**
   * @description Corre un trabajo transaccional y, si la base lo eligió como víctima
   * de un deadlock (ya deshecho entero), lo repite una sola vez.
   * @param {() => Promise<*>} trabajo - Abre y corre la transacción.
   * @returns {Promise<*>} Lo que devuelva el trabajo.
   * @throws {Error} CONFLICTO_REINTENTABLE si el segundo intento también choca.
   */
  async #conUnReintento(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (!this.repositorio.esBloqueoMutuo(error)) throw error;
    }
    try {
      return await trabajo();
    } catch (error) {
      if (this.repositorio.esBloqueoMutuo(error)) {
        throw new Error("CONFLICTO_REINTENTABLE", { cause: error });
      }
      throw error;
    }
  }

  /**
   * @description El cuerpo de confirmarPagoTransferencia, dentro de la transacción.
   * @param {Object} tx - Repositorio transaccional.
   * @param {number} pedidoId - Id del pedido.
   * @param {{usuarioId: number, operacion: string,
   *   huella: {pedidosVistos: number[], sumaVista: string}|null}} datos - Usuario,
   *   número normalizado y, si vino pagoCompartido, lo que vio la dueña.
   * @returns {Promise<{confirmado: true, numero: string, compartidaCon?: string[]}>} El
   *   resultado de la confirmación.
   */
  async #confirmarEnTransaccion(tx, pedidoId, { usuarioId, operacion, huella }) {
    // 1. La operación, 2. los pedidos que ya la usan, 3. este pedido. Siempre así.
    await tx.bloquearOperacionBanco(operacion);
    const grupo = await tx.bloquearGrupoOperacion(operacion);
    const pedido = await tx.bloquearPedido(pedidoId);
    if (!pedido) {
      throw new Error("NO_ENCONTRADO");
    }
    const { numero } = pedido;

    if (pedido.medioPago !== "transferencia") {
      throw new Error("PEDIDO_NO_PAGABLE");
    }
    // Antes que el resto: un doble clic no es un error y no escribe nada (se lanza
    // para deshacer la fila de la operación, si se acaba de crear).
    if (pedido.estadoPago === "aprobado") {
      throw new SinCambios({ confirmado: false, numero, motivo: "YA_CONFIRMADO" });
    }
    const confirmable =
      ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago) && pedido.estadoPedido !== "cancelado";
    if (!confirmable) {
      throw new Error("PEDIDO_NO_PAGABLE");
    }

    const otros = grupo.filter((p) => p.id !== pedido.id);
    if (otros.length > 0) {
      const enRevision = otros.find((p) => p.revisionPagoDesde);
      if (enRevision) {
        throw Object.assign(new Error("REVISION_DE_PAGO_PENDIENTE"), {
          details: { pedido: enRevision.numero },
        });
      }
      if (!huella) {
        throw Object.assign(new Error("OPERACION_YA_USADA"), {
          details: detalleDelGrupo(otros, pedido),
        });
      }
    }

    // Huella contra el TOCTOU (mentor, 03/12): la dueña aprueba lo que vio, no el grupo
    // de ahora. Se compara con las filas ya bloqueadas, siempre que venga
    // pagoCompartido: un grupo vacío tampoco coincide (sin rama aparte).
    if (huella) {
      const detalle = detalleDelGrupo(otros, pedido);
      if (!coincideHuella(huella, otros, detalle.sumaConEste)) {
        throw Object.assign(new Error("GRUPO_CAMBIO"), { details: detalle });
      }
    }

    await tx.guardarOperacionBanco(pedido.id, operacion);

    const sinAviso = pedido.comprobanteInformadoEn ? "" : " Sin aviso previo de la clienta.";
    const conQuien =
      otros.length > 0 ? ` Compartida con ${otros.map((p) => p.numero).join(", ")}.` : "";
    await this.#aplicarAprobacion(tx, pedido, {
      origen: "panel",
      usuarioId,
      detalle: `Transferencia confirmada a mano: se verificó el ingreso en el banco (operación ${operacion}).${conQuien}${sinAviso}`,
    });

    for (const otro of otros) {
      await tx.registrarEvento({
        pedidoId: otro.id,
        campo: "pago",
        estadoAnterior: otro.estadoPago,
        estadoNuevo: otro.estadoPago,
        origen: "panel",
        usuarioId,
        detalle: `Transferencia compartida con ${numero} (operación ${operacion}).`,
      });
    }

    return otros.length > 0
      ? { confirmado: true, numero, compartidaCon: otros.map((p) => p.numero) }
      : { confirmado: true, numero };
  }

  /**
   * @description Deja un pedido para que la dueña lo revise a mano.
   *
   * Si el pedido todavía vence, deja de vencer: el stock queda apartado hasta que
   * alguien decida, en lugar de liberarse solo. Si ya no vence (por ejemplo, se
   * aprobó y hubo un cobro duplicado), solo anota el motivo en la bitácora. En
   * los dos casos le avisa a la dueña.
   *
   * Idempotente por motivo: si el mismo motivo ya está anotado, no escribe ni
   * avisa. Se decide por el evento y no por el vencimiento, porque en un cobro
   * duplicado el pedido ya no vence (lo aprobó el primer pago) y el aviso igual
   * tiene que salir.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} opciones - Datos de la revisión.
   * @param {string} opciones.motivo - Qué hay que revisar, para la bitácora.
   * @returns {Promise<{marcado: boolean, numero?: string, motivo?: string}>}
   *   marcado en true si lo anotó; si no, NO_EXISTE o YA_MARCADO.
   */
  async marcarRevision(pedidoId, { motivo }) {
    const detalle = `Requiere revisión: ${motivo}`;
    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { marcado: false, motivo: "NO_EXISTE" };
      }
      // Decidido con el pedido bloqueado, no con lo que vio quien llama: dos
      // pedidos de link simultáneos pasan los dos el control de afuera, pero solo
      // el primero anota y avisa.
      if (await tx.existeEvento(pedido.id, detalle)) {
        return { marcado: false, numero: pedido.numero, motivo: "YA_MARCADO" };
      }

      if (pedido.expiraEn && ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago)) {
        await tx.guardarDatosPago(pedido.id, { expiraEn: null });
      }
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen: "job",
        detalle,
      });
      await avisarRevision(tx, pedido, "revision");

      return { marcado: true, numero: pedido.numero };
    });

    return resultado;
  }

  /**
   * @description Marca un pedido para revisión de pago: un pago de Mercado Pago
   * cambió de una forma que pone en duda el cobro (devuelto, devuelto en parte,
   * contracargo, disputa, un estado desconocido). Mientras la marca esté, el
   * pedido no se prepara ni se despacha (cambiarEstadoPreparacion).
   *
   * La marca y el evento se escriben en la misma transacción: si falla uno, no
   * queda ninguno. Si el pedido todavía vence, deja de vencer: el stock queda
   * apartado hasta que la dueña decida (mitigado por el panel y por t11).
   *
   * Idempotente por clave (pago, estado y detalle, tal como los devolvió la
   * consulta a Mercado Pago): el mismo aviso repetido no escribe nada, ni siquiera
   * después de que la dueña resolvió la revisión. Un estado nuevo del mismo pago
   * (por ejemplo, de disputa a contracargo) vuelve a marcar.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} datos - Qué cambió.
   * @param {string} datos.pagoId - Id del pago en Mercado Pago, ya saneado.
   * @param {string} datos.estado - Estado del pago, ya saneado.
   * @param {string} datos.detalle - Detalle del estado, ya saneado.
   * @param {string} datos.motivo - Por qué se revisa (clasificarAvisoPago).
   * @param {string} [datos.origen] - webhook, job o cliente.
   * @returns {Promise<{marcado: boolean, numero?: string, motivo?: string}>}
   *   marcado en true si escribió la marca; si no, NO_EXISTE o YA_MARCADO.
   */
  async marcarRevisionPago(pedidoId, { pagoId, estado, detalle, motivo, origen = "webhook" }) {
    const clave = `${pagoId}:${estado}:${detalle}`;
    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { marcado: false, motivo: "NO_EXISTE" };
      }
      if (pedido.revisionPagoClave === clave) {
        return { marcado: false, numero: pedido.numero, motivo: "YA_MARCADO" };
      }

      const ahora = this.ahora();
      await tx.guardarRevisionPago(pedido.id, {
        desde: pedido.revisionPagoDesde ?? ahora,
        clave,
      });
      if (pedido.expiraEn && ESTADOS_PAGO_VENCIBLES.includes(pedido.estadoPago)) {
        await tx.guardarDatosPago(pedido.id, { expiraEn: null });
      }
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen,
        detalle: `Requiere revisión de pago, no se prepara hasta resolverla: pago ${pagoId} ${estado}/${detalle} (${motivo})`,
      });
      await avisarRevision(tx, pedido, "pago_en_duda");

      return { marcado: true, numero: pedido.numero };
    });

    return resultado;
  }

  /**
   * @description Anota en el historial un cambio de un pago que no pone en duda el
   * cobro del pedido: por ejemplo, el pago duplicado que la dueña devolvió. No
   * marca ni bloquea nada. Idempotente: el mismo aviso no se anota dos veces.
   * @param {number} pedidoId - Id del pedido.
   * @param {{pagoId: string, estado: string, detalle: string, origen?: string}} datos
   *   - Pago ya saneado y quién lo informa.
   * @returns {Promise<{anotado: boolean, numero?: string, motivo?: string}>}
   *   anotado en true si escribió el evento; si no, NO_EXISTE o YA_ANOTADO.
   */
  async anotarPago(pedidoId, { pagoId, estado, detalle, origen = "webhook" }) {
    const texto = `Cambio en otro pago, no bloquea el pedido: pago ${pagoId} ${estado}/${detalle}`;
    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        return { anotado: false, motivo: "NO_EXISTE" };
      }
      if (await tx.existeEvento(pedido.id, texto)) {
        return { anotado: false, numero: pedido.numero, motivo: "YA_ANOTADO" };
      }
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen,
        detalle: texto,
      });
      return { anotado: true, numero: pedido.numero };
    });

    return resultado;
  }

  /**
   * @description La dueña resuelve una revisión de pago desde el panel: saca el
   * bloqueo de la preparación. **No cambia el estado del pago**: cancelar o
   * devolver plata siguen siendo acciones aparte, también decididas por una
   * persona. La clave de la revisión se conserva, así el mismo aviso repetido no
   * vuelve a marcar el pedido.
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} resolucion - Datos de la resolución.
   * @param {string} resolucion.motivo - Qué se verificó, para el historial. Obligatorio.
   * @param {number} resolucion.usuarioId - Quién resuelve.
   * @returns {Promise<{resuelto: boolean, numero: string, motivo?: string}>}
   *   motivo SIN_REVISION si el pedido no tenía una revisión pendiente.
   * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO
   */
  async resolverRevisionPago(pedidoId, { motivo, usuarioId }) {
    const motivoLimpio = sinPuntosFinales(String(motivo ?? "").trim());
    if (motivoLimpio.length === 0) {
      throw new Error("DATOS_INVALIDOS");
    }

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        throw new Error("NO_ENCONTRADO");
      }
      const { numero } = pedido;
      if (!pedido.revisionPagoDesde) {
        return { resuelto: false, numero, motivo: "SIN_REVISION" };
      }

      await tx.guardarRevisionPago(pedido.id, { desde: null, clave: pedido.revisionPagoClave });
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen: "panel",
        usuarioId,
        detalle: `Revisión de pago resuelta, se puede preparar. Motivo: ${motivoLimpio}.`,
      });
      return { resuelto: true, numero };
    });

    return resultado;
  }

  /**
   * @description Avanza la preparación de un pedido desde el panel.
   *
   * Reglas de docs/maquina-estados.md: solo se avanza con el pago aprobado, y a
   * "enviado" hace falta el código de seguimiento si el método es envío. Repetir el
   * estado actual (un doble clic) no hace nada y no es un error.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} cambio - Datos del cambio.
   * @param {string} cambio.hacia - en_preparacion, enviado o entregado.
   * @param {string|null} [cambio.seguimiento] - Código del correo, ya validado.
   * @param {number} cambio.usuarioId - Quién lo hace, para la bitácora.
   * @returns {Promise<{cambiado: boolean, numero: string, motivo?: string}>} Si el estado cambió y el número del pedido; motivo YA_REGISTRADO si ya estaba en ese estado.
   * @throws {Error} NO_ENCONTRADO, REVISION_DE_PAGO_PENDIENTE, PEDIDO_INCONSISTENTE,
   *   TRANSICION_INVALIDA, PAGO_NO_APROBADO, SEGUIMIENTO_REQUERIDO
   */
  async cambiarEstadoPreparacion(pedidoId, { hacia, seguimiento = null, usuarioId }) {
    if (!AVANCES_PREPARACION.includes(hacia)) {
      throw new Error("TRANSICION_INVALIDA");
    }

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        throw new Error("NO_ENCONTRADO");
      }
      const { numero } = pedido;

      if (pedido.estadoPedido === hacia) {
        return { cambiado: false, numero, motivo: "YA_REGISTRADO" };
      }
      // Antes que cualquier otra regla: con el pago en revisión (devuelto, en
      // disputa, un estado desconocido) no se prepara ni se despacha, hasta que
      // una persona resuelva la revisión (threat model de pagos, fila 2).
      if (pedido.revisionPagoDesde) {
        throw new Error("REVISION_DE_PAGO_PENDIENTE");
      }
      // Antes de validar la transición, para que valga en cualquier destino de la
      // tabla (también uno que se agregue mañana): un pedido mal guardado no se
      // prepara, no se despacha y no se entrega (D1).
      await exigirPedidoConsistente(tx, pedido.id);
      validarTransicion("preparacion", pedido.estadoPedido, hacia);
      if (pedido.estadoPago !== "aprobado") {
        throw new Error("PAGO_NO_APROBADO");
      }

      const conSeguimiento = hacia === "enviado" && pedido.metodoEntrega === "envio";
      if (conSeguimiento && !seguimiento) {
        throw new Error("SEGUIMIENTO_REQUERIDO");
      }

      await tx.actualizarEstados(pedido.id, { estadoPedido: hacia });
      if (conSeguimiento) {
        await tx.guardarSeguimiento(pedido.id, seguimiento);
      }

      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "preparacion",
        estadoAnterior: pedido.estadoPedido,
        estadoNuevo: hacia,
        origen: "panel",
        usuarioId,
        detalle: conSeguimiento ? `Seguimiento ${seguimiento}` : null,
      });

      if (hacia === "enviado") {
        await encolarParaClienta(tx, {
          pedidoId: pedido.id,
          tipo: "pedido_enviado",
          destinatario: pedido.clienteEmail,
          datos: {
            numero,
            nombre: pedido.clienteNombre,
            metodoEntrega: pedido.metodoEntrega,
            seguimiento: conSeguimiento ? seguimiento : null,
          },
        });
      }

      return { cambiado: true, numero };
    });

    return resultado;
  }

  /**
   * @description Cambia el medio de pago de una venta en persona (canal panel) que
   * todavía no se cobró: la vendedora no siempre sabe al cargarla si le van a pagar
   * en efectivo o por transferencia (revisión del mentor del 12/12, R2).
   *
   * **Cambia solo el medio. No recalcula ningún importe.** El total se acordó en
   * persona al cargar la venta y el producto muchas veces ya se entregó: es el
   * trato con la compradora, no una consecuencia del medio. Recalcularlo sería
   * cambiar el trato sin la otra parte (y las líneas tampoco guardan si el producto
   * estaba en oferta, que desde el #118 decide sobre qué se aplica el ajuste). Por
   * eso el evento deja escrito que el total no cambió: si algún día los descuentos
   * de los dos medios difieren, el historial explica por qué el ajuste no coincide
   * con el porcentaje del medio nuevo.
   *
   * Después del cambio, el cobro sigue por su camino: «Confirmar pago recibido»
   * con el número de operación para la transferencia, y registrarCobroEfectivo
   * (POST /admin/pedidos/{id}/cobro-efectivo) para el efectivo.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} cambio - Datos del cambio.
   * @param {"efectivo"|"transferencia"} cambio.medioPago - Medio nuevo.
   * @param {boolean} [cambio.confirmaSinPago] - Solo al sacar de transferencia una
   *   venta con aviso: la vendedora verificó que ese dinero no llegó (como al
   *   cancelar). En la otra dirección no se pide.
   * @param {number} cambio.usuarioId - Usuario de la sesión.
   * @returns {Promise<{cambiado: boolean, numero: string, motivo?: string}>}
   *   cambiado en false si ya tenía ese medio (motivo MISMO_MEDIO).
   * @throws {Error} DATOS_INVALIDOS, MEDIO_PAGO_NO_DISPONIBLE, NO_ENCONTRADO,
   *   PEDIDO_NO_PAGABLE o COMPROBANTE_INFORMADO.
   */
  async cambiarMedioPago(pedidoId, { medioPago, confirmaSinPago = false, usuarioId }) {
    if (!Number.isInteger(usuarioId)) {
      throw new Error("cambiarMedioPago: falta el usuario de la sesión");
    }
    if (!MEDIOS_CAMBIABLES.includes(medioPago)) {
      throw new Error("DATOS_INVALIDOS");
    }
    if (this.mediosPanel?.[medioPago] !== true) {
      throw new Error("MEDIO_PAGO_NO_DISPONIBLE");
    }

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        throw new Error("NO_ENCONTRADO");
      }
      const { numero } = pedido;

      // Solo ventas en persona, en uno de los dos medios, sin cobrar y sin cancelar.
      // Un pedido de la tienda nunca: su precio y su medio los eligió la clienta.
      const cambiable =
        pedido.canal === "panel" &&
        MEDIOS_CAMBIABLES.includes(pedido.medioPago) &&
        pedido.estadoPago === "pendiente" &&
        pedido.estadoPedido !== "cancelado";
      if (!cambiable) {
        throw new Error("PEDIDO_NO_PAGABLE");
      }
      if (pedido.medioPago === medioPago) {
        return { cambiado: false, numero, motivo: "MISMO_MEDIO" };
      }
      // La compradora avisó que transfirió: sacar la venta de transferencia sin
      // más dejaría esa transferencia sin confirmar ni registrar. Como al cancelar,
      // la vendedora tiene que afirmar que el dinero no llegó. Solo al **salir** de
      // transferencia: el aviso queda grabado, y si la venta vuelve a transferencia
      // (la plata apareció), exigirlo otra vez la obligaría a afirmar algo falso
      // en el historial (revisión del mentor del 12/12, repudio).
      const saleDeTransferenciaAvisada =
        pedido.medioPago === "transferencia" && Boolean(pedido.comprobanteInformadoEn);
      if (saleDeTransferenciaAvisada && !confirmaSinPago) {
        throw new Error("COMPROBANTE_INFORMADO");
      }

      await tx.cambiarMedioPago(pedido.id, medioPago);

      const aviso = saleDeTransferenciaAvisada
        ? " Había un aviso de transferencia: se confirmó que el dinero no llegó."
        : "";
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: pedido.estadoPago,
        origen: "panel",
        usuarioId,
        detalle: `Medio de pago: ${pedido.medioPago} → ${medioPago}. Total sin cambios: $ ${pedido.total} (precio acordado en la venta).${aviso}`,
      });

      return { cambiado: true, numero };
    });

    return resultado;
  }

  /**
   * @description Registra que la vendedora cobró en efectivo una venta en persona
   * que había quedado pendiente: le pagaron después de entregar
   * (`claude/diseno-cobro-venta-en-persona.md`, aprobado con cambios el 12/12).
   *
   * Solo ventas del panel en efectivo, con el pago pendiente y sin cancelar. La
   * vendedora afirma el cobro (`cobroConfirmado` exactamente true) y el importe que
   * vio en el botón (`totalVisto`): si no coincide con el total del pedido, no
   * aprueba (TOTAL_CAMBIO, con el total actual). Es la misma idea que la huella de
   * la transferencia: se aprueba lo que se vio, no lo que hay ahora.
   *
   * Usa los efectos de toda aprobación (#aplicarAprobacion): estado, evento con el
   * usuario y mail de pago confirmado si la compradora tiene email. Como lo hace
   * la dueña, no se le avisa a ella misma. El total del evento sale del pedido, en
   * el servidor, nunca del cuerpo de la petición.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} cobro - Datos del cobro.
   * @param {number} cobro.usuarioId - Usuario de la sesión.
   * @param {boolean} cobro.cobroConfirmado - Tiene que ser exactamente true.
   * @param {string} cobro.totalVisto - Importe que vio la vendedora, "7650.00".
   * @returns {Promise<{registrado: boolean, numero: string, motivo?: string}>}
   *   registrado en false si ya estaba cobrada (motivo YA_COBRADO).
   * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO, PEDIDO_NO_PAGABLE, TOTAL_CAMBIO
   *   (details.totalActual) o CONFLICTO_REINTENTABLE.
   */
  async registrarCobroEfectivo(pedidoId, { usuarioId, cobroConfirmado, totalVisto }) {
    if (!Number.isInteger(usuarioId)) {
      throw new Error("registrarCobroEfectivo: falta el usuario de la sesión");
    }
    if (cobroConfirmado !== true) {
      throw new Error("DATOS_INVALIDOS");
    }
    if (typeof totalVisto !== "string" || !FORMATO_IMPORTE.test(totalVisto)) {
      throw Object.assign(new Error("DATOS_INVALIDOS"), {
        details: { totalVisto: "Importe con dos decimales" },
      });
    }

    /**
     * @description Abre la transacción y registra el cobro adentro.
     * @returns {Promise<Object>} El resultado del cobro.
     */
    const cobrar = () =>
      this.repositorio.transaccion(async (tx) => {
        const pedido = await tx.bloquearPedido(pedidoId);
        if (!pedido) {
          throw new Error("NO_ENCONTRADO");
        }
        const { numero } = pedido;

        // Las dos condiciones: el efectivo solo existe en el panel, pero si un día
        // otro camino lo creara en la tienda, acá igual no se aprueba.
        if (pedido.medioPago !== "efectivo" || pedido.canal !== "panel") {
          throw new Error("PEDIDO_NO_PAGABLE");
        }
        // Antes que el resto: el doble clic no es un error y no escribe nada.
        if (pedido.estadoPago === "aprobado") {
          return { registrado: false, numero, motivo: "YA_COBRADO" };
        }
        if (pedido.estadoPago !== "pendiente" || pedido.estadoPedido === "cancelado") {
          throw new Error("PEDIDO_NO_PAGABLE");
        }
        if (aCentavos(totalVisto) !== aCentavos(pedido.total)) {
          throw Object.assign(new Error("TOTAL_CAMBIO"), {
            details: { totalActual: aImporte(aCentavos(pedido.total)) },
          });
        }

        await this.#aplicarAprobacion(tx, pedido, {
          origen: "panel",
          usuarioId,
          detalle: `Cobro en efectivo de $ ${aImporte(aCentavos(pedido.total))} registrado desde el panel.`,
        });

        return { registrado: true, numero };
      });

    const resultado = await this.#conUnReintento(cobrar);
    return resultado;
  }

  /**
   * @description Cancela a mano un pedido sin pagar y devuelve su stock.
   *
   * Solo pedidos con el pago pendiente o rechazado: uno aprobado se devuelve con su
   * dinero (t13c). Si la clienta avisó que transfirió, hace falta confirmar que el
   * dinero no llegó: el aviso no prueba que haya llegado, pero tampoco que no.
   * Cancelar dos veces no repone dos veces: la segunda encuentra el pedido cancelado.
   *
   * @param {number} pedidoId - Id del pedido.
   * @param {Object} cancelacion - Datos de la cancelación.
   * @param {string} cancelacion.motivo - Por qué, para la bitácora. Obligatorio.
   * @param {boolean} [cancelacion.confirmaSinPago] - Verificó que la transferencia avisada no llegó.
   * @param {number} cancelacion.usuarioId - Quién cancela, para la bitácora.
   * @returns {Promise<{cancelado: boolean, numero: string, motivo?: string}>} Si se canceló y el número del pedido; motivo YA_CANCELADO si ya estaba cancelado.
   * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO, PEDIDO_INCONSISTENTE, PEDIDO_PAGADO, COMPROBANTE_INFORMADO, TRANSICION_INVALIDA, PAGO_EN_CURSO
   */
  async cancelarManual(pedidoId, { motivo, confirmaSinPago = false, usuarioId }) {
    // Sin puntos ni espacios al final: "....." no es un motivo, y "Pidió
    // cancelar ..." no tiene que quedar como "Motivo: Pidió cancelar ..".
    const motivoLimpio = sinPuntosFinales(String(motivo ?? "").trim());
    if (motivoLimpio.length === 0) {
      throw new Error("DATOS_INVALIDOS");
    }

    const resultado = await this.repositorio.transaccion(async (tx) => {
      const pedido = await tx.bloquearPedido(pedidoId);
      if (!pedido) {
        throw new Error("NO_ENCONTRADO");
      }
      const { numero } = pedido;

      if (pedido.estadoPago === "cancelado" && pedido.estadoPedido === "cancelado") {
        return { cancelado: false, numero, motivo: "YA_CANCELADO" };
      }
      // Explícito y primero: el rechazo no depende de que reponer stock falle más
      // abajo, ni de en qué estado esté el pedido (D1).
      await exigirPedidoConsistente(tx, pedido.id);
      if (pedido.estadoPago === "aprobado") {
        throw new Error("PEDIDO_PAGADO");
      }
      if (!PAGOS_CANCELABLES.includes(pedido.estadoPago)) {
        throw new Error("TRANSICION_INVALIDA");
      }
      if (pedido.estadoPedido !== "nuevo") {
        throw new Error("TRANSICION_INVALIDA");
      }
      // Si alguna vez se creó un link de Mercado Pago, pudo haber un pago, incluso
      // uno en proceso que se apruebe después del vencimiento. Esos pedidos los
      // cancela el job, que antes le pregunta a Mercado Pago.
      if (pedido.mpPreferenceId) {
        throw new Error("PAGO_EN_CURSO");
      }
      if (pedido.comprobanteInformadoEn && !confirmaSinPago) {
        throw new Error("COMPROBANTE_INFORMADO");
      }

      validarTransicion("pago", pedido.estadoPago, "cancelado");
      validarTransicion("preparacion", pedido.estadoPedido, "cancelado");

      await reponerStockDelPedido(tx, pedido.id);
      await tx.actualizarEstados(pedido.id, {
        estadoPago: "cancelado",
        estadoPedido: "cancelado",
      });

      const confirmacion = pedido.comprobanteInformadoEn
        ? " Comprobante informado: se confirmó que el dinero no llegó."
        : "";
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "pago",
        estadoAnterior: pedido.estadoPago,
        estadoNuevo: "cancelado",
        origen: "panel",
        usuarioId,
        detalle: `Cancelado a mano, stock devuelto. Motivo: ${motivoLimpio}.${confirmacion}`,
      });
      await tx.registrarEvento({
        pedidoId: pedido.id,
        campo: "preparacion",
        estadoAnterior: pedido.estadoPedido,
        estadoNuevo: "cancelado",
        origen: "panel",
        usuarioId,
      });
      await encolarParaClienta(tx, {
        pedidoId: pedido.id,
        tipo: "pedido_cancelado",
        destinatario: pedido.clienteEmail,
        datos: {
          numero,
          nombre: pedido.clienteNombre,
          medioPago: pedido.medioPago,
          motivo: "tienda",
        },
      });

      return { cancelado: true, numero };
    });

    return resultado;
  }
}

module.exports = { PedidoEstadoService, reponerStockDelPedido, estaVencido, avisoVencido, PLAZO_AVISO_HORAS, AVANCES_PREPARACION, SEGUIMIENTO_VALIDO, sinPuntosFinales, };
