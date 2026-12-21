const SequelizeEventoMetaRepository = require("../repositories/sequelize/SequelizeEventoMetaRepository");
const { ClienteMeta } = require("../services/clienteMeta");
const { armarEventoCompra } = require("../services/eventosMeta");
const { leerConfigMeta } = require("../config/meta");

/** Cada cuánto corre una vuelta: un minuto. */
const INTERVALO_MS = 60 * 1000;

/** Máximo de compras por vuelta. Lo que sobra sale en la vuelta siguiente. */
const LIMITE_POR_VUELTA = 20;

/** Un `enviando` más viejo que esto se considera colgado y vuelve a la cola (C12). */
const COLGADO_MS = 10 * 60 * 1000;

/**
 * Meta rechaza un evento con más de 7 días, y con él todo el pedido de la llamada.
 * Se corta en 6 días, con margen para el reloj y los reintentos (C9).
 */
const VENCE_MS = 6 * 24 * 60 * 60 * 1000;

/** Espera antes de cada reintento, en minutos (diseño: 1, 5, 15, 60, 180 y 360). */
const ESPERAS_MIN = Object.freeze([1, 5, 15, 60, 180, 360]);

/** Intentos máximos: uno más que las esperas. */
const INTENTOS_MAX = ESPERAS_MIN.length + 1;

/** Con el token rechazado, cuánto espera el interruptor antes de probar de nuevo (C11). */
const ESPERA_INTERRUPTOR_MS = 60 * 60 * 1000;

/**
 * @description Job que vacía la bandeja de compras para Meta
 * (claude/diseno-capi-meta-etapa1.md).
 *
 * Cada vuelta:
 * 1. borra el user agent de los pedidos que ya no lo necesitan (C13);
 * 2. pasa a `vencido` lo que tiene más de 6 días (C9);
 * 3. libera los `enviando` colgados (C12);
 * 4. si la integración está encendida y el interruptor cerrado, toma un lote y
 *    manda cada compra, de a una, fuera de cualquier transacción (C1).
 *
 * Los pasos 1 a 3 corren aunque la integración esté apagada: si se apaga con
 * compras en la cola, igual vencen y el user agent se borra.
 *
 * El log nombra la fila, el pedido y un código; nunca el mail, el hash ni el token.
 */
class EnviadorMeta {
  /**
   * @description Instancia el enviador.
   * @param {Object} deps - Dependencias.
   * @param {Object} deps.repositorio - Bandeja (SequelizeEventoMetaRepository).
   * @param {Object|null} deps.cliente - Con enviar(evento); null con la integración apagada.
   * @param {Object} [deps.logger] - Con info, warn y error. Por defecto, la consola.
   * @param {() => Date} [deps.ahora] - Reloj.
   * @param {number} [deps.limite] - Máximo de compras por vuelta.
   */
  constructor({
    repositorio,
    cliente,
    logger = console,
    ahora = () => new Date(),
    limite = LIMITE_POR_VUELTA,
  }) {
    this.repositorio = repositorio;
    this.cliente = cliente;
    this.logger = logger;
    this.ahora = ahora;
    this.limite = limite;
    this.corriendo = false;
    this.timer = null;
    /** Hasta cuándo no se llama a Meta tras un token rechazado (ms); 0 = cerrado. */
    this.cortadoHastaMs = 0;
  }

  /**
   * @description Ejecuta una vuelta. Nunca lanza: los errores van al log y al resumen.
   * @returns {Promise<Object>} Resumen de la vuelta.
   */
  async ejecutarVuelta() {
    const resumen = {
      tomados: 0,
      enviados: 0,
      reintentos: 0,
      fallidos: 0,
      vencidos: 0,
      errores: 0,
    };
    if (this.corriendo) return { salteada: true, ...resumen };
    this.corriendo = true;

    try {
      const ahora = this.ahora();
      await this.repositorio.limpiarUserAgents();
      resumen.vencidos = await this.repositorio.marcarVencidos(
        new Date(ahora.getTime() - VENCE_MS)
      );
      if (resumen.vencidos > 0) {
        this.logger.warn(`[meta] ${resumen.vencidos} compra(s) vencida(s) sin enviar`);
      }
      const colgados = await this.repositorio.liberarColgados(
        new Date(ahora.getTime() - COLGADO_MS),
        INTENTOS_MAX
      );
      if (colgados.liberados > 0 || colgados.fallidos > 0) {
        this.logger.warn(
          `[meta] colgados: ${colgados.liberados} vuelven a la cola, ${colgados.fallidos} fallidos`
        );
      }

      if (this.cliente === null) return resumen;
      if (this.cortadoHastaMs > ahora.getTime()) return { cortado: true, ...resumen };

      const lote = await this.repositorio.tomarLote(ahora, this.limite);
      resumen.tomados = lote.length;
      for (const fila of lote) {
        try {
          if (this.cortadoHastaMs > this.ahora().getTime()) {
            // El interruptor se abrió con una fila anterior de este lote: el resto
            // vuelve a la cola sin llamar a Meta y sin gastar el intento.
            await this.repositorio.devolverSinIntento(
              fila,
              "INTERRUPTOR",
              new Date(this.cortadoHastaMs)
            );
            continue;
          }
          await this.#procesar(fila, resumen);
        } catch (error) {
          // Un error acá es de la base al anotar: la fila queda en `enviando` y
          // vuelve a la cola cuando se considere colgada.
          resumen.errores++;
          this.logger.error(`[meta] #${fila.id}: no se pudo anotar el resultado (${error.name})`);
        }
      }
    } catch (error) {
      resumen.errores++;
      this.logger.error(`[meta] no se pudo completar la vuelta (${error.name})`);
    } finally {
      this.corriendo = false;
    }
    return resumen;
  }

  /**
   * @description Arma, manda y anota una compra.
   * @param {Object} fila - Fila tomada, con los datos del pedido.
   * @param {Object} resumen - Resumen de la vuelta.
   * @returns {Promise<void>}
   */
  async #procesar(fila, resumen) {
    const quien = `#${fila.id} pedido ${fila.pedidoId}`;

    let evento;
    try {
      evento = armarEventoCompra(fila);
    } catch {
      await this.repositorio.marcarFallido(fila, "DATOS_EVENTO_INVALIDOS");
      resumen.fallidos++;
      this.logger.error(`[meta] ${quien}: fallido, DATOS_EVENTO_INVALIDOS`);
      return;
    }

    const r = await this.cliente.enviar(evento);

    if (r.ok) {
      await this.repositorio.marcarEnviado(fila, this.ahora());
      resumen.enviados++;
      if (this.cortadoHastaMs !== 0) {
        this.cortadoHastaMs = 0;
        this.logger.info("[meta] el token volvió a funcionar: se reanudan los envíos");
      }
      this.logger.info(`[meta] ${quien}: enviado`);
      return;
    }

    if (r.credencial) {
      const yaCortado = this.cortadoHastaMs !== 0;
      this.cortadoHastaMs = this.ahora().getTime() + ESPERA_INTERRUPTOR_MS;
      await this.repositorio.devolverSinIntento(fila, r.codigo, new Date(this.cortadoHastaMs));
      if (!yaCortado) {
        // Una sola vez por corte (C11): el código y hasta cuándo, nunca el token.
        this.logger.error(
          `[meta] ${r.codigo}: token rechazado, sin enviar compras hasta ${new Date(this.cortadoHastaMs).toISOString()}`
        );
      }
      return;
    }

    if (r.reintentar && fila.intentos < INTENTOS_MAX) {
      const espera = ESPERAS_MIN[fila.intentos - 1] ?? ESPERAS_MIN.at(-1);
      await this.repositorio.marcarReintento(
        fila,
        r.codigo,
        new Date(this.ahora().getTime() + espera * 60 * 1000)
      );
      resumen.reintentos++;
      this.logger.warn(
        `[meta] ${quien}: ${r.codigo}, intento ${fila.intentos} de ${INTENTOS_MAX}, reintenta en ${espera} min`
      );
      return;
    }

    await this.repositorio.marcarFallido(fila, r.codigo);
    resumen.fallidos++;
    this.logger.error(`[meta] ${quien}: fallido, ${r.codigo} (intento ${fila.intentos})`);
  }

  /**
   * @description Arranca las vueltas periódicas. Idempotente.
   * @param {number} [intervalo] - Milisegundos entre vueltas.
   * @returns {void}
   */
  iniciar(intervalo = INTERVALO_MS) {
    if (this.timer) return;
    this.ejecutarVuelta();
    this.timer = setInterval(() => this.ejecutarVuelta(), intervalo);
    this.timer.unref();
  }

  /**
   * @description Detiene las vueltas periódicas.
   * @returns {void}
   */
  detener() {
    clearInterval(this.timer);
    this.timer = null;
  }
}

/**
 * @description Arma el enviador. Con la integración apagada o mal configurada no
 * manda nada (avisa por qué: la variable, nunca su valor), pero igual vence la
 * cola y limpia el user agent.
 * @param {Object} db - Modelos y sequelize.
 * @param {Object} [opciones] - Opciones.
 * @param {Object} [opciones.env] - Variables de entorno.
 * @param {Object} [opciones.logger] - Con info, warn y error.
 * @returns {EnviadorMeta} El enviador.
 */
const crearEnviadorMeta = (db, { env = process.env, logger = console } = {}) => {
  const config = leerConfigMeta(env);
  if (config.motivo !== null) logger.error(`[meta] apagado: ${config.motivo}`);
  if (config.habilitado && config.codigoPrueba) {
    logger.warn("[meta] con META_TEST_EVENT_CODE: las compras van solo a «Probar eventos»");
  }
  return new EnviadorMeta({
    repositorio: new SequelizeEventoMetaRepository(db),
    cliente: config.habilitado ? new ClienteMeta({ config }) : null,
    logger,
  });
};

module.exports = {
  EnviadorMeta,
  crearEnviadorMeta,
  INTENTOS_MAX,
  ESPERAS_MIN,
  VENCE_MS,
  COLGADO_MS,
  ESPERA_INTERRUPTOR_MS,
};
