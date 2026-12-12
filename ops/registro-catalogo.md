# Leer el registro de cambios del catálogo

Desde el #125, cada cambio de **precio, precio anterior, peso o estado** (variante
activa o producto activo) deja una fila en `cambios_catalogo`, con quién lo hizo y
cuándo. Stock, nombres, descripciones e imágenes no se registran.

Hasta que exista una vista en el panel, el registro se lee con estas consultas.

**Cuándo mirarlo:**

- Una vez por semana, la consulta 2 (cambios que no hizo la dueña). La corre
  quien tenga acceso a Railway; la dueña no lo tiene, así que le llega el resultado.
- Si la dueña ve un precio que no reconoce, o una venta a un precio raro: las
  consultas 1 y 3.

## Cómo correrlas

En Railway → MySQL → **Data**, de a una, reemplazando los valores entre `< >`.

- **Solo lectura.** Las cuatro empiezan con `SELECT`. Si lo que vas a pegar empieza
  con otra cosa (`UPDATE`, `DELETE`, `INSERT`, `DROP`), no lo corras: este
  procedimiento no cambia nada.
- **Las horas se muestran en hora argentina.** La base guarda UTC; las consultas
  restan 3 horas.
- **Los resultados no tienen datos de clientas.** Muestran productos, precios, el
  nombre del usuario del panel y números de pedido. Si hace falta saber quién compró,
  se busca el número de pedido en el panel.

## 1. Últimos 50 cambios

```sql
SELECT c.id,
       c.creado_en - INTERVAL 3 HOUR AS hora_arg,
       COALESCE(u.nombre, CONCAT('usuario ', c.usuario_id, ' (borrado)')) AS quien,
       u.rol,
       COALESCE(p.nombre, CONCAT('producto ', c.producto_id, ' (borrado)')) AS producto,
       CASE WHEN c.variante_id IS NULL THEN '-'
            ELSE COALESCE(v.nombre, CONCAT('variante ', c.variante_id, ' (borrada)')) END AS variante,
       c.campo, c.valor_anterior, c.valor_nuevo
FROM cambios_catalogo c
LEFT JOIN usuarios u ON u.id = c.usuario_id
LEFT JOIN productos p ON p.id = c.producto_id
LEFT JOIN variantes v ON v.id = c.variante_id
ORDER BY c.id DESC
LIMIT 50;
```

Para un solo producto, agregar `WHERE c.producto_id = <ID>` antes del `ORDER BY`.
El id se busca por nombre: `SELECT id, nombre FROM productos WHERE nombre LIKE '%<parte del nombre>%';`

**Cómo leerlo:**

- `valor_anterior` vacío (`NULL`): es un alta (variante nueva).
- `valor_nuevo` vacío en `precio_anterior` o `peso_gramos`: se borró el valor.
- `activa` y `producto_activo` van como `true` o `false`.
- **«(borrado)»:** el producto, la variante o el usuario ya no existen. El registro
  sobrevive a propósito (no tiene claves foráneas); que algo aparezca borrado justo
  después de un cambio de precio merece una pregunta.

## 2. Cambios que no hizo la dueña

Se filtra por **la cuenta de la dueña**, no por el rol: un cambio hecho con otra
cuenta admin (o con una sesión de admin robada) también tiene que aparecer.

Su id, una sola vez: `SELECT id, nombre, rol FROM usuarios WHERE email = '<mail de la dueña>';`
Va en `<ID_DUENA>`.

```sql
SELECT c.id,
       c.creado_en - INTERVAL 3 HOUR AS hora_arg,
       COALESCE(u.nombre, CONCAT('usuario ', c.usuario_id, ' (borrado)')) AS quien,
       u.rol, c.producto_id, c.variante_id, c.campo, c.valor_anterior, c.valor_nuevo
FROM cambios_catalogo c
LEFT JOIN usuarios u ON u.id = c.usuario_id
WHERE c.usuario_id <> <ID_DUENA> OR u.id IS NULL
ORDER BY c.id DESC
LIMIT 100;
```

**Resultado esperado: 0 filas, o solo cambios que la dueña reconoce.** Hoy el
operador todavía puede cambiar precios (lo restringe el PR B con
`CATALOGO_PRECIOS`); hasta entonces, esta consulta es el control.

Un usuario borrado también aparece acá, aunque haya sido el de la dueña: si no
se sabe de quién era, no se puede decir que fue ella. Si la dueña pasa a usar otra
cuenta, hay que volver a buscar el id.

## 3. Precios que fueron y volvieron, y lo que se vendió en el medio

Es el patrón de alguien que baja un precio, compra o le hace comprar a otra persona,
y lo vuelve a poner como estaba. Busca, para cada cambio de precio, el **siguiente**
cambio de precio de la misma variante, y lo marca si volvió al valor de antes
dentro de los `<DIAS>` días (por ejemplo `7`).

```sql
SELECT ida.variante_id,
       COALESCE(v.nombre, '(borrada)') AS variante,
       ida.creado_en - INTERVAL 3 HOUR AS bajo_arg,
       vuelta.creado_en - INTERVAL 3 HOUR AS volvio_arg,
       ida.valor_anterior AS precio_normal,
       ida.valor_nuevo AS precio_en_el_medio,
       COALESCE(ui.nombre, CONCAT('usuario ', ida.usuario_id)) AS cambio_ida,
       COALESCE(uv.nombre, CONCAT('usuario ', vuelta.usuario_id)) AS cambio_vuelta,
       (SELECT COUNT(*)
          FROM pedido_items it
          JOIN pedidos pe ON pe.id = it.pedido_id
         WHERE it.variante_id = ida.variante_id
           AND pe.creado_en >= ida.creado_en
           AND pe.creado_en <= vuelta.creado_en) AS ventas_en_el_medio
FROM cambios_catalogo ida
JOIN cambios_catalogo vuelta
  ON vuelta.variante_id = ida.variante_id
 AND vuelta.campo = 'precio'
 AND vuelta.id = (SELECT MIN(s.id) FROM cambios_catalogo s
                   WHERE s.variante_id = ida.variante_id
                     AND s.campo = 'precio' AND s.id > ida.id)
LEFT JOIN variantes v ON v.id = ida.variante_id
LEFT JOIN usuarios ui ON ui.id = ida.usuario_id
LEFT JOIN usuarios uv ON uv.id = vuelta.usuario_id
WHERE ida.campo = 'precio'
  AND ida.valor_anterior IS NOT NULL
  AND vuelta.valor_nuevo = ida.valor_anterior
  AND vuelta.creado_en <= ida.creado_en + INTERVAL <DIAS> DAY
ORDER BY ida.id DESC
LIMIT 50;
```

Solo encuentra la ida y vuelta directa: si en el medio hubo otro cambio
(8500 → 5000 → 6000 → 8500), no aparece. Por eso el control principal es la
consulta 2; esta es para mirar con más detalle.

Una promoción de un fin de semana también aparece acá, y está bien: la pregunta es
si la dueña la reconoce. Si en una fila `ventas_en_el_medio` es mayor que 0 y la
dueña no reconoce el cambio, seguir con la consulta 4.

## 4. Las ventas de una variante entre dos horas

Con el `variante_id` y las dos horas **en UTC** (las de la consulta 3 sin restar,
o sumándoles 3 horas):

```sql
SELECT pe.numero,
       pe.creado_en - INTERVAL 3 HOUR AS hora_arg,
       pe.canal, pe.estado_pago, pe.estado_pedido,
       it.precio_unitario, it.cantidad
FROM pedido_items it
JOIN pedidos pe ON pe.id = it.pedido_id
WHERE it.variante_id = <VARIANTE_ID>
  AND pe.creado_en >= '<DESDE_UTC>'
  AND pe.creado_en <= '<HASTA_UTC>'
ORDER BY pe.creado_en;
```

Formato de las horas: `'2026-12-12 21:49:00'`. Con los números de pedido, la dueña
los revisa en el panel. Lo que se decida con esos pedidos (cancelar, cobrar la
diferencia, hablar con la clienta) se decide caso por caso, no desde acá.

## Qué no cubre

- **Alguien con acceso a la base puede borrar filas del registro.** El registro
  protege contra un mal uso del panel, no contra quien entra a Railway: quién tiene
  acceso a Railway importa tanto como el registro.
- **El stock no se registra.** Un faltante de stock no aparece acá.
- **Un cambio que no pasa por la API** (un `UPDATE` hecho a mano en Data) tampoco.
