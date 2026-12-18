const { validationResult } = require("express-validator");
const { clavesDeMas, registroCompartido, rutaDe } = require("./clavesDelCuerpo");

/**
 * @description Crea el cierre de validación de una ruta: los errores de
 * express-validator con el contrato del proyecto, y las claves del cuerpo que ninguna
 * regla conoce (claude/diseno-claves-desconocidas.md).
 * @param {"registrar"|"rechazar"} modo - Con claves de más: `registrar` responde
 *   igual que siempre y deja la ruta y los nombres en el log (fase 1); `rechazar`
 *   responde 400 DATOS_INVALIDOS con cada clave en `details`.
 * @param {{registrar: Function}} [registro] - Dónde se registran (para los tests).
 * @returns {import("express").RequestHandler} Middleware.
 */
const crearCierreDeValidacion = (modo, registro = registroCompartido) => {
  if (modo !== "registrar" && modo !== "rechazar") throw new Error("MODO_INVALIDO");

  return (req, res, next) => {
    const details = {};
    for (const e of validationResult(req).array()) {
      const campo = e.path || e.param || "general";
      if (!details[campo]) {
        details[campo] = e.msg;
      }
    }

    const deMas = clavesDeMas(req);
    if (deMas.length > 0) {
      if (modo === "rechazar") {
        for (const nombre of deMas) details[nombre] = "Campo no permitido";
      } else {
        registro.registrar(rutaDe(req), deMas);
      }
    }

    if (Object.keys(details).length === 0) return next();
    return res.status(400).json({ error: "DATOS_INVALIDOS", details });
  };
};

/**
 * @description Cierre de validación de casi todas las rutas: los errores se
 * devuelven como objeto plano ({ campo: "mensaje" }); las claves de más se registran
 * sin cambiar la respuesta (fase 1).
 */
const manejarErroresValidacion = crearCierreDeValidacion("registrar");

/**
 * @description Cierre de validación de las rutas que ya rechazan claves de más
 * (400). Cada una se declara en tests/routes/clavesDelCuerpo.test.js.
 */
const manejarErroresValidacionEstricta = crearCierreDeValidacion("rechazar");

module.exports = {
  manejarErroresValidacion,
  manejarErroresValidacionEstricta,
  crearCierreDeValidacion,
};
