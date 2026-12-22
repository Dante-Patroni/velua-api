const { Model, DataTypes } = require("sequelize");

/**
 * @description Define el modelo Pedido.
 *
 * Los importes son DECIMAL, así que Sequelize los devuelve como cadena: nunca se
 * convierten a número en el camino. Los cálculos se hacen en centavos con
 * `utils/dinero`.
 *
 * @param {import("sequelize").Sequelize} sequelize - Instancia de Sequelize.
 * @returns {typeof Model} Clase del modelo Pedido.
 */
module.exports = (sequelize) => {
  class Pedido extends Model {
    /**
     * @description Declara las relaciones del pedido.
     * @param {Object} models - Diccionario de modelos.
     * @returns {void}
     */
    static associate(models) {
      Pedido.hasMany(models.PedidoItem, { as: "items", foreignKey: "pedidoId" });
      Pedido.hasMany(models.PedidoEvento, { as: "eventos", foreignKey: "pedidoId" });
      Pedido.belongsTo(models.ZonaEnvio, { as: "zonaEnvio", foreignKey: "zonaEnvioId" });
    }
  }

  Pedido.init(
    {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      numero: { type: DataTypes.STRING(20), allowNull: false, unique: true },
      // Por dónde entró: la tienda o el panel (venta en persona). Ver la migración
      // 20261105000001: ampliar el esquema no habilita nada en la tienda.
      canal: {
        type: DataTypes.ENUM("tienda", "panel"),
        allowNull: false,
        defaultValue: "tienda",
      },
      // Idempotencia de las ventas del panel (migración 20261111000001): la clave que
      // manda el panel y el SHA-256 del contenido validado. Van juntas o ninguna (CHECK
      // en la base); los pedidos de la tienda no tienen.
      claveVenta: { type: DataTypes.CHAR(36), allowNull: true, unique: true },
      huellaVenta: { type: DataTypes.CHAR(64), allowNull: true },

      clienteNombre: { type: DataTypes.STRING(140), allowNull: false },
      // Opcional solo para las ventas del panel; la tienda lo sigue exigiendo.
      clienteEmail: { type: DataTypes.STRING(180), allowNull: true },
      clienteTelefono: { type: DataTypes.STRING(40), allowNull: false },
      clienteDocumento: { type: DataTypes.STRING(20), allowNull: true },

      metodoEntrega: { type: DataTypes.ENUM("envio", "retiro", "en_mano"), allowNull: false },
      zonaEnvioId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      direccionCalle: { type: DataTypes.STRING(180), allowNull: true },
      direccionNumero: { type: DataTypes.STRING(20), allowNull: true },
      direccionExtra: { type: DataTypes.STRING(120), allowNull: true },
      direccionCiudad: { type: DataTypes.STRING(120), allowNull: true },
      direccionProvincia: { type: DataTypes.STRING(80), allowNull: true },
      direccionCp: { type: DataTypes.STRING(20), allowNull: true },

      subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
      descuentoCupon: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      ajustePago: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      costoEnvio: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
      total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },

      estadoPago: {
        type: DataTypes.ENUM("pendiente", "aprobado", "rechazado", "devuelto", "cancelado"),
        allowNull: false,
        defaultValue: "pendiente",
      },
      estadoPedido: {
        type: DataTypes.ENUM("nuevo", "en_preparacion", "enviado", "entregado", "cancelado"),
        allowNull: false,
        defaultValue: "nuevo",
      },
      medioPago: {
        type: DataTypes.ENUM("mercadopago", "transferencia", "efectivo"),
        allowNull: false,
      },

      mpPreferenceId: { type: DataTypes.STRING(80), allowNull: true },
      mpPaymentId: { type: DataTypes.STRING(80), allowNull: true },
      mpMetodo: { type: DataTypes.STRING(60), allowNull: true },

      expiraEn: { type: DataTypes.DATE, allowNull: true },
      comprobanteInformadoEn: { type: DataTypes.DATE, allowNull: true },
      // Revisión de pago (threat model de pagos, filas 1 y 2): desde cuándo un pago
      // de Mercado Pago dejó el cobro en duda. Mientras no sea null, no se prepara.
      revisionPagoDesde: { type: DataTypes.DATE, allowNull: true },
      // Pago, estado y detalle que marcaron la última revisión: idempotencia.
      revisionPagoClave: { type: DataTypes.STRING(130), allowNull: true },
      // Número de operación del banco de una transferencia confirmada, normalizado
      // (utils/operacionBanco.js). Índice único: no se repite entre pedidos.
      operacionBanco: { type: DataTypes.STRING(40), allowNull: true },
      seguimiento: { type: DataTypes.STRING(120), allowNull: true },
      notasCliente: { type: DataTypes.STRING(500), allowNull: true },
      notasInternas: { type: DataTypes.STRING(500), allowNull: true },
      // Navegador de la compradora, solo para la compra que se le informa a Meta
      // (migración 20261221000001). Se guarda únicamente con la integración
      // encendida y vuelve a null cuando el evento termina (C13). Nunca se muestra.
      userAgent: { type: DataTypes.STRING(512), allowNull: true },
      // Consentimiento para informarle la compra a Meta, por pedido (migración
      // 20261221000002): el booleano y la versión del texto que aceptó la clienta.
      // Por defecto false; las ventas del panel, siempre false (C14 a C16).
      consentimientoMeta: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      consentimientoMetaVersion: { type: DataTypes.STRING(20), allowNull: true },
      // Cómo se cotizó el envío (claude/diseno-e1-tienda-correo.md, D5). Null en los
      // pedidos anteriores al envío por Correo en la tienda.
      envioTipo: { type: DataTypes.ENUM("domicilio", "sucursal"), allowNull: true },
      envioSucursal: { type: DataTypes.STRING(20), allowNull: true },
      envioOrigen: { type: DataTypes.ENUM("zona", "correo"), allowNull: true },
    },
    {
      sequelize,
      modelName: "Pedido",
      tableName: "pedidos",
      underscored: true,
      timestamps: true,
      createdAt: "creadoEn",
      updatedAt: "actualizadoEn",
    }
  );

  return Pedido;
};
