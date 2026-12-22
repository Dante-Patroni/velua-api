/**
 * Tope global de llamadas al Correo, repartido por canal (claude/diseno-e1-tienda-correo.md,
 * D3 y condición C3 del mentor).
 *
 * El Correo no documenta su límite de solicitudes, y la cuenta es de la dueña: el tope
 * protege la cuenta y frena que alguien use la tienda como intermediaria gratis (T4).
 * Pero un tope único compartido se puede llenar desde la tienda pública para dejar a
 * la dueña sin cotizar en el panel, o para que una compra real compita con bots (T13).
 * Por eso cada canal tiene su techo dentro del mismo minuto:
 *
 * - `tienda` (el `/cotizar` público): hasta 40 llamadas por minuto.
 * - `checkout` (la recotización de `POST /pedidos`): hasta 50. Los 10 de diferencia
 *   son de la compra: aunque la tienda llene lo suyo, quien está pagando cotiza.
 * - `panel` (la dueña): hasta 60, el total. Los últimos 10 son solo suyos.
 *
 * Con el tope lleno, quien llama no cotiza (ENVIO_NO_DISPONIBLE): nunca otra tarifa
 * (T5). Un canal desconocido no cotiza nunca (falla cerrado).
 *
 * El contador vive en memoria, con ventanas fijas de un minuto: con un reinicio de
 * Railway (o con dos instancias) arranca de cero. Es un límite de protección, no una
 * cuenta exacta. Las respuestas que salen de la caché no gastan.
 */

/** Ventana del contador. */
const VENTANA_MS = 60 * 1000;

/** Techo por canal dentro de la ventana, contando las llamadas de todos los canales. */
const TECHOS = Object.freeze({ tienda: 40, checkout: 50, panel: 60 });

class PresupuestoCorreo {
  /**
   * @description Instancia el presupuesto.
   * @param {Object} [opciones] - Opciones.
   * @param {() => number} [opciones.ahora] - Reloj, en milisegundos (para los tests).
   * @param {Readonly<Object<string, number>>} [opciones.techos] - Techo por canal.
   */
  constructor({ ahora = Date.now, techos = TECHOS } = {}) {
    this.ahora = ahora;
    this.techos = techos;
    this.inicioVentanaMs = 0;
    this.usadas = 0;
  }

  /**
   * @description Pide permiso para una llamada al Correo y, si lo hay, la cuenta.
   * @param {string} canal - `tienda`, `checkout` o `panel`.
   * @returns {boolean} true si se puede llamar.
   */
  tomar(canal) {
    const techo = Object.hasOwn(this.techos, canal) ? this.techos[canal] : 0;
    if (!(techo > 0)) return false;

    const ahora = this.ahora();
    if (ahora - this.inicioVentanaMs >= VENTANA_MS || ahora < this.inicioVentanaMs) {
      this.inicioVentanaMs = ahora;
      this.usadas = 0;
    }
    if (this.usadas >= techo) return false;
    this.usadas += 1;
    return true;
  }
}

module.exports = { PresupuestoCorreo, TECHOS, VENTANA_MS };
