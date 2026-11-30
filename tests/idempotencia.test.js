// Pruebas del middleware de idempotencia (X-Idempotency-Key), sin base de datos: se reemplaza el
// modelo por uno en memoria. Correr con: npm test
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const express = require('express');

// ---- modelo en memoria en lugar de ../models ----
const filas = new Map();
const modeloFalso = {
  async findOne({ where }) { return filas.get(where.clave) || null; },
  async create(datos) {
    const fila = { ...datos, updatedAt: new Date(), async update(c) { Object.assign(this, c, { updatedAt: new Date() }); return this; } };
    filas.set(datos.clave, fila);
    return fila;
  },
};
const rutaModels = require.resolve(path.join(__dirname, '..', 'models'));
require.cache[rutaModels] = { id: rutaModels, filename: rutaModels, loaded: true, exports: { solicitud_idempotente: modeloFalso } };
const { idempotencia } = require('../middlewares/idempotencia.handler');

function crearApp(manejador) {
  const app = express();
  app.use(express.json());
  app.post('/x', idempotencia, manejador);
  return new Promise((resolve) => {
    const servidor = app.listen(0, () => resolve(servidor));
  });
}
const pedir = (puerto, clave) => fetch(`http://127.0.0.1:${puerto}/x`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(clave ? { 'x-idempotency-key': clave } : {}) },
  body: '{}',
}).then(async (r) => ({ status: r.status, cuerpo: await r.json(), repetida: r.headers.get('x-idempotent-replay') }));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

test('la misma clave devuelve la respuesta guardada sin volver a ejecutar', async () => {
  let llamadas = 0;
  const srv = await crearApp((req, res) => { llamadas += 1; res.json({ n: llamadas }); });
  const { port } = srv.address();
  try {
    const a = await pedir(port, 'clave-1');
    await esperar(50);
    const b = await pedir(port, 'clave-1');
    assert.deepStrictEqual(a.cuerpo, { n: 1 });
    assert.deepStrictEqual(b.cuerpo, { n: 1 });
    assert.strictEqual(b.repetida, 'true');
    assert.strictEqual(llamadas, 1);
  } finally { srv.close(); }
});

test('sin clave la ruta funciona como siempre', async () => {
  let llamadas = 0;
  const srv = await crearApp((req, res) => { llamadas += 1; res.json({ n: llamadas }); });
  const { port } = srv.address();
  try {
    await pedir(port);
    await pedir(port);
    assert.strictEqual(llamadas, 2);
  } finally { srv.close(); }
});

test('si la primera vez fallo, se permite reintentar con la misma clave', async () => {
  let llamadas = 0;
  const srv = await crearApp((req, res) => {
    llamadas += 1;
    if (llamadas === 1) return res.status(400).json({ message: 'rechazada' });
    return res.json({ ok: true });
  });
  const { port } = srv.address();
  try {
    const a = await pedir(port, 'clave-2');
    await esperar(50);
    const b = await pedir(port, 'clave-2');
    assert.strictEqual(a.status, 400);
    assert.deepStrictEqual(b.cuerpo, { ok: true });
    assert.strictEqual(llamadas, 2);
  } finally { srv.close(); }
});

test('mientras la primera se procesa, la repetida recibe 409', async () => {
  const srv = await crearApp(async (req, res) => { await esperar(300); res.json({ ok: true }); });
  const { port } = srv.address();
  try {
    const primera = pedir(port, 'clave-3');
    await esperar(50);
    const segunda = await pedir(port, 'clave-3');
    assert.strictEqual(segunda.status, 409);
    assert.strictEqual((await primera).status, 200);
  } finally { srv.close(); }
});

test('rechaza claves demasiado largas', async () => {
  const srv = await crearApp((req, res) => res.json({ ok: true }));
  const { port } = srv.address();
  try {
    const r = await pedir(port, 'x'.repeat(81));
    assert.strictEqual(r.status, 400);
  } finally { srv.close(); }
});
