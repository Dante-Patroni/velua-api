/**
 * Plantillas de los mails de la tienda (t11).
 *
 * Reglas de seguridad, del diseño aprobado por el mentor (02/12):
 * - El asunto es fijo por tipo: nunca lleva datos, así no hay `\r\n` posible.
 * - Al mail de la dueña no va nada escrito por la clienta: número, total, medio,
 *   causa y código. Lo demás lo ve en el panel, con su sesión.
 * - Los avisos a la dueña no llevan enlaces y cierran con un pie fijo: el mail
 *   no confirma nada, se verifica en el panel (mentor, 06/12). Un aviso se puede
 *   falsificar; un mail legítimo con un botón entrena el clic que aprovecha el
 *   phishing.
 * - Al de la clienta, el saludo lleva su nombre solo si son letras, espacios,
 *   apóstrofo y guion; si no, un saludo genérico. Las notas, nunca. Un nombre
 *   como "Tu pago fue rechazado, reingresá en http://…" saldría firmado con DKIM
 *   de la tienda: escapar el HTML no lo frena.
 * - Todo dato se escapa en el HTML, y los formatos conocidos (número de pedido,
 *   código, importes) se validan: si no tienen la forma esperada, la plantilla
 *   lanza y el mail queda `fallido` en vez de salir con datos raros.
 * - Los enlaces van solo a URL_WEB con rutas fijas, y solo en los mails a la clienta.
 */

const { plazosTransferencia } = require("../config/transferencia");

/** Número de pedido: VEL- y seis caracteres del alfabeto de la tienda. */
const NUMERO_PEDIDO = /^VEL-[23456789A-HJKMNP-Z]{6}$/;

/** Código de trámite de arrepentimiento: ARR- y seis caracteres del mismo alfabeto. */
const CODIGO_ARREPENTIMIENTO = /^ARR-[23456789A-HJKMNP-Z]{6}$/;

/** Importe del contrato: hasta diez dígitos, punto y dos decimales. */
const IMPORTE = /^\d{1,10}\.\d{2}$/;

/** Nombre que se puede usar en el saludo: letras, espacios, apóstrofo y guion. */
const NOMBRE_SEGURO = /^[\p{L}][\p{L} '-]{0,59}$/u;

/** Seguimiento del correo: letras, números y guiones (lo carga la dueña). */
const SEGUIMIENTO = /^[A-Za-z0-9-]{4,40}$/;

/** Zona horaria de las fechas que ve la clienta. */
const ZONA = "America/Argentina/Buenos_Aires";

/**
 * @description Error de una plantilla: los datos guardados no tienen la forma
 * esperada. El enviador lo marca `fallido` con el código, sin reintentar.
 */
class ErrorPlantilla extends Error {
  /**
   * @description Instancia el error.
   * @param {string} codigo - Código corto, sin datos (va a ultimo_error).
   */
  constructor(codigo) {
    super(codigo);
    this.name = "ErrorPlantilla";
    this.codigo = codigo;
  }
}

/**
 * @description Escapa un texto para insertarlo en HTML.
 * @param {*} valor - Texto.
 * @returns {string} Texto escapado.
 */
const escapar = (valor) =>
  String(valor)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/**
 * @description Exige que un valor cumpla un formato.
 * @param {*} valor - Valor a verificar.
 * @param {RegExp} formato - Formato esperado.
 * @param {string} codigo - Código del error si no cumple.
 * @returns {string} El valor, si cumple.
 * @throws {ErrorPlantilla} Si no cumple.
 */
const exigir = (valor, formato, codigo) => {
  if (typeof valor !== "string" || !formato.test(valor)) throw new ErrorPlantilla(codigo);
  return valor;
};

/**
 * @description Formatea un importe del contrato en pesos: "12345.50" → "$ 12.345,50".
 * @param {*} valor - Importe en texto.
 * @returns {string} Importe formateado.
 * @throws {ErrorPlantilla} Si no es un importe.
 */
const pesos = (valor) => {
  const [entero, decimales] = exigir(valor, IMPORTE, "IMPORTE_INVALIDO").split(".");
  const conMiles = entero.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return decimales === "00" ? `$ ${conMiles}` : `$ ${conMiles},${decimales}`;
};

/**
 * @description Formatea una fecha ISO en hora de Argentina: "05/12/2026 14:30".
 * @param {*} iso - Fecha en ISO 8601.
 * @returns {string|null} Fecha formateada, o null si no es válida.
 */
const fechaHora = (iso) => {
  const fecha = typeof iso === "string" ? new Date(iso) : null;
  if (!fecha || Number.isNaN(fecha.getTime())) return null;
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: ZONA,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(fecha)
    .replace(",", "");
};

/**
 * @description Saludo para la clienta: con su nombre solo si es un nombre.
 * @param {*} nombre - Nombre guardado en el pedido.
 * @returns {string} "Hola, Ana:" o "Hola:". Sin escapar: el nombre ya es seguro.
 */
const saludo = (nombre) => {
  const limpio = typeof nombre === "string" ? nombre.trim().replace(/\s+/g, " ") : "";
  return NOMBRE_SEGURO.test(limpio) ? `Hola, ${limpio}:` : "Hola:";
};

/**
 * @description Arma el mail en HTML y en texto a partir de párrafos. Cada párrafo
 * se escapa acá: las plantillas pasan texto plano, nunca HTML.
 * @param {string} asunto - Asunto fijo.
 * @param {string[]} parrafos - Párrafos en texto plano.
 * @param {{texto: string, url: string}|null} [enlace] - Un enlace fijo, opcional.
 * @returns {{asunto: string, html: string, texto: string}} El mail armado.
 */
const armar = (asunto, parrafos, enlace = null) => {
  const html = [
    '<div style="font-family: Arial, sans-serif; font-size: 15px; color: #2b2b2b; line-height: 1.5">',
    ...parrafos.map((p) => `<p>${escapar(p).replaceAll("\n", "<br>")}</p>`),
    enlace ? `<p><a href="${escapar(enlace.url)}">${escapar(enlace.texto)}</a></p>` : "",
    '<p style="color: #777; font-size: 13px">Velua · Cosmética natural</p>',
    "</div>",
  ].join("\n");
  const texto = [
    ...parrafos,
    ...(enlace ? [`${enlace.texto}: ${enlace.url}`] : []),
    "Velua · Cosmética natural",
  ].join("\n\n");
  return { asunto, html, texto };
};

/**
 * @description Un texto de lo elegido en un set, en una sola línea y acotado. Los
 * caracteres de control (un salto de línea en un nombre) se vuelven espacios: lo
 * elegido no puede agregar líneas al mail. El HTML lo escapa `armar` (H8-3, Y4).
 * @param {*} valor - Texto guardado.
 * @param {number} largo - Máximo de caracteres.
 * @returns {string} Texto en una línea.
 */
const enUnaLinea = (valor, largo) =>
  String(valor ?? "")
    .replace(/\p{Cc}/gu, " ")
    .slice(0, largo);

/**
 * @description Las líneas de lo elegido en un set (H8-3), debajo de la línea del set.
 * Un ítem sin `componentes` (uno común, o un mail encolado antes de H8-3) no suma
 * nada. Si vienen, cada uno tiene que tener la forma esperada: si no, la plantilla
 * lanza y el mail queda `fallido`, como con cualquier otro dato raro.
 * @param {*} componentes - Lo elegido, como se guardó en la cola.
 * @param {number} cantidad - Cuántos sets: con más de uno, se aclara que es cada set.
 * @returns {string[]} Líneas, sin el salto final.
 * @throws {ErrorPlantilla} ITEM_INVALIDO si lo elegido no tiene la forma esperada.
 */
const lineasDeSet = (componentes, cantidad) => {
  if (componentes === undefined) return [];
  if (!Array.isArray(componentes) || componentes.length === 0 || componentes.length > 50) {
    throw new ErrorPlantilla("ITEM_INVALIDO");
  }
  const lineas = componentes.map((c) => {
    const porSet = c?.cantidadPorSet;
    if (!Number.isSafeInteger(porSet) || porSet < 1 || porSet > 10) {
      throw new ErrorPlantilla("ITEM_INVALIDO");
    }
    const variante = c.variante ? ` (${enUnaLinea(c.variante, 80)})` : "";
    return `   · ${enUnaLinea(c.parte, 60)}: ${porSet} × ${enUnaLinea(c.producto, 120)}${variante}`;
  });
  return cantidad > 1 ? ["   Cada set lleva:", ...lineas] : lineas;
};

/** Pie fijo de todo aviso a la dueña. */
const PIE_AVISO = Object.freeze([
  "Este aviso no confirma el pago. Antes de preparar o despachar, verificalo en el panel.",
  "Entrá al panel como siempre: los avisos de Velua nunca traen enlaces.",
]);

/**
 * @description Arma un aviso a la dueña: párrafos y el pie fijo, sin enlaces.
 * @param {string} asunto - Asunto fijo.
 * @param {string[]} parrafos - Párrafos en texto plano.
 * @returns {{asunto: string, html: string, texto: string}} El mail armado.
 */
const armarAviso = (asunto, parrafos) => armar(asunto, [...parrafos, ...PIE_AVISO]);

/** Cómo se llama cada medio de pago en un aviso. Un medio desconocido no se nombra. */
const MEDIO = Object.freeze({
  mercadopago: "Mercado Pago",
  transferencia: "transferencia",
  efectivo: "efectivo",
});

/**
 * @description El medio de pago para un aviso: " (Mercado Pago)" o nada.
 * @param {*} medio - Medio guardado.
 * @returns {string} Texto para agregar, o vacío.
 */
const conMedio = (medio) => (Object.hasOwn(MEDIO, medio) ? ` (${MEDIO[medio]})` : "");

/** Qué dice el aviso de revisión según la causa. Una causa desconocida usa el genérico. */
const CAUSA_REVISION = Object.freeze({
  cobro_duplicado:
    "Puede haber un cobro duplicado: hay más de un pago aprobado. Probablemente haya que devolver uno.",
  pago_sobre_cancelado:
    "Se aprobó un pago de un pedido que ya no estaba vigente. Probablemente haya que devolver el dinero.",
  pago_en_duda:
    "Un pago cambió de una forma que pone en duda el cobro (devolución, contracargo o disputa). No lo prepares hasta resolverlo.",
  revision: "Los pagos de este pedido necesitan una revisión a mano.",
});

/**
 * Origen de la tienda para el enlace: esquema, host y puerto opcional, nada más.
 * Más estricto que la configuración de URL_WEB (que solo exige que no haya ruta):
 * acá no entran comillas, @ ni ningún carácter que no sea de un nombre de host.
 */
const ORIGEN_WEB = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/;

/**
 * @description Enlace a la página del pedido, para volver a avisar o ver el estado.
 * Va a URL_WEB con la ruta fija `/pedido/` y un número ya validado. Si el origen
 * no tiene la forma esperada, no hay enlace: el mail sale igual, sin él.
 * @param {string} numero - Número de pedido validado con NUMERO_PEDIDO.
 * @param {{urlWeb?: string|null}} ctx - Contexto.
 * @returns {{texto: string, url: string}|null} El enlace o null.
 */
const enlacePedido = (numero, ctx) =>
  typeof ctx?.urlWeb === "string" && ORIGEN_WEB.test(ctx.urlWeb)
    ? { texto: "Ver tu pedido", url: `${ctx.urlWeb}/pedido/${numero}` }
    : null;

/** Cómo sigue el pedido según el medio de pago, en el mail de pedido recibido. */
const SIGUIENTE_PASO = Object.freeze({
  mercadopago: "Cuando Mercado Pago acredite el pago, te avisamos por este medio.",
  transferencia:
    "Después de transferir, tocá «Ya transferí» en la página de tu pedido: así lo seguimos reservando hasta que confirmemos el pago. Cuando lo confirmemos, te avisamos por este medio. Hacé una transferencia por cada pedido.",
});

/**
 * Transferencia sin plazo (venta en persona, desde el panel): no hay reserva que
 * sostener, así que el aviso solo le sirve a la dueña para mirar el banco.
 */
const TRANSFERENCIA_SIN_PLAZO =
  "Después de transferir, tocá «Ya transferí» en la página de tu pedido para avisarnos. Cuando confirmemos el pago, te avisamos por este medio.";

/**
 * Una función por tipo de mail. Reciben los datos guardados en la cola y el
 * contexto (urlWeb y responderA), y devuelven { asunto, html, texto }.
 */
const PLANTILLAS = Object.freeze({
  /**
   * @description La clienta hizo un pedido. Lleva el enlace a la página del
   * pedido: ahí se toca «Ya transferí» o se ve el estado.
   * @param {Object} d - Datos guardados.
   * @param {{urlWeb: string|null}} ctx - Contexto.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  pedido_recibido: (d, ctx) => {
    const numero = exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO");
    const items = Array.isArray(d.items) ? d.items : [];
    const lineas = items.map((i) => {
      const cantidad = Number.isSafeInteger(i?.cantidad) && i.cantidad > 0 ? i.cantidad : null;
      if (!cantidad) throw new ErrorPlantilla("ITEM_INVALIDO");
      const variante = i.variante ? ` (${String(i.variante).slice(0, 80)})` : "";
      const linea = `${cantidad} × ${String(i.producto ?? "").slice(0, 120)}${variante}: ${pesos(i.subtotal)}`;
      return [linea, ...lineasDeSet(i.componentes, cantidad)].join("\n");
    });
    const total = pesos(d.totales?.total);
    const vence = d.medioPago === "transferencia" ? fechaHora(d.expiraEn) : null;
    return armar(
      "Recibimos tu pedido",
      [
        saludo(d.nombre),
        `Recibimos tu pedido ${numero}.`,
        ...(lineas.length > 0 ? [lineas.join("\n")] : []),
        `Total: ${total}`,
        (d.medioPago === "transferencia" && !vence
          ? TRANSFERENCIA_SIN_PLAZO
          : SIGUIENTE_PASO[d.medioPago]) ??
          "Te avisamos por este medio cuando se confirme el pago.",
        ...(vence
          ? [
              `Tenés tiempo de pagar y avisar hasta el ${vence}. Si no avisás antes, el pedido se cancela.`,
            ]
          : []),
      ],
      enlacePedido(numero, ctx)
    );
  },

  /**
   * @description Se confirmó el pago.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  pago_confirmado: (d) =>
    armar("Confirmamos tu pago", [
      saludo(d.nombre),
      `Confirmamos el pago de tu pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} por ${pesos(d.total)}.`,
      "Ya lo estamos preparando. Te avisamos cuando esté en camino o listo para retirar.",
    ]),

  /**
   * @description El pago no se aprobó.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  pago_rechazado: (d) => {
    const vence = fechaHora(d.expiraEn);
    return armar("Tu pago no se aprobó", [
      saludo(d.nombre),
      `El pago de tu pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} no se aprobó.`,
      vence
        ? `Si querés, podés intentarlo de nuevo hasta el ${vence}.`
        : "Si querés, podés hacer el pedido de nuevo.",
    ]);
  },

  /**
   * @description Se canceló el pedido.
   * @param {Object} d - Datos guardados.
   * @param {{responderA: string|null}} ctx - Contexto.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  pedido_cancelado: (d, ctx) =>
    armar("Tu pedido se canceló", [
      saludo(d.nombre),
      d.motivo === "vencimiento"
        ? `Tu pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} se canceló porque venció el plazo para pagarlo.`
        : `Tu pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} se canceló.`,
      // Sin una casilla que reciba respuestas, invitar a responder sería un callejón sin salida.
      ...(ctx.responderA ? ["Si tenés alguna duda, respondé este mail."] : []),
    ]),

  /**
   * @description El pedido salió o está listo para retirar.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  pedido_enviado: (d) => {
    const numero = exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO");
    const seguimiento =
      typeof d.seguimiento === "string" && SEGUIMIENTO.test(d.seguimiento) ? d.seguimiento : null;
    if (d.metodoEntrega === "retiro") {
      return armar("Tu pedido está listo", [
        saludo(d.nombre),
        `Tu pedido ${numero} está listo para retirar.`,
      ]);
    }
    return armar("Tu pedido está en camino", [
      saludo(d.nombre),
      `Tu pedido ${numero} está en camino.`,
      ...(seguimiento ? [`Número de seguimiento: ${seguimiento}`] : []),
    ]);
  },

  /**
   * @description La clienta pidió arrepentirse de la compra: va el código del
   * trámite (Disposición 954/2025, art. 5).
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  arrepentimiento_recibido: (d) => {
    const codigo = exigir(d.codigo, CODIGO_ARREPENTIMIENTO, "CODIGO_INVALIDO");
    const pedido =
      typeof d.pedidoNumero === "string" && NUMERO_PEDIDO.test(d.pedidoNumero)
        ? d.pedidoNumero
        : null;
    return armar("Recibimos tu solicitud de arrepentimiento", [
      saludo(d.nombre),
      pedido
        ? `Recibimos tu solicitud de arrepentimiento del pedido ${pedido}.`
        : "Recibimos tu solicitud de arrepentimiento.",
      `Tu código de trámite es ${codigo}. Guardalo: lo vas a necesitar para seguir el trámite.`,
    ]);
  },

  /**
   * @description Aviso a la dueña de una solicitud de arrepentimiento. Sin datos
   * de la clienta: los ve en el panel.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  arrepentimiento_aviso: (d) => {
    const codigo = exigir(d.codigo, CODIGO_ARREPENTIMIENTO, "CODIGO_INVALIDO");
    const pedido =
      typeof d.pedidoNumero === "string" && NUMERO_PEDIDO.test(d.pedidoNumero)
        ? d.pedidoNumero
        : null;
    return armarAviso("Nueva solicitud de arrepentimiento", [
      `Entró una solicitud de arrepentimiento, código ${codigo}.`,
      pedido ? `Pedido informado: ${pedido}.` : "No informó número de pedido.",
      "El código se le manda a la clienta automáticamente. Los datos de contacto están en el panel.",
    ]);
  },

  /**
   * @description Aviso a la dueña: se aprobó un pago que no aprobó ella.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  aviso_pago_aprobado: (d) =>
    armarAviso("Pago aprobado", [
      `Se aprobó el pago del pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} por ${pesos(d.total)}${conMedio(d.medioPago)}.`,
      "Cuando lo veas aprobado en el panel, ya lo podés preparar.",
    ]),

  /**
   * @description Aviso a la dueña: entró un pedido a pagar por transferencia.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  aviso_pedido_transferencia: (d) =>
    armarAviso("Pedido nuevo por transferencia", [
      `Entró el pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} por ${pesos(d.total)}, a pagar por transferencia.`,
      "Cuando veas la transferencia en el banco, confirmala desde el panel. Si no llega, el pedido se cancela solo al vencer el plazo.",
    ]),

  /**
   * @description Aviso a la dueña: la clienta tocó «ya transferí».
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  aviso_transferencia_informada: (d) =>
    armarAviso("La clienta avisó que transfirió", [
      `La clienta del pedido ${exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO")} avisó que transfirió ${pesos(d.total)}.`,
      `El aviso de la clienta no prueba el pago: buscá la transferencia en el banco y confirmala desde el panel. El pedido queda reservado por lo menos ${plazosTransferencia.avisoHoras} horas, y después espera tu decisión: no se cancela solo.`,
    ]),

  /**
   * @description Aviso a la dueña: un pago necesita revisión. Sale primero en la
   * cola, porque puede haber dinero para devolver.
   * @param {Object} d - Datos guardados.
   * @returns {{asunto: string, html: string, texto: string}} Mail.
   */
  aviso_revision_pago: (d) => {
    const numero = exigir(d.numero, NUMERO_PEDIDO, "NUMERO_INVALIDO");
    // El total es opcional: sin él, el aviso sale igual (lo que importa es revisar).
    const total =
      typeof d.total === "string" && IMPORTE.test(d.total) ? ` (total ${pesos(d.total)})` : "";
    const causa = Object.hasOwn(CAUSA_REVISION, d.causa)
      ? CAUSA_REVISION[d.causa]
      : CAUSA_REVISION.revision;
    return armarAviso("Pago para revisar", [
      `El pedido ${numero}${total} necesita que revises sus pagos.`,
      causa,
      "El detalle está en el historial del pedido, en el panel.",
    ]);
  },
});

/**
 * @description Arma un mail de la cola.
 * @param {string} tipo - Tipo de mail.
 * @param {Object} datos - Datos guardados en la cola.
 * @param {{urlWeb: string, responderA: string|null}} ctx - Contexto.
 * @returns {{asunto: string, html: string, texto: string}} Mail armado.
 * @throws {ErrorPlantilla} TIPO_DESCONOCIDO, o si los datos no tienen la forma esperada.
 */
const armarMail = (tipo, datos, ctx) => {
  if (!Object.hasOwn(PLANTILLAS, tipo)) throw new ErrorPlantilla("TIPO_DESCONOCIDO");
  if (datos === null || typeof datos !== "object") throw new ErrorPlantilla("DATOS_INVALIDOS");
  return PLANTILLAS[tipo](datos, ctx);
};

/** Tipos que conoce el enviador. */
const TIPOS = Object.freeze(Object.keys(PLANTILLAS));

module.exports = { armarMail, ErrorPlantilla, TIPOS, PIE_AVISO, escapar, saludo, pesos };
