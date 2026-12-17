const { calcularPaquete } = require("./paquete");
const { elegirTarifa } = require("./clienteMiCorreo");
const { ORDEN_CAJAS } = require("../../config/paquetes");
const { aImporte } = require("../../utils/dinero");
const { TOPE_ITEMS } = require("../cotizador");

/**
 * Cotización de envío con el Correo desde el panel (E1a-1, POST /admin/envios/cotizacion).
 * Diseño: claude/diseno-e1a-cotizar-correo-panel.md.
 *
 * **Solo lectura.** No crea pedidos ni reservas, no toca stock y no guarda la
 * cotización: es para que la dueña sepa cuánto sale mandar una venta y compare con el
 * portal. Usarla como costo de la venta es E1a-2.
 *
 * Lo que garantiza:
 * - El peso sale de la base y la caja la calcula `calcularPaquete` (X2): del navegador
 *   solo llegan las variantes, las cantidades, el CP y `cajaMinimaGrande`.
 * - Un set va siempre en la caja grande: `esSet` sale de la base, con la regla
 *   única (H8). Si no llegó como booleano, corta con DATOS_DE_VENTA_INCOMPLETOS (500)
 *   antes de llamar al Correo: un set en la caja chica declara menos (X4).
 * - `cajaMinimaGrande` solo puede **subir** a la caja grande, nunca bajar (X4). Nació
 *   para los sets antes de H8; con `esSet` ya no hace falta para eso, y queda hasta
 *   sacarlo junto con la pantalla del panel (velua-web #72).
 * - Sin peso cargado, o si el pedido no entra en una caja, no llama al Correo (X3).
 * - Una variante inactiva o de categoría apagada se cotiza igual, con un aviso (X6).
 * - Nunca un precio supuesto: si el Correo no cotiza, `disponible: false` y el motivo
 *   (X7). El motivo es un código propio, nunca un texto del Correo (X8).
 */

/**
 * @description Error de datos con el detalle por campo, como el resto de la API.
 * @param {Object<string, string>} details - Mensaje por campo.
 * @returns {Error} DATOS_INVALIDOS.
 */
const datosInvalidos = (details) => Object.assign(new Error("DATOS_INVALIDOS"), { details });

/**
 * @description Una tarifa para la respuesta, en el formato de importe del contrato.
 * @param {Object|null} tarifa - Tarifa normalizada del cliente, o null.
 * @returns {{precio: string, demoraMinDias: number, demoraMaxDias: number}|null} La
 *   tarifa, o null.
 */
const aRespuesta = (tarifa) =>
  tarifa === null
    ? null
    : {
        precio: aImporte(tarifa.precioCentavos),
        demoraMinDias: tarifa.demoraMinDias,
        demoraMaxDias: tarifa.demoraMaxDias,
      };

/**
 * @description Respuesta cuando no hay precio: nunca uno supuesto (X7).
 * @param {Object[]} avisos - Avisos de las variantes.
 * @param {string} motivo - Código propio, nunca un texto del Correo (X8).
 * @param {Object|null} [paquete] - El paquete, si se llegó a calcular.
 * @returns {Object} La respuesta sin tarifas.
 */
const sinCotizar = (avisos, motivo, paquete = null) => ({
  disponible: false,
  motivo,
  paquete,
  tarifas: null,
  validoHasta: null,
  avisos,
});

class CotizacionCorreoService {
  /**
   * @description Instancia el servicio.
   * @param {Object} deps - Dependencias.
   * @param {{buscarPesos: (ids: number[]) => Promise<Object[]>}} deps.repositorio -
   *   Lecturas de variantes (SequelizeEnvioRepository).
   * @param {{cotizar: Function}} deps.cliente - Un ClienteMiCorreo, el mismo para toda
   *   la API (comparte el token y el corte).
   */
  constructor({ repositorio, cliente }) {
    this.repositorio = repositorio;
    this.cliente = cliente;
  }

  /**
   * @description Cotiza el envío de un carrito.
   * @param {Object} datos - Datos ya validados por la ruta.
   * @param {Array<{varianteId: number, cantidad: number}>} datos.items - Qué se manda.
   * @param {string} datos.cp - CP de destino, 4 dígitos.
   * @param {boolean} [datos.cajaMinimaGrande] - true si lleva un set: usa la caja grande.
   * @returns {Promise<Object>} `{ disponible, motivo, paquete, tarifas, validoHasta, avisos }`.
   * @throws {Error} DATOS_INVALIDOS si los ítems se repiten o una variante no existe;
   *   DATOS_DE_VENTA_INCOMPLETOS si no se sabe si una variante es un set.
   */
  async cotizar({ items, cp, cajaMinimaGrande = false }) {
    if (!Array.isArray(items) || items.length === 0 || items.length > TOPE_ITEMS) {
      throw datosInvalidos({ items: `Entre 1 y ${TOPE_ITEMS} productos` });
    }
    // La ruta ya lo valida; acá se repite porque es la regla que decide la caja.
    if (typeof cajaMinimaGrande !== "boolean") {
      throw datosInvalidos({ cajaMinimaGrande: "Tiene que ser true o false" });
    }
    const ids = items.map((i) => i.varianteId);
    if (new Set(ids).size !== ids.length) {
      throw datosInvalidos({ items: "Cada producto va una sola vez, con su cantidad" });
    }

    const variantes = new Map((await this.repositorio.buscarPesos(ids)).map((v) => [v.id, v]));
    const faltantes = ids.filter((id) => !variantes.has(id));
    if (faltantes.length > 0) {
      throw datosInvalidos({ items: "Hay productos que no existen" });
    }

    // Falla cerrado, antes de cualquier otra cosa: sin saber si es un set no se
    // puede elegir la caja, y la opción barata (caja chica) declara menos.
    if (ids.some((id) => typeof variantes.get(id).esSet !== "boolean")) {
      throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
    }

    const avisos = [];
    for (const id of ids) {
      const v = variantes.get(id);
      if (!v.activa || !v.productoActivo || !v.categoriaVisible) {
        avisos.push({ varianteId: id, codigo: "NO_SE_VENDE" });
      }
      if (v.pesoGramos === null || v.pesoGramos === undefined || v.pesoGramos === 0) {
        avisos.push({ varianteId: id, codigo: "SIN_PESO" });
      }
    }

    const paquete = calcularPaquete(
      items.map((i) => ({
        cantidad: i.cantidad,
        pesoGramos: variantes.get(i.varianteId).pesoGramos,
        esSet: variantes.get(i.varianteId).esSet,
      })),
      // Solo sube: con la marca, la única caja posible es la última (la más grande).
      cajaMinimaGrande ? { orden: ORDEN_CAJAS.slice(-1) } : undefined
    );

    if (paquete.aConfirmar) return sinCotizar(avisos, paquete.motivo);

    const { alto, ancho, largo, peso } = paquete.dimensiones;
    const paqueteRespuesta = {
      caja: paquete.caja,
      pesoGramos: peso,
      altoCm: alto,
      anchoCm: ancho,
      largoCm: largo,
    };

    const resultado = await this.cliente.cotizar({ cpDestino: cp, paquete: paquete.dimensiones });
    if (!resultado.ok) return sinCotizar(avisos, resultado.codigo, paqueteRespuesta);

    const domicilio = elegirTarifa(resultado.tarifas, "D");
    const sucursal = elegirTarifa(resultado.tarifas, "S");
    if (domicilio === null && sucursal === null) {
      return sinCotizar(avisos, "SIN_TARIFA", paqueteRespuesta);
    }

    return {
      disponible: true,
      motivo: null,
      paquete: paqueteRespuesta,
      tarifas: { domicilio: aRespuesta(domicilio), sucursal: aRespuesta(sucursal) },
      validoHasta: new Date(resultado.validoHastaMs).toISOString(),
      avisos,
    };
  }
}

module.exports = { CotizacionCorreoService };
