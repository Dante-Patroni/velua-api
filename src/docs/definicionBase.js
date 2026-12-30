/**
 * @description Definicion base del contrato OpenAPI: info, servers, tags y
 * componentes reutilizables. Los `paths` NO viven aca: salen de los comentarios
 * `@openapi` de los archivos de rutas.
 *
 * Este archivo es la fuente de verdad de los esquemas. `docs/openapi.json` se
 * genera a partir de aca con `npm run openapi` y no se edita a mano.
 */
const { TRANSICIONES_PAGO, TRANSICIONES_PREPARACION } = require("../services/transicionesPedido");

const { AVANCES_PREPARACION, SEGUIMIENTO_VALIDO } = require("../services/PedidoEstadoService");

/**
 * Campos de venta comunes a la grilla y a la ficha. Definidos una vez para que
 * los dos esquemas no puedan contradecirse.
 */
const CAMPOS_VENTA = {
  disponibleDesde: {
    type: "string",
    format: "date",
    nullable: true,
    description:
      "Día desde el que se vende (AAAA-MM-DD, hora de Argentina). Null si no tiene fecha de lanzamiento.",
    example: "2026-11-05",
  },
  proximamente: {
    type: "boolean",
    description:
      "True si todavía no salió a la venta. Mostrar el aviso y no ofrecer agregar al carrito.",
  },
  diasRestantes: {
    type: "integer",
    nullable: true,
    minimum: 1,
    description:
      "Días que faltan. Null si no es próximamente o si la fecha no es válida. Lo calcula el servidor: no usar el reloj del navegador.",
    example: 19,
  },
};

/** Fecha de lanzamiento tal como la manda el panel, en el alta y en la edición. */
const FECHA_LANZAMIENTO_ENTRADA = {
  type: "string",
  format: "date",
  nullable: true,
  description:
    "Día de lanzamiento (AAAA-MM-DD, hora de Argentina). Hasta ese día el producto se muestra como Próximamente y no se puede comprar. Null o vacío la quita.",
  example: "2026-11-05",
};

/**
 * Campos de un pedido comunes a la lista y al detalle del panel. Definidos una
 * vez para que los dos esquemas no puedan contradecirse.
 */
const CAMPOS_PEDIDO_PANEL = {
  id: { type: "integer", example: 12 },
  numero: { type: "string", example: "VEL-4K7Q2X" },
  canal: {
    type: "string",
    enum: ["tienda", "panel"],
    description:
      "Por dónde entró: tienda (la clienta compró en la web) o panel (venta en persona). Sirve para mostrar u ocultar «Registrar cobro» y «Cambiar medio de pago»; quien decide es la API, que responde 409 PEDIDO_NO_PAGABLE si la venta no es del panel.",
  },
  creadoEn: { type: "string", format: "date-time" },
  clienteNombre: {
    type: "string",
    description: "Lo escribe la clienta: mostrarlo siempre como texto, nunca como HTML.",
    example: "Lucía Fernández",
  },
  total: { type: "string", description: "Cadena decimal. No operar en el frontend.", example: "23500.00" },
  medioPago: {
    type: "string",
    enum: ["mercadopago", "transferencia", "efectivo"],
    description: "efectivo: solo en ventas registradas desde el panel.",
  },
  estadoPago: { $ref: "#/components/schemas/EstadoPago" },
  estadoPedido: { $ref: "#/components/schemas/EstadoPedido" },
  metodoEntrega: {
    type: "string",
    enum: ["envio", "retiro", "en_mano"],
    description: "en_mano: solo en ventas registradas desde el panel.",
  },
  expiraEn: {
    type: "string",
    format: "date-time",
    nullable: true,
    description: "Hasta cuándo queda apartado el stock. Si venció lo dice estadoPago: no usar el reloj del navegador.",
  },
  avisoVencido: {
    type: "boolean",
    description:
      "true si la clienta avisó que transfirió, pasó el plazo del aviso (TRANSFERENCIA_AVISO_HORAS, 24 horas por defecto) y el pago no se confirmó ni se canceló: espera la decisión de la dueña. El job no cancela estos pedidos. Lo calcula la API: no usar el reloj del navegador.",
  },
  revisionPagoDesde: {
    type: "string",
    format: "date-time",
    nullable: true,
    description:
      "Desde cuándo un pago de Mercado Pago dejó el cobro en duda (devuelto, devuelto en parte, contracargo, disputa o un estado desconocido). Mientras no sea null, el pedido no se prepara ni se despacha: la dueña revisa y lo resuelve con POST /admin/pedidos/{id}/revision-pago/resolucion. Resolver no cambia el estado del pago.",
  },
  inconsistente: {
    type: "boolean",
    description:
      "true si algún ítem está mal guardado (un set sin nada elegido o un ítem común con elegidos). No se puede preparar, despachar, entregar ni cancelar: responde 409 PEDIDO_INCONSISTENTE. Lo calcula la API con los ítems del pedido; si el dato no se puede leer, vale true.",
  },
};

module.exports = {
  openapi: "3.0.3",
  info: {
    title: "API Velua",
    version: "1.0.0",
    description:
      'API de la tienda online de Velua, cosmetica natural artesanal.\n\nLos endpoints del catalogo son publicos. Los de administracion requieren sesion.\n\n**Convenciones**\n\n- Los importes viajan como cadena decimal ("12500.00"), nunca como numero. El frontend los formatea, no opera con ellos.\n- Los errores siguen el contrato `{ "error": "CODIGO_DOMINIO" }`. El texto legible lo arma el frontend a partir del codigo.\n- El listado de productos es liviano y la ficha es completa. Son dos endpoints con dos propositos distintos.',
  },
  servers: [
    {
      url: "http://localhost:3000/api/v1",
      description: "Desarrollo",
    },
    {
      url: "https://velua-api-production.up.railway.app/api/v1",
      description: "Produccion",
    },
  ],
  tags: [
    {
      name: "Catalogo",
      description: "Lectura publica de categorias y productos",
    },
    {
      name: "Sistema",
      description: "Estado del servicio",
    },
    {
      name: "Autenticacion",
      description: "Sesion del panel de administracion",
    },
    { name: "Admin - Categorias", description: "Gestion de categorias desde el panel" },
    { name: "Admin - Productos", description: "Gestion de productos y variantes desde el panel" },
    { name: "Admin - Imagenes", description: "Fotos de producto: subida, orden y borrado" },
    { name: "Carrito", description: "Cotizacion del carrito y zonas de envio" },
    { name: "Pedidos", description: "Creacion de pedidos y consulta publica de su estado" },
    { name: "Admin - Pedidos", description: "Consulta y gestión de pedidos desde el panel" },
    { name: "Admin - Ventas", description: "Ventas en persona registradas desde el panel" },
    { name: "Admin - Envios", description: "Cotización de envíos con el Correo desde el panel" },
  ],
  components: {
    parameters: {
      Pagina: {
        name: "pagina",
        in: "query",
        description: "Numero de pagina, empezando en 1.",
        required: false,
        schema: {
          type: "integer",
          minimum: 1,
          default: 1,
        },
      },
      IdRuta: {
        name: "id",
        in: "path",
        required: true,
        description: "Id del recurso.",
        schema: { type: "integer", minimum: 1 },
      },
      VarianteIdRuta: {
        name: "varianteId",
        in: "path",
        required: true,
        description: "Id de la variante dentro del producto.",
        schema: { type: "integer", minimum: 1 },
      },
      ImagenIdRuta: {
        name: "imagenId",
        in: "path",
        required: true,
        description: "Id de la imagen dentro del producto.",
        schema: { type: "integer", minimum: 1 },
      },
      Limite: {
        name: "limite",
        in: "query",
        description: "Cantidad de elementos por pagina.",
        required: false,
        schema: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 20,
        },
      },
    },
    securitySchemes: {
      cookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "velua_sesion",
      },
    },
    schemas: {
      Salud: {
        type: "object",
        properties: {
          estado: {
            type: "string",
            example: "ok",
          },
          version: {
            type: "string",
            example: "1.0.0",
          },
          entorno: {
            type: "string",
            example: "development",
          },
          baseDatos: {
            type: "string",
            enum: ["conectada", "desconectada"],
          },
        },
        required: ["estado", "version", "entorno", "baseDatos"],
      },
      Error: {
        type: "object",
        description:
          "Contrato unico de error. El frontend mapea el codigo a un texto legible segun el contexto donde aparece.",
        properties: {
          error: {
            type: "string",
            description: "Codigo de dominio estable.",
            example: "NO_ENCONTRADO",
          },
          details: {
            type: "object",
            description:
              "En DATOS_INVALIDOS, un mensaje por campo con error. Algunos 409 traen details propios, con su esquema en la ruta (por ejemplo, ErrorOperacionYaUsada).",
            additionalProperties: {
              type: "string",
            },
          },
        },
        required: ["error"],
      },
      ErrorOperacionYaUsada: {
        type: "object",
        description:
          "409 de pago-confirmado con el grupo de pedidos que usa el número de operación. OPERACION_YA_USADA: primer intento; para confirmar igual, se reenvía con pagoCompartido: true, pedidosVistos y sumaVista. GRUPO_CAMBIO: el grupo ya no es el que vio la dueña (se sumó o se fue un pedido, o cambió la suma); details trae el grupo actual, que hay que volver a revisar. Con GRUPO_CAMBIO, details.pedidos puede venir vacío: el número quedó libre y se confirma de nuevo sin pagoCompartido.",
        properties: {
          error: { type: "string", enum: ["OPERACION_YA_USADA", "GRUPO_CAMBIO"] },
          details: {
            type: "object",
            properties: {
              pedidos: {
                type: "array",
                description: "Los pedidos que ya usan el número, en orden de id.",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "integer", example: 41, description: "Para enlazar al detalle en el panel." },
                    numero: { type: "string", example: "VEL-4K7Q2X" },
                    total: { type: "string", example: "18500.00" },
                    estadoPago: {
                      type: "string",
                      enum: ["pendiente", "aprobado", "rechazado", "cancelado", "devuelto"],
                    },
                    estadoPedido: {
                      type: "string",
                      enum: ["nuevo", "en_preparacion", "enviado", "entregado", "cancelado"],
                    },
                  },
                  required: ["id", "numero", "total", "estadoPago", "estadoPedido"],
                },
              },
              sumaConEste: {
                type: "string",
                example: "31200.00",
                description:
                  "Suma de los totales de esos pedidos y del que se confirma. Los devueltos aparecen en la lista, pero no suman.",
              },
            },
            required: ["pedidos", "sumaConEste"],
          },
        },
        required: ["error", "details"],
      },
      Meta: {
        type: "object",
        properties: {
          pagina: {
            type: "integer",
            example: 1,
          },
          limite: {
            type: "integer",
            example: 20,
          },
          total: {
            type: "integer",
            description: "Total de elementos que cumplen el filtro, no de la pagina.",
            example: 47,
          },
        },
        required: ["pagina", "limite", "total"],
      },
      Categoria: {
        type: "object",
        properties: {
          id: {
            type: "integer",
            example: 3,
          },
          nombre: {
            type: "string",
            example: "Jabones",
          },
          slug: {
            type: "string",
            example: "jabones",
          },
          descripcion: {
            type: "string",
            nullable: true,
            example: "Jabones artesanales en frio",
          },
          imagenUrl: {
            type: "string",
            nullable: true,
            format: "uri",
          },
          padreId: {
            type: "integer",
            nullable: true,
            example: null,
          },
          hijas: {
            type: "array",
            description:
              "Solo en GET /categorias y solo en las de primer nivel: sus categorías hijas.",
            items: { $ref: "#/components/schemas/Categoria" },
          },
        },
        required: ["id", "nombre", "slug"],
      },
      Imagen: {
        type: "object",
        properties: {
          url: {
            type: "string",
            format: "uri",
          },
          alt: {
            type: "string",
            nullable: true,
          },
        },
        required: ["url"],
      },
      Variante: {
        type: "object",
        properties: {
          id: {
            type: "integer",
            example: 12,
          },
          nombre: {
            type: "string",
            description: "Tamano o presentacion.",
            example: "100 g",
          },
          sku: {
            type: "string",
            nullable: true,
            example: "JAB-CAL-100",
          },
          precio: {
            type: "string",
            description: "Cadena decimal. No operar en el frontend.",
            example: "12500.00",
          },
          precioAnterior: {
            type: "string",
            nullable: true,
            description:
              "Precio tachado. El badge de oferta se muestra SOLO si existe y es mayor que precio.",
            example: "15000.00",
          },
          hayStock: {
            type: "boolean",
            description:
              "Si la variante tiene unidades disponibles. En un set (H8-3): si se puede armar con lo que hay entre sus opciones, repitiendo; el stock propio del set no cuenta.",
          },
          esSet: {
            type: "boolean",
            description: "Si es un set: se compra eligiendo una opción por cada lugar de cada parte (elecciones).",
          },
          partes: {
            type: "array",
            description: "Solo en un set; en una variante común, vacío.",
            items: { $ref: "#/components/schemas/ParteSetPublica" },
          },
        },
        required: ["id", "nombre", "precio", "hayStock", "esSet", "partes"],
      },
      ParteSetPublica: {
        type: "object",
        description: "Una parte de un set: se eligen `cantidad` opciones de la lista (se pueden repetir).",
        required: ["id", "nombre", "cantidad", "opciones"],
        additionalProperties: false,
        properties: {
          id: { type: "integer", description: "El parteId de las elecciones.", example: 7 },
          nombre: { type: "string", example: "Jabones" },
          cantidad: { type: "integer", minimum: 1, maximum: 10, example: 2 },
          opciones: {
            type: "array",
            description:
              "Solo lo que se vende hoy: activo, publicado, de una categoría visible, ya a la venta y que no sea un set. Lo demás no aparece. Puede quedar vacía: entonces el set no se puede armar.",
            items: { $ref: "#/components/schemas/OpcionSetPublica" },
          },
        },
      },
      OpcionSetPublica: {
        type: "object",
        description: "Una opción de una parte. Dice si hay, nunca cuánto.",
        required: ["varianteId", "producto", "variante", "hayStock", "imagen"],
        additionalProperties: false,
        properties: {
          varianteId: { type: "integer", example: 12 },
          producto: { type: "string", example: "Jabón de lavanda" },
          variante: { type: "string", example: "100 g" },
          hayStock: { type: "boolean" },
          imagen: {
            allOf: [{ $ref: "#/components/schemas/Imagen" }],
            nullable: true,
            description:
              "Primera foto del producto de esta opción (la de menor orden). Null si no tiene fotos. El tamaño lo pide el frontend a Cloudinary.",
          },
        },
      },
      ComponentePedido: {
        type: "object",
        description: "Lo que se eligió en un set, congelado al vender: no cambia si después se cambia el set.",
        required: ["parte", "producto", "variante", "cantidadPorSet"],
        additionalProperties: false,
        properties: {
          parte: { type: "string", example: "Jabones" },
          producto: { type: "string", example: "Jabón de lavanda" },
          variante: { type: "string", example: "100 g" },
          cantidadPorSet: { type: "integer", minimum: 1, maximum: 10, example: 2 },
        },
      },
      ProductoListado: {
        type: "object",
        description:
          "Imagen principal: la primera segun su orden. Null si el producto todavia no tiene fotos.",
        properties: {
          id: {
            type: "integer",
            example: 7,
          },
          nombre: {
            type: "string",
            example: "Jabon Vegetal - Calendula y Karite",
          },
          slug: {
            type: "string",
            example: "jabon-calendula-karite",
          },
          descripcionCorta: {
            type: "string",
            nullable: true,
          },
          categoria: {
            $ref: "#/components/schemas/Categoria",
          },
          imagen: {
            allOf: [
              {
                $ref: "#/components/schemas/Imagen",
              },
            ],
            nullable: true,
            description:
              "Imagen principal, la de orden 0. Null si el producto todavia no tiene fotos.",
          },
          precioDesde: {
            type: "string",
            description: "Precio minimo entre las variantes activas.",
            example: "12500.00",
          },
          precioAnteriorDesde: {
            type: "string",
            nullable: true,
            description: "Precio anterior de la variante mas barata, si esta en oferta.",
          },
          hayStock: {
            type: "boolean",
            description: "True si al menos una variante activa tiene stock.",
          },
          destacado: {
            type: "boolean",
          },
          ...CAMPOS_VENTA,
        },
        required: [
          "id",
          "nombre",
          "slug",
          "categoria",
          "precioDesde",
          "hayStock",
          "destacado",
          "disponibleDesde",
          "proximamente",
          "diasRestantes",
        ],
      },
      ProductoDetalle: {
        type: "object",
        description: "Ficha completa del producto.",
        properties: {
          id: {
            type: "integer",
            example: 7,
          },
          nombre: {
            type: "string",
            example: "Jabon Vegetal - Calendula y Karite",
          },
          slug: {
            type: "string",
            example: "jabon-calendula-karite",
          },
          descripcionCorta: {
            type: "string",
            nullable: true,
          },
          descripcion: {
            type: "string",
            nullable: true,
          },
          ingredientes: {
            type: "string",
            nullable: true,
            description: "Listado tal como va en la etiqueta.",
          },
          modoUso: {
            type: "string",
            nullable: true,
          },
          destacado: {
            type: "boolean",
          },
          ...CAMPOS_VENTA,
          categoria: {
            $ref: "#/components/schemas/Categoria",
          },
          imagenes: {
            type: "array",
            description: "Todas las imagenes, ordenadas. La primera es la principal.",
            items: {
              $ref: "#/components/schemas/Imagen",
            },
          },
          variantes: {
            type: "array",
            description: "Variantes activas. Siempre hay al menos una.",
            items: {
              $ref: "#/components/schemas/Variante",
            },
            minItems: 1,
          },
        },
        required: [
          "id",
          "nombre",
          "slug",
          "categoria",
          "imagenes",
          "variantes",
          "destacado",
          "disponibleDesde",
          "proximamente",
          "diasRestantes",
        ],
      },
      LoginEntrada: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: {
            type: "string",
            format: "email",
            maxLength: 180,
            example: "duena@veluanature.com.ar",
          },
          password: { type: "string", minLength: 1, maxLength: 128 },
        },
      },
      Usuario: {
        type: "object",
        required: ["id", "nombre", "email", "rol", "permisos"],
        properties: {
          id: { type: "integer", example: 1 },
          nombre: { type: "string", example: "Dueña de la marca" },
          email: { type: "string", format: "email" },
          rol: { type: "string", enum: ["admin", "operador"] },
          permisos: {
            type: "array",
            items: { type: "string" },
            example: ["CATALOGO_VER", "CATALOGO_EDITAR"],
          },
        },
      },
      CambioContrasenaEntrada: {
        type: "object",
        required: ["contrasenaActual", "contrasenaNueva"],
        properties: {
          contrasenaActual: { type: "string", minLength: 1, maxLength: 128 },
          contrasenaNueva: {
            type: "string",
            minLength: 12,
            maxLength: 256,
            description:
              "Mínimo 12 caracteres y hasta 72 bytes. No puede ser una contraseña común ni contener el mail o el nombre de la marca. Sin reglas de mayúsculas ni símbolos.",
          },
        },
      },
      CategoriaAdmin: {
        type: "object",
        description: "Categoria vista desde el panel. Incluye las inactivas.",
        required: ["id", "nombre", "slug", "orden", "activa", "cantidadProductos"],
        properties: {
          id: { type: "integer", example: 5 },
          nombre: { type: "string", example: "L’Art du Savon" },
          slug: { type: "string", example: "art-du-savon" },
          descripcion: { type: "string", nullable: true },
          imagenUrl: { type: "string", format: "uri", nullable: true },
          padreId: {
            type: "integer",
            nullable: true,
            description: "Categoría padre. Null si es de primer nivel.",
          },
          cantidadHijas: {
            type: "integer",
            description: "Si es mayor que cero, la categoría no puede tener productos.",
            example: 0,
          },
          orden: { type: "integer", example: 2 },
          activa: { type: "boolean" },
          cantidadProductos: {
            type: "integer",
            description:
              "Productos activos de la categoria. Desactivarla los oculta a todos de la tienda.",
            example: 6,
          },
        },
      },
      CategoriaEntrada: {
        type: "object",
        required: ["nombre"],
        properties: {
          nombre: { type: "string", minLength: 1, maxLength: 80, example: "Shampoo Sólido" },
          slug: {
            type: "string",
            maxLength: 80,
            nullable: true,
            description:
              "Opcional. Si no viene se genera del nombre. Si viene y esta tomado, se rechaza.",
          },
          descripcion: { type: "string", maxLength: 300, nullable: true },
          imagenUrl: { type: "string", format: "uri", maxLength: 500, nullable: true },
          padreId: {
            type: "integer",
            nullable: true,
            description:
              "Categoría padre, que tiene que ser de primer nivel y sin productos. Null para el primer nivel.",
          },
        },
      },
      CategoriaCambios: {
        type: "object",
        description:
          "Solo se modifican los campos que vienen. Cambiar el nombre no cambia el slug.",
        properties: {
          nombre: { type: "string", minLength: 1, maxLength: 80 },
          slug: { type: "string", maxLength: 80, nullable: true },
          descripcion: { type: "string", maxLength: 300, nullable: true },
          imagenUrl: { type: "string", format: "uri", maxLength: 500, nullable: true },
          padreId: {
            type: "integer",
            nullable: true,
            description:
              "Categoría padre, que tiene que ser de primer nivel y sin productos. Null para el primer nivel.",
          },
        },
      },
      VarianteAdmin: {
        type: "object",
        description:
          "Variante vista desde el panel. A diferencia de la tienda, expone el stock real.",
        required: ["id", "nombre", "precio", "stock", "activa", "esSet"],
        properties: {
          id: { type: "integer", example: 10 },
          nombre: { type: "string", example: "100 g" },
          sku: { type: "string", nullable: true, example: "VEL-ECLAT-NOIR" },
          precio: { type: "string", description: "Cadena decimal.", example: "8500.00" },
          precioAnterior: { type: "string", nullable: true, example: "9900.00" },
          stock: { type: "integer", example: 12 },
          pesoGramos: { type: "integer", nullable: true, example: 100 },
          activa: { type: "boolean" },
          esSet: {
            type: "boolean",
            description:
              "Si es un set (tiene partes a elegir). Un set no puede ser opción de otro: el panel no lo ofrece.",
          },
        },
      },
      ImagenAdmin: {
        type: "object",
        required: ["id", "url", "orden"],
        properties: {
          id: { type: "integer", example: 3 },
          url: { type: "string", format: "uri" },
          alt: { type: "string", nullable: true },
          orden: { type: "integer", example: 0 },
        },
      },
      ProductoAdminFila: {
        type: "object",
        description: "Fila de la grilla del panel, con los totales resumidos.",
        required: [
          "id",
          "nombre",
          "slug",
          "activo",
          "destacado",
          "cantidadVariantes",
          "stockTotal",
          "cantidadImagenes",
        ],
        properties: {
          id: { type: "integer", example: 7 },
          nombre: { type: "string", example: "Éclat Noir" },
          slug: { type: "string", example: "eclat-noir" },
          descripcionCorta: { type: "string", nullable: true },
          activo: { type: "boolean" },
          destacado: { type: "boolean" },
          categoria: { $ref: "#/components/schemas/Categoria" },
          cantidadVariantes: { type: "integer", description: "Variantes activas.", example: 2 },
          precioDesde: { type: "string", nullable: true, example: "8500.00" },
          stockTotal: {
            type: "integer",
            description: "Suma del stock de las variantes activas.",
            example: 20,
          },
          cantidadImagenes: { type: "integer", example: 3 },
        },
      },
      ProductoAdmin: {
        type: "object",
        description: "Ficha completa del producto en el panel, con todas sus variantes e imagenes.",
        required: ["id", "nombre", "slug", "activo", "destacado", "variantes", "imagenes"],
        properties: {
          id: { type: "integer", example: 7 },
          nombre: { type: "string" },
          slug: { type: "string" },
          descripcionCorta: { type: "string", nullable: true },
          descripcion: { type: "string", nullable: true },
          ingredientes: { type: "string", nullable: true },
          modoUso: { type: "string", nullable: true },
          activo: { type: "boolean" },
          destacado: { type: "boolean" },
          disponibleDesde: CAMPOS_VENTA.disponibleDesde,
          categoria: { $ref: "#/components/schemas/Categoria" },
          variantes: {
            type: "array",
            description: "Todas, activas e inactivas.",
            items: { $ref: "#/components/schemas/VarianteAdmin" },
          },
          imagenes: {
            type: "array",
            items: { $ref: "#/components/schemas/ImagenAdmin" },
          },
        },
      },
      VarianteEntrada: {
        type: "object",
        required: ["nombre", "precio"],
        properties: {
          nombre: { type: "string", maxLength: 80, example: "100 g" },
          sku: { type: "string", maxLength: 60, nullable: true },
          precio: {
            oneOf: [{ type: "string" }, { type: "number" }],
            description: "Se acepta con punto o coma. Se guarda con dos decimales.",
            example: "8500",
          },
          precioAnterior: {
            oneOf: [{ type: "string" }, { type: "number" }],
            nullable: true,
            description:
              "Tiene que ser MAYOR que precio. Si fuera igual o menor, la oferta seria de cero por ciento.",
            example: "9900",
          },
          stock: { type: "integer", minimum: 0, default: 0 },
          pesoGramos: { type: "integer", minimum: 1, maximum: 5000, nullable: true },
        },
      },
      VarianteCambios: {
        type: "object",
        description: "Solo se modifican los campos que vienen.",
        properties: {
          nombre: { type: "string", maxLength: 80 },
          sku: { type: "string", maxLength: 60, nullable: true },
          precio: { oneOf: [{ type: "string" }, { type: "number" }] },
          precioAnterior: {
            oneOf: [{ type: "string" }, { type: "number" }],
            nullable: true,
            description: "En null quita la oferta.",
          },
          stock: { type: "integer", minimum: 0 },
          pesoGramos: { type: "integer", minimum: 1, maximum: 5000, nullable: true },
        },
      },
      ProductoEntrada: {
        type: "object",
        required: ["categoriaId", "nombre", "variantes"],
        properties: {
          categoriaId: { type: "integer", minimum: 1 },
          nombre: { type: "string", minLength: 1, maxLength: 140 },
          slug: {
            type: "string",
            maxLength: 160,
            nullable: true,
            description:
              "Opcional. Si no viene se genera del nombre. Si viene y esta tomado, se rechaza.",
          },
          descripcionCorta: { type: "string", maxLength: 300, nullable: true },
          descripcion: { type: "string", nullable: true },
          ingredientes: { type: "string", nullable: true },
          modoUso: { type: "string", nullable: true },
          destacado: { type: "boolean", default: false },
          disponibleDesde: FECHA_LANZAMIENTO_ENTRADA,
          variantes: {
            type: "array",
            minItems: 1,
            description: "Al menos una. El esquema no admite productos sin variantes.",
            items: { $ref: "#/components/schemas/VarianteEntrada" },
          },
        },
      },
      ProductoCambios: {
        type: "object",
        description:
          "Solo se modifican los campos que vienen. No toca las variantes. Un campo que no es de esta lista responde 400.",
        additionalProperties: false,
        properties: {
          categoriaId: { type: "integer", minimum: 1 },
          nombre: { type: "string", minLength: 1, maxLength: 140 },
          slug: { type: "string", maxLength: 160, nullable: true },
          descripcionCorta: { type: "string", maxLength: 300, nullable: true },
          descripcion: { type: "string", nullable: true },
          ingredientes: { type: "string", nullable: true },
          modoUso: { type: "string", nullable: true },
          destacado: { type: "boolean" },
          disponibleDesde: FECHA_LANZAMIENTO_ENTRADA,
        },
      },

      ZonaEnvio: {
        type: "object",
        required: ["id", "nombre", "costo"],
        properties: {
          id: { type: "integer", example: 2 },
          nombre: { type: "string", example: "Provincia de Córdoba" },
          costo: { type: "string", description: "Cadena decimal.", example: "6500.00" },
          demora: { type: "string", nullable: true, example: "2 a 4 días hábiles" },
        },
      },
      EnvioCorreoEntrada: {
        type: "object",
        description:
          "Envío por Correo (diseno-e1-tienda-correo.md). Claves exactas: a domicilio, tipo, provincia y cp; a sucursal, tipo, provincia y sucursal. Nunca un costo: el precio lo pide el servidor al Correo. Si no se puede cotizar, ENVIO_NO_DISPONIBLE con details.motivo: 503 si es del Correo o de la configuración (DESHABILITADO, CORREO_NO_DISPONIBLE, SIN_TARIFA); 422 si es del pedido (PESO_INVALIDO, NO_ENTRA, EXCEDE_LIMITES, SUCURSAL_INVALIDA).",
        required: ["tipo", "provincia"],
        properties: {
          tipo: { type: "string", enum: ["domicilio", "sucursal"] },
          provincia: {
            type: "string",
            enum: [..."ABCDEFGHJKLMNPQRSTUVWXYZ"],
            description: "Código de provincia del Correo (A Salta … Z Santa Cruz).",
          },
          cp: { type: "string", pattern: "^\\d{4}$", description: "Solo a domicilio.", example: "5000" },
          sucursal: {
            type: "string",
            pattern: "^[A-Z0-9]{1,10}$",
            description: "Solo a sucursal: un código de GET /envios/sucursales.",
          },
        },
      },
      SucursalCorreo: {
        type: "object",
        required: ["codigo", "nombre", "calle", "numero", "localidad"],
        properties: {
          codigo: { type: "string", example: "X0123" },
          nombre: { type: "string" },
          calle: { type: "string" },
          numero: { type: "string", nullable: true },
          localidad: { type: "string" },
        },
      },
      CotizacionEntrada: {
        type: "object",
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            description: "El carrito. Solo que y cuanto: los precios los pone el servidor.",
            items: {
              type: "object",
              required: ["varianteId", "cantidad"],
              properties: {
                varianteId: { type: "integer", minimum: 1 },
                cantidad: { type: "integer", minimum: 1, example: 2 },
                elecciones: { $ref: "#/components/schemas/EleccionesSet" },
              },
            },
          },
          zonaEnvioId: {
            type: "integer",
            nullable: true,
            description: "Sin zona, se cotiza como retiro en persona y el envio es cero.",
          },
          correo: { $ref: "#/components/schemas/EnvioCorreoEntrada" },
          medioPago: {
            type: "string",
            nullable: true,
            enum: ["transferencia", "mercadopago"],
            description: "El descuento por transferencia se aplica solo con ese medio.",
          },
        },
      },
      EleccionesSet: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        description:
          "Solo en un set (H8-2): una entrada por cada parte, con exactamente la cantidad que pide la parte, de la lista de esa parte. Se puede repetir un producto. El orden no importa. Dos líneas del mismo set con la misma elección son la misma línea (se rechazan); con elecciones distintas, son dos. En una variante común no va.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["parteId", "componentes"],
          properties: {
            parteId: { type: "integer", minimum: 1, example: 7 },
            componentes: {
              type: "array",
              minItems: 1,
              maxItems: 10,
              items: { type: "integer", minimum: 1 },
              example: [12, 12],
            },
          },
        },
      },
      ItemCotizado: {
        type: "object",
        required: ["varianteId", "cantidad", "precioUnitario", "subtotal", "imagen"],
        properties: {
          varianteId: { type: "integer" },
          productoNombre: { type: "string", example: "Éclat Noir" },
          productoSlug: { type: "string", nullable: true, example: "eclat-noir" },
          imagen: {
            allOf: [{ $ref: "#/components/schemas/Imagen" }],
            nullable: true,
            description:
              "Foto principal del producto, la de menor orden. Null si no tiene fotos. El tamaño lo pide el frontend a Cloudinary.",
          },
          varianteNombre: { type: "string", example: "100 g" },
          cantidad: {
            type: "integer",
            description: "Puede ser MENOR que la pedida si se ajusto por stock o por tope.",
            example: 2,
          },
          precioUnitario: { type: "string", example: "8500.00" },
          subtotal: { type: "string", example: "17000.00" },
          elecciones: {
            allOf: [{ $ref: "#/components/schemas/EleccionesSet" }],
            description: "Solo en un set: lo elegido, normalizado. Identifica la línea.",
          },
          componentes: {
            type: "array",
            description:
              "Solo en un set: lo que va adentro, por parte. Es lo que se congela en el pedido.",
            items: {
              type: "object",
              properties: {
                parteNombre: { type: "string", example: "Jabones" },
                varianteId: { type: "integer" },
                producto: { type: "string" },
                variante: { type: "string" },
                cantidadPorSet: { type: "integer", example: 2 },
              },
            },
          },
        },
      },
      AvisoCotizacion: {
        type: "object",
        description: "Algo que cambio respecto de lo que la persona tenia en el carrito.",
        required: ["varianteId", "motivo"],
        properties: {
          varianteId: { type: "integer" },
          motivo: {
            type: "string",
            enum: [
              "VARIANTE_INEXISTENTE",
              "VARIANTE_INACTIVA",
              "PRODUCTO_INACTIVO",
              "CATEGORIA_INACTIVA",
              "SET_SIN_ELECCION",
              "ELECCION_INVALIDA",
              "COMPONENTE_NO_DISPONIBLE",
              "PROXIMAMENTE",
              "SIN_STOCK",
              "AJUSTADO_POR_STOCK",
              "AJUSTADO_POR_TOPE",
            ],
            description:
              "Los nueve primeros sacan el producto del carrito. Sin sesión de panel, VARIANTE_INEXISTENTE, PRODUCTO_INACTIVO, CATEGORIA_INACTIVA y SET_SIN_ELECCION llegan como VARIANTE_INACTIVA y sin nombre. Sets: SET_SIN_ELECCION, la línea de un set no trae lo elegido; ELECCION_INVALIDA, lo elegido no corresponde al set (o el set cambió: hay que volver a elegir), o una variante común trae elecciones; COMPONENTE_NO_DISPONIBLE, algo elegido no se vende hoy. SIN_STOCK y los ajustes miran, en un set, el stock de lo elegido. Los dos ultimos reducen la cantidad: AJUSTADO_POR_STOCK es un limite fisico, AJUSTADO_POR_TOPE es comercial y conviene invitar a escribir por WhatsApp.",
          },
          producto: { type: "string", description: "Nombre, para poder nombrarlo en el aviso." },
          pedida: { type: "integer", description: "Cantidad que habia en el carrito." },
          disponible: { type: "integer", description: "Solo en AJUSTADO_POR_STOCK." },
          maximo: { type: "integer", description: "Solo en AJUSTADO_POR_TOPE." },
          disponibleDesde: {
            type: "string",
            format: "date",
            description: "Solo en PROXIMAMENTE. Día desde el que se puede comprar.",
          },
        },
      },
      TotalesCotizacion: {
        type: "object",
        description: "Todos como cadena decimal. El total ya viene redondeado al peso.",
        required: ["subtotal", "total"],
        properties: {
          subtotal: { type: "string", example: "36500.00" },
          descuentoCupon: { type: "string", example: "0.00" },
          ajusteMedioPago: {
            type: "string",
            description: "Descuento por el medio de pago. Se RESTA del subtotal.",
            example: "3650.00",
          },
          costoEnvio: { type: "string", example: "6500.00" },
          total: { type: "string", example: "39350.00" },
        },
      },
      DetalleEnvio: {
        type: "object",
        required: ["modo"],
        properties: {
          modo: {
            type: "string",
            enum: ["retiro", "envio", "correo"],
            description: "correo: envío por Correo (tipo, provincia, cp o sucursal y demora en días).",
          },
          zonaId: { type: "integer", nullable: true },
          tipo: { type: "string", enum: ["domicilio", "sucursal"], description: "Solo con modo correo." },
          provincia: { type: "string", description: "Solo con modo correo: la letra del Correo." },
          cp: { type: "string", nullable: true, description: "Solo con modo correo, a domicilio." },
          sucursal: { type: "string", nullable: true, description: "Solo con modo correo, a sucursal." },
          demoraMinDias: { type: "integer", description: "Solo con modo correo." },
          demoraMaxDias: { type: "integer", description: "Solo con modo correo." },
          nombre: { type: "string", nullable: true },
          demora: { type: "string", nullable: true },
          gratis: {
            type: "boolean",
            description: "Si se alcanzo el umbral DESPUES de aplicar los descuentos.",
          },
        },
      },
      Cotizacion: {
        type: "object",
        required: ["items", "avisos", "totales", "envio", "mediosPago"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/ItemCotizado" } },
          avisos: {
            type: "array",
            description: "Vacio si el carrito quedo tal como lo mandaron.",
            items: { $ref: "#/components/schemas/AvisoCotizacion" },
          },
          totales: { $ref: "#/components/schemas/TotalesCotizacion" },
          envio: { $ref: "#/components/schemas/DetalleEnvio" },
          mediosPago: {
            type: "object",
            description:
              "Qué medios se pueden usar hoy y el total con cada uno, calculado acá (con su descuento y su envío). El checkout ofrece solo los que vienen con disponible en true y muestra estos totales sin calcular nada.",
            required: ["mercadopago", "transferencia"],
            properties: {
              mercadopago: { $ref: "#/components/schemas/MedioPagoCotizado" },
              transferencia: { $ref: "#/components/schemas/MedioPagoCotizado" },
            },
          },
        },
      },
      MedioPagoCotizado: {
        type: "object",
        required: ["disponible", "total"],
        properties: {
          disponible: {
            type: "boolean",
            description:
              "False si el medio no está configurado en el servidor. No dice por qué: el motivo queda en el log.",
          },
          total: {
            type: "string",
            nullable: true,
            example: "32850.00",
            description: "Total con este medio, redondeado al peso. Null si no está disponible.",
          },
        },
      },

      PedidoEntrada: {
        type: "object",
        required: ["items", "cliente", "entrega", "medioPago", "totalEsperado"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            items: {
              type: "object",
              required: ["varianteId", "cantidad"],
              properties: {
                varianteId: { type: "integer", minimum: 1 },
                cantidad: { type: "integer", minimum: 1 },
                elecciones: { $ref: "#/components/schemas/EleccionesSet" },
              },
            },
          },
          cliente: {
            type: "object",
            required: ["nombre", "email", "telefono"],
            properties: {
              nombre: { type: "string", maxLength: 140, example: "Lucía Fernández" },
              email: { type: "string", format: "email", maxLength: 180 },
              telefono: { type: "string", maxLength: 40, example: "358 412-3344" },
              documento: { type: "string", nullable: true, maxLength: 20 },
            },
          },
          entrega: {
            type: "object",
            required: ["metodo"],
            description:
              "Con envio, zonaEnvioId y la direccion completa son obligatorios. Con correo, entrega.correo; a domicilio, la direccion sin provincia ni cp (van en entrega.correo); a sucursal, sin direccion.",
            properties: {
              metodo: { type: "string", enum: ["envio", "retiro", "correo"] },
              zonaEnvioId: { type: "integer", nullable: true },
              correo: { $ref: "#/components/schemas/EnvioCorreoEntrada" },
              direccion: {
                type: "object",
                nullable: true,
                properties: {
                  calle: { type: "string", maxLength: 180 },
                  numero: { type: "string", maxLength: 20 },
                  extra: {
                    type: "string",
                    nullable: true,
                    maxLength: 120,
                    example: "Piso 2, depto B",
                  },
                  ciudad: { type: "string", maxLength: 120 },
                  provincia: { type: "string", maxLength: 80 },
                  cp: { type: "string", maxLength: 20 },
                },
              },
            },
          },
          medioPago: { type: "string", enum: ["mercadopago", "transferencia"] },
          totalEsperado: {
            type: "string",
            description:
              "El total que la clienta vio en pantalla. Si no coincide con el real, se rechaza con TOTAL_CAMBIO.",
            example: "23500.00",
          },
          notas: { type: "string", nullable: true, maxLength: 500 },
          consentimientoMeta: {
            type: "boolean",
            description:
              "Elección del aviso de privacidad: si la clienta acepta que se le informe la compra a Meta. Ausente = false. Solo un booleano: otro tipo es 400.",
          },
          versionPrivacidad: {
            type: "string",
            example: "2",
            description:
              "Versión del texto de privacidad que vio. Si no es una versión publicada, el consentimiento se guarda como false (la compra sigue igual).",
          },
        },
      },
      PedidoCreado: {
        type: "object",
        required: ["numero", "estadoPago", "medioPago", "total", "expiraEn"],
        properties: {
          numero: { type: "string", example: "VEL-4K7Q2X" },
          estadoPago: { type: "string", example: "pendiente" },
          medioPago: { type: "string", enum: ["mercadopago", "transferencia"] },
          total: { type: "string", example: "23500.00" },
          expiraEn: {
            type: "string",
            format: "date-time",
            description: "Hasta cuando queda apartado el stock si no se paga.",
          },
          urlPago: {
            type: "string",
            nullable: true,
            description:
              "Solo con Mercado Pago. Link al que se redirige a la clienta. Null si Mercado Pago no respondió: se reintenta con POST /pedidos/{numero}/pago.",
          },
        },
      },
      PagoIniciado: {
        type: "object",
        required: ["numero", "urlPago"],
        properties: {
          numero: { type: "string", example: "VEL-4K7Q2X" },
          urlPago: { type: "string", description: "Link de pago de Mercado Pago." },
        },
      },
      AvisoTransferencia: {
        type: "object",
        description: "Respuesta de \"Ya transferí\". Es la misma en el primer aviso y en los siguientes.",
        required: ["numero", "comprobanteInformado"],
        properties: {
          numero: { type: "string", example: "VEL-4K7Q2X" },
          comprobanteInformado: { type: "boolean", enum: [true] },
        },
      },      
      PedidoPublico: {
        type: "object",
        description: "Estado de un pedido sin ningun dato personal.",
        properties: {
          numero: { type: "string", example: "VEL-4K7Q2X" },
          estadoPago: {
            type: "string",
            enum: ["pendiente", "aprobado", "rechazado", "devuelto", "cancelado"],
          },
          estadoPedido: {
            type: "string",
            enum: ["nuevo", "en_preparacion", "enviado", "entregado", "cancelado"],
          },
          medioPago: {
            type: "string",
            enum: ["mercadopago", "transferencia", "efectivo"],
            description: "efectivo: solo en ventas registradas desde el panel.",
          },
          metodoEntrega: {
            type: "string",
            enum: ["envio", "retiro", "en_mano"],
            description: "en_mano: solo en ventas registradas desde el panel.",
          },
          expiraEn: { type: "string", format: "date-time", nullable: true },
          comprobanteInformado: { type: "boolean" },
          seguimiento: { type: "string", nullable: true },
          creadoEn: { type: "string", format: "date-time" },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["producto", "variante", "cantidad", "precioUnitario", "subtotal", "esSet", "componentes"],
              additionalProperties: false,
              properties: {
                producto: { type: "string" },
                variante: { type: "string" },
                cantidad: { type: "integer" },
                precioUnitario: { type: "string" },
                subtotal: { type: "string" },
                esSet: { type: "boolean" },
                componentes: {
                  type: "array",
                  description: "Lo elegido en un set, en el orden de sus partes (lista plana: `parte` dice de cuál). En un ítem común, vacío.",
                  items: { $ref: "#/components/schemas/ComponentePedido" },
                },
              },
            },
          },
          totales: { $ref: "#/components/schemas/TotalesCotizacion" },
          transferencia: {
            type: "object",
            nullable: true,
            description:
              "Datos para transferir. Solo mientras haya que pagar: pedido por transferencia, pago pendiente o rechazado, reserva vigente (o vencida con aviso) y transferencia habilitada. En cualquier otro caso, null.",
            required: ["alias", "cbu", "titular", "monto"],
            properties: {
              alias: { type: "string", example: "velua.prueba.mp" },
              cbu: { type: "string", pattern: "^\\d{22}$", example: "0000000000000000000000" },
              titular: { type: "string", example: "Tienda de Prueba" },
              monto: {
                type: "string",
                description: "Total del pedido, con el descuento ya aplicado.",
                example: "23500.00",
              },
            },
          },  
        },
      },
      EstadoPago: {
        type: "string",
        description: "Sale de TRANSICIONES_PAGO: es la misma lista que valida la API.",
        enum: Object.keys(TRANSICIONES_PAGO),
      },
      EstadoPedido: {
        type: "string",
        description: "Sale de TRANSICIONES_PREPARACION: es la misma lista que valida la API.",
        enum: Object.keys(TRANSICIONES_PREPARACION),
      },
      PedidoAdminFila: {
        type: "object",
        description: "Fila de la lista de pedidos del panel. Sin contacto ni dirección: van en el detalle.",
        required: Object.keys(CAMPOS_PEDIDO_PANEL),
        properties: CAMPOS_PEDIDO_PANEL,
      },
      PedidoAdminDetalle: {
        type: "object",
        description:
          "Detalle de un pedido en el panel. No incluye datos internos del procesador de pagos. Lo que escribe la clienta (nombre, dirección, notas) se muestra siempre como texto.",
        required: [
          ...Object.keys(CAMPOS_PEDIDO_PANEL),
          "cliente",
          "entrega",
          "totales",
          "pago",
          "notasCliente",
          "notasInternas",
          "items",
          "eventos",
        ],
        properties: {
          ...CAMPOS_PEDIDO_PANEL,
          cliente: {
            type: "object",
            required: ["nombre", "email", "telefono", "documento"],
            properties: {
              nombre: { type: "string" },
              email: {
                type: "string",
                format: "email",
                nullable: true,
                description: "Null en una venta del panel sin email: mostrar \"Sin email\".",
              },
              telefono: { type: "string" },
              documento: { type: "string", nullable: true },
            },
          },
          entrega: {
            type: "object",
            required: ["metodo", "zona", "correo", "direccion", "seguimiento"],
            properties: {
              metodo: { type: "string", enum: ["envio", "retiro", "en_mano"] },
              zona: {
                type: "string",
                nullable: true,
                description: "Nombre de la zona. Null si es para retirar o en mano.",
              },
              correo: {
                type: "object",
                nullable: true,
                description:
                  "Solo en los envíos por Correo (metodo envio, sin zona). A sucursal, el código para cargarlo en MiCorreo; la dirección trae solo la provincia (letra del Correo) y el CP de la sucursal.",
                required: ["tipo", "sucursal"],
                properties: {
                  tipo: { type: "string", enum: ["domicilio", "sucursal"] },
                  sucursal: { type: "string", nullable: true, example: "X0123" },
                },
              },
              direccion: {
                type: "object",
                nullable: true,
                description:
                  "Null si es para retirar o en mano. La base no exige cada campo: mostrar un guion si alguno falta.",
                required: ["calle", "numero", "extra", "ciudad", "provincia", "cp"],
                properties: {
                  calle: { type: "string", nullable: true },
                  numero: { type: "string", nullable: true },
                  extra: { type: "string", nullable: true },
                  ciudad: { type: "string", nullable: true },
                  provincia: { type: "string", nullable: true },
                  cp: { type: "string", nullable: true },
                },
              },
              seguimiento: { type: "string", nullable: true },
            },
          },
          totales: {
            type: "object",
            description: "Todos como cadena decimal. No operar en el frontend.",
            required: ["subtotal", "descuentoCupon", "ajusteMedioPago", "costoEnvio", "total"],
            properties: {
              subtotal: { type: "string", example: "36500.00" },
              descuentoCupon: { type: "string", example: "0.00" },
              ajusteMedioPago: {
                type: "string",
                description: "Descuento por medio de pago. Se RESTA del subtotal.",
                example: "3650.00",
              },
              costoEnvio: { type: "string", example: "6500.00" },
              total: { type: "string", example: "39350.00" },
            },
          },
          pago: {
            type: "object",
            required: ["pagoId", "metodo", "comprobanteInformadoEn", "tieneLinkMercadoPago"],
            properties: {
              pagoId: { type: "string", nullable: true, description: "Id del pago en Mercado Pago." },
              metodo: { type: "string", nullable: true },
              comprobanteInformadoEn: {
                type: "string",
                format: "date-time",
                nullable: true,
                description: "Cuándo la clienta avisó que transfirió.",
              },
              tieneLinkMercadoPago: {
                type: "boolean",
                description:
                  "True si alguna vez se creó un link de pago de Mercado Pago. Un pedido así no se cancela a mano (PAGO_EN_CURSO): lo cancela el job, que consulta a Mercado Pago. Sirve para deshabilitar el botón y explicar por qué; la API rechaza igual.",
              },
            },
          },
          notasCliente: { type: "string", nullable: true },
          notasInternas: { type: "string", nullable: true },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["producto", "variante", "sku", "precioUnitario", "cantidad", "subtotal", "esSet", "inconsistente", "componentes"],
              additionalProperties: false,
              properties: {
                producto: { type: "string" },
                variante: { type: "string" },
                sku: { type: "string", nullable: true },
                precioUnitario: { type: "string" },
                cantidad: { type: "integer" },
                subtotal: { type: "string" },
                esSet: { type: "boolean" },
                inconsistente: {
                  type: "boolean",
                  description:
                    "true si es un set sin nada elegido o un ítem común con elegidos: el pedido está mal guardado. Revisalo antes de armar; prepararlo, despacharlo, entregarlo o cancelarlo responde 409 PEDIDO_INCONSISTENTE.",
                },
                componentes: {
                  type: "array",
                  description: "Lo elegido en un set, congelado, en el orden de sus partes. En un ítem común, vacío.",
                  items: {
                    type: "object",
                    required: ["parte", "varianteId", "producto", "variante", "cantidadPorSet"],
                    additionalProperties: false,
                    properties: {
                      parte: { type: "string" },
                      varianteId: { type: "integer" },
                      producto: { type: "string" },
                      variante: { type: "string" },
                      cantidadPorSet: { type: "integer", minimum: 1, maximum: 10 },
                    },
                  },
                },
              },
            },
          },
          eventos: {
            type: "array",
            items: {
              type: "object",
              required: ["campo", "estadoAnterior", "estadoNuevo", "origen", "usuarioId", "detalle", "creadoEn"],
              properties: {
                campo: { type: "string", enum: ["pago", "preparacion", "aviso"] },
                estadoAnterior: { type: "string", nullable: true },
                estadoNuevo: { type: "string" },
                origen: { type: "string", enum: ["checkout", "webhook", "job", "panel", "cliente"] },
                usuarioId: { type: "integer", nullable: true },
                detalle: { type: "string", nullable: true },
                creadoEn: { type: "string", format: "date-time" },
              },
            },
          },
        },
      },
      PreparacionEntrada: {
        type: "object",
        required: ["estado"],
        properties: {
          estado: {
            type: "string",
            enum: [...AVANCES_PREPARACION],
            description:
              "Sale de AVANCES_PREPARACION: la misma lista que valida la API. Cancelar tiene su propia ruta.",
          },
          seguimiento: {
            type: "string",
            pattern: SEGUIMIENTO_VALIDO.source,
            description:
              "Código del correo. Obligatorio para pasar a enviado si el método es envío. En un retiro no se guarda.",
            example: "AR123456789",
          },
        },
      },
      PreparacionResultado: {
        type: "object",
        required: ["cambiado", "numero"],
        properties: {
          cambiado: {
            type: "boolean",
            description: "False si el pedido ya estaba en ese estado: un doble clic no es un error.",
          },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: { type: "string", enum: ["YA_REGISTRADO"], description: "Solo cuando cambiado es false." },
        },
      },
      CancelacionEntrada: {
        type: "object",
        required: ["motivo"],
        properties: {
          motivo: {
            type: "string",
            minLength: 5,
            maxLength: 500,
            description:
              "Nota interna para el historial, sin contar los espacios de los extremos. No se le manda a la clienta.",
            example: "La clienta pidió cancelar por WhatsApp",
          },
          confirmaSinPago: {
            type: "boolean",
            default: false,
            description:
              'Obligatorio en true si la clienta informó una transferencia: confirma que se revisó el banco y el dinero no llegó. Solo vale el booleano, no el texto "true".',
          },
        },
      },
      CambioMedioEntrada: {
        type: "object",
        required: ["medioPago"],
        properties: {
          medioPago: {
            type: "string",
            enum: ["efectivo", "transferencia"],
            description: "Medio nuevo. Nunca Mercado Pago.",
          },
          confirmaSinPago: {
            type: "boolean",
            default: false,
            description:
              'Obligatorio en true al sacar de transferencia una venta en la que la compradora avisó: confirma que se revisó el banco y el dinero no llegó. Al volver a transferencia no se pide. Solo vale el booleano, no el texto "true".',
          },
        },
      },
      CambioMedioResultado: {
        type: "object",
        required: ["cambiado", "numero"],
        properties: {
          cambiado: { type: "boolean", description: "False si la venta ya tenía ese medio." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: {
            type: "string",
            enum: ["MISMO_MEDIO"],
            description: "Solo cuando cambiado es false.",
          },
        },
      },
      CobroEfectivoEntrada: {
        type: "object",
        required: ["cobroConfirmado", "totalVisto"],
        properties: {
          cobroConfirmado: {
            type: "boolean",
            enum: [true],
            description:
              "La vendedora afirma que cobró el total en efectivo. Solo vale el booleano true.",
          },
          totalVisto: {
            type: "string",
            pattern: "^\\d{1,10}\\.\\d{2}$",
            description:
              "El total que vio la vendedora en el botón. Tiene que coincidir con el del pedido.",
            example: "7650.00",
          },
        },
      },
      CobroEfectivoResultado: {
        type: "object",
        required: ["registrado", "numero"],
        properties: {
          registrado: { type: "boolean", description: "False si ya estaba cobrada." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: {
            type: "string",
            enum: ["YA_COBRADO"],
            description: "Solo cuando registrado es false.",
          },
        },
      },
      AvisoRegistrado: {
        type: "object",
        required: ["registrado", "numero"],
        properties: {
          registrado: { type: "boolean", description: "False si ya estaba avisado." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: { type: "string", enum: ["YA_INFORMADO"], description: "Solo cuando registrado es false." },
        },
      },
      ConfirmacionPagoEntrada: {
        type: "object",
        required: ["verificadoEnBanco", "numeroOperacion"],
        properties: {
          verificadoEnBanco: {
            type: "boolean",
            enum: [true],
            description: "La dueña afirma que vio el dinero en el banco. Solo vale el booleano true.",
          },
          numeroOperacion: {
            type: "string",
            maxLength: 60,
            description:
              "Número de operación del banco, tal como lo muestra la app. Sin espacios, guiones ni puntos tiene que tener de 4 a 40 letras o números ASCII (otro carácter se rechaza, no se saca). La API lo guarda en mayúsculas y sin ceros a la izquierda (000123 es 123). Si otros pedidos ya lo usan, hace falta pagoCompartido.",
            example: "0012-3456-789",
          },
          pagoCompartido: {
            type: "boolean",
            enum: [true],
            description:
              "Solo en el segundo intento, después de un 409 OPERACION_YA_USADA: la dueña vio los otros pedidos que usan el número y afirma que la transferencia cubre también este. Solo vale el booleano true. Va con pedidosVistos y sumaVista.",
          },
          pedidosVistos: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            uniqueItems: true,
            items: { type: "integer", minimum: 1 },
            description:
              "Obligatorio con pagoCompartido y prohibido sin él: los id de details.pedidos del 409 que vio la dueña. Si el grupo actual no es ese conjunto, 409 GRUPO_CAMBIO.",
            example: [41],
          },
          sumaVista: {
            type: "string",
            pattern: "^\\d{1,10}\\.\\d{2}$",
            description:
              "Obligatorio con pagoCompartido y prohibido sin él: la details.sumaConEste del 409 que vio la dueña, tal como vino. Si la suma actual es otra, 409 GRUPO_CAMBIO.",
            example: "31200.00",
          },
        },
      },
      ConfirmacionPagoResultado: {
        type: "object",
        required: ["confirmado", "numero"],
        properties: {
          confirmado: { type: "boolean", description: "False si ya estaba confirmado." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: { type: "string", enum: ["YA_CONFIRMADO"], description: "Solo cuando confirmado es false." },
          compartidaCon: {
            type: "array",
            items: { type: "string", example: "VEL-4K7Q2X" },
            description: "Solo en un pago compartido: los otros pedidos que usan el mismo número de operación.",
          },
        },
      },      
      VentaPanelEntrada: {
        type: "object",
        required: ["items", "cliente", "entrega", "medioPago", "totalEsperado"],
        description:
          "No lleva precio ni usuario: el total lo calcula la API y el usuario sale de la sesión.",
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            description: "Sin variantes repetidas: una línea por variante.",
            items: {
              type: "object",
              required: ["varianteId", "cantidad"],
              properties: {
                varianteId: { type: "integer", minimum: 1 },
                cantidad: { type: "integer", minimum: 1 },
                elecciones: { $ref: "#/components/schemas/EleccionesSet" },
              },
            },
          },
          cliente: {
            type: "object",
            required: ["nombre", "telefono"],
            properties: {
              nombre: { type: "string", minLength: 2, maxLength: 140, example: "Lucía Fernández" },
              telefono: { type: "string", minLength: 6, maxLength: 40, example: "358 412-3344" },
              email: {
                type: "string",
                format: "email",
                nullable: true,
                maxLength: 180,
                description: "Opcional. Sin email no se manda ningún mail.",
              },
              documento: { type: "string", nullable: true, maxLength: 20 },
            },
          },
          entrega: {
            type: "object",
            required: ["metodo"],
            description:
              "Con envio, zonaEnvioId y la direccion completa son obligatorios. Con retiro o en_mano, mandar una zona o una direccion es un error.",
            properties: {
              metodo: { type: "string", enum: ["envio", "retiro", "en_mano"] },
              zonaEnvioId: { type: "integer", nullable: true },
              direccion: {
                type: "object",
                nullable: true,
                properties: {
                  calle: { type: "string", maxLength: 180 },
                  numero: { type: "string", maxLength: 20 },
                  extra: { type: "string", nullable: true, maxLength: 120 },
                  ciudad: { type: "string", maxLength: 120 },
                  provincia: { type: "string", maxLength: 80 },
                  cp: { type: "string", maxLength: 20 },
                },
              },
            },
          },
          medioPago: { type: "string", enum: ["efectivo", "transferencia"] },
          cobradoEnEfectivo: {
            type: "boolean",
            description:
              "Solo los booleanos true o false. Con true (solo con efectivo), el pago nace aprobado. Sin el campo o con false, queda pendiente.",
          },
          totalEsperado: {
            type: "string",
            description:
              "El total que mostró la cotización. Si no coincide con el real, se rechaza con TOTAL_CAMBIO.",
            example: "15300.00",
          },
          notas: { type: "string", nullable: true, maxLength: 500 },
        },
      },
      VentaCotizacionEntrada: {
        type: "object",
        required: ["items", "entrega"],
        description:
          "El carrito de la venta, con la misma forma que en POST /admin/ventas. No lleva precio: lo calcula la API.",
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            description: "Sin variantes repetidas: una línea por variante.",
            items: {
              type: "object",
              required: ["varianteId", "cantidad"],
              properties: {
                varianteId: { type: "integer", minimum: 1 },
                cantidad: { type: "integer", minimum: 1 },
                elecciones: { $ref: "#/components/schemas/EleccionesSet" },
              },
            },
          },
          entrega: {
            type: "object",
            required: ["metodo"],
            description:
              "Con envio, zonaEnvioId es obligatorio. Con retiro o en_mano, mandar una zona es un error.",
            properties: {
              metodo: { type: "string", enum: ["envio", "retiro", "en_mano"] },
              zonaEnvioId: { type: "integer", nullable: true },
            },
          },
          medioPago: {
            type: "string",
            enum: ["efectivo", "transferencia"],
            nullable: true,
            description: "Opcional. Sin él, mediosPago trae el total de cada medio.",
          },
        },
      },
      VentaCotizacion: {
        type: "object",
        required: ["items", "avisos", "totales", "envio", "mediosPago"],
        properties: {
          items: { type: "array", items: { $ref: "#/components/schemas/ItemCotizado" } },
          avisos: {
            type: "array",
            description: "Vacío si el carrito quedó tal como lo mandaron.",
            items: { $ref: "#/components/schemas/AvisoCotizacion" },
          },
          totales: { $ref: "#/components/schemas/TotalesCotizacion" },
          envio: { $ref: "#/components/schemas/DetalleEnvio" },
          mediosPago: {
            type: "object",
            description:
              "El total de cada medio del panel, calculado acá con su descuento y su envío. El panel manda como totalEsperado el del medio elegido.",
            required: ["efectivo", "transferencia"],
            properties: {
              efectivo: { $ref: "#/components/schemas/MedioPagoCotizado" },
              transferencia: { $ref: "#/components/schemas/MedioPagoCotizado" },
            },
          },
        },
      },
      VentaPanelResultado: {
        type: "object",
        required: ["id", "numero", "total", "estadoPago", "medioPago"],
        properties: {
          id: { type: "integer", example: 42 },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          total: { type: "string", example: "15300.00" },
          estadoPago: {
            type: "string",
            description: "En un reintento, el estado actual del pedido.",
            example: "aprobado",
          },
          medioPago: { type: "string", enum: ["efectivo", "transferencia"] },
        },
      },
      ResolucionRevisionEntrada: {
        type: "object",
        required: ["motivo"],
        properties: {
          motivo: {
            type: "string",
            minLength: 5,
            maxLength: 500,
            description:
              "Qué se verificó en Mercado Pago, para el historial, sin contar los espacios de los extremos. No se le manda a la clienta.",
            example: "La devolución fue del pago duplicado; el pago del pedido sigue acreditado",
          },
        },
      },
      ResolucionRevisionResultado: {
        type: "object",
        required: ["resuelto", "numero"],
        properties: {
          resuelto: { type: "boolean", description: "False si el pedido no tenía una revisión pendiente." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: { type: "string", enum: ["SIN_REVISION"], description: "Solo cuando resuelto es false." },
        },
      },
      CancelacionResultado: {
        type: "object",
        required: ["cancelado", "numero"],
        properties: {
          cancelado: { type: "boolean", description: "False si ya estaba cancelado." },
          numero: { type: "string", example: "VEL-4K7Q2X" },
          motivo: { type: "string", enum: ["YA_CANCELADO"], description: "Solo cuando cancelado es false." },
        },
      },
    },
    responses: {
      DatosInvalidos: {
        description: "Datos invalidos. details trae un mensaje por campo.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: "DATOS_INVALIDOS", details: { nombre: "El nombre es obligatorio" } },
          },
        },
      },
      NoAutorizado: {
        description: "Sin sesion, token invalido o expirado.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: "NO_AUTORIZADO" },
          },
        },
      },
      SinPermiso: {
        description: "La sesion es valida pero el rol no tiene el permiso requerido.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: "SIN_PERMISO" },
          },
        },
      },
      NoEncontrado: {
        description: "No existe un recurso con ese id.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: "NO_ENCONTRADO" },
          },
        },
      },
      Conflicto: {
        description: "El slug ya esta en uso.",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: { error: "CONFLICTO_DE_DATOS" },
          },
        },
      },
    },
  },
};
