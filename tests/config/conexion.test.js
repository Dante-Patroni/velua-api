const config = require("../../src/config/config");

/**
 * Todas las conexiones a MySQL van por TLS (src/config/config.js). Con mysql2 >= 3.25,
 * sin TLS MySQL 9 no deja autenticar (caching_sha2_password necesita la clave RSA), y
 * la salida fácil, allowPublicKeyRetrieval, acepta que alguien en el camino cambie la
 * clave y se quede con la contraseña.
 */
describe("conexión a MySQL", () => {
  it.each(Object.keys(config))("%s conecta por TLS", (entorno) => {
    expect(config[entorno].dialectOptions?.ssl).toBeTruthy();
  });

  it.each(Object.keys(config))("%s no pide la clave pública sin cifrar", (entorno) => {
    const opciones = config[entorno].dialectOptions ?? {};
    expect(opciones.allowPublicKeyRetrieval).not.toBe(true);
    expect(config[entorno].allowPublicKeyRetrieval).not.toBe(true);
  });

  it("cubre los cuatro entornos", () => {
    expect(Object.keys(config).sort()).toEqual(
      ["development", "migraciones", "production", "test"].sort()
    );
  });
});
