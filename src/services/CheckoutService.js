const crypto = require("crypto");

const { Cotizador } = require("./cotizador");
const { sanearUserAgent, resolverConsentimiento } = require("./eventosMeta");
const { aCentavos } = require("../utils/dinero");
const { decidirReintentoMP } = require("./decidirReintentoMP");
const { estaVencido } = require("./PedidoEstadoService");
const { encolarParaClienta } = require("./mailsClienta");
const { encolarParaDuena } = require("./mailsDuena");
const { itemPublico } = require("./sets/itemsDelPedido");
const { zonaCubreCp, normalizarCp } = require("./envios/zonaPorCp");
const { exigirEnvioCoherente } = require("./envios/coherenciaEnvio");
const { plazosTransferencia, cupoTransferencia } = require("../config/transferencia");
const {
  normalizarVenta,
  validarVentaPanel,
  normalizarClave,
  huellaDeVenta,
} = require("./ventaPanel");

/** Una preferencia se reusa si le quedan al menos estos minutos de vida. */
const MARGEN_PREFERENCIA_MS = 5 * 60 * 1000;

/**
 * @description Caracteres del número de pedido. Sin 0, O, 1, I ni L: se confunden
 * al dictar el número por teléfono o al leerlo en un mensaje.
 */
const ALFABETO = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/**
 * @description Largo de la parte aleatoria. Con 31 caracteres, seis posiciones dan
 * casi novecientos millones de combinaciones: imposible de adivinar, y el número es
 * la llave para consultar el pedido sin iniciar sesión.
 */
const LARGO_NUMERO = 6;

/**
 * @description Horas que el stock queda apartado según el medio de pago. Con
 * transferencia, si la clienta avisa que pagó, el plazo se extiende una sola vez
 * (TRANSFERENCIA_AVISO_HORAS, ver PedidoEstadoService).
 */
const VENCIMIENTO_HORAS = Object.freeze({
  mercadopago: 1,
  // Configurable (TRANSFERENCIA_RESERVA_HORAS, 2 por defecto): ver config/transferencia.
  transferencia: plazosTransferencia.reservaHoras,
});

const MEDIOS = Object.keys(VENCIMIENTO_HORAS);

/**
 * @description Lo que distingue a cada canal en la creación de un pedido. Son
 * fijos y privados de este módulo: desde afuera solo se elige el método
 * (crearPedido o registrarVentaDelPanel), nunca se arma un canal a medida.
 *
 * - canal, que se guarda en el pedido.
 * - incluirEfectivo, si el cotizador ofrece el efectivo (solo el panel).
 * - vence, si el stock apartado vence solo. Las ventas del panel no: la dueña las
 *   cancela a mano si no le pagan.
 * - origenEvento, el origen del evento con el que nace el pedido.
 */
const PERFIL_TIENDA = Object.freeze({
  canal: "tienda",
  incluirEfectivo: false,
  vence: true,
  origenEvento: "checkout",
});
const PERFIL_PANEL = Object.freeze({
  canal: "panel",
  incluirEfectivo: true,
  vence: false,
  origenEvento: "panel",
});

/** Estados de pago desde los que todavía se puede pagar con Mercado Pago. */
const ESTADOS_PAGABLES = Object.freeze(["pendiente", "rechazado"]);

/**
 * @description Datos para transferir, solo mientras la clienta tenga que pagar:
 * pedido por transferencia, pago pendiente o rechazado y reserva vigente (o
 * vencida pero con aviso, que espera a la dueña). En cualquier otro caso, null:
 * no se le muestra un alias a quien ya no tiene que transferir.
 * @param {Object} pedido - Pedido guardado.
 * @param {Object} config - Configuración del servicio.
 * @param {Date} ahora - Momento de referencia.
 * @returns {{alias: string, cbu: string, titular: string, monto: string}|null} Los
 *   datos con el total del pedido, o null.
 */
const datosParaTransferir = (pedido, config, ahora) => {
  const datos = config.datosTransferencia;
  if (config.transferenciaHabilitada !== true || !datos) return null;
  if (pedido.medioPago !== "transferencia") return null;
  if (!ESTADOS_PAGABLES.includes(pedido.estadoPago)) return null;
  if (estaVencido(pedido, ahora)) return null;

  return { alias: datos.alias, cbu: datos.cbu, titular: datos.titular, monto: pedido.total };
};

/**
 * @description Normaliza un número de pedido y verifica su forma.
 * @param {string} numero - Número tal como llegó.
 * @returns {string} Número en mayúsculas y sin espacios.
 * @throws {Error} NO_ENCONTRADO si no tiene forma de número de pedido.
 */
const normalizarNumero = (numero) => {
  const texto = String(numero ?? "")
    .trim()
    .toUpperCase();
  if (!/^VEL-[A-Z0-9]{4,12}$/.test(texto)) {
    throw new Error("NO_ENCONTRADO");
  }
  return texto;
};

/**
 * @description Genera un número de pedido con aleatoriedad criptográfica.
 *
 * `Math.random()` es predecible: con suficientes números vistos se pueden deducir
 * los siguientes. Como el número funciona como llave, se usa `crypto`.
 *
 * @returns {string} Por ejemplo "VEL-4K7Q2X".
 */
const generarNumero = () => {
  let parte = "";
  for (let i = 0; i < LARGO_NUMERO; i++) {
    parte += ALFABETO[crypto.randomInt(ALFABETO.length)];
  }
  return `VEL-${parte}`;
};

/**
 * @description Crea un error de datos inválidos con el detalle por campo.
 * @param {Object} details - Mensajes por campo.
 * @returns {Error} Error con details adjunto.
 */
const datosInvalidos = (details) => {
  const error = new Error("DATOS_INVALIDOS");
  error.details = details;
  return error;
};

/**
 * @description Verifica las reglas que dependen de más de un campo. El formato de
 * cada campo lo valida la ruta; acá va lo que la ruta no puede saber sola.
 * @param {Object} entrada - Datos del checkout.
 * @param {Object} entrada.entrega - Método de entrega, zona y dirección.
 * @param {string} entrada.medioPago - "mercadopago" o "transferencia".
 * @param {string} entrada.totalEsperado - Total que la clienta vio en pantalla.
 * @returns {void}
 * @throws {Error} DATOS_INVALIDOS
 */
const validarCoherencia = ({ entrega, medioPago, totalEsperado }) => {
  if (!MEDIOS.includes(medioPago)) {
    throw datosInvalidos({ medioPago: "Elegí cómo vas a pagar" });
  }

  if (entrega?.metodo === "correo") {
    // La forma de `entrega.correo` y que no vengan zona ni CP o provincia en la
    // dirección lo valida la ruta (validators/envioCorreo.js). Acá, lo que depende del
    // tipo: a domicilio hace falta la dirección; a sucursal, no va.
    const tipo = entrega.correo?.tipo;
    if (tipo === "domicilio") {
      const d = entrega.direccion ?? {};
      const faltan = ["calle", "numero", "ciudad"].filter((c) => !String(d[c] ?? "").trim());
      if (faltan.length > 0) {
        throw datosInvalidos(
          Object.fromEntries(faltan.map((c) => [`entrega.direccion.${c}`, "Falta este dato"]))
        );
      }
    } else if (tipo !== "sucursal") {
      throw datosInvalidos({ "entrega.correo.tipo": "Elegí domicilio o sucursal" });
    }
  } else if (entrega?.metodo === "envio") {
    const d = entrega.direccion ?? {};
    const faltan = ["calle", "numero", "ciudad", "provincia", "cp"].filter(
      (c) => !String(d[c] ?? "").trim()
    );
    if (!entrega.zonaEnvioId) {
      throw datosInvalidos({ "entrega.zonaEnvioId": "Elegí la zona de envío" });
    }
    if (faltan.length > 0) {
      throw datosInvalidos(
        Object.fromEntries(faltan.map((c) => [`entrega.direccion.${c}`, "Falta este dato"]))
      );
    }
  } else if (entrega?.metodo !== "retiro") {
    throw datosInvalidos({ "entrega.metodo": "Elegí envío o retiro" });
  }

  // aCentavos lanza DATOS_INVALIDOS si no tiene forma de importe
  aCentavos(totalEsperado);
};

/**
 * @description Fuente de datos para el cotizador dentro de la transacción. Lee las
 * variantes bloqueadas y se queda con una copia, para recuperar datos que el
 * cotizador no devuelve, como el SKU que el ítem del pedido tiene que congelar.
 */
class FuenteQueRecuerda {
  /**
   * @description Envuelve al repositorio transaccional.
   * @param {Object} tx - Repositorio transaccional.
   */
  constructor(tx) {
    this.tx = tx;
    this.leidas = new Map();
    this.zona = null;
  }

  /**
   * @description Lee las variantes bloqueadas y guarda una copia de cada una.
   * @param {number[]} ids - Ids de las variantes.
   * @returns {Promise<Array<Object>>} Variantes bloqueadas.
   */
  async buscarVariantes(ids) {
    const variantes = await this.tx.buscarVariantes(ids);
    variantes.forEach((v) => this.leidas.set(v.id, v));
    return variantes;
  }

  /**
   * @description Configuración de los sets, dentro de la transacción (después del
   * bloqueo de las variantes).
   * @param {number[]} ids - Variantes de los sets.
   * @returns {Promise<Map<number, Array<Object>>>} Las partes de cada set.
   */
  buscarPartesDeSets(ids) {
    return this.tx.buscarPartesDeSets(ids);
  }

  /**
   * @description Busca una zona de envío dentro de la transacción y se queda con
   * ella, para controlar después que llegue al CP de la dirección (zonaPorCp).
   * @param {number} id - Id de la zona.
   * @returns {Promise<Object|null>} Zona, o null.
   */
  async buscarZonaEnvio(id) {
    this.zona = await this.tx.buscarZonaEnvio(id);
    return this.zona;
  }

  /**
   * @description Lista las zonas de envío dentro de la transacción.
   * @returns {Promise<Array<Object>>} Zonas.
   */
  listarZonasEnvio() {
    return this.tx.listarZonasEnvio();
  }
}

/**
 * @description Servicio de checkout: convierte un carrito en un pedido con el stock
 * apartado.
 *
 * Todo pasa dentro de una transacción. Si cualquier paso falla, no queda nada: ni
 * stock descontado, ni pedido a medias, ni mail en la bandeja.
 */
class CheckoutService {
  /**
   * @description Instancia el servicio.
   * @param {Object} pedidoRepository - Implementación de PedidoRepository.
   * @param {Object} [config] - Parámetros comerciales, los mismos del cotizador.
   * @param {() => Date} [ahora] - Reloj. Se inyecta para poder probar los vencimientos.
   * @param {Object|null} [procesadorPagos] - Implementación de ProcesadorPagos.
   * @param {{error: Function}} [logger] - Dónde anotar las fallas del procesador.
   * @param {Object} [dependencias] - Servicios para el reintento de pago.
   * @param {Object} [dependencias.pagoService] - Aplica un pago aprobado
   *   (PagoWebhookService).
   * @param {Object} [dependencias.pedidoEstadoService] - Marca revisiones
   *   (PedidoEstadoService).
   * @param {Object} [dependencias.cotizadorPrevio] - Cotizador con el repositorio común
   *   (sin transacción) y el EnvioCorreoService: cotiza el envío por Correo **antes** de
   *   abrir la transacción del pedido (C2). Sin él, el envío por Correo no está.
   */
  constructor(
    pedidoRepository,
    config = {},
    ahora = () => new Date(),
    procesadorPagos = null,
    logger = console,
    { pagoService = null, pedidoEstadoService = null, cotizadorPrevio = null } = {}
  ) {
    this.repositorio = pedidoRepository;
    this.config = config;
    this.ahora = ahora;
    this.procesadorPagos = procesadorPagos;
    this.logger = logger;
    this.pagoService = pagoService;
    this.pedidoEstadoService = pedidoEstadoService;
    this.cotizadorPrevio = cotizadorPrevio;
  }

  /**
   * @description Crea un pedido con el stock apartado.
   *
   * Reusa el cotizador, pero dándole como fuente de datos las variantes bloqueadas
   * dentro de la transacción: el cálculo es el mismo código, sobre filas que nadie
   * puede cambiar hasta que termine.
   *
   * Es más estricto que el cotizador: nunca cobra algo distinto de lo que la clienta
   * vio. Si algo del carrito cambió, o si el total no coincide con el que se le
   * mostró, rechaza y el frontend vuelve a cotizar.
   *
   * @param {Object} entrada - Carrito, clienta, entrega, medio de pago y total visto.
   * @param {Object} [contexto] - Lo que no viene en el cuerpo.
   * @param {*} [contexto.userAgent] - Encabezado User-Agent. Se guarda saneado, solo
   *   si la configuración lo pide (`guardarUserAgent`, la compra para Meta) y la
   *   clienta consintió: sin consentimiento no hace falta (minimización).
   * @param {*} [contexto.consentimientoMeta] - La elección del aviso de privacidad.
   * @param {*} [contexto.versionPrivacidad] - La versión del texto que vio.
   * @returns {Promise<Object>} Número, total, medio de pago, vencimiento y, con
   *   Mercado Pago, `urlPago` (null si el procesador no respondió).
   * @throws {Error} DATOS_INVALIDOS, CARRITO_DESACTUALIZADO, TOTAL_CAMBIO,
   *   CARRITO_SIN_ITEMS_VALIDOS, ZONA_INVALIDA, STOCK_INSUFICIENTE
   */
  async crearPedido(
    entrada,
    { userAgent = null, consentimientoMeta = false, versionPrivacidad = null } = {}
  ) {
    validarCoherencia(entrada);
    // Antes de apartar nada: si Mercado Pago no está configurado, un pedido con ese
    // medio no se podría cobrar nunca y su reserva no vencería (el job no cancela
    // ante la duda). Se rechaza acá: ni pedido, ni stock apartado, ni mail.
    if (entrada.medioPago === "mercadopago" && this.procesadorPagos?.configurado === false) {
      throw new Error("PROCESADOR_NO_CONFIGURADO");
    }

    // Lo mismo con la transferencia sin datos bancarios válidos: la clienta no
    // tendría a dónde transferir. Solo se acepta si la configuración lo dice.
    if (entrada.medioPago === "transferencia" && this.config.transferenciaHabilitada !== true) {
      throw new Error("MEDIO_PAGO_NO_DISPONIBLE");
    }

    const { cliente, medioPago } = entrada;

    // Envío por Correo (diseno-e1-tienda-correo.md). Con el interruptor apagado, no
    // está (D8). Encendido, se cotiza acá, **antes de abrir la transacción** (C2): si
    // la llamada al Correo corriera adentro, las filas de las variantes quedarían
    // bloqueadas hasta que el Correo conteste. Adentro solo se compara.
    let envioPrecotizado = null;
    if (entrada.entrega.metodo === "correo") {
      if (this.config.envioCorreoTienda !== true || this.cotizadorPrevio === null) {
        throw Object.assign(new Error("ENVIO_NO_DISPONIBLE"), {
          details: { motivo: "DESHABILITADO" },
        });
      }
      const previa = await this.cotizadorPrevio.cotizar({
        items: entrada.items,
        correo: entrada.entrega.correo,
        medioPago,
        canalEnvio: "checkout",
        incluirPrecotizacion: true,
      });
      envioPrecotizado = previa.precotizacionEnvio;
    }

    // Se espera la transacción y no se devuelve a secas: crearPedido tiene que
    // seguir siendo async para que los errores de validarCoherencia lleguen como
    // promesa rechazada.
    const resultado = await this.repositorio.transaccion(async (tx) => {
      // El cupo va antes que todo lo demás de la transacción: ver #exigirCupoTransferencia.
      if (medioPago === "transferencia") {
        await this.#exigirCupoTransferencia(tx);
      }
      const consentimiento = resolverConsentimiento(consentimientoMeta, versionPrivacidad);
      const guardarNavegador =
        this.config.guardarUserAgent === true && consentimiento.consentimientoMeta === true;
      return this.#crearEnTransaccion(tx, entrada, PERFIL_TIENDA, {
        userAgent: guardarNavegador ? sanearUserAgent(userAgent) : null,
        ...consentimiento,
        envioPrecotizado,
      });
    });

    // El id es interno: la respuesta pública identifica el pedido por su número
    const { pedidoId, ...publico } = resultado;
    if (medioPago !== "mercadopago") {
      return publico;
    }

    // Fuera de la transacción: el pedido ya está confirmado y el stock apartado. Si
    // Mercado Pago falla, el pedido sigue en pie y la clienta reintenta el pago.
    try {
      const urlPago = await this.#crearPreferencia({
        id: pedidoId,
        numero: publico.numero,
        total: publico.total,
        email: cliente.email.trim().toLowerCase(),
        expiraEn: publico.expiraEn,
      });
      return { ...publico, urlPago };
    } catch (error) {
      this.logger.error(
        `[checkout] ${publico.numero}: no se pudo crear el pago (${error.message})`,
        error.cause ?? ""
      );
      return { ...publico, urlPago: null };
    }
  }

  /**
   * @description Registra una venta hecha fuera de la tienda (WhatsApp, teléfono,
   * en persona), desde el panel. Es un pedido con canal "panel", el mismo stock y el
   * mismo historial, creado por el mismo núcleo que la tienda.
   *
   * Idempotente: el panel manda una clave por venta. Si la clave ya se usó con el
   * mismo contenido (un reintento), devuelve la venta original sin tocar nada más:
   * ni stock, ni eventos, ni mails. Con otro contenido, CLAVE_REUTILIZADA. Si dos
   * reintentos llegan a la vez, el índice único de la base frena al segundo, que
   * vuelve atrás entero y responde como reintento.
   *
   * Efectivo cobrado: el pago nace aprobado, con un solo evento. Efectivo sin cobrar
   * y transferencia: pendiente, sin vencimiento (la dueña la cancela a mano, y la
   * transferencia se aprueba con "Confirmar pago recibido").
   *
   * @param {Object} datos - Datos validados de la venta (ver normalizarVenta).
   * @param {Object} contexto - Lo que no viene del cuerpo.
   * @param {number} contexto.usuarioId - Quién registra la venta: sale de la sesión.
   * @param {string} contexto.claveVenta - El encabezado Idempotency-Key (un UUID).
   * @returns {Promise<{creada: boolean, venta: Object}>} creada: false si fue un
   *   reintento. venta: id, número, total, estado de pago y medio.
   * @throws {Error} DATOS_INVALIDOS, MEDIO_PAGO_NO_DISPONIBLE, CLAVE_REUTILIZADA,
   *   CARRITO_DESACTUALIZADO, TOTAL_CAMBIO, CARRITO_SIN_ITEMS_VALIDOS, ZONA_INVALIDA,
   *   STOCK_INSUFICIENTE
   */
  async registrarVentaDelPanel(datos, { usuarioId, claveVenta } = {}) {
    if (!Number.isInteger(usuarioId) || usuarioId < 1) {
      throw new Error("DATOS_INVALIDOS");
    }
    const clave = normalizarClave(claveVenta);
    const venta = normalizarVenta(datos);
    validarVentaPanel(venta);

    // Antes de la transacción, como la tienda: un medio deshabilitado por su
    // configuración no se usa. El cotizador calcula el descuento aunque el medio no
    // esté disponible; sin esta puerta, un DESCUENTO_EFECTIVO inválido (descuento 0)
    // cobraría sin descuento y sin aviso.
    if (this.config.mediosDisponibles?.[venta.medioPago] !== true) {
      throw new Error("MEDIO_PAGO_NO_DISPONIBLE");
    }

    const huella = huellaDeVenta(venta);
    const previa = await this.#ventaPrevia(clave, huella);
    if (previa) return { creada: false, venta: previa };

    const cobrada = venta.cobradoEnEfectivo === true;
    let resultado;
    try {
      resultado = await this.repositorio.transaccion((tx) =>
        this.#crearEnTransaccion(tx, venta, PERFIL_PANEL, {
          estadoPago: cobrada ? "aprobado" : "pendiente",
          usuarioId,
          detalle: cobrada
            ? "Cobrado en efectivo al registrar la venta"
            : "Venta registrada desde el panel",
          claveVenta: clave,
          huellaVenta: huella,
        })
      );
    } catch (error) {
      // Si otro reintento con la misma clave ganó la carrera, esta transacción ya
      // volvió atrás entera (stock, eventos, mail) y se responde como reintento. No
      // solo ante el choque con el índice (CLAVE_VENTA_DUPLICADA): si la otra se llevó
      // la última unidad, esta encuentra el stock en 0 al pasar el bloqueo y falla
      // antes del INSERT (por ejemplo, CARRITO_SIN_ITEMS_VALIDOS). Por eso, ante
      // cualquier error, se vuelve a mirar la clave; si no hay venta, sigue el error.
      let ganadora;
      try {
        ganadora = await this.#ventaPrevia(clave, huella);
      } catch (errorAlBuscar) {
        // Si la clave se usó con otra venta, ese es el error que importa. Si la
        // búsqueda falló por otra cosa, sigue el error original: es el que explica
        // qué pasó, y no tiene que quedar tapado por el de la búsqueda.
        if (errorAlBuscar.message === "CLAVE_REUTILIZADA") throw errorAlBuscar;
        throw error;
      }
      if (ganadora) return { creada: false, venta: ganadora };
      throw error;
    }

    return {
      creada: true,
      venta: {
        id: resultado.pedidoId,
        numero: resultado.numero,
        total: resultado.total,
        estadoPago: resultado.estadoPago,
        medioPago: resultado.medioPago,
      },
    };
  }

  /**
   * @description Busca una venta ya registrada con esa clave.
   * @param {string} clave - Clave de idempotencia, normalizada.
   * @param {string} huella - Huella de la venta que se quiere registrar.
   * @returns {Promise<Object|null>} La venta (id, número, total, estado de pago y
   *   medio, con el estado actual), o null si la clave no se usó.
   * @throws {Error} CLAVE_REUTILIZADA si la clave se usó con otro contenido.
   */
  async #ventaPrevia(clave, huella) {
    const pedido = await this.repositorio.buscarPorClaveVenta(clave);
    if (!pedido) return null;
    if (pedido.huellaVenta !== huella) {
      throw new Error("CLAVE_REUTILIZADA");
    }
    return {
      id: pedido.id,
      numero: pedido.numero,
      total: pedido.total,
      estadoPago: pedido.estadoPago,
      medioPago: pedido.medioPago,
    };
  }

  /**
   * @description Cupo de pedidos de la tienda por transferencia sin pagar
   * (hallazgo H3 de la t46). Sin esto, pedidos que nadie paga pueden apartar el
   * stock de todo el catálogo, y el limitador por IP no lo frena.
   *
   * **Tiene que ser lo primero de la transacción.** Primero se toma la fila del
   * cupo: los checkouts por transferencia esperan acá, de a uno. Después se
   * cuenta: en REPEATABLE READ, esa es la primera lectura común y fija la foto
   * de la base, así que ve el pedido que confirmó el checkout anterior. Una
   * lectura común antes del bloqueo (por ejemplo, la zona de envío) fijaría una
   * foto vieja y contaría de menos. Lo prueba
   * scripts/probar-cupo-transferencia.js contra MySQL.
   *
   * Orden de bloqueos: cupo, después variantes (por id). La fila del cupo solo la
   * toman los checkouts por transferencia, siempre primero: no hay bloqueo mutuo.
   * @param {Object} tx - Transacción del repositorio.
   * @returns {Promise<void>}
   * @throws {Error} MEDIO_PAGO_NO_DISPONIBLE si el cupo está lleno. Es el mismo
   *   error que con la transferencia apagada: no dice cuántos pedidos hay.
   */
  async #exigirCupoTransferencia(tx) {
    await tx.tomarCupoTransferencia();
    const sinPagar = await tx.contarTransferenciasSinPagar();
    const maximo = this.config.transferenciaPendientesMax ?? cupoTransferencia.maximo;
    if (sinPagar >= maximo) {
      this.logger.warn?.(`[transferencia] cupo lleno: ${sinPagar} de ${maximo} sin pagar`);
      throw new Error("MEDIO_PAGO_NO_DISPONIBLE");
    }
  }

  /**
   * @description El núcleo de la creación de un pedido, el mismo para cualquier
   * canal: cotiza sobre las variantes bloqueadas, verifica que nada haya cambiado
   * desde lo que se mostró, descuenta el stock (siempre en el mismo orden, para no
   * trabarse con otra compra), genera el número y guarda el pedido, sus ítems, el
   * evento inicial y el mail. Se llama adentro de una transacción: si algo falla,
   * no queda nada a medias.
   *
   * Las reglas propias de cada canal (qué medios acepta, qué se valida antes) las
   * pone quien lo llama. Lo que cambia la creación llega en dos partes: el perfil
   * del canal (fijo, PERFIL_TIENDA o PERFIL_PANEL) y los datos de este pedido,
   * ya validados por el método que lo llama.
   *
   * @param {Object} tx - Repositorio transaccional.
   * @param {Object} entrada - Carrito, clienta, entrega, medio de pago y total visto,
   *   ya validados por el canal.
   * @param {Readonly<Object>} perfil - PERFIL_TIENDA o PERFIL_PANEL.
   * @param {Object} [delPedido] - Lo propio de este pedido (solo el panel lo usa).
   * @param {"pendiente"|"aprobado"} [delPedido.estadoPago="pendiente"] - Estado con
   *   el que nace el pago.
   * @param {number|null} [delPedido.usuarioId=null] - Quién lo registró (sesión).
   * @param {string|null} [delPedido.detalle=null] - Detalle del evento inicial.
   * @param {string|null} [delPedido.claveVenta=null] - Clave de idempotencia.
   * @param {string|null} [delPedido.huellaVenta=null] - Huella del contenido.
   * @param {string|null} [delPedido.userAgent=null] - Navegador ya saneado (solo la tienda).
   * @param {boolean} [delPedido.consentimientoMeta=false] - Consentimiento ya resuelto (solo la tienda).
   * @param {string|null} [delPedido.consentimientoMetaVersion=null] - Versión aceptada.
   * @param {Object|null} [delPedido.envioPrecotizado=null] - El envío por Correo
   *   cotizado antes de la transacción (solo la tienda, con `metodo: "correo"`).
   * @returns {Promise<Object>} Id, número, estado de pago, medio, total y vencimiento.
   * @throws {Error} CARRITO_DESACTUALIZADO, TOTAL_CAMBIO, CARRITO_SIN_ITEMS_VALIDOS,
   *   ZONA_INVALIDA, STOCK_INSUFICIENTE, CLAVE_VENTA_DUPLICADA
   */
  async #crearEnTransaccion(
    tx,
    entrada,
    perfil,
    {
      estadoPago = "pendiente",
      usuarioId = null,
      detalle = null,
      claveVenta = null,
      huellaVenta = null,
      userAgent = null,
      consentimientoMeta = false,
      consentimientoMetaVersion = null,
      envioPrecotizado = null,
    } = {}
  ) {
    const { items, cliente, entrega, medioPago, totalEsperado, notas } = entrada;
    const envio = entrega.metodo === "envio";
    const correo = entrega.metodo === "correo";
    const fuente = new FuenteQueRecuerda(tx);
    // Sin `envioCorreo`: este cotizador no puede llamar al Correo con las filas
    // bloqueadas (C2). Con envío por Correo, usa la precotización o rechaza.
    const cotizador = new Cotizador(fuente, { ...this.config, envioCorreo: null });
    const cotizacion = await cotizador.cotizar({
      items,
      zonaEnvioId: envio ? entrega.zonaEnvioId : null,
      medioPago,
      incluirEfectivo: perfil.incluirEfectivo,
      // Con «envio» por zona, sin zona el cotizador rechaza: nunca un envío gratis.
      metodoEntrega: correo ? "envio" : entrega.metodo,
      ...(correo ? { correo: entrega.correo, envioPrecotizado } : {}),
    });

    // La zona la elige la clienta y la dirección la escribe ella: la zona tiene que
    // llegar a ese CP (D9, C1). Antes de mirar el total y de tocar el stock. Vale
    // para la tienda y para las ventas del panel: es el núcleo que comparten.
    if (envio && !zonaCubreCp(fuente.zona, entrega.direccion?.cp)) {
      throw datosInvalidos({
        "entrega.direccion.cp": "Esta zona de envío no llega a ese código postal",
      });
    }

    if (cotizacion.avisos.length > 0) {
      throw new Error("CARRITO_DESACTUALIZADO");
    }
    if (aCentavos(cotizacion.totales.total) !== aCentavos(totalEsperado)) {
      throw new Error("TOTAL_CAMBIO");
    }

    // Qué se descuenta de cada variante, sumado en todo el carrito: un producto
    // suelto descuenta lo suyo; un set descuenta lo elegido (unidades por set ×
    // sets) y **nunca a sí mismo** (K8, C14). Siempre en el mismo orden, para no
    // trabarse con otra compra.
    const aDescontar = new Map();
    for (const linea of cotizacion.items) {
      const porUnidad = linea.componentes
        ? linea.componentes.map((c) => [c.varianteId, c.cantidadPorSet])
        : [[linea.varianteId, 1]];
      for (const [id, unidades] of porUnidad) {
        aDescontar.set(id, (aDescontar.get(id) ?? 0) + linea.cantidad * unidades);
      }
    }
    for (const [id, cantidad] of [...aDescontar].sort((a, b) => a[0] - b[0])) {
      await tx.descontarStock(id, cantidad);
    }

    const numero = await this.#numeroLibre(tx);
    const expiraEn = perfil.vence
      ? new Date(this.ahora().getTime() + VENCIMIENTO_HORAS[medioPago] * 60 * 60 * 1000)
      : null;
    // La tienda siempre trae email (lo exige su ruta); una venta del panel puede no tenerlo.
    const email = cliente.email ? cliente.email.trim().toLowerCase() : null;
    const t = cotizacion.totales;
    // A domicilio por Correo, la dirección es la de la clienta, con la provincia (letra
    // del Correo) y el CP que se cotizaron. A sucursal no hay dirección: queda la
    // provincia, el CP de la sucursal (el que se cotizó) y su código.
    const correoADomicilio = correo && entrega.correo.tipo === "domicilio";
    let d = {};
    if (envio) d = entrega.direccion;
    if (correoADomicilio) {
      d = { ...entrega.direccion, provincia: entrega.correo.provincia, cp: entrega.correo.cp };
    }
    if (correo && !correoADomicilio) {
      d = {
        provincia: entrega.correo.provincia,
        cp: normalizarCp(envioPrecotizado?.cpDestino) ?? undefined,
      };
    }
    // En la base, el envío por Correo es un envío más (`metodo_entrega` no cambia) y
    // `envio_origen` dice cómo se cotizó (D5).
    const metodoEntrega = correo ? "envio" : entrega.metodo;

    // El núcleo limpia los textos porque la tienda le pasa los datos tal como
    // llegan. La venta del panel ya viene normalizada (normalizarVenta), y limpiarla
    // de nuevo no la cambia. Si cambia una de las dos normalizaciones (por ejemplo,
    // la del email), hay que cambiar la otra igual: la huella guardada describe lo
    // que normalizó normalizarVenta.
    const envioOrigen = correo ? "correo" : envio ? "zona" : null;
    const zonaEnvioId = envio ? entrega.zonaEnvioId : null;
    // Un envío tiene zona (origen zona) o Correo (sin zona, origen correo); un retiro o
    // una entrega en mano, ninguno de los dos. Si no, es un error nuestro: no se guarda.
    exigirEnvioCoherente({ metodoEntrega, zonaEnvioId, envioOrigen });

    const pedido = await tx.crearPedido({
      numero,
      canal: perfil.canal,
      clienteNombre: cliente.nombre.trim(),
      clienteEmail: email,
      clienteTelefono: cliente.telefono.trim(),
      clienteDocumento: cliente.documento?.trim() || null,
      metodoEntrega,
      zonaEnvioId,
      envioOrigen,
      envioTipo: correo ? entrega.correo.tipo : null,
      envioSucursal: correo && !correoADomicilio ? entrega.correo.sucursal : null,
      direccionCalle: d.calle?.trim() ?? null,
      direccionNumero: d.numero?.trim() ?? null,
      direccionExtra: d.extra?.trim() || null,
      direccionCiudad: d.ciudad?.trim() ?? null,
      direccionProvincia: d.provincia?.trim() ?? null,
      direccionCp: d.cp?.trim() ?? null,
      subtotal: t.subtotal,
      descuentoCupon: t.descuentoCupon,
      ajustePago: t.ajusteMedioPago,
      costoEnvio: t.costoEnvio,
      total: t.total,
      medioPago,
      estadoPago,
      expiraEn,
      notasCliente: notas?.trim() || null,
      claveVenta,
      huellaVenta,
      userAgent,
      consentimientoMeta,
      consentimientoMetaVersion,
    });

    await tx.crearItems(
      cotizacion.items.map((i) => ({
        pedidoId: pedido.id,
        varianteId: i.varianteId,
        nombreProducto: i.productoNombre,
        nombreVariante: i.varianteNombre,
        sku: fuente.leidas.get(i.varianteId)?.sku ?? null,
        precioUnitario: i.precioUnitario,
        cantidad: i.cantidad,
        subtotal: i.subtotal,
        // Congelado (K1): la reposición al cancelar decide con esto, no con la
        // configuración del set, que puede cambiar después.
        esCombo: Boolean(i.componentes),
        ...(i.componentes
          ? {
              componentes: i.componentes.map((c) => ({
                parteNombre: c.parteNombre,
                varianteId: c.varianteId,
                nombreProducto: c.producto,
                nombreVariante: c.variante,
                cantidadPorSet: c.cantidadPorSet,
              })),
            }
          : {}),
      }))
    );

    await tx.registrarEvento({
      pedidoId: pedido.id,
      campo: "pago",
      estadoAnterior: null,
      estadoNuevo: estadoPago,
      origen: perfil.origenEvento,
      usuarioId,
      detalle,
    });

    // Se encola acá y lo envía el job de H5. Si el encolado falla, falla todo:
    // un pedido sin su mail de confirmación es un pedido que la clienta no sabe
    // si se hizo.
    await encolarParaClienta(tx, {
      pedidoId: pedido.id,
      tipo: "pedido_recibido",
      destinatario: email,
      datos: {
        numero,
        nombre: cliente.nombre.trim(),
        medioPago,
        estadoPago,
        expiraEn: expiraEn ? expiraEn.toISOString() : null,
        metodoEntrega,
        envio: cotizacion.envio,
        items: cotizacion.items.map((i) => ({
          producto: i.productoNombre,
          variante: i.varianteNombre,
          cantidad: i.cantidad,
          subtotal: i.subtotal,
          // Lo elegido en un set (H8-3), solo en los sets: los ítems comunes quedan
          // como antes, y los mails ya encolados sin esto salen igual.
          ...(i.componentes
            ? {
                componentes: i.componentes.map((c) => ({
                  parte: c.parteNombre,
                  producto: c.producto,
                  variante: c.variante,
                  cantidadPorSet: c.cantidadPorSet,
                })),
              }
            : {}),
        })),
        totales: t,
      },
    });
    // La dueña tiene que mirar el banco. Las ventas del panel las carga ella: no
    // se le avisa lo que ya sabe.
    if (medioPago === "transferencia" && perfil.origenEvento !== "panel") {
      await encolarParaDuena(tx, {
        pedidoId: pedido.id,
        tipo: "aviso_pedido_transferencia",
        datos: { numero, total: t.total, medioPago },
      });
    }

    return {
      pedidoId: pedido.id,
      numero,
      estadoPago,
      medioPago,
      total: t.total,
      expiraEn,
    };
  }

  /**
   * @description Da el link de pago de un pedido de Mercado Pago que ya existe:
   * si al crearlo Mercado Pago no respondió, o para reintentar tras un rechazo.
   *
   * Antes de dar un link le pregunta a Mercado Pago si ya hay un pago, porque el
   * aviso puede no haber llegado todavía y la base decir "pendiente" con el pedido
   * pago. Si no puede preguntar, no da link (fail secure): esperar es mejor que
   * cobrar dos veces. Y reusa la preferencia del pedido en vez de crear otra, para
   * que nunca haya dos checkouts pagables a la vez.
   *
   * @param {string} numero - Número del pedido.
   * @returns {Promise<{numero: string, urlPago: string}>} Link de pago.
   * @throws {Error} NO_ENCONTRADO, PEDIDO_NO_PAGABLE, PEDIDO_EN_REVISION,
   *   PEDIDO_VENCIDO, PEDIDO_YA_PAGADO, PAGO_EN_PROCESO,
   *   PROCESADOR_NO_CONFIGURADO, PROCESADOR_NO_DISPONIBLE
   */
  async iniciarPago(numero) {
    const p = await this.repositorio.buscarPorNumero(normalizarNumero(numero));
    if (!p) {
      throw new Error("NO_ENCONTRADO");
    }
    if (p.medioPago !== "mercadopago" || !ESTADOS_PAGABLES.includes(p.estadoPago)) {
      throw new Error("PEDIDO_NO_PAGABLE");
    }
    // Un pedido de Mercado Pago pagable sin vencimiento está en revisión:
    // marcarRevision lo saca del vencimiento. (Al aprobar también se anula,
    // pero un pedido aprobado ya no es pagable y no llega hasta acá.)
    if (!p.expiraEn) {
      throw new Error("PEDIDO_EN_REVISION");
    }
    if (new Date(p.expiraEn) <= this.ahora()) {
      throw new Error("PEDIDO_VENCIDO");
    }
    if (!this.procesadorPagos) {
      throw new Error("PROCESADOR_NO_CONFIGURADO");
    }

    await this.#verificarPagosPrevios(p);
    const urlPago = await this.#linkDePago(p);
    return { numero: p.numero, urlPago };
  }

  /**
   * @description Consulta los pagos del pedido en Mercado Pago y, si no corresponde
   * dar otro link, registra lo que haya (pago aprobado, revisión) y lanza el error
   * para la clienta.
   * @param {Object} p - Pedido.
   * @returns {Promise<void>} Resuelve solo si se puede dar el link.
   * @throws {Error} PEDIDO_YA_PAGADO, PEDIDO_EN_REVISION, PAGO_EN_PROCESO,
   *   PROCESADOR_NO_DISPONIBLE
   */
  async #verificarPagosPrevios(p) {
    let pagos;
    try {
      pagos = await this.procesadorPagos.buscarPagosPorReferencia(p.numero);
    } catch (error) {
      this.logger.error(
        `[reintento] ${p.numero}: no se pudo consultar Mercado Pago, no se da link`,
        error
      );
      throw new Error("PROCESADOR_NO_DISPONIBLE", { cause: error });
    }

    const decision = decidirReintentoMP({ pagos, pedido: p });
    if (decision.permitir) {
      return;
    }

    if (decision.pagoAAplicar) {
      // origen es un ENUM de la base: la acción la dispara la clienta al pedir el link
      await this.pagoService.aplicarPago(decision.pagoAAplicar, { origen: "cliente" });
    }
    if (decision.revisar) {
      const ids = decision.pagosAprobados?.join(", ");
      await this.pedidoEstadoService.marcarRevision(p.id, {
        motivo: ids ? `${decision.motivo} (pagos aprobados: ${ids})` : decision.motivo,
      });
    }
    this.logger.info(`[reintento] ${p.numero}: no se da link (${decision.motivo})`);
    throw new Error(decision.codigo);
  }

  /**
   * @description Devuelve el link de la preferencia del pedido. Si la que tiene
   * sigue vigente la reusa; si no, crea una y la guarda solo si nadie se adelantó
   * (compare-and-set). Si otro reintento ganó, usa la del ganador: la creada acá
   * nunca llega a la clienta, así que no se puede pagar.
   * @param {Object} p - Pedido.
   * @returns {Promise<string>} URL de pago.
   * @throws {Error} PROCESADOR_NO_DISPONIBLE
   */
  async #linkDePago(p) {
    if (p.mpPreferenceId) {
      try {
        const { urlPago, venceEn } = await this.procesadorPagos.obtenerPreferencia(
          p.mpPreferenceId
        );
        if (!venceEn || venceEn.getTime() - this.ahora().getTime() > MARGEN_PREFERENCIA_MS) {
          return urlPago;
        }
      } catch (error) {
        // Si no existe se crea otra; si Mercado Pago falla, no se da link
        if (error.message !== "PREFERENCIA_NO_ENCONTRADA") {
          throw error;
        }
      }
    }

    const { preferenciaId, urlPago } = await this.procesadorPagos.crearPreferencia({
      numero: p.numero,
      total: p.total,
      email: p.clienteEmail,
      expiraEn: new Date(p.expiraEn),
    });
    const gano = await this.repositorio.guardarPreferencia(p.id, preferenciaId, {
      anterior: p.mpPreferenceId ?? null,
    });
    if (gano) {
      return urlPago;
    }

    this.logger.info(
      `[reintento] ${p.numero}: otro reintento guardó su preferencia antes, se usa esa`
    );
    const actual = await this.repositorio.buscarPorNumero(p.numero);
    const { urlPago: delGanador } = await this.procesadorPagos.obtenerPreferencia(
      actual.mpPreferenceId
    );
    return delGanador;
  }

  /**
   * @description Crea la preferencia en el procesador y guarda su id.
   * @param {Object} pedido - Datos del pedido.
   * @param {number} pedido.id - Id interno.
   * @param {string} pedido.numero - Número público.
   * @param {string} pedido.total - Total como cadena decimal.
   * @param {string} pedido.email - Mail de la clienta.
   * @param {Date} pedido.expiraEn - Vencimiento de la reserva.
   * @returns {Promise<string>} URL de pago.
   * @throws {Error} PROCESADOR_NO_CONFIGURADO, PROCESADOR_NO_DISPONIBLE
   */
  async #crearPreferencia({ id, numero, total, email, expiraEn }) {
    if (!this.procesadorPagos) {
      throw new Error("PROCESADOR_NO_CONFIGURADO");
    }
    const { preferenciaId, urlPago } = await this.procesadorPagos.crearPreferencia({
      numero,
      total,
      email,
      expiraEn,
    });
    await this.repositorio.guardarPreferencia(id, preferenciaId);
    return urlPago;
  }

  /**
   * @description Consulta el estado de un pedido por su número.
   *
   * Es público: lo usa la página de resultado, que no tiene sesión. Por eso no
   * devuelve ningún dato personal: ni nombre, ni mail, ni teléfono, ni dirección. El
   * número es imposible de adivinar, pero si alguien lo consiguiera, solo vería qué
   * se compró y en qué estado está.
   *
   * @param {string} numero - Número del pedido.
   * @returns {Promise<Object>} Estado, ítems y totales.
   * @throws {Error} NO_ENCONTRADO
   */
  async consultarPorNumero(numero) {
    const p = await this.repositorio.buscarPorNumero(normalizarNumero(numero));

    if (!p) {
      throw new Error("NO_ENCONTRADO");
    }

    return {
      numero: p.numero,
      estadoPago: p.estadoPago,
      estadoPedido: p.estadoPedido,
      medioPago: p.medioPago,
      metodoEntrega: p.metodoEntrega,
      expiraEn: p.expiraEn,
      comprobanteInformado:
        p.comprobanteInformadoEn !== null && p.comprobanteInformadoEn !== undefined,
      seguimiento: p.seguimiento ?? null,
      creadoEn: p.creadoEn,
      // Con lo elegido en cada set, congelado (H8-3). Sin ids ni sku.
      items: (p.items ?? []).map(itemPublico),
      totales: {
        subtotal: p.subtotal,
        descuentoCupon: p.descuentoCupon,
        ajusteMedioPago: p.ajustePago,
        costoEnvio: p.costoEnvio,
        total: p.total,
      },
      transferencia: datosParaTransferir(p, this.config, this.ahora()),
    };
  }

  /**
   * @description "Ya transferí" de la clienta. Es público, como la consulta: el
   * número es lo único que identifica el pedido. Acá solo se busca el pedido para
   * conocer su id; todas las reglas las decide registrarAviso, con el pedido
   * bloqueado. Nunca recibe un usuario: el aviso queda con origen cliente.
   *
   * Responde lo mismo la primera vez y las siguientes: repetir el aviso no es un
   * error y no cambia nada.
   *
   * @param {string} numero - Número del pedido.
   * @returns {Promise<{numero: string, comprobanteInformado: true}>} Confirmación.
   * @throws {Error} NO_ENCONTRADO, PEDIDO_NO_PAGABLE, PEDIDO_YA_PAGADO o PEDIDO_VENCIDO
   */
  async informarComprobante(numero) {
    const pedido = await this.repositorio.buscarPorNumero(normalizarNumero(numero));
    if (!pedido) {
      throw new Error("NO_ENCONTRADO");
    }

    const { numero: confirmado } = await this.pedidoEstadoService.registrarAviso(pedido.id, {
      origen: "cliente",
    });

    return { numero: confirmado, comprobanteInformado: true };
  }

  /**
   * @description Genera un número que no esté en uso. Una colisión es casi
   * imposible, pero el costo de verificar es una consulta, y el índice único de la
   * tabla queda como última barrera.
   * @param {Object} tx - Repositorio transaccional.
   * @returns {Promise<string>} Número libre.
   * @throws {Error} Si cinco intentos seguidos chocan, algo anda mal con el generador.
   */
  async #numeroLibre(tx) {
    for (let intento = 0; intento < 5; intento++) {
      const numero = generarNumero();
      if (!(await tx.existeNumero(numero))) {
        return numero;
      }
    }
    throw new Error("No se pudo generar un número de pedido libre");
  }
}

module.exports = { CheckoutService, generarNumero, VENCIMIENTO_HORAS, ALFABETO };
