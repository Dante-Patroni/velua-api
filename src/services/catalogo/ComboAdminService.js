const { validarConfiguracion, seVende } = require("./configuracionSet");
const { filasDeSet } = require("./registroCambios");

/**
 * Configuración de sets desde el panel (H8-1, claude/diseno-h8-combos.md).
 *
 * Ver: GET /admin/productos/:id/variantes/:varianteId/combo (CATALOGO_VER).
 * Guardar: PUT de la misma ruta (CATALOGO_EDITAR, solo admin). Guardar reemplaza la
 * configuración entera, así que los ids de las partes cambian en cada guardado: una
 * elección vieja (H8-2) referencia una parte que ya no existe y se rechaza.
 *
 * Un set se vende con lo elegido (H8-2); sin elecciones, el cotizador responde
 * SET_SIN_ELECCION.
 */

/**
 * @description Corta si falta el usuario de la sesión: sin él, el registro (C11)
 * quedaría sin autor.
 * @param {*} usuarioId - Id del usuario.
 * @throws {Error} Si no es un entero.
 */
const exigirUsuario = (usuarioId) => {
  if (!Number.isInteger(usuarioId)) {
    throw new Error("ComboAdminService.reemplazar: falta el usuario de la sesión");
  }
};

class ComboAdminService {
  /**
   * @description Instancia el servicio.
   * @param {Object} repositorio - Instancia de SequelizeComboRepository.
   */
  constructor(repositorio) {
    this.repositorio = repositorio;
  }

  /**
   * @description Configuración de un set para el panel. El stock va como número: es
   * el panel (en lo público, K5, va solo `hayStock`, en H8-3).
   * @param {number} productoId - Producto de la ruta.
   * @param {number} varianteId - Variante de la ruta.
   * @returns {Promise<Object>} `{ varianteId, esSet, disponible, partes, ofrecidaPor, avisos }`.
   * @throws {Error} NO_ENCONTRADO si la variante no existe o no es de ese producto.
   */
  async obtener(productoId, varianteId) {
    const leido = await this.repositorio.obtener(productoId, varianteId);
    if (!leido) throw new Error("NO_ENCONTRADO");

    const { partes, ofrecidaPor, variantes } = leido;
    const avisos = [];
    /**
     * @description Id, producto y variante de una variante leída, para mostrar.
     * @param {number} id - Id de la variante.
     * @returns {{varianteId: number, producto: string|null, variante: string|null}} El resumen.
     */
    const resumen = (id) => {
      const v = variantes.get(id);
      return { varianteId: id, producto: v?.producto ?? null, variante: v?.variante ?? null };
    };

    const partesRespuesta = partes.map((parte) => {
      const opciones = parte.opciones.map((id) => {
        const v = variantes.get(id);
        const vendible = v !== undefined && seVende(v) && v.esSet === false;
        return { ...resumen(id), stock: v?.stock ?? 0, vendible };
      });
      // Con repetición permitida, la parte se llena si la suma del stock de lo que
      // se vende alcanza para su cantidad.
      const unidades = opciones
        .filter((o) => o.vendible)
        .reduce((t, o) => t + Math.max(o.stock, 0), 0);
      if (unidades < parte.cantidad) {
        avisos.push({ parteId: parte.id, codigo: "PARTE_SIN_STOCK_SUFICIENTE" });
      }
      if (opciones.some((o) => !o.vendible)) {
        avisos.push({ parteId: parte.id, codigo: "OPCION_NO_SE_VENDE" });
      }
      return { id: parte.id, nombre: parte.nombre, cantidad: parte.cantidad, opciones };
    });

    const esSet = partes.length > 0;
    return {
      varianteId,
      esSet,
      // Informativo para el panel: el cotizador vuelve a mirar el stock de lo elegido.
      disponible: esSet && !avisos.some((a) => a.codigo === "PARTE_SIN_STOCK_SUFICIENTE"),
      partes: partesRespuesta,
      ofrecidaPor: ofrecidaPor.map(resumen),
      avisos,
    };
  }

  /**
   * @description Reemplaza la configuración del set. Una lista vacía de partes la
   * saca: la variante deja de ser set, **queda inactiva** y, si era la última
   * presentación activa, el producto se despublica (W9: su stock no se usó mientras
   * fue set). La respuesta dice qué pasó, para que el panel lo muestre.
   * @param {number} productoId - Producto de la ruta.
   * @param {number} varianteId - Variante de la ruta.
   * @param {Array<{nombre: string, cantidad: number, opciones: number[]}>} partes - Partes nuevas.
   * @param {{usuarioId: number}} sesion - Usuario de la sesión, para el registro.
   * @returns {Promise<Object>} La configuración guardada, como `obtener`, más
   *   `varianteDesactivada` y `productoDespublicado`.
   * @throws {Error} NO_ENCONTRADO, DATOS_INVALIDOS.
   */
  async reemplazar(productoId, varianteId, partes, { usuarioId } = {}) {
    exigirUsuario(usuarioId);
    const guardado = await this.repositorio.reemplazar({
      productoId,
      varianteId,
      partes,
      usuarioId,
      validar: validarConfiguracion,
      filasRegistro: filasDeSet,
    });
    if (!guardado) throw new Error("NO_ENCONTRADO");
    return {
      ...(await this.obtener(productoId, varianteId)),
      varianteDesactivada: guardado.varianteDesactivada,
      productoDespublicado: guardado.productoDespublicado,
    };
  }
}

module.exports = { ComboAdminService };
