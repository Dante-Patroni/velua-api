# Corregir una transferencia confirmada en el pedido equivocado

Condición del threat model de pagos (fila 6) para habilitar la transferencia:
mientras no exista «Revertir confirmación» en el panel (después de abrir), una
confirmación equivocada se corrige a mano con este procedimiento.

**Cuándo se usa:** la dueña confirmó una transferencia en un pedido (A) y la plata
era de otro (B), o confirmó un pedido sin que hubiera plata en el banco.

**Qué hace:** deja A como antes de la confirmación (pago pendiente, sin número de
operación y con plazo nuevo) y lo anota en su historial. Después, si corresponde,
la dueña confirma B desde el panel con el mismo número de operación, como siempre.

## Cuándo NO usarlo

Si pasa cualquiera de estas cosas, no seguir: escribirle a Dante y decidir caso por caso.

- **A ya se empezó a preparar, se envió o se entregó.** Antes hay que hablar con la
  clienta de A: puede haber mercadería en camino.
- **El número de operación lo comparten varios pedidos** (una transferencia que pagó
  varios pedidos). Sacar a A del grupo cambia lo que suma el grupo.
- **A tiene una revisión de pago pendiente.**
- **A tiene una solicitud de arrepentimiento.** Revertir el pago mezclaría una
  devolución con plazo legal con una corrección: se decide por separado.
- **No se sabe de qué pedido es la plata.** Si la dueña sabe que A está mal pero no
  sabe de quién es la transferencia, primero hay que identificar a B o confirmar que
  no hubo plata. Revertir A deja el número de operación libre y sin destino.

El paso 1 detecta los cuatro primeros casos, y el paso 2 tampoco hace nada en ninguno
de ellos. El último lo tiene que responder la dueña antes de empezar.

## Antes de empezar

- Que la dueña confirme **por otro canal** (en persona o por llamada) cuál es el
  pedido equivocado y cuál el correcto. Un pedido de corrección por mail o por chat
  puede ser un engaño: es la forma de que alguien se lleve mercadería sin pagar.
- Tener a mano, desde el panel:
  - `<NUMERO>`: el número del pedido equivocado, por ejemplo `VEL-TV89DE`;
  - `<OPERACION>`: el número de operación **como lo muestra el historial de A**
    («operación …»): en mayúsculas, sin espacios, guiones ni ceros adelante;
  - `<MOTIVO>`: una frase corta, **sin datos de la clienta y sin comillas**. Por
    ejemplo: `la transferencia era del pedido VEL-K4P2RA`.
- Tu id de usuario en el panel: `SELECT id FROM usuarios WHERE email = '<tu mail>';`
  Va en `<USUARIO_ID>`.

Los comandos se pegan en Railway → MySQL → **Data**, de a uno, reemplazando los
valores entre `< >`, sin dejar los `< >`.

**Regla de orden:** mientras dure la corrección, **nadie confirma, cancela ni
prepara A ni B desde el panel**. B se confirma recién en el paso 5, con los pasos 2
y 3 terminados. C2 no toma el bloqueo que usan las confirmaciones del panel: si se
cruzan, el resultado igual es seguro (C2 no hace nada o B confirma solo), pero ese
análisis no se hace a las apuradas.

## Pasos

### 1. Comprobar

```sql
-- C1
SELECT p.id, p.numero, p.medio_pago, p.estado_pago, p.estado_pedido,
       p.operacion_banco, p.revision_pago_desde,
       (SELECT COUNT(*) FROM pedidos g WHERE g.operacion_banco = p.operacion_banco)
         AS pedidos_con_la_operacion,
       (SELECT COUNT(*) FROM arrepentimientos r WHERE r.pedido_numero = p.numero)
         AS arrepentimientos
  FROM pedidos p
 WHERE p.numero = '<NUMERO>';
```

Tiene que devolver **1 fila** con:

| Columna                    | Valor                |
| -------------------------- | -------------------- |
| `medio_pago`               | `transferencia`      |
| `estado_pago`              | `aprobado`           |
| `estado_pedido`            | `nuevo`              |
| `operacion_banco`          | `<OPERACION>`, igual |
| `revision_pago_desde`      | `NULL`               |
| `pedidos_con_la_operacion` | `1`                  |
| `arrepentimientos`         | `0`                  |

`arrepentimientos` cuenta las solicitudes que nombran este pedido. El formulario
guarda el número siempre como `VEL-XXXXXX` en mayúsculas, así que alcanza con
compararlo igual. Una solicitud sin número de pedido no aparece: si la dueña sabe de
una, no seguir.

Si algo no coincide, **no seguir** (ver «Cuándo NO usarlo»).

### 2. Revertir la confirmación

```sql
-- C2
UPDATE pedidos
   SET estado_pago = 'pendiente',
       operacion_banco = NULL,
       expira_en = UTC_TIMESTAMP() + INTERVAL 72 HOUR,
       actualizado_en = UTC_TIMESTAMP()
 WHERE numero = '<NUMERO>'
   AND medio_pago = 'transferencia'
   AND estado_pago = 'aprobado'
   AND estado_pedido = 'nuevo'
   AND operacion_banco = '<OPERACION>'
   AND revision_pago_desde IS NULL
   AND (SELECT n FROM (SELECT COUNT(*) AS n FROM pedidos
                        WHERE operacion_banco = '<OPERACION>') AS grupo) = 1
   AND NOT EXISTS (SELECT 1 FROM arrepentimientos r WHERE r.pedido_numero = '<NUMERO>');
```

Tiene que decir **1 fila afectada**. Si dice 0, no cambió nada: volver al paso 1 y
revisar los datos. No reintentar con otros valores sin entender por qué dio 0.

Las condiciones repiten las del paso 1: si entre el paso 1 y el 2 el pedido cambió
(por ejemplo, alguien lo empezó a preparar), el `UPDATE` no lo toca.

### 3. Anotarlo en el historial de A

```sql
-- C3
INSERT INTO pedido_eventos
       (pedido_id, campo, estado_anterior, estado_nuevo, origen, usuario_id, detalle, creado_en)
SELECT p.id, 'pago', 'aprobado', 'pendiente', 'panel', <USUARIO_ID>,
       'Corrección manual: se revirtió la confirmación de la transferencia (operación <OPERACION>). Motivo: <MOTIVO>',
       UTC_TIMESTAMP()
  FROM pedidos p
 WHERE p.numero = '<NUMERO>'
   AND p.estado_pago = 'pendiente'
   AND p.operacion_banco IS NULL
   AND NOT EXISTS (
         SELECT 1 FROM pedido_eventos e
          WHERE e.pedido_id = p.id
            AND e.detalle = 'Corrección manual: se revirtió la confirmación de la transferencia (operación <OPERACION>). Motivo: <MOTIVO>');
```

Tiene que decir **1 fila afectada**. Si se pega dos veces, la segunda dice 0 y no
duplica la anotación.

**Si C3 da error después de que C2 funcionó** (por ejemplo, por una comilla en el
motivo): el pago ya está revertido pero sin anotar. Corregir el motivo y correr
**solo C3** otra vez; C2 no se repite.

### 4. Frenar el mail de «Confirmamos tu pago», si todavía no salió

```sql
-- C4
UPDATE emails_pendientes
   SET estado = 'descartado',
       ultimo_error = 'CORRECCION_MANUAL'
 WHERE pedido_id = (SELECT id FROM pedidos WHERE numero = '<NUMERO>')
   AND tipo = 'pago_confirmado'
   AND estado = 'pendiente';
```

- **1 fila afectada:** el mail no había salido y ya no sale.
- **0 filas:** el mail ya salió (o se está mandando en este momento). El paso 6 es
  obligatorio.

Este paso es opcional, pero conviene hacerlo enseguida: el enviador toma los mails
pendientes cada minuto.

### 5. Confirmar el pedido correcto

Si la plata era de B: desde el panel, en B, «Confirmar pago» con el mismo número de
operación, como siempre. Ahora la operación no la usa ningún pedido, así que el
panel no la marca como compartida.

### 6. Avisarle a la clienta de A

Si C4 dio 0, a la clienta de A le llegó «Confirmamos tu pago»: ese mail no se puede
deshacer.
La dueña le escribe **por WhatsApp o por teléfono, ese mismo día**: que fue un
error, que el pedido sigue reservado 72 horas y que, si transfirió, mande el
comprobante.

### 7. Verificar

En el panel:

- A: pago **pendiente**, «Reservado hasta» dentro de 72 horas, y en el historial la
  corrección con tu usuario.
- B (si se confirmó): pago **aprobado**, con el número de operación.

## Qué no hace

- **No toca el stock.** A sigue con su mercadería apartada. Si vence sin aviso de la
  clienta, el job lo cancela y devuelve el stock, como cualquier pedido. Si la
  clienta avisó que transfirió, al vencer queda para que decida la dueña.
- **No borra la fila de `operaciones_banco`.** La usa B al confirmar.
- **No manda mails.** El aviso a la clienta de A es a mano (paso 6). C4 solo frena uno
  que todavía no salió.
- **No sirve para Mercado Pago.** Un pago de Mercado Pago no se confirma a mano.

## Pendiente para después

El historial de A dice `origen = 'panel'`, aunque la corrección se hizo por SQL (el
detalle lo aclara). Para auditar mejor: un valor `ops` en el ENUM de `origen`
(backlog, revisión del mentor en el #110).

## Por qué 72 horas

Es el mismo plazo que abre el aviso «Ya transferí». Le da tiempo a la dueña para
hablar con la clienta antes de que el job cancele el pedido; si el plazo fuera más
corto, A podría cancelarse solo antes de que la clienta se entere del error.

## Probado

`scripts/probar-correccion-confirmacion.js` lee los comandos C1 a C4 **de este
archivo** (no de una copia) y los corre contra una base real: corrige A, confirma B
con el mismo número, prueba que C4 frena el mail pendiente una sola vez y que el
paso 2 no hace nada en los casos de «Cuándo NO usarlo» (en preparación, número
compartido, revisión pendiente, arrepentimiento, sin confirmar y pago devuelto). Si
alguien cambia un comando acá, la prueba corre el nuevo.

- **En el CI**, en cada PR (job `build-and-test`, que hoy usa `mysql:9.0`).
- **En Docker con `mysql:9.7.2`**, la versión de producción (condición de la fila 6):
  08/12/2026 en la máquina de Dante, `velua-mysql` 9.7.2: los 6 pasos en orden, con C1
  a C4 y el caso de arrepentimiento.
