require("dotenv").config();
const { verificarSqlMode } = require("./sqlMode");

const base = {
  dialect: "mysql",
  // Cada conexión nueva verifica que el sql_mode no anule el escape de Sequelize
  // (NO_BACKSLASH_ESCAPES). Va en la base para que la hereden la API, la CLI de
  // migraciones y los scripts: todos arman su instancia desde esta configuración.
  hooks: { afterConnect: verificarSqlMode },
  seederStorage: "sequelize",
  seederStorageTableName: "SequelizeData",
  define: { underscored: true, timestamps: false },
  // Siempre por TLS, también en local y en el CI, para conectar igual que
  // producción: MySQL 9 autentica con caching_sha2_password, que sin TLS necesita la
  // clave pública RSA del servidor, y mysql2 >= 3.25 ya no la pide por una conexión
  // sin cifrar.
  //
  // Qué protege y qué no, mientras rejectUnauthorized sea false: cifra la conexión
  // contra alguien que SOLO ESCUCHA, pero no autentica al servidor. Alguien que se
  // pone en el medio presenta su propio certificado, el cliente lo acepta y recibe la
  // contraseña por ese canal: el mismo riesgo que allowPublicKeyRetrieval. El control
  // que falta es verificar el certificado (rejectUnauthorized: true con la CA del
  // servidor; backlog, prioridad alta). Hoy lo acota la red: en producción, la red
  // interna de Railway; en local y en el CI, la misma máquina.
  dialectOptions: {
    ssl: { rejectUnauthorized: false },
  },
};

// Producción: datos de conexión separados (no una URL) para que la API y las
// migraciones usen usuarios distintos sobre la misma base. Ver DECISIONES.md.
const produccion = {
  ...base,
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_DATABASE,
  logging: false,
  pool: { max: 5, min: 0, acquire: 30000, idle: 10000 },
};

module.exports = {
  development: {
    ...base,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    host: process.env.DB_HOST || "127.0.0.1",
    port: process.env.DB_PORT || 3306,
  },

  test: {
    ...base,
    username: process.env.DB_USERNAME || "root",
    password: process.env.DB_PASSWORD || "root",
    database: process.env.DB_DATABASE || "velua_test",
    host: process.env.DB_HOST || "127.0.0.1",
    port: process.env.DB_PORT || 3306,
    logging: false,
  },

  // La API en ejecución: usuario velua_app (solo SELECT, INSERT, UPDATE, DELETE).
  production: {
    ...produccion,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
  },

  // Solo para el Pre-deploy Command de Railway: npx sequelize-cli db:migrate --env migraciones
  // Usuario velua_migraciones: permisos de estructura, solo sobre la base de Velua.
  migraciones: {
    ...produccion,
    username: process.env.DB_MIGRATION_USERNAME,
    password: process.env.DB_MIGRATION_PASSWORD,
    pool: { max: 1, min: 0, acquire: 30000, idle: 10000 },
  },
};
