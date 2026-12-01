/**
 * Crea (o actualiza) el usuario MySQL de SOLO LECTURA que usa el asistente de IA.
 *
 * Uso:
 *   npm run db:crear-usuario-lectura
 *
 * Requiere en .env:
 *   AI_DATABASE_USER=banarica_ai_ro
 *   AI_DATABASE_PASSWORD=<clave larga y aleatoria>
 *   AI_DATABASE_NAME=logistica            (opcional, por defecto DATABASE_NAME)
 *   AI_DATABASE_HOST=banarica-mysql       (opcional, por defecto DATABASE_HOST)
 *   AI_DATABASE_PORT=3306                 (opcional)
 *   AI_TABLAS_PROHIBIDAS=tabla1,tabla2   (opcional: se SUMAN a las obligatorias de services/ai/tablasProhibidas.js)
 *
 * El script se conecta con el usuario de la aplicacion (DATABASE_*), que debe
 * tener privilegios para CREATE USER / GRANT. Concede SELECT tabla por tabla,
 * saltandose las tablas prohibidas (credenciales, hashes, secretos).
 */
require('dotenv').config();

const mysql = require('mysql2/promise');
const config = require('../config/config');

const ambiente = process.env.NODE_ENV || 'development';
const base = config[ambiente] || config.development;

const usuario = process.env.AI_DATABASE_USER || 'banarica_ai_ro';
const password = process.env.AI_DATABASE_PASSWORD;
const hostUsuario = process.env.AI_DATABASE_USER_HOST || '%';
const database = process.env.AI_DATABASE_NAME || base.database;
const host = process.env.AI_DATABASE_HOST || base.host;
const puerto = Number(process.env.AI_DATABASE_PORT || base.port || 3306);

// Lista obligatoria compartida con el asistente (AI_TABLAS_PROHIBIDAS solo agrega tablas).
const prohibidas = require('../services/ai/tablasProhibidas').tablasProhibidas(process.env.AI_TABLAS_PROHIBIDAS);

function validarIdentificador(valor, etiqueta) {
  if (!valor || !/^[A-Za-z0-9_]+$/.test(valor)) {
    throw new Error(`El valor de ${etiqueta} no es un identificador valido: "${valor}"`);
  }
}

function citar(nombre) {
  return `\`${nombre}\``;
}

async function main() {
  validarIdentificador(usuario, 'AI_DATABASE_USER');
  validarIdentificador(database, 'AI_DATABASE_NAME');
  if (!password || password.length < 12) {
    throw new Error('Define AI_DATABASE_PASSWORD en .env (minimo 12 caracteres).');
  }
  if (!base.username) {
    throw new Error('No hay usuario administrador de base de datos configurado (DATABASE_USERNAME / DATABASE_DEV_USERNAME).');
  }

  const conexion = await mysql.createConnection({
    host,
    port: puerto,
    user: base.username,
    password: base.password,
    database,
    multipleStatements: false,
  });

  try {
    const cuenta = `${citar(usuario)}@${conexion.escape(hostUsuario)}`;

    console.log(`Creando/actualizando usuario ${usuario}@${hostUsuario} en ${host}:${puerto}/${database}`);

    await conexion.query(`CREATE USER IF NOT EXISTS ${cuenta} IDENTIFIED BY ${conexion.escape(password)}`);
    await conexion.query(`ALTER USER ${cuenta} IDENTIFIED BY ${conexion.escape(password)}`);

    // Se parte de cero para que el usuario no conserve permisos viejos.
    try {
      await conexion.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${cuenta}`);
    } catch (error) {
      // Si el usuario es nuevo no tiene privilegios que revocar.
      if (error.code !== 'ER_NONEXISTING_GRANT') console.warn(`Aviso al revocar: ${error.message}`);
    }

    const [filas] = await conexion.query('SHOW TABLES');
    const tablas = filas
      .map((fila) => String(Object.values(fila)[0]))
      .filter((tabla) => !prohibidas.includes(tabla.toLowerCase()));

    for (const tabla of tablas) {
      validarIdentificador(tabla, 'tabla');
      await conexion.query(`GRANT SELECT ON ${citar(database)}.${citar(tabla)} TO ${cuenta}`);
    }

    await conexion.query('FLUSH PRIVILEGES');

    console.log(`OK: SELECT concedido sobre ${tablas.length} tablas.`);
    if (prohibidas.length) {
      console.log(`Excluidas (sin acceso): ${prohibidas.join(', ')}`);
    }
    console.log('Prueba la conexion con:');
    console.log(`  mysql -h ${host} -P ${puerto} -u ${usuario} -p ${database}`);
  } finally {
    await conexion.end();
  }
}

main().catch((error) => {
  console.error('No fue posible crear el usuario de solo lectura:', error.message);
  process.exit(1);
});
