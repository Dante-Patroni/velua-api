# Llegó una transferencia de un pedido que ya se canceló

Condición del mentor para habilitar la transferencia (cambio 3 del diseño H3, 10/12).
Con la reserva de 2 horas, puede pasar que una clienta transfiera desde la app del
banco, no toque «Ya transferí», y el pedido se cancele solo al vencer. La plata llega
a la cuenta de la dueña con el pedido `cancelado`, que **no se puede confirmar**.

**Qué hace este procedimiento:** con la plata ya verificada en el banco, la dueña
elige con la clienta entre **cargar la venta de nuevo desde el panel** o **devolver
la plata**. Todo desde el panel o el banco: **nunca se toca la base a mano** ni se
«revive» el pedido cancelado.

## Antes de empezar: cómo lo intentaría alguien de mala fe

- **Un comprobante falso.** Alguien manda una captura de «ya transferí» para un
  pedido cancelado y pide que le carguen la venta. Una captura se fabrica en un
  minuto. **Solo vale la transferencia que se ve en el banco de la dueña.**
- **Triangular plata.** Alguien transfiere desde una cuenta que no es suya (robada)
  y pide la devolución a otra cuenta. Si la dueña devuelve a esa otra cuenta, la
  tienda le lava la plata, y el reclamo del dueño real de la cuenta le llega a ella.
  **La devolución va solo a la cuenta de origen**, la misma que aparece en el banco.
- **Cobrar dos veces con la misma transferencia.** El panel no deja confirmar dos
  pedidos con el mismo número de operación, **pero solo si ese número ya entró al
  sistema**, y eso pasa únicamente al confirmar un pago (opción A). En la opción B
  la plata se devuelve y el número nunca se registra: alguien podría mandar después
  la misma captura diciendo «esto pagó mi pedido VEL-…», y el panel lo aceptaría.
  Por eso la opción B guarda el número y hay una regla para toda confirmación (abajo).
- **Una cuenta que no es de la clienta.** Que pague un familiar es normal. Pero si la
  cuenta es robada, la dueña entrega productos con plata que el banco después puede
  reclamar. Vale para **toda** transferencia, no solo para este caso: si el titular no
  es la clienta, preguntarle quién es y, ante la duda, escribirle a Dante.

## Paso 1: verificar en el banco (la dueña)

En la app o el home banking, no en un mensaje de la clienta:

1. La transferencia **está acreditada** (no «en proceso»).
2. El **monto** es el total del pedido cancelado (o la clienta explica la diferencia).
3. El **concepto** trae el número del pedido (`VEL-…`), si lo puso.
4. Anotar el **número de operación**. La **cuenta de origen** se mira en el banco y
   se usa desde ahí: no se copia a mensajes ni a notas.

Si no aparece en el banco, **no hay nada que hacer todavía**: se le pide a la clienta
que espere la acreditación. Una captura no alcanza.

## Paso 2, opción A: cargar la venta de nuevo (la clienta quiere los productos)

1. En el panel, **Nueva venta**, con los mismos productos y cantidades,
   la misma entrega y **transferencia** como medio. En notas: «Reemplaza a VEL-…
   (cancelado por plazo); transferencia ya acreditada».
   - Si algún producto **ya no tiene stock** (se liberó al cancelar y lo compró otra
     persona), se carga lo que haya y se devuelve la diferencia (opción B por ese monto),
     o se pasa a la opción B entera. Se habla con la clienta antes.
   - El total tiene que coincidir con lo transferido. Si el precio cambió desde el
     pedido original, se respeta lo que la clienta pagó: se habla con Dante antes de
     cargarla.
2. Abrir la venta nueva y **Confirmar pago recibido** con el **número de operación**
   del paso 1, tildando que se verificó en el banco. Desde ahí sigue como cualquier pedido pagado.
3. Avisarle a la clienta por WhatsApp el número nuevo.

## Paso 2, opción B: devolver la plata (la clienta no quiere seguir, o no hay stock)

1. Transferir **el mismo monto** a **la cuenta de origen** del paso 1. A ninguna otra,
   aunque la clienta lo pida: si insiste en otra cuenta, no se devuelve y se le
   escribe a Dante.
2. En el concepto: «Devolución VEL-…».
3. Guardar el comprobante de la devolución.
4. Anotar en la **lista de transferencias devueltas**, fuera del sistema (donde la dueña
   lleva sus cuentas): número del pedido cancelado, fecha, **número de operación de la
   transferencia recibida** y número de operación de la devolución, sin datos de la
   cuenta. El panel todavía no permite registrar un número como devuelto ni agregar
   notas a un pedido existente (backlog).

## Regla para cualquier confirmación de transferencia

Antes de tocar **Confirmar pago recibido** en el panel, con cualquier pedido:

- El número de operación **no tiene que estar en la lista de transferencias devueltas**.
  Si está, no se confirma: es una transferencia que ya se devolvió.
- Si el titular de la cuenta de origen no es la clienta, preguntarle y, ante la duda,
  escribirle a Dante.

## Cuándo NO usarlo

Escribirle a Dante y decidir caso por caso si:

- La transferencia es **de un pedido que no está cancelado** (pendiente o en
  revisión): se confirma desde el panel como siempre; este procedimiento no aplica.
- El **monto no coincide** y la clienta no lo explica.
- La **cuenta de origen no es de la clienta** (otro titular) y ella pide la
  devolución a otra cuenta, o pide la mercadería y no explica de quién es la cuenta.
- La transferencia **ya se usó para confirmar otro pedido** (el panel lo rechaza con
  el número de operación repetido).
