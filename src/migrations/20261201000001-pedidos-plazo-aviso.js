"use strict";

/**
 * Plazo de 72 horas para los pedidos que ya tienen aviso de transferencia.
 *
 * Desde esta versión, el aviso extiende el plazo una sola vez: 72 horas desde el
 * aviso, o el plazo que ya tenía si es mayor (PedidoEstadoService.registrarAviso).
 * Los pedidos avisados antes del cambio quedaron con el plazo de la reserva
 * original, que no se usaba: con el código anterior, un pedido avisado no vencía.
 * Esta migración les aplica la misma regla, contada desde su aviso.
 *
 * Un aviso viejo puede quedar con el plazo ya vencido: es lo correcto, ese pedido
 * espera la decisión de la dueña hace días y tiene que figurar como avisoVencido.
 * El job no lo cancela (no cancela pedidos avisados), así que nada se cancela
 * de golpe al desplegar.
 *
 * Solo toca pedidos sin resolver: pago pendiente o rechazado y pedido sin cancelar.
 * La cuenta la hace MySQL con las dos columnas de la fila, sin la hora del servidor
 * de la API ni parámetros: aplicarla dos veces deja lo mismo.
 */
const APLICAR_PLAZO = `
  UPDATE pedidos
     SET expira_en = GREATEST(
           COALESCE(expira_en, comprobante_informado_en),
           comprobante_informado_en + INTERVAL 72 HOUR
         )
   WHERE comprobante_informado_en IS NOT NULL
     AND estado_pago IN ('pendiente', 'rechazado')
     AND estado_pedido <> 'cancelado'`;

module.exports = {
  /**
   * @description Aplica el plazo de 72 horas desde el aviso.
   * @param {import("sequelize").QueryInterface} queryInterface - Interfaz de la migración.
   * @returns {Promise<void>}
   */
  async up(queryInterface) {
    await queryInterface.sequelize.query(APLICAR_PLAZO);
  },

  /**
   * @description No hay nada que deshacer. El código anterior no lee `expira_en` en un pedido
   * avisado (no vence), así que el plazo nuevo no cambia nada si se vuelve atrás.
   * Restaurar el plazo viejo exigiría guardarlo en otra columna solo para esto.
   * Volver a aplicar `up` después deja los mismos valores.
   *
   * @returns {Promise<void>}
   */
  async down() {},
};
