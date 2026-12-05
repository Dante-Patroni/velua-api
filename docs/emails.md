# Mails: la bandeja de salida y el enviador (t11)

Ningún request manda un mail. Quien necesita mandar uno inserta una fila en
`emails_pendientes`, en la misma transacción que el cambio que lo origina. El
enviador (`src/jobs/enviadorEmails.js`) las toma cada minuto y las manda por
Resend. Si Resend está caído, la tienda sigue funcionando y los mails esperan.

Diseño aprobado por el mentor el 02/12, con cuatro cambios obligatorios (todos
aplicados): el código de arrepentimiento no se descarta; nada escrito por la
clienta en el mail a la dueña; tomar en una transacción corta y mandar afuera;
fuera de producción, todo a `EMAIL_DESTINO_PRUEBA`.

## Estados

| Estado       | Qué significa                                                 | Quién lo pone                        |
| ------------ | ------------------------------------------------------------- | ------------------------------------ |
| `pendiente`  | Listo para salir desde `enviar_desde`                         | El servicio que encola; un reintento |
| `enviando`   | Tomado por una vuelta, sin resultado todavía                  | `tomarLote`                          |
| `enviado`    | Resend lo aceptó                                              | El enviador                          |
| `fallido`    | No se manda más; `ultimo_error` dice por qué                  | El enviador                          |
| `descartado` | Nunca se va a mandar: la cola que se juntó antes del enviador | La migración `20261205000001`        |

`ultimo_error` guarda solo un código (`HTTP_429`, `TIMEOUT`, `NUMERO_INVALIDO`,
`COLA_ANTERIOR`…), nunca el mensaje del proveedor, que puede repetir la dirección.

## Una vuelta

1. Los `enviando` tomados hace más de 10 minutos vuelven a `pendiente` (la vuelta
   se cortó entre el envío y la marca); si agotaron los intentos, `fallido`.
2. Transacción corta: `SELECT … FOR UPDATE SKIP LOCKED`, pasan a `enviando`, se
   suma un intento, se anota `tomado_en`, commit. Así la transacción no queda
   abierta mientras se espera a Resend, y el bloqueo no se suelta antes de que la
   fila diga `enviando`.
3. Fuera de la transacción: se arma el mail (`src/mailer/plantillas.js`) y se
   manda con `Idempotency-Key: email/<id>`.
4. Resultado: `enviado`; ante un error pasajero, vuelve a `pendiente` con espera
   creciente (1, 5, 15, 60, 180, 360 y 1440 minutos, 8 intentos); ante un error
   permanente, `fallido` enseguida.

| Respuesta de Resend                                            | Código                  | ¿Reintenta? |
| -------------------------------------------------------------- | ----------------------- | ----------- |
| 429 `daily_quota_exceeded`                                     | `CUOTA_DIARIA`          | Sí          |
| 429 `monthly_quota_exceeded`                                   | `CUOTA_MENSUAL`         | Sí          |
| 429 por velocidad, 5xx, timeout, corte de red                  | `HTTP_…`, `TIMEOUT`…    | Sí          |
| 409 `concurrent_idempotent_requests` (otra en curso)           | `IDEMPOTENCIA_EN_CURSO` | Sí          |
| 409 `invalid_idempotent_request` (misma clave, otro contenido) | `IDEMPOTENCIA_DISTINTA` | No          |
| Cualquier otro 4xx                                             | `HTTP_4xx`              | No          |

**Las esperas suman más de un día a propósito** (pedido del mentor en el #107):
con la cuota diaria agotada, Resend no encola el mail, y la cuota se renueva a la
medianoche UTC o a las 24 horas, según la página de su documentación. El último
intento cae después de cualquiera de los dos. Un test fija que la suma supere los
1440 minutos.

**Cuota:** Resend informa en `x-resend-daily-quota` cuántos mails se usaron en el
día (solo en el plan gratis). Al pasar de 80 (el tope es 100), la vuelta deja un
`warn` en el log.

Cada marca exige `estado = 'enviando'` **y el mismo `tomado_en` de su toma**: si
el mail se liberó por colgado y otra vuelta lo tomó de nuevo, una marca tardía de
la primera toma no pisa a la segunda. Si el proceso se corta entre el envío y la
marca, el mail puede salir dos veces; la clave de idempotencia lo evita dentro de
las 24 horas de Resend.

**Prioridad:** solo `arrepentimiento_recibido` sale primero: el código tiene plazo
legal (24 horas, Disposición 954/2025, art. 5) y la cuota del plan es compartida.
El aviso a la dueña va con prioridad normal: el formulario es público y cada
solicitud encola dos mails; con los dos primero, cada solicitud falsa les quitaría
a los pedidos el doble de cuota.

## Plantillas: reglas de seguridad

- Asunto fijo por tipo: nunca lleva datos (no hay `\r\n` posible).
- Al mail de la dueña, nada escrito por la clienta: código o número, y un enlace
  fijo al panel. `ArrepentimientoService` ya encola solo `{ codigo, pedidoNumero }`.
- A la clienta: el nombre en el saludo solo si son letras, espacios, apóstrofo y
  guion. Las notas, nunca.
- Todo dato se escapa en el HTML; los formatos conocidos (número de pedido,
  código, importes) se validan, y si no cumplen el mail queda `fallido` en vez de
  salir con datos raros.
- Enlaces: solo `URL_WEB` con rutas fijas.
- Sin seguimiento de aperturas ni de clics (apagados en Resend).

## Configuración (`src/config/mail.js`)

| Variable                 |                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| `RESEND_API_KEY`         | Clave con permiso "Sending access", limitada al dominio. Sin ella, el enviador no arranca |
| `EMAIL_REMITENTE`        | `avisos@veluanature.com.ar`                                                               |
| `EMAIL_REMITENTE_NOMBRE` | `Velua`                                                                                   |
| `EMAIL_RESPONDER_A`      | La casilla de la tienda. Vacía: los mails no invitan a responder                          |
| `EMAIL_DESTINO_PRUEBA`   | Obligatoria fuera de producción (todo va ahí); prohibida en producción                    |
| `URL_WEB`                | Solo el origen, https en producción                                                       |

Si algo falta o no es válido, el enviador no arranca y el log dice qué variable,
nunca su valor.

## Despliegue

1. PR con la migración. Sin `RESEND_API_KEY` en Railway, el enviador no arranca:
   el deploy no cambia nada visible. La migración descarta la cola vieja, menos
   los códigos de arrepentimiento: **antes del deploy**, revisar en la base si
   hay solicitudes de arrepentimiento con más de 24 horas, y mandar esos códigos
   a mano.
2. Prueba local con la clave, `EMAIL_DESTINO_PRUEBA` a una casilla propia.
3. Dominio verificado en Resend (hecho el 05/12).
4. Clave en Railway (directo del panel de Resend, sin pasar por chat ni archivos),
   `EMAIL_REMITENTE`, `EMAIL_REMITENTE_NOMBRE` y `EMAIL_RESPONDER_A`. A partir de
   ahí salen los mails nuevos.
5. Un pedido de prueba de punta a punta.

Pruebas: `tests/jobs/enviadorEmails.test.js`, `tests/mailer/*`,
`tests/config/mail.test.js` y `scripts/probar-enviador.js` (MySQL real, en el CI
con la hora de Argentina).
