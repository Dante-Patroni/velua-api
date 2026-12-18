const express = require("express");

const db = require("../models");
const SequelizeComboRepository = require("../repositories/sequelize/SequelizeComboRepository");
const { ComboAdminService } = require("../services/catalogo/ComboAdminService");
const ComboAdminController = require("../controllers/ComboAdminController");
const { proteger } = require("../middlewares/proteger");
const { validarVerCombo, validarGuardarCombo } = require("../validators/combo");
const { PERMISOS } = require("../config/permisos");

const router = express.Router();

const controller = new ComboAdminController(
  new ComboAdminService(new SequelizeComboRepository(db))
);

/**
 * @openapi
 * components:
 *   schemas:
 *     OpcionCombo:
 *       type: object
 *       required: [varianteId, producto, variante, stock, vendible]
 *       properties:
 *         varianteId: { type: integer }
 *         producto: { type: string, nullable: true }
 *         variante: { type: string, nullable: true }
 *         stock: { type: integer, description: Solo en el panel. En lo público va hayStock (K5). }
 *         vendible:
 *           type: boolean
 *           description: Activa, con el producto publicado y la categoría visible, y no es un set.
 *     ParteCombo:
 *       type: object
 *       required: [id, nombre, cantidad, opciones]
 *       properties:
 *         id:
 *           type: integer
 *           description: Cambia cada vez que se guarda la configuración.
 *         nombre: { type: string, example: Elegí 2 jabones }
 *         cantidad: { type: integer, minimum: 1, maximum: 10 }
 *         opciones:
 *           type: array
 *           items: { $ref: '#/components/schemas/OpcionCombo' }
 *     Combo:
 *       type: object
 *       required: [varianteId, esSet, disponible, partes, ofrecidaPor, avisos]
 *       properties:
 *         varianteId: { type: integer }
 *         esSet:
 *           type: boolean
 *           description: true si tiene al menos una parte a elegir.
 *         disponible:
 *           type: boolean
 *           description: >
 *             Informativo: cada parte tiene stock suficiente entre lo que se vende.
 *             Al vender, el cotizador vuelve a mirar el stock de lo elegido.
 *         partes:
 *           type: array
 *           items: { $ref: '#/components/schemas/ParteCombo' }
 *         ofrecidaPor:
 *           type: array
 *           description: Sets en cuya lista está esta variante. Si hay alguno, no puede ser un set.
 *           items:
 *             type: object
 *             properties:
 *               varianteId: { type: integer }
 *               producto: { type: string, nullable: true }
 *               variante: { type: string, nullable: true }
 *         avisos:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               parteId: { type: integer }
 *               codigo:
 *                 type: string
 *                 enum: [PARTE_SIN_STOCK_SUFICIENTE, OPCION_NO_SE_VENDE]
 *     ComboGuardado:
 *       description: La configuración guardada, y qué más cambió al guardarla.
 *       allOf:
 *         - $ref: '#/components/schemas/Combo'
 *         - type: object
 *           required: [varianteDesactivada, productoDespublicado]
 *           properties:
 *             varianteDesactivada:
 *               type: boolean
 *               description: true si la variante dejó de ser set y quedó inactiva (su stock no se usó mientras fue set).
 *             productoDespublicado:
 *               type: boolean
 *               description: true si además era la última presentación activa y el producto se despublicó.
 *
 * /admin/productos/{id}/variantes/{varianteId}/combo:
 *   get:
 *     tags: [Admin - Productos]
 *     summary: Ver la configuración de un set
 *     description: >
 *       Las partes a elegir y la lista de cada una, con el stock y si se vende hoy.
 *       Una variante sin partes no es un set (esSet false, partes vacío).
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *       - $ref: '#/components/parameters/VarianteIdRuta'
 *     responses:
 *       200:
 *         description: Configuración del set
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Combo'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         description: No existe la variante, o no es de ese producto
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *   put:
 *     tags: [Admin - Productos]
 *     summary: Guardar la configuración de un set
 *     description: >
 *       Reemplaza la configuración entera, en una transacción: los ids de las partes
 *       cambian. Con partes vacío, la variante deja de ser set. Solo el admin
 *       (CATALOGO_EDITAR): la lista decide qué se entrega por el precio del set.
 *       Cada opción que entra o sale, y el total de unidades, quedan en el registro
 *       de cambios del catálogo.
 *
 *
 *       Se rechaza (DATOS_INVALIDOS con el detalle): un set dentro de otro set (como
 *       opción, o una variante que ya está en la lista de otro set), el set como
 *       opción de sí mismo, una opción que no existe o no se vende, una parte sin
 *       opciones, opciones repetidas, más de 5 partes, más de 50 opciones por parte
 *       o una cantidad fuera de 1 a 10. Cualquier campo de más también. Si el
 *       problema es una opción, `details` trae además `opcion` (su id) y
 *       `motivoOpcion` (OPCION_ES_SET, OPCION_ES_EL_SET, OPCION_INEXISTENTE u
 *       OPCION_NO_SE_VENDE), para marcarla en la lista.
 *
 *       **Dejar de ser set** (`partes: []` sobre un set): la variante queda
 *       **inactiva**, porque su stock no se usó mientras fue set; venderla como
 *       presentación común es una decisión aparte (activarla, revisando el stock). Si
 *       era la última presentación activa, el producto se **despublica**. Las dos
 *       cosas quedan en el registro, y la respuesta las informa.
 *     security:
 *       - cookieAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/IdRuta'
 *       - $ref: '#/components/parameters/VarianteIdRuta'
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: false
 *             required: [partes]
 *             properties:
 *               partes:
 *                 type: array
 *                 maxItems: 5
 *                 items:
 *                   type: object
 *                   additionalProperties: false
 *                   required: [nombre, cantidad, opciones]
 *                   properties:
 *                     nombre: { type: string, minLength: 1, maxLength: 60, example: Jabones }
 *                     cantidad: { type: integer, minimum: 1, maximum: 10, example: 2 }
 *                     opciones:
 *                       type: array
 *                       minItems: 1
 *                       maxItems: 50
 *                       items: { type: integer, minimum: 1 }
 *                       example: [12, 14, 15]
 *     responses:
 *       200:
 *         description: Configuración guardada, con lo que cambió además
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComboGuardado'
 *       400:
 *         $ref: '#/components/responses/DatosInvalidos'
 *       401:
 *         $ref: '#/components/responses/NoAutorizado'
 *       403:
 *         $ref: '#/components/responses/SinPermiso'
 *       404:
 *         description: No existe la variante, o no es de ese producto
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get(
  "/admin/productos/:id/variantes/:varianteId/combo",
  proteger(PERMISOS.CATALOGO_VER),
  validarVerCombo,
  controller.obtener
);

router.put(
  "/admin/productos/:id/variantes/:varianteId/combo",
  proteger(PERMISOS.CATALOGO_EDITAR),
  validarGuardarCombo,
  controller.reemplazar
);

module.exports = router;
