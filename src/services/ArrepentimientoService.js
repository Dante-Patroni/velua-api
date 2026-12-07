const crypto = require("crypto");

const { ALFABETO } = require("./CheckoutService");
const { avisoParaDuena } = require("./mailsDuena");

const PREFIJO = "ARR-";
const LARGO_CODIGO = 6;
const INTENTOS_CODIGO = 5;
const LIMITE_POR_DEFECTO = 20;

/**
 * @description Lo que el panel ve de cada solicitud: sin campos internos.
 * @param {Object} a - Fila del repositorio.
 * @returns {Object} Solicitud para el panel.
 */
const aPanel = (a) => ({
  id: a.id,
  codigo: a.codigo,
  pedidoNumero: a.pedidoNumero,
  nombre: a.nombre,
  email: a.email,
  telefono: a.telefono,
  motivo: a.motivo,
  estado: a.estado,
  creadoEn: a.creadoEn,
});

/**
 * @description Genera un código de trámite: ARR- y seis caracteres del mismo
 * alfabeto de los números de pedido, sin letras ni números que se confundan al
 * dictarlos por teléfono.
 * @returns {string} Código, por ejemplo ARR-K7Q2XM.
 */
const generarCodigo = () => {
  let parte = "";
  for (let i = 0; i < LARGO_CODIGO; i++) {
    parte += ALFABETO[crypto.randomInt(ALFABETO.length)];
  }
  return `${PREFIJO}${parte}`;
};

/**
 * @description Recorta un texto opcional y lo deja en null si queda vacío.
 * @param {*} valor - Valor recibido.
 * @returns {string|null} Texto recortado, o null.
 */
const textoOpcional = (valor) => {
  const texto = typeof valor === "string" ? valor.trim() : "";
  return texto === "" ? null : texto;
};

/**
 * @description Registra solicitudes de arrepentimiento (Disposición 954/2025).
 *
 * Siempre registra y siempre devuelve un código de trámite: no confirma si el
 * pedido existe (el formulario no tiene que servir para averiguar números de
 * pedido) ni controla el plazo legal, que evalúa la dueña. La forma de los datos
 * ya viene validada por la ruta.
 */
class ArrepentimientoService {
  /**
   * @description Instancia el servicio.
   * @param {import("../repositories/ArrepentimientoRepository").ArrepentimientoRepository} arrepentimientoRepository - Repositorio.
   * @param {Object} [config] - Configuración.
   * @param {Object} [config.env] - Variables de entorno, de donde sale a quién
   *   avisar (EMAIL_AVISOS, vía mailsDuena). Se inyecta en los tests.
   * @param {() => string} [generar] - Generador de códigos. Se inyecta en los tests.
   */
  constructor(arrepentimientoRepository, { env = process.env } = {}, generar = generarCodigo) {
    this.repositorio = arrepentimientoRepository;
    this.env = env;
    this.generar = generar;
  }

  /**
   * @description Registra una solicitud y encola el mail a la clienta, con su
   * código, y el aviso a la dueña.
   * @param {Object} entrada - Datos del formulario, con la forma ya validada.
   * @param {string} [entrada.pedidoNumero] - Número de pedido, si lo tiene.
   * @param {string} entrada.nombre - Nombre.
   * @param {string} entrada.email - Email.
   * @param {string} [entrada.telefono] - Teléfono.
   * @param {string} [entrada.motivo] - Motivo. Es opcional: no hace falta justificar.
   * @returns {Promise<{codigo: string, creadoEn: Date}>} Código de trámite.
   * @throws {Error} CODIGO_NO_DISPONIBLE si no encuentra un código libre.
   */
  async registrar(entrada) {
    const datos = {
      pedidoNumero: textoOpcional(entrada.pedidoNumero)?.toUpperCase() ?? null,
      nombre: entrada.nombre.trim(),
      email: entrada.email.trim().toLowerCase(),
      telefono: textoOpcional(entrada.telefono),
      motivo: textoOpcional(entrada.motivo),
    };
    const codigo = await this.#codigoLibre();

    const emails = [
      {
        tipo: "arrepentimiento_recibido",
        destinatario: datos.email,
        datos: { codigo, nombre: datos.nombre, pedidoNumero: datos.pedidoNumero },
      },
    ];
    // Solo el código y el pedido: lo que escribió la clienta (nombre, email,
    // teléfono, motivo) no va en un mail firmado con el dominio de la tienda.
    // La dueña lo ve en el panel, con su sesión. Sin destino configurado, no hay aviso.
    const aviso = avisoParaDuena(
      { tipo: "arrepentimiento_aviso", datos: { codigo, pedidoNumero: datos.pedidoNumero } },
      this.env
    );
    if (aviso) {
      emails.push(aviso);
    }

    const creado = await this.repositorio.registrar({ ...datos, codigo }, emails);
    return { codigo: creado.codigo, creadoEn: creado.creadoEn };
  }

  /**
   * @description Lista solicitudes para el panel, de la más nueva a la más vieja.
   * @param {Object} [filtros] - Filtros.
   * @param {string|null} [filtros.estado] - recibido, en_gestion o resuelto.
   * @param {number} [filtros.pagina] - Página, desde 1.
   * @param {number} [filtros.limite] - Solicitudes por página.
   * @returns {Promise<{datos: Object[], meta: {pagina: number, limite: number, total: number}}>}
   *   Página de solicitudes.
   */
  async listar({ estado = null, pagina = 1, limite = LIMITE_POR_DEFECTO } = {}) {
    const { filas, total } = await this.repositorio.listar({ estado, pagina, limite });
    return { datos: filas.map(aPanel), meta: { pagina, limite, total } };
  }

  /**
   * @description Busca un código que no esté en uso.
   * @returns {Promise<string>} Código libre.
   * @throws {Error} CODIGO_NO_DISPONIBLE
   */
  async #codigoLibre() {
    for (let intento = 0; intento < INTENTOS_CODIGO; intento++) {
      const codigo = this.generar();
      if (!(await this.repositorio.existeCodigo(codigo))) {
        return codigo;
      }
    }
    throw new Error("CODIGO_NO_DISPONIBLE");
  }
}

module.exports = { ArrepentimientoService, generarCodigo };
