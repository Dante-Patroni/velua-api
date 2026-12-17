const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { AuthService, COSTO_BCRYPT } = require("../../src/services/AuthService");
const { MENSAJES_RECHAZO } = require("../../src/services/politicaContrasena");

const SECRETO = "secreto-solo-para-tests";

// Costo bajo para que los tests corran rapido. El servicio usa el suyo.
const hashDe = (texto) => bcrypt.hashSync(texto, 4);

/**
 * Construye un usuario como lo devuelve el repositorio, con su hash.
 */
const usuarioCrudo = (cambios = {}) => ({
  id: 7,
  nombre: "Dueña de la marca",
  email: "duena@velua.com.ar",
  passwordHash: hashDe("clave-correcta"),
  rol: "admin",
  activo: true,
  ultimoAcceso: null,
  versionSesion: 0,
  creadoEn: "2026-09-01T10:00:00.000Z",
  ...cambios,
});

describe("AuthService", () => {
  let servicio;
  let repositorio;

  beforeEach(() => {
    repositorio = {
      buscarPorEmail: jest.fn(),
      buscarPorId: jest.fn(),
      registrarAcceso: jest.fn().mockResolvedValue(undefined),
      buscarConHash: jest.fn(),
      buscarSesion: jest.fn(),
      cambiarContrasena: jest.fn().mockResolvedValue(undefined),
    };
    servicio = new AuthService(repositorio, { jwtSecret: SECRETO, duracion: "8h" });
  });

  describe("login", () => {
    it("devuelve un token y los datos del usuario con credenciales correctas", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { token, usuario } = await servicio.login("duena@velua.com.ar", "clave-correcta");

      expect(typeof token).toBe("string");
      expect(usuario.email).toBe("duena@velua.com.ar");
    });

    it("nunca devuelve el hash de la contraseña", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { usuario } = await servicio.login("duena@velua.com.ar", "clave-correcta");

      expect(usuario).not.toHaveProperty("passwordHash");
    });

    it("no filtra campos internos del usuario", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { usuario } = await servicio.login("duena@velua.com.ar", "clave-correcta");

      expect(usuario).not.toHaveProperty("activo");
      expect(usuario).not.toHaveProperty("ultimoAcceso");
      expect(usuario).not.toHaveProperty("creadoEn");
    });

    it("normaliza el mail a minúsculas y sin espacios antes de buscar", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      await servicio.login("  Duena@VELUA.com.ar  ", "clave-correcta");

      expect(repositorio.buscarPorEmail).toHaveBeenCalledWith("duena@velua.com.ar");
    });

    it("rechaza un mail inexistente con CREDENCIALES_INVALIDAS", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(null);

      await expect(servicio.login("nadie@velua.com.ar", "lo-que-sea")).rejects.toThrow(
        "CREDENCIALES_INVALIDAS"
      );
    });

    it("rechaza una contraseña incorrecta con el mismo código", async () => {
      // Mismo codigo que el mail inexistente: no se puede distinguir cual fallo
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      await expect(servicio.login("duena@velua.com.ar", "clave-mal")).rejects.toThrow(
        "CREDENCIALES_INVALIDAS"
      );
    });

    /**
     * Defensa contra la enumeración por tiempo. Con un mail inexistente, el servicio
     * compara igual contra HASH_RELLENO: así ese camino tarda lo mismo que una
     * contraseña incorrecta (unos 300 ms de bcrypt). La respuesta es idéntica en los
     * dos casos, así que ningún test de resultados ve esta defensa: estos miden el
     * trabajo que se hace. Si alguien «optimiza» cortando antes de bcrypt, o baja el
     * costo del relleno, el tiempo vuelve a delatar qué mails existen.
     */
    describe("mismo trabajo con un mail inexistente (enumeración por tiempo)", () => {
      let compare;

      beforeEach(() => {
        // bcryptjs es el mismo módulo que importa el servicio: el espía ve sus llamadas.
        compare = jest.spyOn(bcrypt, "compare");
      });

      afterEach(() => {
        compare.mockRestore();
      });

      it("con un mail inexistente, compara igual con bcrypt", async () => {
        repositorio.buscarPorEmail.mockResolvedValue(null);

        await expect(servicio.login("nadie@velua.com.ar", "lo-que-sea")).rejects.toThrow(
          "CREDENCIALES_INVALIDAS"
        );
        expect(compare).toHaveBeenCalledTimes(1);
      });

      it("el hash de relleno tiene el mismo costo que los hashes reales", async () => {
        repositorio.buscarPorEmail.mockResolvedValue(null);

        await expect(servicio.login("nadie@velua.com.ar", "lo-que-sea")).rejects.toThrow(
          "CREDENCIALES_INVALIDAS"
        );
        const [, hashComparado] = compare.mock.calls[0];
        expect(bcrypt.getRounds(hashComparado)).toBe(COSTO_BCRYPT);
      });

      it("un mail real con contraseña incorrecta hace el mismo trabajo: una comparación", async () => {
        const usuario = usuarioCrudo();
        repositorio.buscarPorEmail.mockResolvedValue(usuario);

        await expect(servicio.login("duena@velua.com.ar", "clave-mal")).rejects.toThrow(
          "CREDENCIALES_INVALIDAS"
        );
        expect(compare).toHaveBeenCalledTimes(1);
        expect(compare).toHaveBeenCalledWith("clave-mal", usuario.passwordHash);
      });
    });

    it("rechaza a un usuario inactivo aunque la contraseña sea correcta", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo({ activo: false }));

      await expect(servicio.login("duena@velua.com.ar", "clave-correcta")).rejects.toThrow(
        "USUARIO_INACTIVO"
      );
    });

    it("no revela que el usuario está inactivo si la contraseña es incorrecta", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo({ activo: false }));

      await expect(servicio.login("duena@velua.com.ar", "clave-mal")).rejects.toThrow(
        "CREDENCIALES_INVALIDAS"
      );
    });

    it("registra el acceso solo cuando el login sale bien", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      await servicio.login("duena@velua.com.ar", "clave-correcta");

      expect(repositorio.registrarAcceso).toHaveBeenCalledWith(7);
    });

    it("no registra el acceso cuando el login falla", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      await expect(servicio.login("duena@velua.com.ar", "clave-mal")).rejects.toThrow();

      expect(repositorio.registrarAcceso).not.toHaveBeenCalled();
    });

    it("firma un token con id, rol y permisos", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { token } = await servicio.login("duena@velua.com.ar", "clave-correcta");
      const contenido = jwt.verify(token, SECRETO);

      expect(contenido.id).toBe(7);
      expect(contenido.rol).toBe("admin");
      expect(contenido.permisos).toEqual(expect.arrayContaining(["CATALOGO_EDITAR"]));
    });

    it("no mete el hash ni el mail dentro del token", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { token } = await servicio.login("duena@velua.com.ar", "clave-correcta");
      const contenido = jwt.verify(token, SECRETO);

      expect(contenido).not.toHaveProperty("passwordHash");
      expect(contenido).not.toHaveProperty("email");
    });

    it("firma el token con la versión de sesión del usuario", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo({ versionSesion: 3 }));

      const { token } = await servicio.login("duena@velua.com.ar", "clave-correcta");
      const contenido = jwt.verify(token, SECRETO);

      expect(contenido.sv).toBe(3);
    });

    it("falla de forma segura si el repositorio no trae la versión de sesión", async () => {
      const sinVersion = usuarioCrudo();
      delete sinVersion.versionSesion;
      repositorio.buscarPorEmail.mockResolvedValue(sinVersion);

      await expect(servicio.login("duena@velua.com.ar", "clave-correcta")).rejects.toThrow(
        "DATOS_DE_SESION_INCOMPLETOS"
      );
      expect(repositorio.registrarAcceso).not.toHaveBeenCalled();
    });

    it("el token expira", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo());

      const { token } = await servicio.login("duena@velua.com.ar", "clave-correcta");
      const contenido = jwt.verify(token, SECRETO);

      expect(contenido.exp).toBeGreaterThan(contenido.iat);
    });

    it("un operador no recibe permisos de dinero ni de usuarios", async () => {
      repositorio.buscarPorEmail.mockResolvedValue(usuarioCrudo({ rol: "operador" }));

      const { usuario } = await servicio.login("duena@velua.com.ar", "clave-correcta");

      expect(usuario.permisos).not.toContain("PAGOS_DEVOLVER");
      expect(usuario.permisos).not.toContain("USUARIOS_GESTIONAR");
      // PR B: en el catálogo solo repone stock y desactiva.
      expect(usuario.permisos).not.toContain("CATALOGO_EDITAR");
      expect(usuario.permisos).toContain("CATALOGO_STOCK");
    });
  });

  describe("obtenerUsuarioActual", () => {
    it("devuelve el usuario con sus permisos", async () => {
      const sinHash = usuarioCrudo();
      delete sinHash.passwordHash;
      repositorio.buscarPorId.mockResolvedValue(sinHash);

      const usuario = await servicio.obtenerUsuarioActual(7);

      expect(usuario.id).toBe(7);
      expect(usuario.permisos.length).toBeGreaterThan(0);
    });

    it("rechaza con NO_AUTORIZADO si el usuario ya no existe", async () => {
      repositorio.buscarPorId.mockResolvedValue(null);

      await expect(servicio.obtenerUsuarioActual(99)).rejects.toThrow("NO_AUTORIZADO");
    });

    it("rechaza a un usuario desactivado aunque su token siga vigente", async () => {
      // Sin esta verificacion, alguien desactivado seguiria entrando hasta que expire el token
      repositorio.buscarPorId.mockResolvedValue(usuarioCrudo({ activo: false }));

      await expect(servicio.obtenerUsuarioActual(7)).rejects.toThrow("USUARIO_INACTIVO");
    });
  });

  describe("cambiarContrasena", () => {
    const NUEVA = "lavanda en el patio de atras";

    beforeEach(() => {
      repositorio.buscarConHash.mockResolvedValue(usuarioCrudo());
      repositorio.buscarSesion.mockResolvedValue({
        id: 7,
        rol: "admin",
        activo: true,
        versionSesion: 1,
      });
    });

    it("guarda un hash de la nueva y devuelve un token con la versión nueva", async () => {
      const { token } = await servicio.cambiarContrasena(7, "clave-correcta", NUEVA);

      const [id, hashGuardado] = repositorio.cambiarContrasena.mock.calls[0];
      expect(id).toBe(7);
      expect(bcrypt.compareSync(NUEVA, hashGuardado)).toBe(true);
      expect(jwt.verify(token, SECRETO).sv).toBe(1);
    });

    it("guarda el hash con el mismo costo que usa el login", async () => {
      await servicio.cambiarContrasena(7, "clave-correcta", NUEVA);

      const [, hashGuardado] = repositorio.cambiarContrasena.mock.calls[0];
      expect(bcrypt.getRounds(hashGuardado)).toBe(12);
    });

    it("rechaza una contraseña actual incorrecta y no cambia nada", async () => {
      await expect(servicio.cambiarContrasena(7, "clave-mal", NUEVA)).rejects.toMatchObject({
        message: "CONTRASENA_ACTUAL_INCORRECTA",
        details: { contrasenaActual: expect.any(String) },
      });
      expect(repositorio.cambiarContrasena).not.toHaveBeenCalled();
    });

    it("verifica la actual antes de mirar la nueva", async () => {
      await expect(servicio.cambiarContrasena(7, "clave-mal", "corta")).rejects.toThrow(
        "CONTRASENA_ACTUAL_INCORRECTA"
      );
    });

    it("rechaza una nueva corta con el mensaje de la política", async () => {
      await expect(servicio.cambiarContrasena(7, "clave-correcta", "corta")).rejects.toMatchObject({
        message: "DATOS_INVALIDOS",
        details: { contrasenaNueva: MENSAJES_RECHAZO.MUY_CORTA },
      });
      expect(repositorio.cambiarContrasena).not.toHaveBeenCalled();
    });

    it("pasa el mail de la base a la política", async () => {
      await expect(
        servicio.cambiarContrasena(7, "clave-correcta", "duena-cambio-de-clave")
      ).rejects.toMatchObject({
        details: { contrasenaNueva: MENSAJES_RECHAZO.CONTIENE_EL_MAIL },
      });
    });

    it("rechaza una nueva igual a la actual", async () => {
      await expect(
        servicio.cambiarContrasena(7, "clave-correcta", "clave-correcta")
      ).rejects.toMatchObject({
        details: { contrasenaNueva: MENSAJES_RECHAZO.IGUAL_A_LA_ACTUAL },
      });
    });

    it("rechaza con NO_AUTORIZADO si el usuario ya no existe", async () => {
      repositorio.buscarConHash.mockResolvedValue(null);

      await expect(servicio.cambiarContrasena(99, "clave-correcta", NUEVA)).rejects.toThrow(
        "NO_AUTORIZADO"
      );
    });

    it("rechaza a un usuario desactivado sin cambiar nada", async () => {
      repositorio.buscarConHash.mockResolvedValue(usuarioCrudo({ activo: false }));

      await expect(servicio.cambiarContrasena(7, "clave-correcta", NUEVA)).rejects.toThrow(
        "USUARIO_INACTIVO"
      );
      expect(repositorio.cambiarContrasena).not.toHaveBeenCalled();
    });
  });
});
