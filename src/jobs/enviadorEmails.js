const SequelizeEmailRepository = require("../repositories/sequelize/SequelizeEmailRepository");
const { ResendTransporte } = require("../mailer/ResendTransporte");
const { armarMail, ErrorPlantilla } = require("../mailer/plantillas");
const { leerConfigMail, esEmailSimple } = require("../config/mail");

/** Cada cuánto corre una vuelta: un minuto. El aviso a la dueña tiene que llegar en menos de cinco. */
const INTERVALO_MS = 60 * 1000;

/** Máximo de mails por vuelta. Lo que sobra sale en la vuelta siguiente. */
const LIMITE_POR_VUELTA = 20;

/** Un `enviando` más viejo que esto se considera colgado y vuelve a la cola. */
const COLGADO_MS = 10 * 60 * 1000;

/**
 * Espera antes de cada reintento, en minutos: después del 1.º intento, 1 minuto;
 * del 2.º, 5; …; del 7.º, un día entero. Suman más de 1440 minutos a propósito:
 * con la cuota diaria del plan gratis agotada (429 `daily_quota_exceeded`), Resend
 * no encola el mail, y la cuota se renueva a la medianoche UTC o a las 24 horas
 * según la página de su documentación. El último intento tiene que caer después
 * de cualquiera de los dos, o el mail queda `fallido` sin haber tenido cuota.
 */
const ESPERAS_MIN = Object.freeze([1, 5, 15, 60, 180, 360, 1440]);

/**
 * A partir de cuántos mails usados en el día se avisa en el log. El plan gratis
 * tiene un tope de 100: el aviso llega antes de quedarse sin cuota.
 */
const UMBRAL_CUOTA_DIARIA = 80;

/** Intentos máximos: uno más que las esperas. */
const INTENTOS_MAX = ESPERAS_MIN.length + 1;

/**
 * Tipos que salen primero. La cuota del plan es compartida: un abuso del
 * checkout no puede dejar sin salir un código de arrepentimiento, que tiene
 * plazo legal (24 h, Disposición 954/2025).
 *
 * El aviso de arrepentimiento a la dueña no va primero: el formulario es público
 * y cada solicitud encola dos mails. Si los dos fueran primero, cada solicitud
 * falsa le quitaría a los pedidos el doble de cuota.
 *
 * El aviso de pago para revisar sí: puede haber dinero para devolver, y no se
 * puede disparar desde afuera sin pagos reales en Mercado Pago. Además sale una
 * sola vez por motivo (se decide con el pedido bloqueado).
 */
const PRIORIDAD = Object.freeze(["arrepentimiento_recibido", "aviso_revision_pago"]);

/**
 * @description Job que vacía la bandeja de salida de mails (t11).
 *
 * Cada vuelta:
 * 1. libera los `enviando` colgados (una vuelta que se cortó entre el envío y la marca);
 * 2. toma un lote en una transacción corta (SKIP LOCKED, pasa a `enviando`);
 * 3. arma y manda cada mail fuera de la transacción;
 * 4. anota el resultado: `enviado`, reintento con espera creciente, o `fallido`.
 *
 * Fuera de producción, todo mail va a EMAIL_DESTINO_PRUEBA (lo resuelve la
 * configuración). El log nombra el id, el tipo y el pedido; nunca el destinatario
 * ni el cuerpo.
 */
class EnviadorEmails {
  /**
   * @description Instancia el enviador.
   * @param {Object} deps - Dependencias.
   * @param {Object} deps.emailRepository - Repositorio de la bandeja.
   * @param {Object} deps.transporte - Con enviar(mail).
   * @param {Readonly<Object>} deps.config - Configuración habilitada (leerConfigMail).
   * @param {Object} [deps.logger] - Con info, warn y error. Por defecto, la consola.
   * @param {() => Date} [deps.ahora] - Reloj.
   * @param {number} [deps.limite] - Máximo de mails por vuelta.
   */
  constructor({
    emailRepository,
    transporte,
    config,
    logger = console,
    ahora = () => new Date(),
    limite = LIMITE_POR_VUELTA,
  }) {
    this.repositorio = emailRepository;
    this.transporte = transporte;
    this.config = config;
    this.logger = logger;
    this.ahora = ahora;
    this.limite = limite;
    this.corriendo = false;
    this.timer = null;
  }

  /**
   * @description Ejecuta una vuelta. Nunca lanza: los errores van al log y al
   * resumen, para que un problema no tire abajo el servidor.
   *
   * Si la vuelta anterior no terminó, esta no hace nada. En Railway corre una sola
   * instancia: alcanza con una bandera en memoria, y SKIP LOCKED protege de fondo.
   *
   * @returns {Promise<{salteada?: boolean, tomados: number, enviados: number,
   *   reintentos: number, fallidos: number, errores: number, cuotaDiaria?: number}>}
   *   Resumen; cuotaDiaria aparece si pasó el umbral.
   */
  async ejecutarVuelta() {
    const resumen = { tomados: 0, enviados: 0, reintentos: 0, fallidos: 0, errores: 0 };
    if (this.corriendo) return { salteada: true, ...resumen };
    this.corriendo = true;

    try {
      const ahora = this.ahora();
      const colgados = await this.repositorio.liberarColgados(
        new Date(ahora.getTime() - COLGADO_MS),
        INTENTOS_MAX
      );
      if (colgados.liberados > 0 || colgados.fallidos > 0) {
        this.logger.warn(
          `[emails] colgados: ${colgados.liberados} vuelven a la cola, ${colgados.fallidos} fallidos`
        );
      }

      const lote = await this.repositorio.tomarLote(ahora, this.limite, PRIORIDAD);
      resumen.tomados = lote.length;
      for (const mail of lote) {
        try {
          await this.#procesar(mail, resumen);
        } catch (error) {
          // Un error acá es de la base al anotar el resultado: el mail queda en
          // `enviando` y vuelve a la cola cuando se considere colgado.
          resumen.errores++;
          this.logger.error(`[emails] #${mail.id}: no se pudo anotar el resultado (${error.name})`);
        }
      }
    } catch (error) {
      resumen.errores++;
      this.logger.error(`[emails] no se pudo tomar el lote (${error.name})`);
    } finally {
      if (resumen.cuotaDiaria) {
        this.logger.warn(
          `[emails] cuota diaria de Resend: ${resumen.cuotaDiaria} mails usados hoy (tope del plan gratis: 100)`
        );
      }
      this.corriendo = false;
    }
    return resumen;
  }

  /**
   * @description Arma, manda y anota un mail.
   * @param {Object} mail - Fila de la bandeja, ya en `enviando`.
   * @param {Object} resumen - Resumen de la vuelta.
   * @returns {Promise<void>}
   */
  async #procesar(mail, resumen) {
    const quien = `#${mail.id} ${mail.tipo}${mail.pedidoId ? ` pedido ${mail.pedidoId}` : ""}`;

    let armado;
    try {
      armado = armarMail(mail.tipo, mail.datos, {
        urlWeb: this.config.urlWeb,
        responderA: this.config.responderA,
      });
    } catch (error) {
      const codigo = error instanceof ErrorPlantilla ? error.codigo : "PLANTILLA";
      await this.repositorio.marcarFallido(mail, codigo);
      resumen.fallidos++;
      this.logger.error(`[emails] ${quien}: fallido, ${codigo}`);
      return;
    }

    const para = this.config.destinoPrueba ?? mail.destinatario;
    if (!esEmailSimple(para)) {
      await this.repositorio.marcarFallido(mail, "DESTINATARIO_INVALIDO");
      resumen.fallidos++;
      this.logger.error(`[emails] ${quien}: fallido, DESTINATARIO_INVALIDO`);
      return;
    }

    const r = await this.transporte.enviar({
      de: this.config.remitente,
      para,
      responderA: this.config.responderA,
      asunto: armado.asunto,
      html: armado.html,
      texto: armado.texto,
      idempotencia: `email/${mail.id}`,
    });

    if (Number.isSafeInteger(r.cuotaDiaria) && r.cuotaDiaria >= UMBRAL_CUOTA_DIARIA) {
      resumen.cuotaDiaria = r.cuotaDiaria;
    }

    if (r.ok) {
      await this.repositorio.marcarEnviado(mail, this.ahora());
      resumen.enviados++;
      this.logger.info(`[emails] ${quien}: enviado`);
      return;
    }

    if (r.reintentar && mail.intentos < INTENTOS_MAX) {
      const espera = ESPERAS_MIN[mail.intentos - 1] ?? ESPERAS_MIN.at(-1);
      const cuando = new Date(this.ahora().getTime() + espera * 60 * 1000);
      await this.repositorio.marcarReintento(mail, r.codigo, cuando);
      resumen.reintentos++;
      this.logger.warn(
        `[emails] ${quien}: ${r.codigo}, intento ${mail.intentos} de ${INTENTOS_MAX}, reintenta en ${espera} min`
      );
      return;
    }

    await this.repositorio.marcarFallido(mail, r.codigo);
    resumen.fallidos++;
    this.logger.error(`[emails] ${quien}: fallido, ${r.codigo} (intento ${mail.intentos})`);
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
    // No mantiene vivo el proceso: si el servidor se apaga, el enviador se apaga con él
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
 * @description Arma el enviador con la base y la configuración del entorno. Si la
 * configuración no es válida, no lo arma: avisa por qué (la variable, nunca su
 * valor) y los mails siguen en la cola.
 * @param {Object} db - Modelos y sequelize.
 * @param {Object} [opciones] - Opciones.
 * @param {Object} [opciones.env] - Variables de entorno.
 * @param {Object} [opciones.logger] - Con info, warn y error.
 * @returns {EnviadorEmails|null} El enviador, o null si está deshabilitado.
 */
const crearEnviadorEmails = (db, { env = process.env, logger = console } = {}) => {
  const config = leerConfigMail(env);
  if (!config.habilitado) {
    logger.warn(`[emails] enviador deshabilitado: ${config.motivo}. Los mails quedan en la cola.`);
    return null;
  }
  if (config.destinoPrueba) {
    logger.warn("[emails] fuera de producción: todos los mails van a EMAIL_DESTINO_PRUEBA");
  }
  return new EnviadorEmails({
    emailRepository: new SequelizeEmailRepository(db),
    transporte: new ResendTransporte({ apiKey: config.apiKey }),
    config,
    logger,
  });
};

module.exports = {
  EnviadorEmails,
  crearEnviadorEmails,
  INTENTOS_MAX,
  ESPERAS_MIN,
  PRIORIDAD,
  UMBRAL_CUOTA_DIARIA,
};
