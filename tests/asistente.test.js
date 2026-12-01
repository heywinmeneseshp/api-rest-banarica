// Pruebas de la validacion de SQL del asistente de IA (sin base de datos ni proveedor de IA).
const test = require('node:test');
const assert = require('node:assert');
const { prepararConsulta, validarCodigoContenedor } = require('../services/ai/asistente.service');
const { tablasProhibidas } = require('../services/ai/tablasProhibidas');

const rechaza = (sql) => assert.throws(() => prepararConsulta(sql), undefined, `deberia rechazar: ${sql}`);
const acepta = (sql) => assert.doesNotThrow(() => prepararConsulta(sql), undefined, `deberia aceptar: ${sql}`);

test('acepta consultas de lectura normales', () => {
  acepta('SELECT COUNT(*) FROM contenedors');
  acepta('select s.consecutivo, count(distinct l.id_contenedor) n from listados l join embarques e on e.id = l.id_embarque join semanas s on s.id = e.id_semana group by s.consecutivo;');
  acepta('WITH t AS (SELECT id FROM embarques) SELECT COUNT(*) FROM t');
  // Palabras "peligrosas" dentro de un texto buscado no bloquean la consulta.
  acepta("SELECT * FROM motivoderechazos WHERE motivo_rechazo = 'delete set update'");
});

test('rechaza escritura y varias sentencias', () => {
  rechaza('DELETE FROM contenedors');
  rechaza('UPDATE stocks SET cantidad = 0');
  rechaza('SELECT 1; DROP TABLE stocks');
  rechaza('SELECT * INTO OUTFILE "/tmp/x" FROM stocks');
  rechaza('');
});

test('rechaza funciones que dejan la base ocupada y esquemas del sistema', () => {
  rechaza('SELECT SLEEP(100)');
  rechaza('SELECT BENCHMARK(100000000, MD5(1))');
  rechaza('SELECT * FROM information_schema.tables');
  rechaza('SELECT user, authentication_string FROM mysql.user');
  rechaza('SELECT LOAD_FILE("/etc/passwd")');
});

test('rechaza comentarios (usados para esconder instrucciones)', () => {
  rechaza('SELECT 1 /* x */');
  rechaza('SELECT 1 -- x');
});

test('rechaza las tablas prohibidas obligatorias', () => {
  rechaza('SELECT * FROM usuarios');
  rechaza('SELECT detalles FROM configuracions');
  rechaza('SELECT * FROM `configuracions`');
  rechaza('SELECT * FROM llenados_puerto');
  rechaza('SELECT * FROM solicitudes_idempotentes');
});

test('la lista obligatoria no se puede quitar desde AI_TABLAS_PROHIBIDAS', () => {
  const lista = tablasProhibidas('otra_tabla');
  for (const t of ['usuarios', 'configuracions', 'llenados_puerto', 'otra_tabla']) assert.ok(lista.includes(t), t);
  assert.ok(tablasProhibidas('').includes('configuracions'));
});

test('siempre pone tope de filas, aunque el LIMIT este en una subconsulta', () => {
  const sql = prepararConsulta('SELECT * FROM stocks WHERE id IN (SELECT id FROM stocks LIMIT 5)');
  assert.match(sql, /LIMIT 201$/);
});

test('ficha_contenedor: valida el codigo antes de consultar', () => {
  assert.strictEqual(validarCodigoContenedor(' ttnu 8026397 '), 'TTNU8026397');
  assert.strictEqual(validarCodigoContenedor('8026397'), '8026397');
  assert.throws(() => validarCodigoContenedor("TTNU'; DROP"));
  assert.throws(() => validarCodigoContenedor('ab'));
  assert.throws(() => validarCodigoContenedor(''));
});

test('seriales: sin Super administrador no se pueden traer con consultar_datos', () => {
  const operador = { id_rol: 'Operador' };
  const admin = { id_rol: 'Super administrador' };
  // Conteos y agregados si
  assert.doesNotThrow(() => prepararConsulta('SELECT cons_producto, COUNT(*) n FROM serial_de_articulos WHERE available = 1 GROUP BY cons_producto', operador));
  // Los seriales, kits o * no
  assert.throws(() => prepararConsulta('SELECT serial FROM serial_de_articulos WHERE id_contenedor = 7115', operador));
  assert.throws(() => prepararConsulta('SELECT bag_pack FROM serial_de_articulos', operador));
  assert.throws(() => prepararConsulta('SELECT sa.* FROM serial_de_articulos sa', operador));
  assert.throws(() => prepararConsulta('SELECT * FROM serial_historials', operador));
  // El Super administrador si
  assert.doesNotThrow(() => prepararConsulta('SELECT serial, bag_pack FROM serial_de_articulos WHERE id_contenedor = 7115', admin));
});
