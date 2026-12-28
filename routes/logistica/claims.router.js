const express = require('express');
const passport = require('passport');
const boom = require('@hapi/boom');
const multer = require('multer');
const path = require('path');
const db = require('../../models');
const { normalizeRole, ROLES } = require('../../middlewares/auth.handler');
const TermografoTiposService = require('../../services/seguridad/termografoTipos.service');

// Claims del cliente en destino. Cada claim (numero + tipo CLAIM/ARRIVAL) tiene lineas por contenedor y finca:
// la finca, la fruta (combo), el booking, el buque, la naviera, el destino, el termografo y las fechas salen del
// Listado; solo se digitan las cajas reclamadas, el palet y el valor por caja.
const router = express.Router();
const termografos = new TermografoTiposService();
const jwt = passport.authenticate('jwt', { session: false });
const TIPOS = ['CLAIM', 'ARRIVAL'];
const ESTADOS = ['Pendiente', 'En revisión', 'Aceptado', 'Rechazado', 'Pagado'];
const q = (sql, replacements = {}, type = db.sequelize.QueryTypes.SELECT, transaction) => db.sequelize.query(sql, { replacements, type, transaction });
const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const fecha = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null);
const num = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const ruta = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

const subir = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => (/\.(pdf|jpe?g|png|webp|heic|heif|docx?|xlsx?|msg|eml)$/i.test(file.originalname || '')
    ? cb(null, true)
    : cb(boom.badRequest('Los soportes deben ser PDF, imagen, Word, Excel o correo.'))),
}).array('archivos', 10);

// Datos del Listado de una linea (por id de Listado). Termografo: primer serial de termografo del contenedor.
const DATOS_LISTADO = `
  l.id id_listado, l.fecha fecha_llenado, l.cajas_unidades cajas_llenadas, c.id id_contenedor, c.contenedor,
  a.id id_finca, a.nombre finca, a.consecutivo ibm, co.id id_combo, co.nombre fruta,
  e.booking, e.bl, b.buque, COALESCE(NULLIF(n.cod, ''), n.navieras) naviera, COALESCE(NULLIF(d.cod, ''), d.destino) destino, s.consecutivo semana, e.fecha_zarpe, e.fecha_arribo,
  (SELECT sa2.consecutivo FROM semanas sa2 WHERE e.fecha_arribo BETWEEN sa2.fecha_inicio AND sa2.fecha_fin LIMIT 1) semana_arribo_embarque,
  cl.id id_cliente, cl.cod cliente,
  (SELECT sa.serial FROM serial_de_articulos sa WHERE sa.id_contenedor = c.id AND sa.cons_producto IN (:termografos)
    AND (sa.dado_de_baja IS NULL OR sa.dado_de_baja = 0) ORDER BY sa.id LIMIT 1) termografo`;
const JOINS_LISTADO = `
  JOIN Contenedors c ON c.id = l.id_contenedor
  LEFT JOIN almacenes a ON a.id = l.id_lugar_de_llenado
  LEFT JOIN combos co ON co.id = l.id_producto
  LEFT JOIN Embarques e ON e.id = l.id_embarque
  LEFT JOIN Buques b ON b.id = e.id_buque
  LEFT JOIN Navieras n ON n.id = e.id_naviera
  LEFT JOIN Destinos d ON d.id = e.id_destino
  LEFT JOIN semanas s ON s.id = e.id_semana
  LEFT JOIN clientes cl ON cl.id = COALESCE(e.id_cliente, co.id_cliente)`;

async function lineasDe(claimIds) {
  if (!claimIds.length) return [];
  return q(`SELECT cl2.id, cl2.claim_id, cl2.motivo_id, (SELECT nombre FROM claim_motivos WHERE id = cl2.motivo_id) motivo, cl2.cajas, cl2.palet, cl2.valor_caja, ROUND(cl2.cajas * cl2.valor_caja, 2) total,
      cl2.contenedor contenedor_digitado, ${DATOS_LISTADO}
    FROM claim_lineas cl2
    LEFT JOIN Listados l ON l.id = cl2.id_listado
    ${JOINS_LISTADO
    .replace('JOIN Contenedors c ON c.id = l.id_contenedor', 'LEFT JOIN Contenedors c ON c.id = COALESCE(l.id_contenedor, cl2.id_contenedor)')
    .replace('a.id = l.id_lugar_de_llenado', 'a.id = COALESCE(cl2.id_lugar_de_llenado, l.id_lugar_de_llenado)')}
    WHERE cl2.claim_id IN (:ids) ORDER BY cl2.claim_id, cl2.id`, { ids: claimIds, termografos: await termografos.articulos() });
}

function filtros(query) {
  const w = ['c.eliminado = 0'];
  const r = {};
  if (fecha(query.desde)) { w.push('c.fecha >= :desde'); r.desde = fecha(query.desde); }
  if (fecha(query.hasta)) { w.push('c.fecha <= :hasta'); r.hasta = fecha(query.hasta); }
  if (TIPOS.includes(query.tipo)) { w.push('c.tipo = :tipo'); r.tipo = query.tipo; }
  if (ESTADOS.includes(query.estado)) { w.push('c.estado = :estado'); r.estado = query.estado; }
  if (num(query.motivo)) { w.push('EXISTS (SELECT 1 FROM claim_lineas xm WHERE xm.claim_id = c.id AND xm.motivo_id = :motivo)'); r.motivo = num(query.motivo); }
  // Semana: "52" (cualquier año) o "52-2026" / "S52-2026".
  const semana = (v, campo) => {
    const t = texto(v, 12).toUpperCase().replace(/^S/, '');
    const m = t.match(/^(\d{1,2})(?:-(\d{4}))?$/);
    if (!m) return null;
    return m[2] ? { sql: `${campo} = :${campo.replace(/\W/g, '')}`, val: `S${Number(m[1])}-${m[2]}` } : { sql: `${campo} LIKE :${campo.replace(/\W/g, '')}`, val: `S${Number(m[1])}-%` };
  };
  const sc = semana(query.sem_cosecha, 'sx.consecutivo');
  if (sc) {
    w.push(`EXISTS (SELECT 1 FROM claim_lineas xs JOIN Listados ls ON ls.id = xs.id_listado JOIN Embarques es ON es.id = ls.id_embarque
      JOIN semanas sx ON sx.id = es.id_semana WHERE xs.claim_id = c.id AND ${sc.sql})`);
    r.sxconsecutivo = sc.val;
  }
  // Fecha de cosecha (llenado del Listado) y fecha de arribo (del embarque), por rango.
  const rango = (desde, hasta, campo, k) => {
    const cond = [];
    if (fecha(desde)) { cond.push(`${campo} >= :${k}d`); r[`${k}d`] = fecha(desde); }
    if (fecha(hasta)) { cond.push(`${campo} <= :${k}h`); r[`${k}h`] = fecha(hasta); }
    if (cond.length) {
      w.push(`EXISTS (SELECT 1 FROM claim_lineas xf JOIN Listados lf ON lf.id = xf.id_listado LEFT JOIN Embarques ef ON ef.id = lf.id_embarque
        WHERE xf.claim_id = c.id AND ${cond.join(' AND ')})`);
    }
  };
  rango(query.cosecha_desde, query.cosecha_hasta, 'DATE(lf.fecha)', 'fc');
  rango(query.arribo_desde, query.arribo_hasta, 'DATE(ef.fecha_arribo)', 'fa');
  const sa = semana(query.sem_arribo, 'c.semana_arribo');
  if (sa) { w.push(sa.sql); r.csemana_arribo = sa.val; }
  const b = texto(query.buscar, 60);
  if (b) {
    w.push(`(c.numero LIKE :b OR EXISTS (SELECT 1 FROM claim_lineas x LEFT JOIN Listados lx ON lx.id = x.id_listado
      LEFT JOIN almacenes ax ON ax.id = COALESCE(x.id_lugar_de_llenado, lx.id_lugar_de_llenado) WHERE x.claim_id = c.id AND (x.contenedor LIKE :b OR ax.nombre LIKE :b)))`);
    r.b = `%${b}%`;
  }
  return { where: w.join(' AND '), r };
}

const CABECERA = `SELECT c.id, c.numero, c.tipo, c.fecha, c.semana_arribo, c.estado, c.comentarios, c.retiro_destino, c.fecha_pago, c.valor_pagado,
    (SELECT GROUP_CONCAT(DISTINCT m.nombre ORDER BY m.nombre SEPARATOR ', ') FROM claim_lineas xm JOIN claim_motivos m ON m.id = xm.motivo_id WHERE xm.claim_id = c.id) motivo,
    c.id_cliente, cli.cod cliente, c.creado_por, c.actualizado_por, c.createdAt, c.updatedAt,
    (SELECT COALESCE(SUM(x.cajas), 0) FROM claim_lineas x WHERE x.claim_id = c.id) cajas,
    (SELECT COALESCE(ROUND(SUM(x.cajas * x.valor_caja), 2), 0) FROM claim_lineas x WHERE x.claim_id = c.id) total,
    (SELECT COUNT(*) FROM claim_adjuntos ad WHERE ad.claim_id = c.id) adjuntos
  FROM claims c
  LEFT JOIN clientes cli ON cli.id = c.id_cliente`;

// ── Catalogos ──
router.get('/motivos', jwt, ruta(async (req, res) => res.json(await q('SELECT id, nombre, activo FROM claim_motivos ORDER BY nombre'))));
router.post('/motivos', jwt, ruta(async (req, res) => {
  const nombre = texto(req.body?.nombre, 120).toUpperCase();
  if (!nombre) throw boom.badRequest('Escribe el motivo');
  const [existe] = await q('SELECT id, nombre FROM claim_motivos WHERE nombre = :n', { n: nombre });
  if (existe) return res.json(existe);
  await q('INSERT INTO claim_motivos (nombre, activo, createdAt, updatedAt) VALUES (:n, 1, NOW(), NOW())', { n: nombre }, db.sequelize.QueryTypes.INSERT);
  const [nuevo] = await q('SELECT id, nombre FROM claim_motivos WHERE nombre = :n', { n: nombre });
  return res.json(nuevo);
}));

router.put('/motivos/:id', jwt, ruta(async (req, res) => {
  const id = num(req.params.id) || 0;
  const [m] = await q('SELECT id, nombre, activo FROM claim_motivos WHERE id = :id', { id });
  if (!m) throw boom.notFound('Motivo no encontrado');
  const nombre = req.body?.nombre !== undefined ? texto(req.body.nombre, 120).toUpperCase() : m.nombre;
  if (!nombre) throw boom.badRequest('Escribe el motivo');
  const [dup] = await q('SELECT id FROM claim_motivos WHERE nombre = :n AND id <> :id', { n: nombre, id });
  if (dup) throw boom.conflict(`Ya existe el motivo ${nombre}`);
  const activo = req.body?.activo !== undefined ? (req.body.activo ? 1 : 0) : m.activo;
  await q('UPDATE claim_motivos SET nombre = :n, activo = :a, updatedAt = NOW() WHERE id = :id', { n: nombre, a: activo, id }, db.sequelize.QueryTypes.UPDATE);
  res.json({ id, nombre, activo: !!activo });
}));

// Lineas del Listado de un contenedor (finca, fruta, cajas llenadas, embarque, termografo).
router.get('/contenedor/:codigo', jwt, ruta(async (req, res) => {
  const codigo = texto(req.params.codigo, 20).toUpperCase();
  if (!codigo) throw boom.badRequest('Escribe el contenedor');
  const filas = await q(`SELECT ${DATOS_LISTADO} FROM Listados l ${JOINS_LISTADO}
    WHERE c.contenedor = :codigo AND (l.habilitado IS NULL OR l.habilitado = 1) ORDER BY l.fecha DESC, l.id`,
  { codigo, termografos: await termografos.articulos() });
  if (!filas.length) throw boom.notFound(`El contenedor ${codigo} no está en el Listado`);
  res.json(filas);
}));

// Valor por caja sugerido: el ultimo usado para esa fruta (combo) en ese tipo de reclamo.
router.get('/valor-caja', jwt, ruta(async (req, res) => {
  const combo = num(req.query.combo);
  const tipo = TIPOS.includes(req.query.tipo) ? req.query.tipo : null;
  if (!combo || !tipo) return res.json({ valor: null });
  const [f] = await q(`SELECT x.valor_caja FROM claim_lineas x JOIN claims c ON c.id = x.claim_id
    WHERE x.id_producto = :combo AND c.tipo = :tipo AND c.eliminado = 0 AND x.valor_caja > 0
    ORDER BY c.fecha DESC, x.id DESC LIMIT 1`, { combo, tipo });
  return res.json({ valor: f ? Number(f.valor_caja) : null });
}));

// ── Consulta ──
router.get('/', jwt, ruta(async (req, res) => {
  const { where, r } = filtros(req.query);
  const claims = await q(`${CABECERA} WHERE ${where} ORDER BY c.fecha DESC, c.id DESC LIMIT 1000`, r);
  const lineas = await lineasDe(claims.map((c) => c.id));
  const porClaim = new Map();
  lineas.forEach((l) => {
    if (!porClaim.has(l.claim_id)) porClaim.set(l.claim_id, []);
    porClaim.get(l.claim_id).push(l);
  });
  res.json(claims.map((c) => {
    const ls = porClaim.get(c.id) || [];
    const unicos = (k) => [...new Set(ls.map((l) => l[k]).filter(Boolean))].join(', ');
    return { ...c, contenedores: unicos('contenedor') || unicos('contenedor_digitado'), fincas: unicos('finca'), buques: unicos('buque'), navieras: unicos('naviera'), semanas: unicos('semana') };
  }));
}));

// Una fila por linea, con las columnas del formato de llenado de claims (para Excel).
router.get('/exportar', jwt, ruta(async (req, res) => {
  const { where, r } = filtros(req.query);
  const claims = await q(`${CABECERA} WHERE ${where} ORDER BY c.fecha DESC, c.id DESC`, r);
  const porId = new Map(claims.map((c) => [c.id, c]));
  const lineas = await lineasDe(claims.map((c) => c.id));
  res.json(lineas.map((l) => ({ ...porId.get(l.claim_id), ...l, id: l.claim_id })));
}));

router.get('/:id', jwt, ruta(async (req, res) => {
  const [c] = await q(`${CABECERA} WHERE c.id = :id AND c.eliminado = 0`, { id: num(req.params.id) || 0 });
  if (!c) throw boom.notFound('Claim no encontrado');
  const lineas = await lineasDe([c.id]);
  const adjuntos = await q('SELECT id, url, nombre, subido_por, createdAt FROM claim_adjuntos WHERE claim_id = :id ORDER BY id', { id: c.id });
  res.json({ ...c, lineas, adjuntos });
}));

// ── Guardar ──
async function validar(body) {
  const numero = texto(body.numero, 40).toUpperCase();
  if (!numero) throw boom.badRequest('Escribe el número del claim');
  const tipo = TIPOS.includes(body.tipo) ? body.tipo : null;
  if (!tipo) throw boom.badRequest('Elige el tipo de claim');
  const f = fecha(body.fecha);
  if (!f) throw boom.badRequest('Escribe la fecha del claim');
  const estado = ESTADOS.includes(body.estado) ? body.estado : 'Pendiente';
  const lineas = Array.isArray(body.lineas) ? body.lineas : [];
  if (!lineas.length) throw boom.badRequest('Agrega al menos un contenedor');
  const ids = [...new Set(lineas.map((l) => num(l.id_listado)).filter(Boolean))];
  const listado = ids.length ? await q(`SELECT l.id, l.id_contenedor, l.id_lugar_de_llenado, l.id_producto, c.contenedor,
      COALESCE(e.id_cliente, co.id_cliente) id_cliente
    FROM Listados l JOIN Contenedors c ON c.id = l.id_contenedor LEFT JOIN Embarques e ON e.id = l.id_embarque
    LEFT JOIN combos co ON co.id = l.id_producto WHERE l.id IN (:ids)`, { ids }) : [];
  const porId = new Map(listado.map((x) => [x.id, x]));
  const limpias = lineas.map((l, i) => {
    const ref = porId.get(num(l.id_listado));
    if (!ref) throw boom.badRequest(`Línea ${i + 1}: elige la finca y fruta del contenedor`);
    const cajas = Math.round(num(l.cajas) || 0);
    if (cajas <= 0) throw boom.badRequest(`Línea ${i + 1} (${ref.contenedor}): escribe las cajas reclamadas`);
    const valor = num(l.valor_caja);
    if (valor === null || valor < 0) throw boom.badRequest(`Línea ${i + 1} (${ref.contenedor}): escribe el valor por caja`);
    return { ref, cajas, palet: texto(l.palet, 60) || null, valor, finca: num(l.id_finca) || ref.id_lugar_de_llenado };
  });
  // Motivo por linea: por id o por nombre (si no existe se crea en el catalogo).
  const catalogo = await q('SELECT id, nombre FROM claim_motivos');
  const porNombre = new Map(catalogo.map((m) => [m.nombre, m.id]));
  const porIdMotivo = new Set(catalogo.map((m) => m.id));
  for (const [i, l] of limpias.entries()) {
    const id = num(lineas[i].motivo_id);
    const nombre = texto(lineas[i].motivo, 120).toUpperCase();
    if (id && porIdMotivo.has(id)) { l.motivo = id; continue; }
    if (!nombre) throw boom.badRequest(`Línea ${i + 1} (${l.ref.contenedor}): elige el motivo`);
    if (!porNombre.has(nombre)) {
      await q('INSERT INTO claim_motivos (nombre, activo, createdAt, updatedAt) VALUES (:n, 1, NOW(), NOW())', { n: nombre }, db.sequelize.QueryTypes.INSERT);
      porNombre.set(nombre, (await q('SELECT id FROM claim_motivos WHERE nombre = :n', { n: nombre }))[0]?.id);
    }
    l.motivo = porNombre.get(nombre);
  }
  const fincas = [...new Set(limpias.map((l) => l.finca).filter(Boolean))];
  if (fincas.length) {
    const hay = new Set((await q('SELECT id FROM almacenes WHERE id IN (:ids)', { ids: fincas })).map((x) => x.id));
    const mala = limpias.findIndex((l) => l.finca && !hay.has(l.finca));
    if (mala >= 0) throw boom.badRequest(`Línea ${mala + 1}: la finca no existe`);
  }
  return {
    numero, tipo, fecha: f, estado, semanaArribo: (() => { const m = texto(body.semana_arribo, 12).toUpperCase().replace(/^S/, '').match(/^(\d{1,2})-(\d{4})$/); return m ? `S${Number(m[1])}-${m[2]}` : null; })(),
    idCliente: limpias.find((l) => l.ref.id_cliente)?.ref.id_cliente || null,
    comentarios: texto(body.comentarios, 5000) || null,
    retiro: fecha(body.retiro_destino), fechaPago: fecha(body.fecha_pago), valorPagado: num(body.valor_pagado),
    lineas: limpias,
  };
}

async function guardarLineas(claimId, lineas, t) {
  await q('DELETE FROM claim_lineas WHERE claim_id = :id', { id: claimId }, db.sequelize.QueryTypes.DELETE, t);
  for (const l of lineas) {
    await q(`INSERT INTO claim_lineas (claim_id, id_contenedor, contenedor, id_listado, id_lugar_de_llenado, id_producto, motivo_id, cajas, palet, valor_caja, createdAt, updatedAt)
      VALUES (:c, :ic, :cont, :il, :f, :p, :m, :cajas, :palet, :v, NOW(), NOW())`,
    { c: claimId, ic: l.ref.id_contenedor, cont: l.ref.contenedor, il: l.ref.id, f: l.finca, p: l.ref.id_producto, m: l.motivo, cajas: l.cajas, palet: l.palet, v: l.valor },
    db.sequelize.QueryTypes.INSERT, t);
  }
}

router.post('/', jwt, ruta(async (req, res) => {
  const d = await validar(req.body || {});
  const [dup] = await q('SELECT id FROM claims WHERE numero = :n AND tipo = :t AND eliminado = 0', { n: d.numero, t: d.tipo });
  if (dup) throw boom.conflict(`Ya existe el ${d.tipo} ${d.numero}`);
  const t = await db.sequelize.transaction();
  try {
    const [id] = await q(`INSERT INTO claims (numero, tipo, fecha, semana_arribo, id_cliente, comentarios, estado, retiro_destino, fecha_pago, valor_pagado, creado_por, actualizado_por, eliminado, createdAt, updatedAt)
      VALUES (:numero, :tipo, :fecha, :sa, :cli, :com, :estado, :retiro, :fp, :vp, :u, :u, 0, NOW(), NOW())`,
    { numero: d.numero, tipo: d.tipo, fecha: d.fecha, sa: d.semanaArribo, cli: d.idCliente, com: d.comentarios, estado: d.estado, retiro: d.retiro, fp: d.fechaPago, vp: d.valorPagado, u: req.user?.username || null },
    db.sequelize.QueryTypes.INSERT, t);
    await guardarLineas(id, d.lineas, t);
    await t.commit();
    res.status(201).json({ id });
  } catch (e) {
    await t.rollback();
    throw e;
  }
}));

router.put('/:id', jwt, ruta(async (req, res) => {
  const id = num(req.params.id) || 0;
  const [c] = await q('SELECT id FROM claims WHERE id = :id AND eliminado = 0', { id });
  if (!c) throw boom.notFound('Claim no encontrado');
  const d = await validar(req.body || {});
  const [dup] = await q('SELECT id FROM claims WHERE numero = :n AND tipo = :t AND eliminado = 0 AND id <> :id', { n: d.numero, t: d.tipo, id });
  if (dup) throw boom.conflict(`Ya existe el ${d.tipo} ${d.numero}`);
  const t = await db.sequelize.transaction();
  try {
    await q(`UPDATE claims SET numero = :numero, tipo = :tipo, fecha = :fecha, semana_arribo = :sa, id_cliente = :cli, comentarios = :com,
        estado = :estado, retiro_destino = :retiro, fecha_pago = :fp, valor_pagado = :vp, actualizado_por = :u, updatedAt = NOW() WHERE id = :id`,
    { id, numero: d.numero, tipo: d.tipo, fecha: d.fecha, sa: d.semanaArribo, cli: d.idCliente, com: d.comentarios, estado: d.estado, retiro: d.retiro, fp: d.fechaPago, vp: d.valorPagado, u: req.user?.username || null },
    db.sequelize.QueryTypes.UPDATE, t);
    await guardarLineas(id, d.lineas, t);
    await t.commit();
    res.json({ id });
  } catch (e) {
    await t.rollback();
    throw e;
  }
}));

// Eliminar (logico): solo el Super administrador.
router.delete('/:id', jwt, ruta(async (req, res) => {
  if (normalizeRole(req.user?.id_rol) !== ROLES.SUPER_ADMIN) throw boom.forbidden('Solo el Super administrador puede eliminar claims');
  await q('UPDATE claims SET eliminado = 1, actualizado_por = :u, updatedAt = NOW() WHERE id = :id', { id: num(req.params.id) || 0, u: req.user?.username || null }, db.sequelize.QueryTypes.UPDATE);
  res.json({ ok: true });
}));

// ── Soportes (Drive): carpeta del modulo CLAIMS (detalles.carpeta) o la de soportes de Gestion Documental ──
async function carpetaDrive() {
  const leer = async (modulo, campo) => {
    const [c] = await q(`SELECT detalles FROM ${db.configuracion.getTableName()} WHERE modulo = :m`, { m: modulo }).catch(() => []);
    try { return String(JSON.parse(c?.detalles || '{}')[campo] || '').trim(); } catch { return ''; }
  };
  const c = (await leer('CLAIMS', 'carpeta')) || (await leer('Proforma', 'carpetaSoportes'));
  return c.replace(/^.*\/folders\/([^/?#]+).*$/, '$1');
}

router.post('/:id/adjuntos', jwt, (req, res, next) => subir(req, res, (err) => (err ? next(err) : next())), ruta(async (req, res) => {
  const id = num(req.params.id) || 0;
  const [c] = await q('SELECT id, numero, tipo FROM claims WHERE id = :id AND eliminado = 0', { id });
  if (!c) throw boom.notFound('Claim no encontrado');
  if (!req.files?.length) throw boom.badRequest('Adjunta al menos un archivo');
  const carpeta = await carpetaDrive();
  if (!carpeta) throw boom.badRequest('No hay carpeta de Drive configurada para los soportes de claims.');
  const { subirArchivoASubcarpeta } = require('../../services/googleDrive/cargueFotos');
  const sub = `${c.tipo} ${c.numero}`;
  for (const [i, f] of req.files.entries()) {
    const base = path.basename(f.originalname || `soporte${i + 1}`).replace(/[\\/:*?"<>|']/g, '').trim();
    const subido = await subirArchivoASubcarpeta({ buffer: f.buffer, mimetype: f.mimetype, nombre: `${sub} - ${base}`, carpetaPadreId: carpeta, subcarpeta: sub });
    await q(`INSERT INTO claim_adjuntos (claim_id, drive_id, url, nombre, subido_por, createdAt, updatedAt) VALUES (:c, :d, :url, :n, :u, NOW(), NOW())`,
    { c: id, d: subido?.id || null, url: subido?.webViewLink || subido?.url || null, n: base, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
  }
  res.json(await q('SELECT id, url, nombre, subido_por, createdAt FROM claim_adjuntos WHERE claim_id = :id ORDER BY id', { id }));
}));

module.exports = router;
