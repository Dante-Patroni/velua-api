const { body } = require("express-validator");
const { PROVINCIAS } = require("../services/envios/clienteMiCorreo");

/**
 * Forma del envío por Correo que elige la clienta (claude/diseno-e1-tienda-correo.md):
 *
 *   a domicilio: { tipo: "domicilio", provincia: "X", cp: "5000" }
 *   a sucursal:  { tipo: "sucursal", provincia: "B", sucursal: "B0123" }
 *
 * **Claves exactas** (T1): nada de `costo`, `precio`, `peso` ni un `cp` en la sucursal.
 * El precio lo pone el servidor, y en una sucursal el CP sale de la lista del Correo
 * (M1). La provincia sale de la lista cerrada de 24 letras del manual (fila 20).
 * La ruta valida la forma; el servicio, el significado (si la sucursal existe).
 */

/** Las claves que puede traer, según el tipo. */
const CLAVES = Object.freeze({
  domicilio: Object.freeze(["tipo", "provincia", "cp"]),
  sucursal: Object.freeze(["tipo", "provincia", "sucursal"]),
});

/** Código de sucursal del Correo, como lo acepta el cliente (normalizarSucursal). */
const FORMA_SUCURSAL = /^[A-Z0-9]{1,10}$/;

/**
 * @description Indica si un valor es un objeto común.
 * @param {*} valor - Valor a revisar.
 * @returns {boolean} true si es un objeto que no es null ni un array.
 */
const esObjeto = (valor) => typeof valor === "object" && valor !== null && !Array.isArray(valor);

/**
 * @description Valida un `correo` completo. Lanza con el mensaje para el campo.
 * @param {*} correo - Lo que llegó.
 * @returns {true} Si es válido.
 * @throws {Error} Con el mensaje que va en `details`.
 */
const validarCorreo = (correo) => {
  if (!esObjeto(correo)) throw new Error("Elegí cómo querés recibirlo");
  const permitidas = CLAVES[correo.tipo];
  if (!permitidas) throw new Error("Elegí domicilio o sucursal");
  const deMas = Object.keys(correo).filter((k) => !permitidas.includes(k));
  if (deMas.length > 0) throw new Error(`Campo no permitido: ${deMas.join(", ")}`);
  if (!PROVINCIAS.includes(correo.provincia)) throw new Error("Elegí la provincia");
  if (correo.tipo === "domicilio") {
    if (typeof correo.cp !== "string" || !/^\d{4}$/.test(correo.cp)) {
      throw new Error("El código postal son 4 números");
    }
  } else if (typeof correo.sucursal !== "string" || !FORMA_SUCURSAL.test(correo.sucursal)) {
    throw new Error("Elegí la sucursal");
  }
  return true;
};

/**
 * @description Regla de `correo` en `POST /cotizar`: opcional; si viene, completo y
 * sin `zonaEnvioId` (son dos formas de envío distintas).
 * @returns {import("express-validator").ValidationChain[]} Reglas.
 */
const reglasCorreoEnCotizar = () => [
  body("correo")
    .optional({ values: "null" })
    .custom(validarCorreo)
    .bail()
    .custom((_v, { req }) => req.body.zonaEnvioId === undefined || req.body.zonaEnvioId === null)
    .withMessage("Con envío por Correo no va zona"),
];

/**
 * @description Reglas del envío por Correo en `POST /pedidos`, cuando
 * `entrega.metodo` es `correo`: `entrega.correo` completo, sin zona, y la dirección sin
 * provincia ni CP (salen de `entrega.correo`: un solo lugar para el CP que se cotiza,
 * T1). A sucursal, sin dirección.
 * @returns {import("express-validator").ValidationChain[]} Reglas.
 */
const reglasCorreoEnPedido = () => {
  /**
   * @description Si el pedido es con envío por Correo.
   * @param {*} _v - Valor del campo (no se usa).
   * @param {{req: import("express").Request}} meta - Contexto de express-validator.
   * @returns {boolean} true con `entrega.metodo: "correo"`.
   */
  const esCorreo = (_v, { req }) => req.body?.entrega?.metodo === "correo";
  return [
    body("entrega.correo").if(body("entrega.metodo").equals("correo")).custom(validarCorreo),
    body("entrega.correo")
      .if(body("entrega.metodo").not().equals("correo"))
      .not()
      .exists()
      .withMessage("Solo con envío por Correo"),
    body("entrega.zonaEnvioId")
      .if(esCorreo)
      .not()
      .exists({ values: "null" })
      .withMessage("Con envío por Correo no va zona"),
    body("entrega.direccion.provincia")
      .if(esCorreo)
      .not()
      .exists({ values: "null" })
      .withMessage("Con envío por Correo, la provincia va en entrega.correo"),
    body("entrega.direccion.cp")
      .if(esCorreo)
      .not()
      .exists({ values: "null" })
      .withMessage("Con envío por Correo, el código postal va en entrega.correo"),
    body("entrega.direccion")
      .if((_v, { req }) => esCorreo(_v, { req }) && req.body.entrega.correo?.tipo === "sucursal")
      .not()
      .exists({ values: "null" })
      .withMessage("A sucursal no va dirección"),
  ];
};

module.exports = { validarCorreo, reglasCorreoEnCotizar, reglasCorreoEnPedido, CLAVES };
