const config = require("../../src/config/config");

/**
 * Todas las conexiones a MySQL van por TLS (src/config/config.js), como producción.
 * Con mysql2 >= 3.25, sin TLS MySQL 9 no deja autenticar (caching_sha2_password
 * necesita la clave RSA del servidor).
 *
 * Lo que este test NO prueba: que la conexión esté a salvo de alguien en el medio.
 * Con rejectUnauthorized: false, TLS cifra pero no autentica al servidor. Ese control
 * está pendiente (verificar el certificado con la CA del servidor).
 */
describe("conexión a MySQL", () => {
  it.each(Object.keys(config))("%s conecta por TLS", (entorno) => {
    expect(config[entorno].dialectOptions?.ssl).toBeTruthy();
  });

  it.each(Object.keys(config))("%s no usa allowPublicKeyRetrieval", (entorno) => {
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
