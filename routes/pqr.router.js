const express = require('express');
const passport = require('passport');
const boom = require('@hapi/boom');
const multer = require('multer');
const path = require('path');
const db = require('../models');
const { checkPermisoBoton, normalizeRole, ROLES } = require('../middlewares/auth.handler');

// PQRS: cualquier usuario envia y ve las suyas; con el permiso «pqr_responder» se ven todas, se
// responden y se cambia el estado. Quien la envio y los usuarios en copia la ven y escriben mientras no este Cerrada.
// Los usuarios en copia los pone quien la envia (al crearla o despues) o quien la gestiona.
// Turnos: quien la envio y los usuarios en copia son un solo lado; si el ultimo mensaje (o la descripcion) es de ese lado,
// esperan la respuesta de quien la gestiona. Mientras esperan, el autor del ultimo mensaje puede complementarlo.
// Cerrada: nadie escribe; quien la gestiona la pasa a «En proceso» para volver a escribir.
// Soportes (PDF/imagen) en Drive: carpeta del modulo de configuracion «PQRS» (detalles.carpeta) o,
// si no hay, la de soportes de Gestion Documental; subcarpeta «PQRS <id>».
const router = express.Router();
const jwt = passport.authenticate('jwt', { session: false });
const PERMISO = 'pqr_responder';
const TIPOS = ['Peticion', 'Queja', 'Reclamo', 'Sugerencia'];
const ESTADOS = ['Abierta', 'En proceso', 'Cerrada'];
const q = (sql, replacements, type = db.sequelize.QueryTypes.SELECT) => db.sequelize.query(sql, { replacements, type });
const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const nombreUsuario = (a) => `TRIM(CONCAT(COALESCE(${a}.nombre, ''), ' ', COALESCE(${a}.apellido, '')))`;

const subir = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => (/\.(pdf|jpe?g|png|webp|heic|heif|docx?|xlsx?)$/i.test(file.originalname || '')
    ? cb(null, true)
    : cb(boom.badRequest('Los soportes deben ser PDF, imagen, Word o Excel.'))),
}).array('archivos', 5);

async function puedeResponder(user) {
  if (normalizeRole(user?.id_rol) === ROLES.SUPER_ADMIN) return true;
  const fila = await db.configuracion.findOne({ where: { modulo: user?.username } });
  try {
    const botones = JSON.parse(fila?.detalles || '{}').botones || [];
    return Array.isArray(botones) && botones.includes(PERMISO);
  } catch {
    return false;
  }
}

async function carpetaDrive() {
  const leer = async (modulo, campo) => {
    const [c] = await q(`SELECT detalles FROM ${db.configuracion.getTableName()} WHERE modulo = :m`, { m: modulo }).catch(() => []);
    try { return String(JSON.parse(c?.detalles || '{}')[campo] || '').trim(); } catch { return ''; }
  };
  const c = (await leer('PQRS', 'carpeta')) || (await leer('Proforma', 'carpetaSoportes'));
  return c.replace(/^.*\/folders\/([^/?#]+).*$/, '$1');
}

async function guardarAdjuntos(files, pqrId, mensajeId, username) {
  if (!files?.length) return;
  const carpeta = await carpetaDrive();
  if (!carpeta) throw boom.badRequest('No hay carpeta de Drive configurada para los soportes de PQRS.');
  const { subirArchivoASubcarpeta } = require('../services/googleDrive/cargueFotos');
  for (const [i, f] of files.entries()) {
    const base = path.basename(f.originalname || `soporte${i + 1}`).replace(/[\\/:*?"<>|']/g, '').trim();
    const subido = await subirArchivoASubcarpeta({
      buffer: f.buffer, mimetype: f.mimetype, nombre: `PQRS ${pqrId} - ${base}`, carpetaPadreId: carpeta, subcarpeta: `PQRS ${pqrId}`,
    });
    await q(`INSERT INTO pqr_adjuntos (pqr_id, mensaje_id, drive_id, url, nombre, subido_por, createdAt, updatedAt)
             VALUES (:p, :m, :d, :url, :n, :u, NOW(), NOW())`,
    { p: pqrId, m: mensajeId, d: subido?.id || null, url: subido?.webViewLink || subido?.url || null, n: base, u: username }, db.sequelize.QueryTypes.INSERT);
  }
}

const SELECT = `SELECT p.id, p.tipo, p.asunto, p.descripcion, p.username, p.estado, p.actualizado_por, p.respondido_por, p.fecha_respuesta, p.createdAt, p.updatedAt,
                       ${nombreUsuario('u')} nombre, ${nombreUsuario('r')} respondido_nombre,
                       (SELECT COUNT(*) FROM pqr_mensajes m WHERE m.pqr_id = p.id) mensajes,
                       (SELECT COUNT(*) FROM pqr_adjuntos a WHERE a.pqr_id = p.id) adjuntos
                  FROM pqrs p
                  LEFT JOIN usuarios u ON u.username = p.username
                  LEFT JOIN usuarios r ON r.username = p.respondido_por`;

async function copiasDe(id) {
  // fija: ya hubo un mensaje despues de ponerlo en copia (desde ahi solo quien gestiona lo quita).
  return q(`SELECT c.username, ${nombreUsuario('u')} nombre,
                   EXISTS (SELECT 1 FROM pqr_mensajes m WHERE m.pqr_id = c.pqr_id AND m.createdAt > c.createdAt) fija
              FROM pqr_copias c LEFT JOIN usuarios u ON u.username = c.username
             WHERE c.pqr_id = :id ORDER BY c.id`, { id });
}

// Usuarios existentes (sin repetir, sin el dueño) de una lista recibida como JSON o arreglo.
async function usuariosValidos(lista, excluir) {
  let v = lista;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = []; } }
  const nombres = [...new Set((Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter((x) => x && x !== excluir))].slice(0, 20);
  if (!nombres.length) return [];
  const ok = await q('SELECT username FROM usuarios WHERE username IN (:nombres)', { nombres });
  return ok.map((x) => x.username);
}

async function cargarPqr(id, user) {
  const [p] = await q(`${SELECT} WHERE p.id = :id`, { id });
  if (!p) throw boom.notFound('La PQRS no existe.');
  const gestor = await puedeResponder(user);
  const copias = await copiasDe(p.id);
  const enCopia = copias.some((c) => c.username === user?.username);
  const duenio = p.username === user?.username;
  if (!gestor && !duenio && !enCopia) throw boom.forbidden('No puede ver esta PQRS.');
  return { p, gestor, copias, enCopia, duenio };
}

// Novedades: PQRS visibles para el usuario con un cambio de otra persona despues de la ultima vez que la abrio.
const marcarCambio = (id, u) => q('UPDATE pqrs SET actualizado_por = :u, updatedAt = NOW() WHERE id = :id', { id, u }, db.sequelize.QueryTypes.UPDATE);
const condicionNovedad = `p.actualizado_por <> :u AND NOT EXISTS (SELECT 1 FROM pqr_vistas v WHERE v.pqr_id = p.id AND v.username = :u AND v.visto_en >= p.updatedAt)`;
const condicionPropias = '(p.username = :u OR EXISTS (SELECT 1 FROM pqr_copias c WHERE c.pqr_id = p.id AND c.username = :u))';

router.get('/novedades', jwt, async (req, res, next) => {
  try {
    const gestor = await puedeResponder(req.user);
    const [r] = await q(`SELECT COUNT(*) n FROM pqrs p WHERE ${condicionNovedad}${gestor ? '' : ` AND ${condicionPropias}`}`, { u: req.user?.username || '' });
    res.json({ total: Number(r?.n || 0) });
  } catch (error) {
    next(error);
  }
});

// Estado de la conversacion para el usuario: si puede escribir o solo complementar su ultimo mensaje.
async function turnoDe(p, copias, user) {
  const u = user?.username || '';
  const seguidores = new Set([p.username, ...copias.map((c) => c.username)]);
  const [ultimo] = await q('SELECT id, username FROM pqr_mensajes WHERE pqr_id = :id ORDER BY id DESC LIMIT 1', { id: p.id });
  const autor = ultimo ? ultimo.username : p.username;
  const cerrada = p.estado === 'Cerrada';
  const ladoSolicitante = seguidores.has(u);
  const esperando = ladoSolicitante && seguidores.has(autor);
  return {
    seguidores,
    ultimoId: ultimo ? ultimo.id : null,
    puedeEscribir: !cerrada && !esperando,
    esperando: !cerrada && esperando,
    puedeComplementar: !cerrada && esperando && autor === u,
  };
}

// Usuarios para poner en copia.
router.get('/usuarios', jwt, async (req, res, next) => {
  try {
    res.json(await q(`SELECT u.username, ${nombreUsuario('u')} nombre FROM usuarios u WHERE COALESCE(u.isBlock, 0) = 0 ORDER BY nombre, u.username`));
  } catch (error) {
    next(error);
  }
});

// Listado: «todas» solo con permiso; sin el, las propias.
router.get('/', jwt, async (req, res, next) => {
  try {
    const gestor = await puedeResponder(req.user);
    const todas = gestor && req.query.todas !== '0';
    const filtros = [];
    const rep = {};
    // Propias: las que envio y en las que esta en copia.
    if (!todas) {
      filtros.push(condicionPropias);
    }
    rep.u = req.user?.username || '';
    if (ESTADOS.includes(req.query.estado)) { filtros.push('p.estado = :estado'); rep.estado = req.query.estado; }
    if (TIPOS.includes(req.query.tipo)) { filtros.push('p.tipo = :tipo'); rep.tipo = req.query.tipo; }
    const filas = await q(`SELECT x.*, (${condicionNovedad.replace(/p\./g, 'x.')}) nueva FROM (${SELECT} ${filtros.length ? `WHERE ${filtros.join(' AND ')}` : ''} ORDER BY p.id DESC LIMIT 500) x ORDER BY x.id DESC`, rep);
    res.json({ puedeResponder: gestor, filas });
  } catch (error) {
    next(error);
  }
});

// Detalle con la conversacion y los soportes.
router.get('/:id', jwt, async (req, res, next) => {
  try {
    const { p, gestor, copias, duenio } = await cargarPqr(Number(req.params.id), req.user);
    const turno = await turnoDe(p, copias, req.user);
    const { seguidores } = turno;
    await q(`INSERT INTO pqr_vistas (pqr_id, username, visto_en, createdAt, updatedAt) VALUES (:id, :u, NOW(), NOW(), NOW())
             ON DUPLICATE KEY UPDATE visto_en = NOW(), updatedAt = NOW()`, { id: p.id, u: req.user?.username || '' }, db.sequelize.QueryTypes.INSERT);
    const mensajes = await q(`SELECT m.id, m.username, m.mensaje, m.createdAt, ${nombreUsuario('u')} nombre
                                FROM pqr_mensajes m LEFT JOIN usuarios u ON u.username = m.username
                               WHERE m.pqr_id = :id ORDER BY m.id`, { id: p.id });
    const adjuntos = await q('SELECT id, mensaje_id, url, nombre, subido_por, createdAt FROM pqr_adjuntos WHERE pqr_id = :id ORDER BY id', { id: p.id });
    res.json({
      ...p,
      mensajes: mensajes.map((m) => ({ ...m, gestor: !seguidores.has(m.username), copia: m.username !== p.username && seguidores.has(m.username) })),
      adjuntos,
      copias,
      puedeResponder: gestor,
      puedeEscribir: turno.puedeEscribir,
      esperando: turno.esperando,
      puedeComplementar: turno.puedeComplementar,
      // Copias: las cambia quien la gestiona o quien la envio (mientras no este cerrada).
      puedeCopiar: gestor || (duenio && p.estado !== 'Cerrada'),
      puedeQuitarCopias: gestor,
    });
  } catch (error) {
    next(error);
  }
});

router.post('/', jwt, subir, async (req, res, next) => {
  try {
    const tipo = TIPOS.includes(req.body?.tipo) ? req.body.tipo : null;
    const asunto = texto(req.body?.asunto, 150);
    const descripcion = texto(req.body?.descripcion, 5000);
    if (!tipo) throw boom.badRequest('Elija el tipo de PQRS.');
    if (!asunto || !descripcion) throw boom.badRequest('Escriba el asunto y la descripción.');
    if (req.files?.length && !(await carpetaDrive())) throw boom.badRequest('No hay carpeta de Drive configurada para los soportes de PQRS.');
    const [id] = await q('INSERT INTO pqrs (tipo, asunto, descripcion, username, estado, actualizado_por, createdAt, updatedAt) VALUES (:tipo, :asunto, :descripcion, :u, \'Abierta\', :u, NOW(), NOW())',
      { tipo, asunto, descripcion, u: req.user?.username || '' }, db.sequelize.QueryTypes.INSERT);
    await guardarAdjuntos(req.files, id, null, req.user?.username || null);
    for (const u of await usuariosValidos(req.body?.copias, req.user?.username)) {
      await q('INSERT IGNORE INTO pqr_copias (pqr_id, username, agregado_por, createdAt, updatedAt) VALUES (:id, :u, :por, NOW(), NOW())',
        { id, u, por: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    }
    const [fila] = await q(`${SELECT} WHERE p.id = :id`, { id });
    res.status(201).json(fila);
  } catch (error) {
    next(error);
  }
});

// Mensaje (y soportes): quien tiene el permiso siempre; quien la envio, mientras no este Cerrada.
router.post('/:id/mensajes', jwt, subir, async (req, res, next) => {
  try {
    const { p, copias } = await cargarPqr(Number(req.params.id), req.user);
    if (p.estado === 'Cerrada') throw boom.forbidden('La PQRS está cerrada: para escribir, quien la gestiona debe pasarla a En proceso.');
    const turno = await turnoDe(p, copias, req.user);
    if (!turno.puedeEscribir) throw boom.forbidden('Debe esperar la respuesta de quien gestiona la PQRS. Puede complementar su último mensaje.');
    const mensaje = texto(req.body?.mensaje, 5000);
    if (!mensaje && !req.files?.length) throw boom.badRequest('Escriba un mensaje o adjunte un soporte.');
    if (req.files?.length && !(await carpetaDrive())) throw boom.badRequest('No hay carpeta de Drive configurada para los soportes de PQRS.');
    const u = req.user?.username || '';
    const [mid] = await q('INSERT INTO pqr_mensajes (pqr_id, username, mensaje, createdAt, updatedAt) VALUES (:p, :u, :m, NOW(), NOW())',
      { p: p.id, u, m: mensaje || null }, db.sequelize.QueryTypes.INSERT);
    await guardarAdjuntos(req.files, p.id, mid, u);
    if (u !== p.username && !copias.some((c) => c.username === u)) {
      // Respuesta de quien gestiona: queda como ultima respuesta y la PQRS pasa a «En proceso» si estaba Abierta.
      await q(`UPDATE pqrs SET respondido_por = :u, fecha_respuesta = NOW(), actualizado_por = :u,
                 estado = CASE WHEN estado = 'Abierta' THEN 'En proceso' ELSE estado END, updatedAt = NOW() WHERE id = :id`,
      { u, id: p.id }, db.sequelize.QueryTypes.UPDATE);
    } else {
      await marcarCambio(p.id, u);
    }
    res.status(201).json({ id: mid });
  } catch (error) {
    next(error);
  }
});

// Complementar el ultimo mensaje propio (texto y/o soportes) mientras espera la respuesta.
router.post('/:id/complemento', jwt, subir, async (req, res, next) => {
  try {
    const { p, copias } = await cargarPqr(Number(req.params.id), req.user);
    const turno = await turnoDe(p, copias, req.user);
    if (!turno.puedeComplementar) throw boom.forbidden('Solo puede complementar su último mensaje mientras espera la respuesta.');
    const extra = texto(req.body?.mensaje, 5000);
    if (!extra && !req.files?.length) throw boom.badRequest('Escriba el complemento o adjunte un soporte.');
    if (req.files?.length && !(await carpetaDrive())) throw boom.badRequest('No hay carpeta de Drive configurada para los soportes de PQRS.');
    const u = req.user?.username || '';
    if (extra) {
      if (turno.ultimoId) {
        await q("UPDATE pqr_mensajes SET mensaje = LEFT(CONCAT_WS('\\n\\n', NULLIF(mensaje, ''), :t), 10000), updatedAt = NOW() WHERE id = :m",
          { t: extra, m: turno.ultimoId }, db.sequelize.QueryTypes.UPDATE);
      } else {
        await q("UPDATE pqrs SET descripcion = LEFT(CONCAT_WS('\\n\\n', descripcion, :t), 10000) WHERE id = :id", { t: extra, id: p.id }, db.sequelize.QueryTypes.UPDATE);
      }
    }
    await guardarAdjuntos(req.files, p.id, turno.ultimoId, u);
    await marcarCambio(p.id, u);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Usuarios en copia: reemplaza la lista. Quien la gestiona, o quien la envio mientras no este cerrada.
router.put('/:id/copias', jwt, express.json(), async (req, res, next) => {
  try {
    const { p, gestor, duenio } = await cargarPqr(Number(req.params.id), req.user);
    if (!gestor && !(duenio && p.estado !== 'Cerrada')) throw boom.forbidden('No puede cambiar los usuarios en copia de esta PQRS.');
    const nuevos = await usuariosValidos(req.body?.usernames, p.username);
    if (!gestor) {
      const { copias } = await cargarPqr(p.id, req.user);
      // Quien la envio puede retirar una copia puesta por error hasta que se envie un mensaje despues de agregarla.
      if (copias.some((c) => Number(c.fija) && !nuevos.includes(c.username))) {
        throw boom.forbidden('Ese usuario ya está fijo en copia: solo quien gestiona la PQRS puede quitarlo.');
      }
    }
    await db.sequelize.transaction(async (transaction) => {
      const op = (sql, replacements, type) => db.sequelize.query(sql, { replacements, type, transaction });
      if (nuevos.length) await op('DELETE FROM pqr_copias WHERE pqr_id = :id AND username NOT IN (:nuevos)', { id: p.id, nuevos }, db.sequelize.QueryTypes.DELETE);
      else await op('DELETE FROM pqr_copias WHERE pqr_id = :id', { id: p.id }, db.sequelize.QueryTypes.DELETE);
      for (const u of nuevos) {
        await op('INSERT IGNORE INTO pqr_copias (pqr_id, username, agregado_por, createdAt, updatedAt) VALUES (:id, :u, :por, NOW(), NOW())',
          { id: p.id, u, por: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
      }
    });
    await marcarCambio(p.id, req.user?.username || '');
    res.json(await copiasDe(p.id));
  } catch (error) {
    next(error);
  }
});

// Cambiar estado: solo con permiso.
router.put('/:id', jwt, checkPermisoBoton(PERMISO), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!ESTADOS.includes(req.body?.estado)) throw boom.badRequest('Estado inválido.');
    const r = await q('UPDATE pqrs SET estado = :e, actualizado_por = :u, updatedAt = NOW() WHERE id = :id', { id, e: req.body.estado, u: req.user?.username || '' }, db.sequelize.QueryTypes.UPDATE);
    const [fila] = await q(`${SELECT} WHERE p.id = :id`, { id });
    if (!fila) throw boom.notFound('La PQRS no existe.');
    res.json(fila || r);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
