require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { crearOpcionesCors, leerConfigCors } = require("./config/cors");
const cookieParser = require("cookie-parser");
const { limitadorGlobal } = require("./middlewares/rateLimitMiddleware");
const { normalizarUnicode } = require("./middlewares/normalizarUnicode");
const { registroPeticiones } = require("./middlewares/registroPeticiones");
const { leerSaltosProxy } = require("./config/proxy");
const { documentacionHabilitada } = require("./config/documentacion");
const { encabezadosSeguridad } = require("./middlewares/encabezadosSeguridad");

const app = express();

// Sin "X-Powered-By: Express": no le dice a nadie con qué está hecha la API.
app.disable("x-powered-by");
app.set("trust proxy", leerSaltosProxy(process.env.TRUST_PROXY_SALTOS));
// Primero de todo: así también quedan registradas las peticiones que rechazan CORS o el JSON.
app.use(registroPeticiones);
// Antes de CORS y del parser: también llevan los encabezados las respuestas que
// cortan CORS, el JSON inválido o una ruta inexistente.
app.use(encabezadosSeguridad);

app.use(cors(crearOpcionesCors(leerConfigCors())));

app.use(express.json({ limit: "1mb" }));
app.use(normalizarUnicode);
app.use(cookieParser());
// La documentación interactiva, solo en desarrollo y pruebas (ver config/documentacion).
// Se carga adentro del if: en producción ni se leen los archivos de rutas para armarla.
if (documentacionHabilitada()) {
  const swaggerUi = require("swagger-ui-express");
  const swaggerSpec = require("./docs/swagger");
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

app.use("/api", limitadorGlobal);
app.use("/api/v1", require("./routes/catalogoRoutes"));
app.use("/api/v1", require("./routes/authRoutes"));
app.use("/api/v1", require("./routes/adminCategoriasRoutes"));
app.use("/api/v1", require("./routes/adminProductosRoutes"));
app.use("/api/v1", require("./routes/adminImagenesRoutes"));
app.use("/api/v1", require("./routes/cotizacionRoutes"));
app.use("/api/v1", require("./routes/pedidoRoutes"));
app.use("/api/v1", require("./routes/envioTiendaRoutes"));
app.use("/api/v1", require("./routes/webhookRoutes"));
app.use("/api/v1", require("./routes/arrepentimientoRoutes"));
app.use("/api/v1", require("./routes/adminArrepentimientosRoutes"));
app.use("/api/v1", require("./routes/adminPedidosRoutes"));
app.use("/api/v1", require("./routes/adminVentasRoutes"));
app.use("/api/v1", require("./routes/adminEnviosRoutes"));
app.use("/api/v1", require("./routes/adminCombosRoutes"));

/**
 * @openapi
 * /salud:
 *   get:
 *     tags: [Sistema]
 *     summary: Estado del servicio
 *     description: >
 *       Informa version, entorno y estado de la conexion a la base.
 *       Responde 200 aunque la base este caida; el estado va en el cuerpo.
 *     responses:
 *       200:
 *         description: Estado del servicio
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Salud'
 */
/**
 * @description Informa el estado de la API y de la conexion a la base de datos.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @returns {Promise<import("express").Response>} Estado, version, entorno y base de datos.
 */
const salud = async (req, res) => {
  const { sequelize } = require("./models");
  let baseDatos;

  try {
    await sequelize.authenticate();
    baseDatos = "conectada";
  } catch {
    baseDatos = "desconectada";
  }

  return res.json({
    estado: "ok",
    version: require("../package.json").version,
    entorno: process.env.NODE_ENV || "development",
    baseDatos,
  });
};

app.get("/api/v1/salud", salud);

const { manejarErrorHttp } = require("./middlewares/errorMapper");

/**
 * @description Responde NO_ENCONTRADO en el contrato del proyecto para
 * cualquier ruta que no exista, en vez de la página HTML de Express.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @returns {import("express").Response} Respuesta 404.
 */
const rutaInexistente = (req, res) => res.status(404).json({ error: "NO_ENCONTRADO" });

/**
 * @description Manejador final de errores. Captura lo que falla fuera de los
 * controllers, como el rechazo de CORS, y lo traduce al contrato del proyecto.
 * Sin esto, Express responde HTML con la traza completa.
 * @param {Error} error - Error propagado.
 * @param {import("express").Request} req - Request de Express.
 * @param {import("express").Response} res - Response de Express.
 * @param {import("express").NextFunction} _next - Requerido por Express para reconocerlo como manejador de errores.
 * @returns {import("express").Response} Respuesta con el contrato de error.
 */
const manejadorFinal = (error, req, res, _next) => manejarErrorHttp(error, res);

app.use(rutaInexistente);
app.use(manejadorFinal);

module.exports = app;
