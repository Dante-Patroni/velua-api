# Máquina de estados del pedido

Documento de referencia de `services/transicionesPedido.js` (qué transiciones son
legales) y `services/PedidoEstadoService.js` (cómo se ejecutan y con qué efectos).

**Regla que no se negocia:** ninguna transición de estado se hace con un `update`
suelto. Todas pasan por el servicio, que valida si la transición es legal y ejecuta
sus efectos. Si hace falta un estado nuevo, se agrega acá primero.

Un pedido tiene **dos estados independientes**: el del pago y el de la preparación.
Se llevan por separado porque responden a cosas distintas — el pago lo mueve el
procesador, la preparación la mueve la dueña de la marca — y mezclarlos en un solo
campo obliga a inventar combinaciones absurdas.

---

## 1. Estado de pago

```
                    ┌──────────────┐
                    │  pendiente   │  ← estado inicial, al crear el pedido
                    └──────┬───────┘
                           │
          ┌────────────────┼────────────────┐
          │                │                │
          ▼                ▼                ▼
    ┌──────────┐    ┌─────────────┐   ┌───────────┐
    │ aprobado │    │  rechazado  │   │ cancelado │
    └────┬─────┘    └──────┬──────┘   └───────────┘
         │                 │            (terminal)
         │                 │ reintento
         │                 └──────────────┐
         │                                ▼
         │                         ┌─────────────┐
         │                         │  pendiente  │
         │                         └─────────────┘
         ▼
    ┌──────────┐
    │ devuelto │  (terminal)
    └──────────┘
```

### Transiciones legales

| Desde       | Hacia       | Quién la dispara                                                     |
| ----------- | ----------- | -------------------------------------------------------------------- |
| `pendiente` | `aprobado`  | Webhook del procesador, o admin si es transferencia (§5)             |
| `pendiente` | `rechazado` | Webhook del procesador                                               |
| `pendiente` | `cancelado` | Job de vencimiento, o admin (§5)                                     |
| `rechazado` | `pendiente` | Cliente reintenta el pago                                            |
| `rechazado` | `aprobado`  | Webhook, si el reintento sale bien, o admin si es transferencia (§5) |
| `rechazado` | `cancelado` | Job de vencimiento, o admin (§5)                                     |
| `aprobado`  | `devuelto`  | Admin, con devolución (t13c)                                         |

Cualquier otra combinación lanza `TRANSICION_INVALIDA`.

### Lo que hay que notar

**`rechazado` no libera el stock.** El rechazo suele ser por fondos insuficientes
o datos mal tipeados, y la persona reintenta a los dos minutos con otra tarjeta.
Si liberás el stock ahí, el reintento puede fallar porque alguien compró la última
unidad en el medio. El stock se libera recién al vencer la reserva.

**`cancelado` y `devuelto` son distintos a propósito.** `cancelado` es un pedido
que nunca se pagó. `devuelto` es uno que se pagó y hubo que devolver la plata. Si
los unificás, el día que tu hija quiera saber cuánto devolvió en el mes no tiene
cómo averiguarlo.

**`devuelto` y `cancelado` solo los puede hacer un admin.** El rol `operador`
prepara y despacha, pero no toca dinero ni cancela: cancelar devuelve stock y le
avisa a la clienta, y es una decisión de la dueña. Permisos `PAGOS_DEVOLVER` y
`PEDIDOS_CANCELAR`.

**Una transferencia la aprueba solo la dueña.** No hay procesador que avise. El
aviso de la clienta ("Ya transferí") no cambia el estado de pago: solo frena el
vencimiento de la reserva. El aviso abre un plazo (TRANSFERENCIA_AVISO_HORAS, 24 horas por defecto
desde el 10/12; antes 72) para que la dueña decida; si vence, el pedido no se cancela solo: queda como `avisoVencido` en el
panel (docs/h4-checkout.md, refinamiento del 01/12). Un pedido sin plazo (venta en persona del panel, o
en revisión) sigue sin plazo después del aviso: el aviso no crea un vencimiento (revisión del 12/12, AT3).
El pago pasa a `aprobado` recién cuando la dueña mira el
banco y lo confirma desde el panel, con el permiso `PAGOS_CONFIRMAR`. Se puede
confirmar sin aviso previo (la clienta transfirió y no avisó) y con la reserva
vencida, mientras el pedido no esté cancelado.

## Revisión de pago (Mercado Pago, 01/12)

Threat model de pagos, filas 1 y 2; diseño aprobado por el mentor de seguridad.
Cada pago que informa Mercado Pago se clasifica según su estado **y** según qué es
para el pedido (`clasificarAvisoPago`), con el estado que devuelve la consulta a
Mercado Pago, no el del aviso:

| Situación | Normal | Se anota, sin bloquear | Se revisa y bloquea |
|---|---|---|---|
| Pedido aprobado, el pago que lo respalda (`mp_payment_id`) | `approved` + `accredited` | — | todo lo demás, incluidos `cancelled` y `rejected` |
| Pedido aprobado, otro pago (por ejemplo, el duplicado) | `approved` + `accredited` (cobro duplicado, como siempre) | `refunded`, `cancelled`, `rejected` | `charged_back`, `in_mediation` y cualquier otro estado |
| Pedido pendiente o rechazado | `approved` + `accredited` aprueba; `rejected` rechaza; en curso y `cancelled` se ignoran | — | todo lo demás, incluido `approved` + `partially_refunded` (no aprueba) |
| Pedido cancelado o devuelto | `approved` + `accredited` (REQUIERE_REVISION, como siempre) | todo lo demás | — |

Dos casos más (fila 15, 01/12):

- **Un pago acreditado por otro monto u otra moneda** no aprueba el pedido, pero
  tampoco queda solo en el log: en un pedido abierto (pendiente, rechazado o
  aprobado) se revisa y bloquea, con el importe cobrado y el total en el motivo; en
  uno cancelado o devuelto se anota en el historial.
- **Un pedido aprobado sin el pago que lo aprobó registrado** (`mp_payment_id`
  vacío; hoy ningún camino del código lo produce): como no se sabe qué pago lo
  respalda, todo lo que no sea `approved` + `accredited` se revisa.

"Se revisa y bloquea" escribe `revision_pago_desde` y `revision_pago_clave` junto
con un evento, en la misma transacción. Mientras haya una revisión, el pedido no
avanza en la preparación (409 `REVISION_DE_PAGO_PENDIENTE`) y, si todavía vencía,
deja de vencer: el stock queda apartado hasta que la dueña decide (riesgo
mitigado por el panel y por t11, no cerrado). La clave evita que el mismo aviso
vuelva a marcar el pedido, también después de resolverlo. La resuelve un admin
(`PAGOS_CONFIRMAR`) con un motivo; resolver **no cambia el estado del pago**:
cancelar o devolver plata son acciones aparte.

---

## 2. Estado de preparación

```
┌───────┐      ┌────────────────┐      ┌─────────┐      ┌───────────┐
│ nuevo │ ───► │ en_preparacion │ ───► │ enviado │ ───► │ entregado │
└───┬───┘      └───────┬────────┘      └────┬────┘      └───────────┘
    │                  │                    │             (terminal)
    │                  │                    │
    └──────────────────┴────────────────────┘
                       │
                       ▼
                 ┌───────────┐
                 │ cancelado │  (terminal)
                 └───────────┘
```

### Transiciones legales

| Desde                        | Hacia            | Condición                                            |
| ---------------------------- | ---------------- | ---------------------------------------------------- |
| `nuevo`                      | `en_preparacion` | El pago tiene que estar `aprobado`                   |
| `en_preparacion`             | `enviado`        | Requiere código de seguimiento si el método es envío |
| `enviado`                    | `entregado`      | —                                                    |
| cualquiera menos `entregado` | `cancelado`      | Job de vencimiento, o admin (§5)                     |

### Lo que hay que notar

**La preparación no avanza si el pago no está aprobado.** Es la única dependencia
entre las dos máquinas, y va en un solo sentido: el pago condiciona a la
preparación, nunca al revés.

**`enviado` exige seguimiento cuando el método de entrega es envío.** Sin eso, el
mail que le llega al cliente diciendo "tu pedido salió" no tiene nada que ofrecerle
cuando pregunte dónde está. Si el método es retiro, no aplica.

**`entregado` es terminal.** Un pedido entregado no vuelve atrás. Si hay un
problema posterior, se resuelve por el estado de pago con una devolución.

**Se avanza de a un paso.** Pasar de `nuevo` a `enviado` sin preparar lanza
`TRANSICION_INVALIDA`. Repetir el estado actual (un doble clic) no es un error: no
cambia nada y no deja evento.

---

## 3. Efectos de cada transición

Cada transición ejecuta esto, siempre en este orden, dentro de una transacción.

| Transición                             | Stock                                  | Mail al cliente                                                | Mail interno    | Otros                             |
| -------------------------------------- | -------------------------------------- | -------------------------------------------------------------- | --------------- | --------------------------------- |
| Creación del pedido                    | **descuenta**                          | Pedido recibido, con instrucciones de pago si es transferencia | Nueva venta     | Fija `expira_en`: 1 h con Mercado Pago; con transferencia, `TRANSFERENCIA_RESERVA_HORAS` (2 h por defecto) |
| `pendiente` → `aprobado`               | —                                      | Pago confirmado                                                | Pago acreditado | Limpia `expira_en`                |
| `pendiente` → `rechazado`              | —                                      | Pago rechazado, con link para reintentar                       | —               | —                                 |
| `pendiente` → `cancelado`              | **repone**                             | Pedido cancelado por falta de pago                             | —               | —                                 |
| `rechazado` → `pendiente`              | —                                      | —                                                              | —               | Extiende `expira_en`              |
| `rechazado` → `cancelado`              | **repone**                             | Pedido cancelado                                               | —               | —                                 |
| `aprobado` → `devuelto`                | **repone**                             | Devolución procesada                                           | —               | Registra motivo en notas internas |
| `nuevo` → `en_preparacion`             | —                                      | —                                                              | —               | —                                 |
| `en_preparacion` → `enviado`           | —                                      | Pedido despachado, con seguimiento si es envío                 | —               | Guarda el seguimiento si es envío |
| `enviado` → `entregado`                | —                                      | —                                                              | —               | —                                 |
| cualquiera → `cancelado` (preparación) | **repone** si el pago no está aprobado | Pedido cancelado, sin el motivo interno                        | —               | Motivo y usuario en el historial  |

### Sobre los efectos

**El stock se repone una sola vez.** Un pedido cancelado por vencimiento y después
marcado como cancelado en preparación no puede devolver el stock dos veces. El
servicio verifica el estado anterior antes de tocar nada.

**Los mails no se envían acá.** La transición inserta una fila en `emails_pendientes`
y un job la procesa. Si el proveedor de mail está caído, el pedido igual se registra.

**Todo dentro de una transacción.** Si falla el encolado del mail, la transición no
ocurre. No puede quedar un pedido aprobado sin su mail encolado.

**Aprobar es igual venga de donde venga.** El webhook y la confirmación manual de
una transferencia usan el mismo método privado (`#aplicarAprobacion`): el mismo mail,
limpian `expira_en` y dejan su evento. La manual no guarda datos del procesador ni
un número de operación del banco.

**Cada evento dice quién lo hizo.** La bitácora (`pedido_eventos`) guarda el
`origen` (`checkout`, `webhook`, `job`, `panel`, `cliente`) y, desde el panel, el
`usuario_id` de la sesión. El usuario nunca sale del body de la petición. El aviso
de transferencia también deja evento (`campo` `aviso`, `estado_nuevo`
`comprobante_informado`): con origen `cliente` va sin usuario.

---

## 4. Trabajos programados que disparan transiciones

**Vencimiento de reserva.** Cada 5 minutos busca pedidos con `estado_pago` en
`pendiente` o `rechazado`, `expira_en` ya pasado y **sin comprobante informado**. Los
pasa a `cancelado`, reponiendo el stock. Un pedido con comprobante informado no
vence solo: lo resuelve la dueña, confirmando el pago o cancelándolo a mano.

**Recordatorio de pago.** Cada hora busca pedidos pendientes creados hace más de
12 horas a los que todavía no se les mandó recordatorio. Encola el mail. No cambia
el estado.

---

## 5. Cambios manuales desde el panel (t13b)

| Ruta                                       | Permiso             | Quién            |
| ------------------------------------------ | ------------------- | ---------------- |
| `PATCH /admin/pedidos/{id}/preparacion`    | `PEDIDOS_GESTIONAR` | admin y operador |
| `POST /admin/pedidos/{id}/cancelacion`     | `PEDIDOS_CANCELAR`  | solo admin       |
| `POST /admin/pedidos/{id}/aviso`           | `PAGOS_CONFIRMAR`   | solo admin       |
| `POST /admin/pedidos/{id}/pago-confirmado` | `PAGOS_CONFIRMAR`   | solo admin       |
| `PATCH /admin/pedidos/{id}/medio-pago`     | `PAGOS_CONFIRMAR`   | solo admin       |
| `POST /admin/pedidos/{id}/cobro-efectivo`  | `PAGOS_CONFIRMAR`   | solo admin       |

**Preparar, despachar y entregar.** Solo `en_preparacion`, `enviado` o `entregado`.
El seguimiento lleva de 6 a 40 letras, números o guiones (`SEGUIMIENTO_VALIDO`).

**Cancelar a mano es más restrictivo que la máquina.** La máquina permite cancelar
desde cualquier estado menos `entregado`, pero desde el panel solo se cancela un
pedido que cumple todo esto:

- La preparación está en `nuevo`.
- El pago está `pendiente` o `rechazado`. Uno `aprobado` se rechaza con
`PEDIDO_PAGADO`: primero hay que devolver el dinero (t13c).
- Hay un motivo, de 5 a 500 caracteres. Va al historial, nunca al mail de la clienta.
- Si la clienta informó una transferencia, la petición trae `confirmaSinPago: true`
  (el booleano, no el texto): la dueña revisó el banco y el dinero no llegó. Sin eso,
  `COMPROBANTE_INFORMADO`.

- El pedido nunca tuvo link de Mercado Pago. Si lo tuvo, `PAGO_EN_CURSO`: lo cancela
  el job de vencimiento, que antes consulta a Mercado Pago, porque un pago en proceso
  puede aprobarse después del vencimiento. Los pedidos que el job deja para revisión
  se resuelven aparte (t54).

Cancelar dos veces no es un error y no repone dos veces.

**Cambiar el medio de una venta en persona** (revisión del 12/12, R2). Solo ventas
del panel, entre `efectivo` y `transferencia`, con el pago `pendiente` y sin cancelar.
No es una transición: el estado de pago sigue `pendiente` y queda un evento de `pago`
con el mismo estado y el detalle del cambio. **Cambia solo `medio_pago`**: el total
se acordó en persona y no se recalcula (el repositorio limita el UPDATE con
`fields`). Al **sacar** de transferencia una venta con aviso, exige `confirmaSinPago`,
como al cancelar; al volver a transferencia no se pide (no se afirma algo falso).

**Registrar el cobro en efectivo** de una venta en persona que quedó pendiente
(diseño del 12/12). `pago: pendiente → aprobado`, origen `panel`, con el usuario y el
detalle «Cobro en efectivo de $ X registrado desde el panel» (X sale del pedido). Solo
ventas del panel en `efectivo`, sin cancelar. Exige `cobroConfirmado: true` y el
`totalVisto`: si no coincide con el total, `TOTAL_CAMBIO` y no aprueba. Repetirlo
responde `YA_COBRADO` sin escribir. Mismos efectos que toda aprobación (mail de pago
confirmado si hay email; a la dueña no se le avisa lo que hizo ella).

**Registrar el aviso.** Para la clienta que avisa por WhatsApp sin apretar "Ya
transferí". Mismas reglas que el aviso público (`POST /pedidos/{numero}/comprobante`),
con una diferencia: la dueña lo puede registrar con la reserva vencida, mientras el
pedido no esté cancelado. Es solo admin porque un pedido avisado deja de vencer y no
se cancela sin `confirmaSinPago`. Avisar dos veces no es un error: `YA_INFORMADO`,
sin evento nuevo.

**Confirmar el pago.** Solo transferencias, con el pago `pendiente` o `rechazado` y
el pedido sin cancelar; si no, `PEDIDO_NO_PAGABLE`. La petición trae
`verificadoEnBanco: true` (el booleano, no el texto): la dueña afirma que el dinero
entró. Sin eso, 400 `DATOS_INVALIDOS`. Cualquier otro campo del cuerpo se ignora: el
usuario sale de la sesión y el estado lo decide el servicio. Confirmar dos veces no
es un error: `YA_CONFIRMADO`, sin un segundo mail.

**Número de operación del banco (01/12, threat model de pagos, fila 5; opción 2
aprobada por el mentor).** La confirmación también trae `numeroOperacion`, el número
que muestra el banco para esa transferencia. Se normaliza
(`src/utils/operacionBanco.js`): se sacan espacios, guiones y puntos ASCII; lo que
queda tiene que ser de 4 a 40 letras o dígitos ASCII (cualquier otro carácter se
rechaza, no se saca); se pasa a mayúsculas y se sacan los ceros a la izquierda. Si no
se puede normalizar, 400 `DATOS_INVALIDOS` con `details.numeroOperacion`.

Cada número tiene una fila en `operaciones_banco`, y `pedidos.operacion_banco` apunta
a ella con una clave foránea. Varios pedidos pueden compartir un número (una
transferencia que paga varios pedidos), pero nunca en el primer intento:

- Si ningún otro pedido lo usa: confirma.
- Si otros lo usan y no vino `pagoCompartido: true`: 409 `OPERACION_YA_USADA` con
  `details.pedidos` (número, total, estado del pago y del pedido de cada uno) y
  `details.sumaConEste` (los devueltos aparecen, pero no suman). No escribe nada.
- Si alguno de esos pedidos tiene una revisión de pago pendiente: 409
  `REVISION_DE_PAGO_PENDIENTE` con `details.pedido`, aunque venga `pagoCompartido`.
- Si otros lo usan y vino `pagoCompartido: true`: confirma y deja un evento en
  **cada** pedido del grupo ("Transferencia compartida con VEL-X (operación N)"), con
  el usuario. Cada uso nuevo (tercer pedido, cuarto…) vuelve a pasar por el 409.

**Huella del grupo (03/12, TOCTOU, mentor).** Entre el 409 y la segunda
confirmación pueden pasar minutos. Por eso el segundo intento lleva lo que vio la
dueña: `pedidosVistos` (los id de `details.pedidos`, de 1 a 50, enteros positivos
sin repetir) y `sumaVista` (la `sumaConEste` del 409). Son obligatorios con
`pagoCompartido` y prohibidos sin él (400). Con las filas ya bloqueadas, la API
compara el conjunto de id (sin importar el orden) y la suma en centavos contra el
grupo actual. Si algo difiere, 409 `GRUPO_CAMBIO` con el grupo actual, sin escribir
nada. Los id detectan otro grupo con la misma suma, y también un pedido devuelto
que se sumó (no cambia la suma); la suma detecta el mismo grupo con un pedido cuyo
pago cambió de estado. Un grupo vacío con `pagoCompartido` también es
`GRUPO_CAMBIO`, sin una rama aparte: el conjunto visto nunca está vacío; para el
panel, `pedidos: []` quiere decir que el número quedó libre.

La huella cuida la plata (qué pedidos y cuánto suman), no el `estadoPedido`: si un
pedido del grupo cambia solo de estado del pedido (por ejemplo, pasa a cancelado con
el pago aprobado), no hay `GRUPO_CAMBIO`.

Un doble clic sigue siendo `YA_CONFIRMADO`, aunque traiga otro número. Todo lo que no
confirma, también el doble clic, termina en un error **dentro** de la transacción,
para que se deshaga la fila de `operaciones_banco` que se acaba de crear. Solo la
confirmación pide el número: ni el aviso de la clienta ni la venta en persona lo
piden. Supuesto: una sola cuenta bancaria (un CVU de Mercado Pago, con números de 12
dígitos sin ceros adelante, verificado el 01/12); con dos cuentas, la cuenta tendría
que entrar en la clave.

### Orden de bloqueos (regla de todo el sistema)

Toda transacción que bloquee una operación bancaria **y** pedidos lo hace en este
orden, sin excepciones:

1. La operación: `INSERT … ON DUPLICATE KEY UPDATE` sobre `operaciones_banco`
   (crea o bloquea la fila en una sentencia; un `SELECT … FOR UPDATE` sobre una fila
   inexistente bloquearía un hueco que otra transacción también puede tomar).
2. Los pedidos que usan esa operación: una lectura con bloqueo por el índice
   `ix_pedidos_operacion_banco`, que los bloquea en orden de id.
3. El pedido que se está tocando, por clave primaria.

El checkout por transferencia de la tienda tiene su propio primer bloqueo, el
**cupo** (hallazgo H3 de la t46, 10/12): `INSERT … ON DUPLICATE KEY UPDATE` sobre
la fila `transferencia` de `cupos`, **antes de cualquier otra lectura** de la
transacción, y después las variantes en orden de id. Solo lo toman los checkouts
por transferencia, siempre primero: no forma ciclos con los demás caminos. Que
vaya antes de toda lectura no es estilo: en `REPEATABLE READ`, la primera lectura
común fija la foto de la transacción, y una lectura antes del bloqueo hace que el
conteo no vea el pedido del checkout anterior (probado: pasan 7 con lugar para 3,
`scripts/probar-cupo-transferencia.js`).

Si un camino nuevo (por ejemplo, revertir una confirmación, fila 6 del threat model)
bloquea un pedido y después la operación, se arma un ciclo y aparecen deadlocks bajo
carga, no en los tests. Aun con el orden, InnoDB puede elegir una víctima: la
transacción se deshace entera y la confirmación se repite una vez; si vuelve a
chocar, 409 `CONFLICTO_REINTENTABLE`.

Se usan dos lecturas por índice en lugar de una con `OR` (`WHERE id = :id OR
operacion_banco = :n`): el `EXPLAIN` en MySQL 9.7.2 (02/12) mostró que esa consulta
se resuelve uniendo dos recorridos de índice, y que bloquea en el orden en que los
recorre (el `ORDER BY` ordena el resultado, no los bloqueos). El plan, además, depende
de las estadísticas. Con dos lecturas por índice, el orden de los bloqueos queda
escrito en el código.

### Interfaz del servicio

```js
/**
 * @description Avanza la preparación desde el panel.
 * @param {number} pedidoId - Id del pedido.
 * @param {{hacia: string, seguimiento?: string|null, usuarioId: number}} cambio
 * @returns {Promise<{cambiado: boolean, numero: string, motivo?: "YA_REGISTRADO"}>}
 * @throws {Error} NO_ENCONTRADO, TRANSICION_INVALIDA, PAGO_NO_APROBADO, SEGUIMIENTO_REQUERIDO
 */
cambiarEstadoPreparacion(pedidoId, cambio);

/**
 * @description Cancela a mano un pedido sin pagar y devuelve su stock.
 * @param {number} pedidoId - Id del pedido.
 * @param {{motivo: string, confirmaSinPago?: boolean, usuarioId: number}} cancelacion
 * @returns {Promise<{cancelado: boolean, numero: string, motivo?: "YA_CANCELADO"}>}
 * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO, PEDIDO_PAGADO, COMPROBANTE_INFORMADO, TRANSICION_INVALIDA
 */
cancelarManual(pedidoId, cancelacion);

/**
 * @description Registra que la clienta avisó que transfirió. No cambia el pago.
 * @param {number} pedidoId - Id del pedido.
 * @param {{origen: "cliente"|"panel", usuarioId?: number}} aviso - usuarioId solo desde el panel.
 * @returns {Promise<{registrado: boolean, numero: string, motivo?: "YA_INFORMADO"}>}
 * @throws {Error} NO_ENCONTRADO, PEDIDO_NO_PAGABLE, PEDIDO_YA_PAGADO, PEDIDO_VENCIDO (solo la clienta)
 */
registrarAviso(pedidoId, aviso);

/**
 * @description Aprueba a mano el pago de una transferencia verificada en el banco.
 * @param {number} pedidoId - Id del pedido.
 * @param {{usuarioId: number, verificadoEnBanco: boolean, numeroOperacion: string,
 *   pagoCompartido?: true}} confirmacion
 * @returns {Promise<{confirmado: boolean, numero: string, motivo?: "YA_CONFIRMADO",
 *   compartidaCon?: string[]}>}
 * @throws {Error} DATOS_INVALIDOS, NO_ENCONTRADO, PEDIDO_NO_PAGABLE, OPERACION_YA_USADA,
 *   REVISION_DE_PAGO_PENDIENTE, CONFLICTO_REINTENTABLE
 */
confirmarPagoTransferencia(pedidoId, confirmacion);
```

Los cambios de pago (webhook y vencimiento) están en `registrarResultadoPago` y
`cancelarVencido`, en el mismo servicio.

### Códigos de error

| Código                  | HTTP |
| ----------------------- | ---- |
| `TRANSICION_INVALIDA`   | 400  |
| `PAGO_NO_APROBADO`      | 400  |
| `SEGUIMIENTO_REQUERIDO` | 400  |
| `PEDIDO_PAGADO`         | 409  |
| `COMPROBANTE_INFORMADO` | 409  |
| `PAGO_EN_CURSO`         | 409  |
| `PEDIDO_NO_PAGABLE`     | 409  |
| `PEDIDO_YA_PAGADO`      | 409  |
| `PEDIDO_VENCIDO`        | 409  |
| `OPERACION_YA_USADA`    | 409  |
| `CONFLICTO_REINTENTABLE` | 409 |
| `GRUPO_CAMBIO`          | 409  |

---

## 6. Qué hay que testear

Estos casos son obligatorios, están en el `AGENTS.md` sección 10:

- Cada transición legal produce el efecto que dice la tabla.
- Cada transición ilegal lanza `TRANSICION_INVALIDA` y no toca nada.
- El stock no se repone dos veces sobre el mismo pedido.
- No se puede pasar a `en_preparacion` con el pago pendiente.
- No se puede pasar a `enviado` sin seguimiento cuando el método es envío.
- Si falla el encolado del mail, la transición se revierte entera.
- No se cancela a mano un pedido pagado, ni uno con comprobante informado sin la
  confirmación.
- El motivo de una cancelación no aparece en el mail a la clienta.
- El operador no tiene `PEDIDOS_CANCELAR`.
- No se cancela a mano un pedido con link de Mercado Pago, aunque haya vencido.
- Una transferencia no pasa a `aprobado` con el aviso, solo con la confirmación del
  panel, y la confirmación exige `verificadoEnBanco` exactamente `true`.
- La confirmación exige un número de operación válido. Un número que ya usan otros
  pedidos (escrito con o sin separadores o ceros a la izquierda) no confirma en el
  primer intento, tampoco con dos confirmaciones simultáneas; con `pagoCompartido`
  confirma y deja un evento en cada pedido del grupo.
- El operador no tiene `PAGOS_CONFIRMAR`.
- Varios avisos simultáneos sobre el mismo pedido dejan un solo evento.
