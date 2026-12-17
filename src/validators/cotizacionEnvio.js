const { body, checkExact } = require("express-validator");
const { TOPE_ITEMS } = require("../services/cotizador");
const { manejarErroresValidacion } = require("../middlewares/validacion");

/** Lo único que puede traer un ítem. */
const CAMPOS_ITEM = Object.freeze(["varianteId", "cantidad"]);

/**
 * @description Indica si un ítem trae solo los campos permitidos.
 * @param {*} item - Un elemento de items.
 * @returns {boolean} true si es un objeto con solo varianteId y cantidad.
 */
const esItemExacto = (item) =>
  typeof item === "object" &&
  item !== null &&
  !Array.isArray(item) &&
  Object.keys(item).every((campo) => CAMPOS_ITEM.includes(campo));

/**
 * Reglas de POST /admin/envios/cotizacion. **Lista blanca estricta** (X2): con
 * `checkExact`, cualquier campo que no esté acá (un `peso`, una `caja`, unas
 * `dimensiones`, en el cuerpo o en un ítem) es DATOS_INVALIDOS. Lo que cuesta un
 * envío lo decide el servidor: el navegador solo dice qué se manda y adónde.
 */
const reglasCotizacionEnvio = [
  checkExact(
    [
      body("items")
        .isArray({ min: 1, max: TOPE_ITEMS })
        .withMessage(`Entre 1 y ${TOPE_ITEMS} productos`)
        .bail()
        // checkExact no mira adentro de cada ítem de una lista: se verifica a mano.
        .custom((items) => items.every((i) => esItemExacto(i)))
        .withMessage("Cada producto lleva solo varianteId y cantidad"),
      body("items.*.varianteId").isInt({ min: 1 }).withMessage("Variante inválida").toInt(),
      body("items.*.cantidad").isInt({ min: 1, max: 999 }).withMessage("Cantidad inválida").toInt(),
      // Texto de 4 dígitos: un número perdería los ceros y no se compararía igual.
      body("cp")
        .isString()
        .matches(/^\d{4}$/)
        .withMessage("El CP tiene 4 números"),
      // Estricto: "true" o 1 no son true (X4). Solo puede subir a la caja grande.
      body("cajaMinimaGrande")
        .optional()
        .isBoolean({ strict: true })
        .withMessage("Tiene que ser true o false"),
    ],
    { message: "Hay campos que no se aceptan" }
  ),
];

const validarCotizacionEnvio = [...reglasCotizacionEnvio, manejarErroresValidacion];

module.exports = { reglasCotizacionEnvio, validarCotizacionEnvio };
