const { body, param, checkExact } = require("express-validator");
const { LIMITES_SET } = require("../services/catalogo/configuracionSet");
const { manejarErroresValidacion } = require("../middlewares/validacion");

/**
 * Reglas de las rutas de configuración de sets (H8-1). La ruta valida la **forma**;
 * el servicio vuelve a validar y decide el **significado** (C12, C17, K7) con las
 * variantes bloqueadas. Lista blanca estricta: `checkExact` en el cuerpo y una
 * verificación a mano adentro de cada parte (checkExact no mira adentro de una lista).
 */

/** Lo único que puede traer una parte. */
const CAMPOS_PARTE = Object.freeze(["nombre", "cantidad", "opciones"]);

/**
 * @description Indica si una parte trae solo los campos permitidos.
 * @param {*} parte - Un elemento de partes.
 * @returns {boolean} true si es un objeto con solo nombre, cantidad y opciones.
 */
const esParteExacta = (parte) =>
  typeof parte === "object" &&
  parte !== null &&
  !Array.isArray(parte) &&
  Object.keys(parte).every((campo) => CAMPOS_PARTE.includes(campo));

const reglasRuta = [
  param("id").isInt({ min: 1 }).withMessage("Id inválido").toInt(),
  param("varianteId").isInt({ min: 1 }).withMessage("Id de variante inválido").toInt(),
];

const validarVerCombo = [...reglasRuta, manejarErroresValidacion];

const reglasGuardarCombo = [
  ...reglasRuta,
  checkExact(
    [
      body("partes")
        .isArray({ max: LIMITES_SET.partes })
        .withMessage(`Un set tiene hasta ${LIMITES_SET.partes} partes`)
        .bail()
        .custom((partes) => partes.every(esParteExacta))
        .withMessage("Cada parte lleva solo nombre, cantidad y opciones"),
      body("partes.*.nombre")
        .isString()
        .bail()
        .trim()
        .isLength({ min: 1, max: LIMITES_SET.largoNombre })
        .withMessage(`Nombre de 1 a ${LIMITES_SET.largoNombre} letras`),
      // Enteros de verdad: "2" o 2.5 no valen (el JSON ya trae el tipo).
      body("partes.*.cantidad")
        .custom((n) => Number.isInteger(n) && n >= 1 && n <= LIMITES_SET.cantidadPorParte)
        .withMessage(`Se eligen de 1 a ${LIMITES_SET.cantidadPorParte}`),
      body("partes.*.opciones")
        .isArray({ min: 1, max: LIMITES_SET.opcionesPorParte })
        .withMessage(`De 1 a ${LIMITES_SET.opcionesPorParte} productos para elegir`)
        .bail()
        .custom((ids) => ids.every((id) => Number.isInteger(id) && id > 0))
        .withMessage("Cada producto es un id entero"),
    ],
    { message: "Hay campos que no se aceptan" }
  ),
];

const validarGuardarCombo = [...reglasGuardarCombo, manejarErroresValidacion];

module.exports = { validarVerCombo, validarGuardarCombo, reglasGuardarCombo };
