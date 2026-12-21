const app = require("./app");
const db = require("./models");
const { crearVencimientoReservas } = require("./jobs/vencimientoReservas");
const { crearEnviadorEmails } = require("./jobs/enviadorEmails");
const { crearEnviadorMeta } = require("./jobs/enviadorMeta");
const {
  avisarSiEstaDeshabilitada,
  avisarSiEstaDeshabilitadaEnPanel,
  configTransferencia,
  configTransferenciaEnPanel,
} = require("./config/transferencia");
const { avisarSiEstaDeshabilitado, configEfectivo } = require("./config/efectivo");
const { revisarDestinoAvisos } = require("./services/mailsDuena");

const PORT = process.env.PORT || 3000;

/**
 * @description Verifica la conexion a la base, levanta el servidor HTTP y arranca
 * los trabajos programados.
 * @returns {Promise<void>}
 */
const iniciar = async () => {
  try {
    await db.sequelize.authenticate();
    // Acá y no al cargar el módulo: los tests cargan la app y llenarían el log.
    avisarSiEstaDeshabilitada(configTransferencia);
    avisarSiEstaDeshabilitadaEnPanel(configTransferenciaEnPanel);
    avisarSiEstaDeshabilitado(configEfectivo);
    // Sin destino para los avisos, la tienda vende igual: solo lo deja en el log.
    revisarDestinoAvisos();
    app.listen(PORT, () => {
      // eslint-disable-next-line no-console
      console.log(`Velua API escuchando en el puerto ${PORT}`);
    });

    // Recién con la base confirmada: el job la usa en su primera vuelta
    crearVencimientoReservas(db).iniciar();
    // Sin configuración válida no se arma: avisa por qué y los mails esperan en la cola.
    crearEnviadorEmails(db)?.iniciar();
    // Compras para Meta: apagado por defecto. Aunque esté apagado, vence la cola y
    // borra el user agent que ya no hace falta (C13).
    crearEnviadorMeta(db).iniciar();
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("Error fatal al iniciar el servidor:", error.message);
    process.exit(1);
  }
};

iniciar();
