const { elegirTarifa } = require("./clienteMiCorreo");

/**
 * Cotización del envío por Correo para la tienda, con caché y tope repartido
 * (claude/diseno-e1-tienda-correo.md, D3, condiciones C3 y C4 del mentor).
 *
 * Una sola instancia para toda la API (clienteCompartido.js): el `/cotizar` de la
 * tienda llena la caché y la recotización de `POST /pedidos` casi siempre la encuentra.
 *
 * Lo que garantiza:
 * - **El paquete lo arma quien llama** con `calcularPaquete` y el peso de la base; acá
 *   no entra nada del navegador más que el CP o la sucursal, ya validados en forma.
 * - **Sucursal (M1, T3):** el código se busca en la lista vigente de esa provincia, y
 *   el CP que se cotiza es el de la sucursal, nunca uno que mande la clienta.
 * - **Caché (C4):** solo se guarda una tarifa que pasó el esquema del cliente (precio
 *   mayor que 0 y menor que el tope) y `elegirTarifa`. **Los fallos no se guardan**: una
 *   respuesta mala no queda horas, y una caída corta no deja a la tienda sin envío.
 *   Vence con el `validTo` del Correo o a las 6 horas (inflación), lo que llegue primero.
 * - **Tope (C3):** cada llamada real pide permiso al presupuesto con su canal. Lo que
 *   sale de la caché no gasta.
 * - **Nunca un precio supuesto (D2):** si no hay tarifa, `{ ok: false, motivo }` con un
 *   código propio. Quien llama no vende con envío por Correo.
 */

/** Vida máxima de una tarifa en la caché. */
const VIDA_TARIFA_MS = 6 * 60 * 60 * 1000;

/** Vida de la lista de sucursales de una provincia. */
const VIDA_SUCURSALES_MS = 24 * 60 * 60 * 1000;

/** Cuántas tarifas se guardan como máximo: con miles de CP, la caché no crece sin fin. */
const MAXIMO_TARIFAS = 2000;

/** Tipo de entrega de la tienda → el del Correo. */
const TIPO_CORREO = Object.freeze({ domicilio: "D", sucursal: "S" });

/**
 * @description Resultado sin tarifa. El motivo es un código propio, nunca un texto del Correo.
 * @param {string} motivo - Por qué no se pudo cotizar.
 * @returns {{ok: false, motivo: string}} El resultado.
 */
const sinTarifa = (motivo) => ({ ok: false, motivo });

/**
 * @description El motivo que ve la tienda para un error del cliente. Solo se distingue
 * el Correo apagado; lo demás (red, timeout, credencial, respuesta rara) es «no
 * disponible», sin dar pistas de qué falló.
 * @param {string} codigo - Código del cliente.
 * @returns {string} El motivo.
 */
const motivoDeError = (codigo) =>
  codigo === "DESHABILITADO" ? "DESHABILITADO" : "CORREO_NO_DISPONIBLE";

class EnvioCorreoService {
  /**
   * @description Instancia el servicio.
   * @param {Object} deps - Dependencias.
   * @param {{cotizar: Function, sucursales: Function}} deps.cliente - El ClienteMiCorreo compartido.
   * @param {{tomar: (canal: string) => boolean}} deps.presupuesto - El PresupuestoCorreo compartido.
   * @param {() => number} [deps.ahora] - Reloj, en milisegundos.
   */
  constructor({ cliente, presupuesto, ahora = Date.now }) {
    this.cliente = cliente;
    this.presupuesto = presupuesto;
    this.ahora = ahora;
    /** @type {Map<string, {tarifa: Object, venceMs: number}>} */
    this.tarifas = new Map();
    /** @type {Map<string, {sucursales: ReadonlyArray<Object>, venceMs: number}>} */
    this.listas = new Map();
  }

  /**
   * @description Sucursales de una provincia donde se puede retirar, desde la caché o
   * del Correo.
   * @param {string} provincia - Código de una letra.
   * @param {string} canal - Canal del presupuesto.
   * @returns {Promise<{ok: true, sucursales: ReadonlyArray<Object>}|{ok: false, motivo: string}>}
   *   La lista, o el motivo.
   */
  async sucursales(provincia, canal) {
    const guardada = this.listas.get(provincia);
    if (guardada && guardada.venceMs > this.ahora()) {
      return { ok: true, sucursales: guardada.sucursales };
    }
    if (!this.presupuesto.tomar(canal)) return sinTarifa("CORREO_NO_DISPONIBLE");

    const resultado = await this.cliente.sucursales({ provincia });
    if (!resultado.ok) {
      return sinTarifa(
        resultado.codigo === "DATOS_INVALIDOS" ? "DATOS_INVALIDOS" : motivoDeError(resultado.codigo)
      );
    }
    this.listas.set(provincia, {
      sucursales: resultado.sucursales,
      venceMs: this.ahora() + VIDA_SUCURSALES_MS,
    });
    return { ok: true, sucursales: resultado.sucursales };
  }

  /**
   * @description Cotiza el envío de un paquete ya armado.
   * @param {Object} pedido - Qué cotizar.
   * @param {{caja: string, dimensiones: {alto: number, ancho: number, largo: number, peso: number}}} pedido.paquete -
   *   Lo que devuelve `calcularPaquete` cuando entra en una caja.
   * @param {{tipo: "domicilio"|"sucursal", provincia: string, cp?: string, sucursal?: string}} pedido.correo -
   *   Lo que eligió la clienta, ya validado en forma por la ruta.
   * @param {string} pedido.canal - Canal del presupuesto: `tienda` o `checkout`.
   * @returns {Promise<{ok: true, cpDestino: string, precioCentavos: number, demoraMinDias: number,
   *   demoraMaxDias: number}|{ok: false, motivo: string}>} La tarifa, o el motivo.
   */
  async cotizar({ paquete, correo, canal }) {
    const tipo = TIPO_CORREO[correo?.tipo];
    if (!tipo) return sinTarifa("DATOS_INVALIDOS");

    let cpDestino;
    if (tipo === "S") {
      const lista = await this.sucursales(correo.provincia, canal);
      if (!lista.ok) return lista;
      const elegida = lista.sucursales.find((s) => s.codigo === correo.sucursal);
      if (!elegida) return sinTarifa("SUCURSAL_INVALIDA");
      cpDestino = elegida.cp;
    } else {
      cpDestino = correo.cp;
    }

    const { alto, ancho, largo, peso } = paquete.dimensiones;
    const clave = [cpDestino, tipo, paquete.caja, peso, alto, ancho, largo].join("|");
    const guardada = this.tarifas.get(clave);
    if (guardada && guardada.venceMs > this.ahora()) {
      return { ok: true, cpDestino, ...guardada.tarifa };
    }
    if (guardada) this.tarifas.delete(clave);

    if (!this.presupuesto.tomar(canal)) return sinTarifa("CORREO_NO_DISPONIBLE");

    const resultado = await this.cliente.cotizar({ cpDestino, tipo, paquete: paquete.dimensiones });
    if (!resultado.ok) return sinTarifa(motivoDeError(resultado.codigo));

    const elegida = elegirTarifa(resultado.tarifas, tipo);
    if (elegida === null) return sinTarifa("SIN_TARIFA");

    const tarifa = Object.freeze({
      precioCentavos: elegida.precioCentavos,
      demoraMinDias: elegida.demoraMinDias,
      demoraMaxDias: elegida.demoraMaxDias,
    });
    const venceMs = Math.min(resultado.validoHastaMs, this.ahora() + VIDA_TARIFA_MS);
    if (venceMs > this.ahora()) {
      if (this.tarifas.size >= MAXIMO_TARIFAS) {
        // La más vieja primero: un Map recorre en orden de inserción.
        this.tarifas.delete(this.tarifas.keys().next().value);
      }
      this.tarifas.set(clave, { tarifa, venceMs });
    }
    return { ok: true, cpDestino, ...tarifa };
  }
}

module.exports = {
  EnvioCorreoService,
  VIDA_TARIFA_MS,
  VIDA_SUCURSALES_MS,
  MAXIMO_TARIFAS,
  TIPO_CORREO,
};
