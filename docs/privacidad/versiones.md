# Versiones del texto de privacidad

Cada pedido guarda en `pedidos.consentimiento_meta_version` la versión del texto que vio la clienta cuando aceptó que se le informe la compra a Meta. Este archivo dice qué texto es cada versión: las **dos capas** que se le mostraron (el aviso y la sección «Privacidad» de «Más información», `/informacion#privacidad`) y la fecha en que se publicó (el día del deploy de la tienda, no el del PR).

Reglas:
- Una versión entra en `VERSIONES_PRIVACIDAD` (`src/config/meta.js`) solo si su texto describe el envío que se hace (importe, mail en hash, tipo de navegador).
- Si cambia cualquier palabra de una de las dos capas, es una versión nueva: se agrega acá, a la lista de la API y, en velua-web, a `VERSION_PRIVACIDAD` y a su test de huellas.
- Una versión no se borra de este archivo aunque salga de la lista: los pedidos viejos la siguen citando.
- Los textos van tal cual se ven en pantalla, sin el marcado.

---

## Versión 1

**Publicada:** 21/12/2026 (velua-web #77, `d5ea95e`).
**Se mostró hasta:** 26/12/2026, cuando la reemplazó la versión 2. Sigue valiendo para quien la aceptó.
**En la lista de la API:** sí.

### Capa 1: aviso

> **Tu privacidad.** Usamos solo lo necesario para que la tienda funcione. Si aceptás, cuando compres le avisaremos a Meta (Facebook e Instagram) de esa compra —el importe, tu mail convertido en un código (hash) y el tipo de navegador— para medir nuestros anuncios. Si rechazás, comprás igual.
>
> [Rechazar] [Aceptar] · Más información

### Capa 2: «Más información», sección Privacidad

> **Privacidad**
>
> **Qué datos pedimos y para qué.** Para tu pedido: nombre, mail y teléfono (obligatorios, sin ellos no podemos tomarlo), DNI (opcional) y, si es con envío, la dirección. Los usamos solo para preparar y entregar tu pedido, avisarte cómo va y emitir la factura. **No los vendemos.** Si lo aceptás en el aviso de privacidad, cuando se aprueba el pago de una compra hecha en la tienda le avisamos a **Meta** (Facebook e Instagram) que hubo una compra, con el importe, tu mail convertido en un código (hash), que no viaja legible y que Meta usa para reconocer tu cuenta, y el tipo de navegador y dispositivo que usás, para medir nuestros anuncios. Meta puede relacionar esa compra con tu cuenta de Facebook o Instagram, según su propia política de privacidad. Meta no recibe tu nombre, teléfono, DNI, dirección ni qué productos compraste. Si no lo aceptás, no le enviamos nada y comprás igual. Podés cambiar tu elección cuando quieras desde «Preferencias de privacidad», al pie de la página: el cambio vale para las compras siguientes, y lo que ya se envió de compras anteriores no se puede retirar de Meta desde la tienda. No hay cuentas de cliente: el carrito y tu elección del aviso de privacidad quedan guardados solo en tu navegador.
>
> **Quién más los recibe.** Lo necesario para cumplir con tu pedido: **Mercado Pago**, si pagás por ahí; **la empresa de envíos**, tu nombre y dirección; y los **proveedores técnicos** que alojan la tienda y envían los mails (**Railway, Vercel y Resend**). Y, solo si lo aceptaste, **Meta Platforms, Inc.**, con sede en Estados Unidos, para medir los anuncios, como se explica arriba.
>
> **Cuánto los guardamos.** Mientras haga falta para tu pedido y lo que exijan las normas fiscales.
>
> **Tus derechos.** Podés pedirnos ver tus datos, corregirlos o borrarlos escribiendo a veluanature@gmail.com. Respondemos los pedidos de acceso dentro de los 10 días corridos y los de corrección o supresión dentro de los 5 días hábiles (Ley 25.326).
>
> La AGENCIA DE ACCESO A LA INFORMACIÓN PÚBLICA, en su carácter de Órgano de Control de la Ley N° 25.326, tiene la atribución de atender las denuncias y reclamos que interpongan quienes resulten afectados en sus derechos por incumplimiento de las normas vigentes en materia de protección de datos personales.

---

## Versión 2

**Publicada:** 26/12/2026 (velua-web #81, `5fde8cd`). Desde ese deploy, el aviso es una barra fija en la base de la pantalla y va primero en el HTML; la versión no cambia por eso, porque el texto es el mismo.
**En la lista de la API:** sí, desde el 23/12/2026 (velua-api #153, `c4725c3`), antes que la tienda.
**Huella en velua-web** (`src/privacidad/huellas.test.tsx`): `1ae764982157fa4eaeabd5f8795b8638d9abf55b00eb6e2eb02039248a391260`.

**Decisión (Dante, 23/12/2026), aceptada por el mentor como aviso en capas:** la primera capa va en lenguaje simple y corto, para un público que incluye muchas personas mayores. Dice que sale información de las compras de la clienta hacia Facebook e Instagram; la identificación por el mail en clave se explica en la segunda capa, a un toque. Si la primera capa se entiende como más de lo que se manda (los productos, que no van), el error es hacia el lado seguro. No es asesoramiento legal.

### Capa 1: aviso

> **Tu privacidad nos importa 💚**
> Queremos mejorar nuestra tienda y saber si nuestros anuncios llegan a las personas interesadas en nuestros productos.
> Si aceptás, compartiremos con Facebook e Instagram información sobre tus compras para medir el resultado de nuestros anuncios. Podés comprar igualmente si preferís no aceptar.
>
> [No, gracias] [Sí, acepto] · Más información sobre el uso de tus datos
>
> (Los dos botones con el mismo estilo.)

### Capa 2: «Más información», sección Privacidad

Igual a la de la versión 1, sin cambios (con su título «Privacidad»).
