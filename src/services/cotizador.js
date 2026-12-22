const { aCentavos, aImporte, porcentajeDe, redondearAlPeso } = require("../utils/dinero");
const { estadoVenta, hoyEnArgentina } = require("./estadoVenta");
const { normalizarElecciones, claveDeLinea } = require("./sets/elecciones");
const { calcularPaquete } = require("./envios/paquete");

/** Unidades máximas por variante en un mismo pedido. */
const TOPE_POR_VARIANTE = 10;

/** Ítems distintos máximos en un carrito. */
const TOPE_ITEMS = 30;

/** Medios de pago de la tienda, en el orden en que se informan. */
const MEDIOS_PAGO = Object.freeze(["mercadopago", "transferencia"]);

/**
 * @description Medios que existen solo en las ventas del panel. Nunca entran en
 * MEDIOS_PAGO: la tienda no los ofrece aunque estén configurados. Para cotizarlos
 * hace falta pedirlo explícitamente con `incluirEfectivo: true`, y eso lo hace
 * solo la ruta del panel, que tiene su propio permiso.
 */
const MEDIOS_SOLO_PANEL = Object.freeze(["efectivo"]);

/**
 * @description Motivos por los que un ítem se quita o se ajusta. El frontend
 * los traduce; acá nunca se arman textos para mostrar.
 */
const AVISOS = Object.freeze({
  VARIANTE_INEXISTENTE: "VARIANTE_INEXISTENTE",
  VARIANTE_INACTIVA: "VARIANTE_INACTIVA",
  PRODUCTO_INACTIVO: "PRODUCTO_INACTIVO",
  CATEGORIA_INACTIVA: "CATEGORIA_INACTIVA",
  SET_SIN_ELECCION: "SET_SIN_ELECCION",
  ELECCION_INVALIDA: "ELECCION_INVALIDA",
  COMPONENTE_NO_DISPONIBLE: "COMPONENTE_NO_DISPONIBLE",
  PROXIMAMENTE: "PROXIMAMENTE",
  SIN_STOCK: "SIN_STOCK",
  AJUSTADO_POR_STOCK: "AJUSTADO_POR_STOCK",
  AJUSTADO_POR_TOPE: "AJUSTADO_POR_TOPE",
});

/**
 * @description Imagen principal del producto: la de menor orden. Es un dato de
 * presentación: si el producto no tiene fotos, o si las imágenes no vinieron en
 * la consulta (como en la creación de pedidos), devuelve null y la cotización sigue.
 * @param {Object} producto - Producto de la variante, con sus imágenes si las trae.
 * @returns {{url: string, alt: string|null}|null} La imagen principal, o null.
 */
const imagenPrincipal = (producto) => {
  const imagenes = Array.isArray(producto?.imagenes) ? producto.imagenes : [];
  if (imagenes.length === 0) {
    return null;
  }
  const [primera] = [...imagenes].sort((a, b) => a.orden - b.orden);
  return { url: primera.url, alt: primera.alt ?? null };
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
 * @description Error de envío por Correo no disponible, con el motivo (código propio).
 * @param {string} motivo - Por qué.
 * @returns {Error} ENVIO_NO_DISPONIBLE con `details.motivo`.
 */
const envioNoDisponible = (motivo) =>
  Object.assign(new Error("ENVIO_NO_DISPONIBLE"), { details: { motivo } });

/**
 * @description Compara dos paquetes: la misma caja y las mismas medidas y peso.
 * @param {*} a - Paquete de la precotización.
 * @param {{caja: string, dimensiones: Object}} b - Paquete armado con las filas bloqueadas.
 * @returns {boolean} true si son el mismo.
 */
const mismoPaquete = (a, b) =>
  a?.caja === b.caja &&
  ["alto", "ancho", "largo", "peso"].every((c) => a?.dimensiones?.[c] === b.dimensiones[c]);

/**
 * @description Verifica la forma del carrito antes de tocar la base, y lo devuelve
 * normalizado.
 *
 * Son errores de programación del cliente, no situaciones que le puedan pasar a
 * quien compra: un carrito vacío o una cantidad negativa no se arreglan
 * ajustando, se rechazan.
 *
 * **Identidad de una línea (K6):** la variante más lo elegido, normalizado. Dos
 * líneas con la misma clave se rechazan, igual en los tres canales (todos pasan
 * por acá). Dos líneas del mismo set con elecciones distintas son dos líneas.
 *
 * @param {Array<Object>} items - Ítems recibidos.
 * @returns {Array<{varianteId: number, cantidad: number, elecciones: Array<Object>|null}>}
 *   Los ítems normalizados.
 * @throws {Error} DATOS_INVALIDOS
 */
const validarForma = (items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw datosInvalidos({ items: "El carrito no puede estar vacío" });
  }

  if (items.length > TOPE_ITEMS) {
    throw datosInvalidos({ items: `El carrito admite hasta ${TOPE_ITEMS} productos` });
  }

  const vistos = new Set();

  return items.map((item, i) => {
    const id = Number(item?.varianteId);
    const cantidad = Number(item?.cantidad);

    if (!Number.isInteger(id) || id <= 0) {
      throw datosInvalidos({ [`items[${i}].varianteId`]: "Identificador inválido" });
    }
    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      throw datosInvalidos({
        [`items[${i}].cantidad`]: "La cantidad tiene que ser un entero mayor que cero",
      });
    }
    const elecciones = normalizarElecciones(item?.elecciones, `items[${i}].elecciones`);
    const clave = claveDeLinea(id, elecciones);
    if (vistos.has(clave)) {
      throw datosInvalidos({
        [`items[${i}].varianteId`]: "El producto aparece dos veces en el carrito",
      });
    }
    vistos.add(clave);
    return { varianteId: id, cantidad, elecciones };
  });
};

/**
 * @description Servicio de cotización. Recibe un carrito y devuelve cuánto hay
 * que pagar.
 *
 * Es el único lugar del sistema donde se calculan totales. El frontend nunca
 * suma precios: si el navegador calculara, cualquiera podría cambiar los
 * números antes de enviarlos.
 *
 * Cotizar no modifica nada. El stock se verifica pero no se reserva: eso ocurre
 * al crear el pedido.
 */
class Cotizador {
  /**
   * @description Instancia el cotizador.
   * @param {Object} cotizacionRepository - Implementación de CotizacionRepository.
   * @param {Object} [config] - Parámetros comerciales.
   * @param {string} [config.umbralEnvioGratis] - Monto desde el que el envío es gratis.
   *   Null o ausente significa que no hay envío gratis.
   * @param {number} [config.descuentoTransferencia] - Porcentaje de descuento por
   *   pagar con transferencia.
   * @param {number} [config.descuentoEfectivo] - Porcentaje de descuento por pagar
   *   en efectivo (solo ventas del panel).
   * @param {{mercadopago?: boolean, transferencia?: boolean, efectivo?: boolean}} [config.mediosDisponibles] -
   *   Qué medios se pueden usar hoy. Solo cuenta un `true` explícito: lo que falte
   *   se informa como no disponible (falla cerrado).
   * @param {Function} [config.hoy] - Devuelve la fecha de hoy "AAAA-MM-DD" en la
   *   zona del negocio. Se inyecta en los tests; por defecto, la de Argentina.
   * @param {{cotizar: Function}|null} [config.envioCorreo] - EnvioCorreoService, para
   *   cotizar el envío por Correo en vivo. **Solo fuera de la transacción del checkout**
   *   (C2): el cotizador de adentro no lo recibe, así que no puede llamar al Correo con
   *   las filas bloqueadas.
   */
  constructor(cotizacionRepository, config = {}) {
    this.repositorio = cotizacionRepository;
    this.umbralEnvioGratis = config.umbralEnvioGratis ?? null;
    this.descuentoTransferencia = Number(config.descuentoTransferencia ?? 0);
    this.descuentoEfectivo = Number(config.descuentoEfectivo ?? 0);
    this.mediosDisponibles = Object.freeze(
      Object.fromEntries(
        [...MEDIOS_PAGO, ...MEDIOS_SOLO_PANEL].map((medio) => [
          medio,
          config.mediosDisponibles?.[medio] === true,
        ])
      )
    );
    this.hoy = typeof config.hoy === "function" ? config.hoy : hoyEnArgentina;
    this.envioCorreo = config.envioCorreo ?? null;
  }

  /**
   * @description Cotiza un carrito.
   *
   * El orden del cálculo está fijado y no se cambia sin hablarlo: el cupón se
   * aplica antes que el descuento por medio de pago, porque si fuera al revés
   * los descuentos se acumularían sobre un número ya rebajado y la marca
   * cobraría de menos. Y el envío gratis se decide después de los descuentos,
   * sobre lo que efectivamente se paga.
   *
   * @param {Object} pedido - Datos de la cotización.
   * @param {Array<{varianteId: number, cantidad: number}>} pedido.items - Carrito.
   * @param {number} [pedido.zonaEnvioId] - Zona elegida. Sin zona y sin `correo`, la
   *   vista previa del carrito (`/cotizar`) se cotiza sin envío; un pedido con
   *   `metodoEntrega: "envio"` sin zona ni `correo` se rechaza (ZONA_INVALIDA): un envío
   *   por Correo también se guarda sin zona, y nunca tiene que volver a cotizarse
   *   como si fuera un retiro gratis.
   * @param {string} [pedido.metodoEntrega] - Lo pasa el núcleo del checkout (tienda y
   *   panel): `envio`, `retiro` o `en_mano`. La vista previa no lo pasa.
   * @param {string} [pedido.medioPago] - "transferencia" o "mercadopago"; "efectivo"
   *   solo con `incluirEfectivo`.
   * @param {boolean} [pedido.incluirEfectivo=false] - Solo la ruta del panel lo pasa.
   *   Sin un `true` explícito, el efectivo no aparece en `mediosPago` ni descuenta,
   *   aunque esté configurado.
   * @param {boolean} [pedido.detalleInterno=false] - Qué dicen los avisos de lo que no
   *   se puede vender. `false` (por defecto): respuesta apta para cualquiera, sin
   *   sesión. Una variante inexistente, una inactiva, una de un producto
   *   despublicado y una de una categoría apagada dan el mismo aviso,
   *   `VARIANTE_INACTIVA` sin nombre: no se puede saber qué ids existen ni cómo se
   *   llama un producto no publicado. `true`:
   *   información operativa interna (el motivo real y el nombre); solo la piden
   *   servicios del panel, fijo en el código y nunca desde la request
   *   (detalleInternoSoloPanel.test.js).
   * @param {Object} [pedido.correo] - Envío por Correo (diseno-e1-tienda-correo.md):
   *   `{ tipo, provincia, cp }` a domicilio o `{ tipo, provincia, sucursal }` a sucursal,
   *   ya validado en forma por la ruta. No va con `zonaEnvioId`.
   * @param {string} [pedido.canalEnvio] - Canal del tope de llamadas al Correo (C3):
   *   `tienda` o `checkout`. Lo fija el código que llama, nunca la request.
   * @param {Object} [pedido.envioPrecotizado] - Dentro de la transacción del checkout:
   *   la cotización del envío que se hizo antes de abrirla (C2). Se usa su precio solo
   *   si el paquete y el destino son los mismos; si no, TOTAL_CAMBIO.
   * @param {boolean} [pedido.incluirPrecotizacion=false] - Solo el checkout lo pide,
   *   fijo en el código: agrega `precotizacionEnvio` a la respuesta, para pasarlo a la
   *   transacción. La ruta pública nunca lo pide.
   * @returns {Promise<Object>} Ítems cotizados, avisos, totales del medio elegido y,
   *   en `mediosPago`, si cada medio está disponible y su total. El total de cada
   *   medio lo calcula acá, con su descuento y su envío: el envío gratis depende del
   *   monto ya descontado, así que la diferencia entre medios no es solo el descuento.
   * @throws {Error} DATOS_INVALIDOS, CARRITO_SIN_ITEMS_VALIDOS, ZONA_INVALIDA,
   *   DATOS_DE_VENTA_INCOMPLETOS, ENVIO_NO_DISPONIBLE (con `details.motivo`), TOTAL_CAMBIO
   */
  async cotizar({
    items,
    zonaEnvioId,
    medioPago,
    incluirEfectivo = false,
    detalleInterno = false,
    correo,
    canalEnvio,
    envioPrecotizado,
    incluirPrecotizacion = false,
    metodoEntrega,
  }) {
    const conCorreo = correo !== undefined && correo !== null;
    const conZona = zonaEnvioId !== undefined && zonaEnvioId !== null;
    if (conCorreo && conZona) {
      throw datosInvalidos({ zonaEnvioId: "Con envío por Correo no va zona" });
    }
    // Un envío sin zona y sin Correo no tiene precio: nunca se cotiza como retiro.
    if (metodoEntrega === "envio" && !conZona && !conCorreo) {
      throw new Error("ZONA_INVALIDA");
    }
    const medios = incluirEfectivo === true ? [...MEDIOS_PAGO, ...MEDIOS_SOLO_PANEL] : MEDIOS_PAGO;

    const normalizados = validarForma(items);

    // Una sola lectura con todas las variantes, las de las líneas y las elegidas
    // dentro de los sets: en el checkout es un solo FOR UPDATE en orden de id (C7).
    const ids = [
      ...new Set(
        normalizados.flatMap((i) => [
          i.varianteId,
          ...(i.elecciones ?? []).flatMap((e) => e.componentes),
        ])
      ),
    ];
    const variantes = await this.repositorio.buscarVariantes(ids);
    const porId = new Map(variantes.map((v) => [v.id, v]));

    // La configuración de los sets, después de las variantes. En el checkout, que
    // venga después del bloqueo no alcanza: en REPEATABLE READ una lectura común ve
    // la foto de la transacción, que puede ser anterior al bloqueo (el cupo de
    // transferencia lee antes). Por eso el repositorio del checkout la lee con FOR
    // SHARE, que ve el último commit (revisión del #137).
    // Solo los sets con algo elegido: uno sin elecciones sale con SET_SIN_ELECCION.
    const sets = normalizados
      .filter((i) => i.elecciones !== null)
      .map((i) => porId.get(i.varianteId))
      .filter((v) => v?.esSet === true)
      .map((v) => v.id);
    const partesPorSet =
      sets.length > 0 ? await this.repositorio.buscarPartesDeSets([...new Set(sets)]) : new Map();

    // Una sola fecha para todo el carrito: si la cotización cruza la medianoche,
    // todos los ítems se evalúan contra el mismo día.
    const hoy = this.hoy();
    const { lineas, avisos } = this.#resolverLineas(
      normalizados,
      porId,
      partesPorSet,
      hoy,
      detalleInterno === true
    );

    if (lineas.length === 0) {
      throw new Error("CARRITO_SIN_ITEMS_VALIDOS");
    }

    const subtotal = lineas.reduce((suma, l) => suma + l.subtotalCentavos, 0);

    // El cupón va primero. Todavía no hay cupones, pero el lugar está.
    const descuentoCupon = 0;
    const base = subtotal - descuentoCupon;

    // El descuento por medio de pago no se suma a una oferta (premisa de Ofertas
    // del PLAN, decidida con la dueña): un producto en oferta tiene el mismo
    // precio con cualquier medio. Se calcula solo sobre lo que no está en oferta.
    // Cuando haya cupones, habrá que decidir cómo se reparten entre las dos partes.
    const baseDelMedio = lineas
      .filter((l) => !l.enOferta)
      .reduce((suma, l) => suma + l.subtotalCentavos, 0);

    const ajustePago = medios.includes(medioPago)
      ? this.#ajustePorMedioDePago(baseDelMedio, medioPago)
      : 0;
    const conDescuentos = base - ajustePago;

    // Envío por Correo: después de las líneas (el paquete sale de lo que se vende) y
    // antes del total. Sin precio del Correo no hay total: ENVIO_NO_DISPONIBLE (D2).
    const correoCotizado = conCorreo
      ? await this.#cotizarCorreo(lineas, porId, correo, { canalEnvio, envioPrecotizado })
      : null;
    const zona = conCorreo ? null : await this.#buscarZona(zonaEnvioId);
    /**
     * @description El envío para un monto ya descontado: por Correo o por zona.
     * @param {number} monto - Monto después de los descuentos, en centavos.
     * @returns {{costoCentavos: number, detalle: Object}} Costo y detalle.
     */
    const calcularEnvio = (monto) =>
      correoCotizado
        ? this.#calcularEnvioCorreo(correoCotizado, monto)
        : this.#calcularEnvio(zona, monto);
    const envio = calcularEnvio(conDescuentos);

    const total = redondearAlPeso(conDescuentos + envio.costoCentavos);

    // El mismo cálculo para cada medio, con la zona ya buscada: una sola consulta.
    const mediosPago = Object.fromEntries(
      medios.map((medio) => {
        if (!this.mediosDisponibles[medio]) return [medio, { disponible: false, total: null }];
        const conDescuentoDelMedio = base - this.#ajustePorMedioDePago(baseDelMedio, medio);
        const envioDelMedio = calcularEnvio(conDescuentoDelMedio);
        const totalDelMedio = redondearAlPeso(conDescuentoDelMedio + envioDelMedio.costoCentavos);
        return [medio, { disponible: true, total: aImporte(totalDelMedio) }];
      })
    );

    return {
      items: lineas.map((l) => ({
        varianteId: l.varianteId,
        productoNombre: l.productoNombre,
        productoSlug: l.productoSlug,
        imagen: l.imagen,
        varianteNombre: l.varianteNombre,
        cantidad: l.cantidad,
        precioUnitario: aImporte(l.precioCentavos),
        subtotal: aImporte(l.subtotalCentavos),
        // Solo en las líneas de un set: lo elegido, normalizado, y qué va adentro.
        ...(l.elecciones ? { elecciones: l.elecciones, componentes: l.componentes } : {}),
      })),
      avisos,
      totales: {
        subtotal: aImporte(subtotal),
        descuentoCupon: aImporte(descuentoCupon),
        ajusteMedioPago: aImporte(ajustePago),
        costoEnvio: aImporte(envio.costoCentavos),
        total: aImporte(total),
      },
      envio: envio.detalle,
      mediosPago,
      ...(incluirPrecotizacion === true && correoCotizado
        ? { precotizacionEnvio: correoCotizado }
        : {}),
    };
  }

  /**
   * @description Lista las zonas de envío para que el checkout las muestre.
   * @returns {Promise<Array<Object>>} Zonas con su costo como cadena.
   */
  async listarZonasEnvio() {
    const zonas = await this.repositorio.listarZonasEnvio();

    return zonas.map((z) => ({
      id: z.id,
      nombre: z.nombre,
      costo: aImporte(aCentavos(z.costo)),
      demora: z.demoraTexto ?? null,
    }));
  }

  /**
   * @description Convierte cada ítem del carrito en una línea con su precio
   * real, o en un aviso si no se puede vender.
   *
   * Los precios salen de la base, nunca del carrito: el cliente manda qué y
   * cuánto, el servidor pone cuánto cuesta.
   *
   * **Stock y topes, sumados en todo el carrito (C3, C8, K6):** cada línea consume
   * de lo que queda. Las unidades de un producto cuentan igual sueltas que dentro de
   * un set, y `TOPE_POR_VARIANTE` vale para la suma: por producto (sueltos más
   * elegidos) y por set (todas sus líneas). Así no se vacía un producto partiéndolo
   * en varias líneas o metiéndolo en varios sets.
   *
   * **Sets (H8-2):** el precio es el del set; el stock que se mira y se descuenta es
   * el de lo elegido, nunca el del set (C14, K8). Lo elegido tiene que corresponder
   * exactamente a la configuración (C1, C2, C4, C15) y cada producto elegido se
   * tiene que poder vender (C6, C12).
   *
   * @param {Array<Object>} items - Ítems normalizados (validarForma).
   * @param {Map<number, Object>} porId - Variantes encontradas, por id (las de las
   *   líneas y las elegidas).
   * @param {Map<number, Array<Object>>} partesPorSet - Configuración de cada set.
   * @param {string} hoy - Fecha de hoy "AAAA-MM-DD" en la zona del negocio.
   * @param {boolean} detalleInterno - Ver cotizar: sin él, lo que no existe y lo que
   *   no está publicado dan el mismo aviso, sin nombre.
   * @returns {{lineas: Array<Object>, avisos: Array<Object>}} Líneas válidas y avisos.
   */
  #resolverLineas(items, porId, partesPorSet, hoy, detalleInterno) {
    const lineas = [];
    const avisos = [];
    /** Stock que queda de cada variante, a medida que las líneas lo usan. */
    const restante = new Map();
    /** Unidades de cada variante ya puestas en el carrito (sueltas o en sets). */
    const usado = new Map();
    /**
     * @description Stock que queda de una variante.
     * @param {Object} v - Variante leída.
     * @returns {number} Unidades.
     */
    const queda = (v) => (restante.has(v.id) ? restante.get(v.id) : Math.max(v.stock, 0));
    /**
     * @description Unidades que todavía entran por el tope comercial.
     * @param {number} id - Variante.
     * @returns {number} Unidades.
     */
    const libreTope = (id) => TOPE_POR_VARIANTE - (usado.get(id) ?? 0);
    /**
     * @description Registra que una línea usó unidades de una variante.
     * @param {Object} v - Variante leída.
     * @param {number} unidades - Unidades usadas.
     * @returns {void}
     */
    const usar = (v, unidades) => {
      restante.set(v.id, queda(v) - unidades);
      usado.set(v.id, (usado.get(v.id) ?? 0) + unidades);
    };
    /**
     * @description Aviso de algo que no se puede vender. Sin detalle interno, el
     * mismo para todos los casos y sin nombre.
     * @param {number} varianteId - Variante pedida.
     * @param {string} motivo - Motivo real (AVISOS).
     * @param {string} [producto] - Nombre del producto, si existe.
     * @returns {Object} El aviso.
     */
    const noDisponible = (varianteId, motivo, producto) =>
      detalleInterno
        ? { varianteId, motivo, ...(producto === undefined ? {} : { producto }) }
        : { varianteId, motivo: AVISOS.VARIANTE_INACTIVA };

    for (const item of items) {
      const { varianteId, elecciones } = item;
      const pedida = item.cantidad;
      const variante = porId.get(varianteId);

      if (!variante) {
        avisos.push(noDisponible(varianteId, AVISOS.VARIANTE_INEXISTENTE));
        continue;
      }

      const nombre = `${variante.producto?.nombre ?? ""}`.trim();
      const motivo = this.#motivoNoVendible(variante);
      if (motivo !== null) {
        avisos.push(noDisponible(varianteId, motivo, nombre));
        continue;
      }
      // Un set se vende solo con lo que eligió la clienta, y una variante común no
      // trae elecciones (C4). Mismo criterio estricto que la categoría.
      const esSet = variante.esSet;
      if (typeof esSet !== "boolean") {
        throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
      }
      if (esSet && elecciones === null) {
        avisos.push(noDisponible(varianteId, AVISOS.SET_SIN_ELECCION, nombre));
        continue;
      }
      if (!esSet && elecciones !== null) {
        avisos.push({ varianteId, motivo: AVISOS.ELECCION_INVALIDA, producto: nombre });
        continue;
      }
      // Falla segura: undefined no es "sin fecha" (eso es null), es un dato que
      // no llegó. Sin él no se puede saber si el producto ya se vende.
      const disponibleDesde = variante.producto.disponibleDesde;
      if (disponibleDesde === undefined) {
        throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
      }
      if (estadoVenta({ disponibleDesde }, hoy).estado === "proximamente") {
        avisos.push({ varianteId, motivo: AVISOS.PROXIMAMENTE, producto: nombre, disponibleDesde });
        continue;
      }

      // Qué se lleva cada unidad de la línea: la variante misma, o lo elegido.
      let porUnidad;
      let componentes = null;
      if (esSet) {
        const armado = this.#armarSet(
          variante,
          elecciones,
          partesPorSet.get(varianteId),
          porId,
          hoy
        );
        if (armado.motivo) {
          // Sin sesión, «está en la lista pero no se vende» y «no está en la lista»
          // dan lo mismo: el público no distingue qué hay oculto (revisión del #137).
          const motivo = detalleInterno ? armado.motivo : AVISOS.ELECCION_INVALIDA;
          avisos.push({ varianteId, motivo, producto: nombre });
          continue;
        }
        porUnidad = armado.porUnidad;
        componentes = armado.componentes;
      } else {
        porUnidad = new Map([[varianteId, 1]]);
      }

      // Dos limites distintos: el stock es un hecho, el tope es una decision
      // comercial. Mandan los dos, pero se avisa solo el que efectivamente
      // recorto la cantidad: dos avisos sobre el mismo producto se contradicen.
      // Con un set, el tope vale también para el set (todas sus líneas, K6).
      let porStock = Infinity;
      let porTope = esSet ? libreTope(varianteId) : Infinity;
      for (const [id, unidades] of porUnidad) {
        const v = porId.get(id);
        porStock = Math.min(porStock, Math.floor(queda(v) / unidades));
        porTope = Math.min(porTope, Math.floor(libreTope(id) / unidades));
      }
      porStock = Math.max(porStock, 0);
      porTope = Math.max(porTope, 0);

      if (porStock === 0) {
        avisos.push({ varianteId, motivo: AVISOS.SIN_STOCK, producto: nombre });
        continue;
      }
      const limite = Math.min(porStock, porTope);
      if (limite === 0) {
        avisos.push({
          varianteId,
          motivo: AVISOS.AJUSTADO_POR_TOPE,
          producto: nombre,
          pedida,
          maximo: TOPE_POR_VARIANTE,
        });
        continue;
      }
      const cantidad = Math.min(pedida, limite);

      if (cantidad < pedida) {
        avisos.push(
          porTope < porStock
            ? {
                varianteId,
                motivo: AVISOS.AJUSTADO_POR_TOPE,
                producto: nombre,
                pedida,
                maximo: TOPE_POR_VARIANTE,
              }
            : {
                varianteId,
                motivo: AVISOS.AJUSTADO_POR_STOCK,
                producto: nombre,
                pedida,
                disponible: porStock,
              }
        );
      }

      for (const [id, unidades] of porUnidad) usar(porId.get(id), cantidad * unidades);
      // El set no tiene stock propio (K8), pero sus líneas cuentan para su tope.
      if (esSet) usado.set(varianteId, (usado.get(varianteId) ?? 0) + cantidad);

      const precioCentavos = aCentavos(variante.precio);
      // Falla segura, igual que disponibleDesde: null es "sin oferta", undefined es
      // un dato que no llegó (un repositorio que no pidió precio_anterior). Si se
      // tomara como "sin oferta", el descuento por medio de pago se sumaría a la
      // oferta en silencio y se cobraría de menos.
      if (variante.precioAnterior === undefined) {
        throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
      }
      // En oferta: tiene precio anterior y es mayor que el actual (el panel ya lo
      // exige al cargarlo; acá se vuelve a mirar por si el dato viene mal).
      const enOferta =
        variante.precioAnterior !== null && aCentavos(variante.precioAnterior) > precioCentavos;

      lineas.push({
        varianteId,
        productoNombre: nombre,
        productoSlug: variante.producto?.slug ?? null,
        imagen: imagenPrincipal(variante.producto),
        varianteNombre: variante.nombre,
        cantidad,
        precioCentavos,
        subtotalCentavos: precioCentavos * cantidad,
        enOferta,
        elecciones,
        componentes,
      });
    }

    return { lineas, avisos };
  }

  /**
   * @description Por qué una variante no se vende hoy, sin mirar stock ni fecha:
   * inactiva, producto despublicado o categoría apagada. La categoría se pregunta
   * por el único valor que habilita: un `0`, `null` o `"true"` no es un booleano y
   * es un dato que vino mal, no permiso para vender.
   * @param {Object} variante - Variante leída.
   * @returns {string|null} El motivo (AVISOS), o null si se vende.
   * @throws {Error} DATOS_DE_VENTA_INCOMPLETOS si la categoría no llegó como booleano.
   */
  #motivoNoVendible(variante) {
    if (!variante.activa) return AVISOS.VARIANTE_INACTIVA;
    if (!variante.producto?.activo) return AVISOS.PRODUCTO_INACTIVO;
    const categoriaVisible = variante.producto.categoriaVisible;
    if (typeof categoriaVisible !== "boolean") {
      throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
    }
    return categoriaVisible ? null : AVISOS.CATEGORIA_INACTIVA;
  }

  /**
   * @description Verifica lo elegido en un set contra su configuración y arma qué
   * lleva cada unidad del set.
   *
   * - **C4:** una elección por cada parte del set, ni una más ni una menos, y ningún
   *   `parteId` que no sea de este set.
   * - **C2:** exactamente la cantidad de cada parte.
   * - **C1, C15:** cada producto, de la lista de **esa** parte.
   * - **C6, C12:** cada producto elegido se vende hoy y no es un set.
   *
   * Lo que no corresponde se informa como un aviso y la línea sale: puede ser un
   * carrito viejo (la configuración cambió) y no un ataque, y en los dos casos lo
   * correcto es que la clienta vuelva a elegir. Nunca se completa una elección.
   *
   * @param {Object} set - Variante del set.
   * @param {Array<{parteId: number, componentes: number[]}>} elecciones - Lo elegido, normalizado.
   * @param {Array<{id: number, nombre: string, cantidad: number, opciones: Set<number>}>|undefined} partes -
   *   Configuración del set.
   * @param {Map<number, Object>} porId - Variantes leídas.
   * @param {string} hoy - Fecha de hoy.
   * @returns {{motivo?: string, porUnidad?: Map<number, number>, componentes?: Array<Object>}}
   *   El motivo si no corresponde; si no, las unidades de cada producto por set y lo
   *   elegido para congelar en el pedido.
   * @throws {Error} DATOS_DE_VENTA_INCOMPLETOS si un dato de un producto elegido no llegó.
   */
  #armarSet(set, elecciones, partes, porId, hoy) {
    if (!Array.isArray(partes) || partes.length === 0) {
      return { motivo: AVISOS.ELECCION_INVALIDA };
    }
    const porParte = new Map(elecciones.map((e) => [e.parteId, e.componentes]));
    if (porParte.size !== partes.length || !partes.every((p) => porParte.has(p.id))) {
      return { motivo: AVISOS.ELECCION_INVALIDA };
    }

    const porUnidad = new Map();
    const componentes = [];
    for (const parte of partes) {
      const elegidos = porParte.get(parte.id);
      if (elegidos.length !== parte.cantidad || !elegidos.every((id) => parte.opciones.has(id))) {
        return { motivo: AVISOS.ELECCION_INVALIDA };
      }
      const veces = new Map();
      for (const id of elegidos) veces.set(id, (veces.get(id) ?? 0) + 1);

      for (const [id, cantidadPorSet] of veces) {
        const componente = porId.get(id);
        if (!componente || this.#motivoNoVendible(componente) !== null) {
          return { motivo: AVISOS.COMPONENTE_NO_DISPONIBLE };
        }
        if (typeof componente.esSet !== "boolean") {
          throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
        }
        // Un set adentro de un set no se vende (C12), y así el set tampoco puede
        // descontarse a sí mismo (K8) aunque alguien lo pusiera en su propia lista:
        // el set es un set. Es el único control de eso; lo fija un test.
        if (componente.esSet) return { motivo: AVISOS.COMPONENTE_NO_DISPONIBLE };
        const desde = componente.producto.disponibleDesde;
        if (desde === undefined) throw new Error("DATOS_DE_VENTA_INCOMPLETOS");
        if (estadoVenta({ disponibleDesde: desde }, hoy).estado === "proximamente") {
          return { motivo: AVISOS.COMPONENTE_NO_DISPONIBLE };
        }

        porUnidad.set(id, (porUnidad.get(id) ?? 0) + cantidadPorSet);
        componentes.push({
          parteNombre: parte.nombre,
          varianteId: id,
          producto: `${componente.producto?.nombre ?? ""}`.trim(),
          variante: componente.nombre,
          cantidadPorSet,
        });
      }
    }
    return { porUnidad, componentes };
  }

  /**
   * @description Calcula el descuento por el medio de pago elegido.
   * @param {number} baseCentavos - Monto sobre el que se aplica.
   * @param {string} [medioPago] - Medio elegido.
   * @returns {number} El descuento en centavos. Cero si no corresponde.
   */
  #ajustePorMedioDePago(baseCentavos, medioPago) {
    const porcentaje = {
      transferencia: this.descuentoTransferencia,
      efectivo: this.descuentoEfectivo,
    }[medioPago];
    if (!(porcentaje > 0)) return 0;
    return porcentajeDe(baseCentavos, porcentaje);
  }

  /**
   * @description Cotiza el envío por Correo de las líneas ya resueltas.
   *
   * El paquete sale del peso y de `esSet` de la base (`calcularPaquete`): un set va
   * en la caja grande con el peso que la dueña cargó del set armado. Sin peso, o si
   * no entra en una caja, no hay envío por Correo (nunca un peso supuesto).
   *
   * Dentro de la transacción (con `envioPrecotizado`) **no llama al Correo** (C2):
   * rearma el paquete con las filas bloqueadas y, si coincide con el de la
   * precotización y el destino es el mismo, usa ese precio. Si cambió algo (otro
   * peso, otra cantidad), TOTAL_CAMBIO: la clienta vuelve a cotizar.
   *
   * @param {Array<Object>} lineas - Líneas válidas del carrito.
   * @param {Map<number, Object>} porId - Variantes leídas, por id.
   * @param {Object} correo - Lo que eligió la clienta.
   * @param {Object} opciones - Opciones.
   * @param {string} [opciones.canalEnvio] - Canal del tope de llamadas al Correo.
   * @param {Object} [opciones.envioPrecotizado] - Precotización (solo en la transacción).
   * @returns {Promise<Object>} `{ tipo, provincia, cp, sucursal, cpDestino, paquete,
   *   precioCentavos, demoraMinDias, demoraMaxDias }`.
   * @throws {Error} ENVIO_NO_DISPONIBLE con `details.motivo` (SUCURSAL_INVALIDA si la
   *   sucursal no está en la lista de su provincia); TOTAL_CAMBIO.
   */
  async #cotizarCorreo(lineas, porId, correo, { canalEnvio, envioPrecotizado }) {
    const resultado = calcularPaquete(
      lineas.map((l) => ({
        cantidad: l.cantidad,
        pesoGramos: porId.get(l.varianteId)?.pesoGramos,
        esSet: porId.get(l.varianteId)?.esSet,
      }))
    );
    if (resultado.aConfirmar) throw envioNoDisponible(resultado.motivo);
    const paquete = { caja: resultado.caja, dimensiones: resultado.dimensiones };

    const destino = {
      tipo: correo.tipo,
      provincia: correo.provincia,
      cp: correo.tipo === "domicilio" ? correo.cp : null,
      sucursal: correo.tipo === "sucursal" ? correo.sucursal : null,
    };

    if (envioPrecotizado !== undefined && envioPrecotizado !== null) {
      const mismo =
        mismoPaquete(envioPrecotizado.paquete, paquete) &&
        ["tipo", "provincia", "cp", "sucursal"].every((c) => envioPrecotizado[c] === destino[c]);
      if (!mismo) throw new Error("TOTAL_CAMBIO");
      return envioPrecotizado;
    }

    if (this.envioCorreo === null) throw envioNoDisponible("DESHABILITADO");
    const tarifa = await this.envioCorreo.cotizar({ paquete, correo: destino, canal: canalEnvio });
    if (!tarifa.ok) {
      throw envioNoDisponible(tarifa.motivo);
    }
    return Object.freeze({
      ...destino,
      cpDestino: tarifa.cpDestino,
      paquete,
      precioCentavos: tarifa.precioCentavos,
      demoraMinDias: tarifa.demoraMinDias,
      demoraMaxDias: tarifa.demoraMaxDias,
    });
  }

  /**
   * @description Costo y detalle del envío por Correo. El envío gratis se decide igual
   * que con las zonas, sobre lo que efectivamente se paga (D6).
   * @param {Object} cotizado - Lo que devolvió `#cotizarCorreo`.
   * @param {number} montoCentavos - Monto después de los descuentos.
   * @returns {{costoCentavos: number, detalle: Object}} Costo y detalle.
   */
  #calcularEnvioCorreo(cotizado, montoCentavos) {
    const umbral = this.umbralEnvioGratis === null ? null : aCentavos(this.umbralEnvioGratis);
    const gratis = umbral !== null && montoCentavos >= umbral;
    return {
      costoCentavos: gratis ? 0 : cotizado.precioCentavos,
      detalle: {
        modo: "correo",
        tipo: cotizado.tipo,
        provincia: cotizado.provincia,
        cp: cotizado.cp,
        sucursal: cotizado.sucursal,
        demoraMinDias: cotizado.demoraMinDias,
        demoraMaxDias: cotizado.demoraMaxDias,
        gratis,
      },
    };
  }

  /**
   * @description Busca la zona de envío elegida.
   * @param {number} [zonaEnvioId] - Zona elegida. Sin zona: null (retiro, o la vista
   *   previa del carrito; un envío sin zona ni Correo ya se rechazó en `cotizar`).
   * @returns {Promise<Object|null>} La zona, o null si es retiro.
   * @throws {Error} ZONA_INVALIDA si la zona no existe o está inactiva.
   */
  async #buscarZona(zonaEnvioId) {
    if (zonaEnvioId === undefined || zonaEnvioId === null) {
      return null;
    }

    const zona = await this.repositorio.buscarZonaEnvio(Number(zonaEnvioId));
    if (!zona) {
      throw new Error("ZONA_INVALIDA");
    }
    return zona;
  }

  /**
   * @description Calcula el costo del envío.
   *
   * El envío gratis se decide sobre el monto ya descontado: si un cupón baja el
   * total por debajo del umbral, el envío se cobra. El beneficio se mide sobre
   * lo que efectivamente se paga.
   *
   * @param {Object|null} zona - Zona ya buscada, o null si es retiro.
   * @param {number} montoCentavos - Monto después de los descuentos.
   * @returns {{costoCentavos: number, detalle: Object}} Costo y detalle.
   */
  #calcularEnvio(zona, montoCentavos) {
    if (zona === null) {
      return {
        costoCentavos: 0,
        detalle: { modo: "retiro", zonaId: null, nombre: null, gratis: false },
      };
    }

    const costo = aCentavos(zona.costo);
    const umbral = this.umbralEnvioGratis === null ? null : aCentavos(this.umbralEnvioGratis);
    const gratis = umbral !== null && montoCentavos >= umbral;

    return {
      costoCentavos: gratis ? 0 : costo,
      detalle: {
        modo: "envio",
        zonaId: zona.id,
        nombre: zona.nombre,
        demora: zona.demoraTexto ?? null,
        gratis,
      },
    };
  }
}

module.exports = {
  Cotizador,
  AVISOS,
  TOPE_POR_VARIANTE,
  TOPE_ITEMS,
  MEDIOS_PAGO,
  MEDIOS_SOLO_PANEL,
  imagenPrincipal,
};
