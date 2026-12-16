const express = require('express');
const passport = require('passport');
const multer = require('multer');
const path = require('path');
const boom = require('@hapi/boom');
const db = require('../../models');
const { normalizeRole, ROLES } = require('../../middlewares/auth.handler');

// Recepcion Puerto: lineas del Programador con movimientos de puerto (configurables), con fecha,
// placa, conductor, fruta, cajas y seriales, y fotos de evidencia de la recepcion en Google Drive.
const router = express.Router();
const jwt = passport.authenticate('jwt', { session: false });
const q = (sql, replacements, type = db.sequelize.QueryTypes.SELECT) => db.sequelize.query(sql, { replacements, type });
const MODULO = 'Recepcion_puerto';
const T = (m) => db[m].getTableName();

async function leerConfig() {
  const fila = await db.configuracion.findOne({ where: { modulo: MODULO } });
  let d = {};
  try { d = typeof fila?.detalles === 'string' ? JSON.parse(fila.detalles) : (fila?.detalles || {}); } catch { d = {}; }
  const movimientos = Array.isArray(d.movimientos) && d.movimientos.length ? d.movimientos.map((x) => String(x).trim()).filter(Boolean) : ['Puerto'];
  // Articulos (productos con serial) cuyos seriales se muestran; vacio = todos.
  const articulos = Array.isArray(d.articulos) ? d.articulos.map((x) => String(x).trim()).filter(Boolean) : [];
  return { movimientos, carpetaDrive: String(d.carpetaDrive || ''), articulos };
}

// Configurar: super administrador o el permiso de boton indicado.
const permisoBoton = (boton, mensaje) => async (req, res, next) => {
  try {
    if (normalizeRole(req.user?.id_rol) === ROLES.SUPER_ADMIN) return next();
    const fila = await db.configuracion.findOne({ where: { modulo: req.user?.username } });
    let botones = [];
    try { botones = JSON.parse(fila?.detalles || '{}').botones || []; } catch { botones = []; }
    if (Array.isArray(botones) && botones.includes(boton)) return next();
    return next(boom.forbidden(mensaje));
  } catch (error) {
    return next(error);
  }
};
const checkConfig = permisoBoton('recepcion_puerto_configuracion', 'Usted no tiene permiso para configurar la Recepción Puerto');
const checkConfigLlenados = permisoBoton('contenedores_llenados_configuracion', 'Usted no tiene permiso para configurar Contenedores llenados');

// Contenedores llenados: articulos (con serial) que se pueden ingresar y ver. Vacio = todos.
const MODULO_LLENADOS = 'Contenedores_llenados';
async function articulosLlenados() {
  const fila = await db.configuracion.findOne({ where: { modulo: MODULO_LLENADOS } });
  try {
    const d = JSON.parse(fila?.detalles || '{}');
    return Array.isArray(d.articulos) ? d.articulos.map((x) => String(x).trim()).filter(Boolean) : [];
  } catch { return []; }
}

router.get('/config', jwt, async (req, res, next) => {
  try {
    const conf = await leerConfig();
    // Movimientos activos del maestro y los que ya existen en el Programador (texto).
    const [tipos, usados] = await Promise.all([
      q(`SELECT movimiento FROM ${T('tipo_movimiento_vehiculos')} WHERE activo = 1`),
      q(`SELECT DISTINCT TRIM(movimiento) movimiento FROM ${T('programacion')} WHERE movimiento IS NOT NULL AND TRIM(movimiento) <> ''`),
    ]);
    const disponibles = [...new Set([...tipos, ...usados].map((x) => String(x.movimiento).trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const articulosDisponibles = await q(`SELECT consecutivo, name FROM ${T('productos')} WHERE serial = 1 AND COALESCE(isBlock, 0) = 0 ORDER BY name`);
    res.json({ ...conf, disponibles, articulosDisponibles });
  } catch (error) {
    next(error);
  }
});

router.put('/config', jwt, checkConfig, express.json(), async (req, res, next) => {
  try {
    const movimientos = [...new Set((Array.isArray(req.body?.movimientos) ? req.body.movimientos : []).map((x) => String(x).trim()).filter(Boolean))];
    if (!movimientos.length) throw boom.badRequest('Elija al menos un movimiento.');
    const carpetaDrive = String(req.body?.carpetaDrive || '').trim().slice(0, 300);
    const articulos = [...new Set((Array.isArray(req.body?.articulos) ? req.body.articulos : []).map((x) => String(x).trim()).filter(Boolean))];
    const detalles = JSON.stringify({ movimientos, carpetaDrive, articulos });
    const fila = await db.configuracion.findOne({ where: { modulo: MODULO } });
    if (fila) await fila.update({ detalles });
    else await db.configuracion.create({ modulo: MODULO, detalles });
    res.json({ movimientos, carpetaDrive, articulos });
  } catch (error) {
    next(error);
  }
});

// Lineas del periodo (fecha inicial y final, por defecto hoy).
router.get('/', jwt, async (req, res, next) => {
  try {
    const { movimientos, articulos } = await leerConfig();
    const hoy = new Date().toISOString().slice(0, 10);
    const fechaIni = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fechaIni || '') ? req.query.fechaIni : hoy;
    const fechaFin = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fechaFin || '') ? req.query.fechaFin : fechaIni;
    const lineas = await q(
      `SELECT p.id, p.fecha, p.semana, p.movimiento, p.contenedor, p.bl, v.placa, c.conductor, uo.ubicacion finca
         FROM ${T('programacion')} p
         LEFT JOIN ${T('rutas')} r ON r.id = p.ruta_id
         LEFT JOIN ${T('ubicaciones')} uo ON uo.id = r.ubicacion1
         LEFT JOIN ${T('vehiculo')} v ON v.id = p.vehiculo_id
         LEFT JOIN ${T('conductores')} c ON c.id = p.conductor_id
        WHERE p.activo = 1 AND COALESCE(p.eliminado, 0) = 0
          AND p.fecha BETWEEN :fechaIni AND :fechaFin
          AND TRIM(p.movimiento) IN (:movimientos)
        ORDER BY p.fecha DESC, p.id DESC`,
      { fechaIni, fechaFin, movimientos }
    );
    const ids = lineas.map((l) => l.id);
    const [frutas, seriales, fotos, recibos] = ids.length ? await Promise.all([
      q(`SELECT pv.programacion_id id, pv.producto_id producto, co.nombre fruta, pv.cantidad cajas
           FROM ${T('productos_viajes')} pv LEFT JOIN ${T('combos')} co ON co.id = pv.producto_id
          WHERE pv.programacion_id IN (:ids) AND COALESCE(pv.activo, 1) = 1 ORDER BY pv.id`, { ids }),
      q(`SELECT ps.programacion_id id, COALESCE(NULLIF(s.bag_pack, ''), s.serial) serial, COALESCE(pr.name, s.cons_producto) producto, ps.createdAt registrado
           FROM ${T('programacion_serial')} ps JOIN ${T('serial_de_articulos')} s ON s.id = ps.serial_articulo_id
           LEFT JOIN ${T('productos')} pr ON pr.consecutivo = s.cons_producto
          WHERE ps.programacion_id IN (:ids) AND ps.activo = 1 ${articulos.length ? 'AND s.cons_producto IN (:articulos)' : ''} ORDER BY ps.id`, { ids, articulos }),
      q('SELECT id, programacion_id, url, nombre, subido_por, createdAt fecha FROM recepcion_puerto_fotos WHERE programacion_id IN (:ids) ORDER BY id', { ids }),
      q('SELECT programacion_id, producto, contenedor, cajas, contenedor_creado, recibido_por, observaciones, detalle, createdAt fecha FROM recepcion_puerto_recibos WHERE programacion_id IN (:ids) ORDER BY id', { ids }),
    ]) : [[], [], [], []];
    const R = {};
    recibos.forEach((r) => { (R[r.programacion_id] = R[r.programacion_id] || []).push(r); });
    const reciboDe = (r) => ({
      producto: r.producto, contenedor: r.contenedor, cajas: Number(r.cajas || 0), creado: Boolean(r.contenedor_creado), por: r.recibido_por,
      fecha: r.fecha, observaciones: r.observaciones || '', detalle: (() => { try { return JSON.parse(r.detalle || '[]'); } catch { return []; } })(),
    });
    const agrupar = (rows, key = 'id') => rows.reduce((a, r) => { (a[r[key]] = a[r[key]] || []).push(r); return a; }, {});
    const F = agrupar(frutas); const S = agrupar(seriales); const P = agrupar(fotos, 'programacion_id');
    res.json({
      fechaIni,
      fechaFin,
      movimientos,
      filas: lineas.map((l) => ({
        ...l,
        frutas: (F[l.id] || []).map((f) => ({ producto: f.producto, fruta: f.fruta || '', cajas: Number(f.cajas || 0) })),
        cajas: (F[l.id] || []).reduce((s, f) => s + Number(f.cajas || 0), 0),
        // Serial con la fecha y hora en que se registro (asigno) en el Programador.
        seriales: (S[l.id] || []).filter((s) => s.serial).map((s) => ({ serial: s.serial, producto: s.producto || '', registrado: s.registrado })),
        // Recibos de la linea: por fruta (producto) o de la linea completa (producto null).
        recibos: (R[l.id] || []).map(reciboDe),
        fotos: (P[l.id] || []).map((f) => ({ id: f.id, url: f.url, nombre: f.nombre, subido_por: f.subido_por, fecha: f.fecha })),
      })),
    });
  } catch (error) {
    next(error);
  }
});

const subirFotos = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => (/\.(jpe?g|png|webp|heic|heif)$/i.test(file.originalname || '')
    ? cb(null, true)
    : cb(boom.badRequest('Las evidencias deben ser fotos (JPG, PNG, WEBP o HEIC).'))),
});

// Sube una o varias fotos de evidencia de la recepcion de una linea.
router.post('/:id/fotos', jwt, subirFotos.array('fotos', 20), async (req, res, next) => {
  try {
    const [linea] = await q(
      `SELECT p.id, p.fecha, p.movimiento, v.placa FROM ${T('programacion')} p LEFT JOIN ${T('vehiculo')} v ON v.id = p.vehiculo_id WHERE p.id = :id`,
      { id: req.params.id }
    );
    if (!linea) throw boom.notFound('La línea no existe.');
    if (!req.files?.length) throw boom.badRequest('Adjunte al menos una foto.');
    const { carpetaDrive } = await leerConfig();
    const carpeta = carpetaDrive.trim().replace(/^.*\/folders\/([^/?#]+).*$/, '$1');
    if (!carpeta) throw boom.badRequest('Configure la carpeta de Drive para las evidencias (⚙ Configuración).');
    const limpio = (s) => String(s || '').replace(/[\\/:*?"<>|']/g, '').replace(/\s+/g, ' ').trim();
    const fecha = String(linea.fecha || '').slice(0, 10);
    const { subirArchivoASubcarpeta } = require('../../services/googleDrive/cargueFotos');
    const [{ n: previas } = { n: 0 }] = await q('SELECT COUNT(*) n FROM recepcion_puerto_fotos WHERE programacion_id = :id', { id: linea.id });
    let k = Number(previas);
    for (const file of req.files) {
      k += 1;
      const nombre = `${[fecha, limpio(linea.placa), `Linea ${linea.id}`].filter(Boolean).join(' - ')} - ${k}${path.extname(file.originalname || '').toLowerCase() || '.jpg'}`;
      const subido = await subirArchivoASubcarpeta({
        buffer: file.buffer, mimetype: file.mimetype, nombre, carpetaPadreId: carpeta, subcarpeta: `${fecha} - ${limpio(linea.placa) || 'Sin placa'}`,
      });
      await q(`INSERT INTO recepcion_puerto_fotos (programacion_id, drive_id, url, nombre, subido_por, createdAt, updatedAt)
               VALUES (:id, :did, :url, :nombre, :u, NOW(), NOW())`,
      { id: linea.id, did: subido.id, url: subido.url, nombre, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    }
    const fotos = await q('SELECT id, url, nombre, subido_por, createdAt fecha FROM recepcion_puerto_fotos WHERE programacion_id = :id ORDER BY id', { id: linea.id });
    res.json({ fotos });
  } catch (error) {
    next(error);
  }
});

// Quita una foto de la linea (el archivo sigue en Drive).
router.delete('/fotos/:fotoId', jwt, async (req, res, next) => {
  try {
    const [f] = await q('SELECT id, programacion_id FROM recepcion_puerto_fotos WHERE id = :id', { id: req.params.fotoId });
    if (!f) throw boom.notFound('La foto no existe.');
    await q('DELETE FROM recepcion_puerto_fotos WHERE id = :id', { id: f.id }, db.sequelize.QueryTypes.DELETE);
    const fotos = await q('SELECT id, url, nombre, subido_por, createdAt fecha FROM recepcion_puerto_fotos WHERE programacion_id = :id ORDER BY id', { id: f.programacion_id });
    res.json({ fotos });
  } catch (error) {
    next(error);
  }
});

// ── Recibir: la fruta de la linea se lleva a un contenedor existente o a uno nuevo ──
const FORMATO_CONTENEDOR = /^[A-Z]{4}\d{7}$/;
const LUGAR_PUERTO = 'PORT'; // almacen «PUERTO»: lugar de llenado de lo recibido en puerto
// Capacidad de cajas por contenedor de cada fruta (combo): (palets - 1) palets completos + 1 mini palet.
const SQL_CAPACIDAD = `(co.palets_por_contenedor - 1) * co.cajas_por_palet + COALESCE(co.cajas_por_mini_palet, co.cajas_por_palet)`;
async function capacidades(ids) {
  if (!ids.length) return {};
  const filas = await q(`SELECT co.id, co.nombre, ${SQL_CAPACIDAD} cap FROM ${T('combos')} co WHERE co.id IN (:ids)`, { ids });
  return Object.fromEntries(filas.map((f) => [f.id, { nombre: f.nombre, cap: Number(f.cap) > 0 ? Number(f.cap) : null }]));
}
// Ocupacion del contenedor: suma de (cajas / capacidad) de cada fruta; 1 = lleno. Una sola fruta
// llega hasta su capacidad; con varias frutas, cada una ocupa su parte.
async function ocupacionContenedor(codigo) {
  const filas = await q(
    `SELECT li.id_producto producto, SUM(li.cajas_unidades) cajas
       FROM ${T('Listado')} li JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
      WHERE c.contenedor = :c AND li.habilitado = 1 AND li.id_producto IS NOT NULL
      GROUP BY li.id_producto`, { c: codigo });
  const caps = await capacidades(filas.map((f) => f.producto));
  return {
    ocupacion: filas.reduce((s, f) => s + (caps[f.producto]?.cap ? Number(f.cajas || 0) / caps[f.producto].cap : 0), 0),
    frutas: filas.map((f) => ({ producto: f.producto, fruta: caps[f.producto]?.nombre || '', cajas: Number(f.cajas || 0), capacidad: caps[f.producto]?.cap || null })),
  };
}

// Resumen de contenedores para elegir: semana, booking, frutas con cajas y ocupacion.
async function resumenContenedores(codigos) {
  if (!codigos.length) return [];
  const filas = await q(
    `SELECT c.contenedor, s.consecutivo semana, COALESCE(NULLIF(e.booking, ''), e.bl) booking, li.id_producto producto,
            co.nombre fruta, SUM(li.cajas_unidades) cajas, ${SQL_CAPACIDAD} cap, MAX(li.id) ult
       FROM ${T('Listado')} li
       JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
       LEFT JOIN ${T('Embarque')} e ON e.id = li.id_embarque
       LEFT JOIN ${T('semanas')} s ON s.id = e.id_semana
       LEFT JOIN ${T('combos')} co ON co.id = li.id_producto
      WHERE c.contenedor IN (:codigos) AND li.habilitado = 1 AND COALESCE(c.habilitado, 1) = 1
      GROUP BY c.contenedor, s.consecutivo, e.booking, e.bl, li.id_producto, co.nombre, co.palets_por_contenedor, co.cajas_por_palet, co.cajas_por_mini_palet`,
    { codigos }
  );
  const por = new Map();
  filas.forEach((f) => {
    if (!por.has(f.contenedor)) por.set(f.contenedor, { contenedor: f.contenedor, semana: f.semana || '', booking: f.booking || '', frutas: [], cajas: 0, ocupacion: 0, ult: 0 });
    const c = por.get(f.contenedor);
    c.ult = Math.max(c.ult, Number(f.ult || 0));
    if (f.producto) {
      const cajas = Number(f.cajas || 0);
      const cap = Number(f.cap) > 0 ? Number(f.cap) : null;
      c.frutas.push({ producto: f.producto, fruta: f.fruta || '', cajas, capacidad: cap });
      c.cajas += cajas;
      if (cap) c.ocupacion += cajas / cap;
    }
  });
  return [...por.values()].map((c) => ({ ...c, ocupacion: Math.round(c.ocupacion * 1000) / 1000 })).sort((a, b) => b.ult - a.ult);
}

router.get('/llenados/config', jwt, async (req, res, next) => {
  try {
    const [articulos, disponibles] = await Promise.all([
      articulosLlenados(),
      q(`SELECT consecutivo, name FROM ${T('productos')} WHERE serial = 1 AND COALESCE(isBlock, 0) = 0 ORDER BY name`),
    ]);
    res.json({ articulos, disponibles });
  } catch (error) {
    next(error);
  }
});

// Embarques para asignar el Booking a mano (ultimas 8 semanas), por booking, BL o semana.
router.get('/embarques', jwt, async (req, res, next) => {
  try {
    const texto = String(req.query.q || '').trim();
    if (texto.length < 2) return res.json({ embarques: [] });
    // Solo embarques que tienen esa fruta en la Programacion de corte.
    const productos = String(req.query.productos || '').split(',').map(Number).filter(Boolean);
    const porFruta = productos.length
      ? `AND EXISTS (SELECT 1 FROM programacion_corte pc WHERE pc.id_embarque = e.id AND pc.id_combo IN (:productos))`
      : '';
    const embarques = await q(
      `SELECT e.id, COALESCE(NULLIF(e.booking, ''), e.bl) booking, s.consecutivo semana, de.destino, COALESCE(NULLIF(nv.cod, ''), nv.navieras) linea
         FROM ${T('Embarque')} e
         LEFT JOIN ${T('semanas')} s ON s.id = e.id_semana
         LEFT JOIN ${T('Destino')} de ON de.id = e.id_destino
         LEFT JOIN ${T('Naviera')} nv ON nv.id = e.id_naviera
        WHERE (e.booking LIKE :like OR e.bl LIKE :like OR s.consecutivo LIKE :like)
          AND COALESCE(s.fecha_fin, CURDATE()) >= DATE_SUB(CURDATE(), INTERVAL 8 WEEK) ${porFruta}
        ORDER BY s.fecha_fin DESC, e.id DESC LIMIT 15`,
      { like: `%${texto}%`, productos }
    );
    res.json({ embarques });
  } catch (error) {
    next(error);
  }
});

// Fecha del ultimo registro de Contenedores Puerto (filtro predeterminado).
router.get('/llenados/ultima-fecha', jwt, async (req, res, next) => {
  try {
    const [r] = await q(
      `SELECT DATE_FORMAT(MAX(li.fecha), '%Y-%m-%d') fecha FROM ${T('Listado')} li
         JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
        WHERE li.habilitado = 1 AND li.id_producto IS NOT NULL AND c.contenedor IN (
          SELECT contenedor FROM recepcion_puerto_recibos WHERE contenedor_creado = 1
          UNION
          SELECT contenedor FROM llenados_puerto WHERE estado = 'ok' AND JSON_EXTRACT(resultado, '$.contenedorCreado') = true)`
    );
    res.json({ fecha: r?.fecha || '' });
  } catch (error) {
    next(error);
  }
});

// Frutas programadas en la Programacion de corte para la semana del contenedor. Si el contenedor no tiene
// semana (Booking predeterminado), se usa la semana de la fecha de la linea.
router.get('/llenados/frutas', jwt, async (req, res, next) => {
  try {
    const semana = String(req.query.semana || '').trim().toUpperCase();
    const fecha = String(req.query.fecha || '').slice(0, 10);
    let [s] = semana && semana !== 'S00-2000' ? await q(`SELECT id, consecutivo FROM ${T('semanas')} WHERE consecutivo = :semana`, { semana }) : [];
    if (!s && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      [s] = await q(`SELECT id, consecutivo FROM ${T('semanas')} WHERE :fecha BETWEEN fecha_inicio AND fecha_fin ORDER BY id DESC LIMIT 1`, { fecha });
    }
    if (!s) return res.json({ semana: '', frutas: [] });
    const frutas = await q(
      `SELECT DISTINCT co.id, co.nombre FROM programacion_corte pc
         JOIN ${T('Embarque')} e ON e.id = pc.id_embarque
         JOIN ${T('combos')} co ON co.id = pc.id_combo
        WHERE e.id_semana = :id ORDER BY co.nombre`,
      { id: s.id }
    );
    res.json({ semana: s.consecutivo, frutas });
  } catch (error) {
    next(error);
  }
});

// Agrega una fruta al contenedor: linea nueva copiada de la mas reciente del contenedor.
router.post('/llenados/producto', jwt, express.json(), async (req, res, next) => {
  try {
    const idContenedor = Number(req.body?.id_contenedor);
    const idProducto = Number(req.body?.id_producto);
    const cajas = Number(req.body?.cajas);
    if (!idContenedor || !idProducto) throw boom.badRequest('Faltan el contenedor o la fruta.');
    if (!Number.isInteger(cajas) || cajas <= 0) throw boom.badRequest('Indique las cajas.');
    if (!(await db.combos.findByPk(idProducto, { attributes: ['id'] }))) throw boom.badRequest('La fruta no existe.');
    const base = await db.Listado.findOne({ where: { id_contenedor: idContenedor, habilitado: true }, order: [['id', 'DESC']], raw: true });
    if (!base) throw boom.notFound('El contenedor no tiene líneas.');
    const { id: _i, createdAt: _c, updatedAt: _u, ...copia } = base; // eslint-disable-line no-unused-vars
    const nueva = await db.Listado.create({
      ...copia, id_producto: idProducto, cajas_unidades: cajas,
      evidencia_cargada: false, evidencia_total_fotos: 0, evidencia_carpeta_url: null, evidencia_carpeta_id: null,
    });
    const ListadoService = require('../../services/logistica/listado.service');
    await new ListadoService().registrarHistorialListado({
      listado_id: nueva.id, accion: 'creado', usuario: req.user?.username, datosAnteriores: null, datosNuevos: nueva.toJSON(),
    }).catch(() => {});
    res.json({ ok: true, id: nueva.id });
  } catch (error) {
    next(error);
  }
});

// Quita una fruta del contenedor (deshabilita sus lineas). El contenedor debe conservar al menos una fruta.
router.post('/llenados/producto/quitar', jwt, express.json(), async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    if (!ids.length) throw boom.badRequest('Faltan las líneas.');
    const lineas = await db.Listado.findAll({ where: { id: ids, habilitado: true }, raw: true });
    if (!lineas.length) throw boom.notFound('No se encontraron las líneas.');
    const contenedores = [...new Set(lineas.map((l) => l.id_contenedor))];
    if (contenedores.length !== 1) throw boom.badRequest('Las líneas deben ser de un mismo contenedor.');
    const restantes = await db.Listado.count({ where: { id_contenedor: contenedores[0], habilitado: true, id: { [require('sequelize').Op.notIn]: lineas.map((l) => l.id) } } });
    if (!restantes) throw boom.badRequest('El contenedor debe conservar al menos una fruta.');
    await db.Listado.update({ habilitado: false }, { where: { id: lineas.map((l) => l.id) } });
    const ListadoService = require('../../services/logistica/listado.service');
    const listadoService = new ListadoService();
    for (const l of lineas) {
      await listadoService.registrarHistorialListado({
        listado_id: l.id, accion: 'eliminado', usuario: req.user?.username, datosAnteriores: l, datosNuevos: { ...l, habilitado: false },
      }).catch(() => {});
    }
    res.json({ ok: true, lineas: lineas.length });
  } catch (error) {
    next(error);
  }
});

// Cambia las cajas de una fruta del contenedor (Listado y su recibo de Recepcion Puerto). Si la fruta tiene
// varias lineas, la diferencia se aplica a la ultima.
router.put('/llenados/cajas', jwt, express.json(), async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    const total = Number(req.body?.cajas);
    if (!ids.length) throw boom.badRequest('Faltan las líneas.');
    if (!Number.isInteger(total) || total <= 0) throw boom.badRequest('Las cajas deben ser un número entero mayor que 0.');
    const lineas = await db.Listado.findAll({ where: { id: ids, habilitado: true }, order: [['id', 'ASC']], raw: true });
    if (!lineas.length) throw boom.notFound('No se encontraron las líneas.');
    const ultima = lineas[lineas.length - 1];
    const otras = lineas.slice(0, -1).reduce((s, l) => s + Number(l.cajas_unidades || 0), 0);
    const nuevas = total - otras;
    if (nuevas <= 0) throw boom.badRequest(`Esta fruta tiene varias líneas; el mínimo es ${otras + 1} cajas.`);
    const transaction = await db.sequelize.transaction();
    try {
      await db.Listado.update({ cajas_unidades: nuevas }, { where: { id: ultima.id }, transaction });
      // Recepcion Puerto: el recibo que creo esa linea (ids_listado[i] <-> detalle[i]) queda con las mismas cajas.
      const recibos = await db.sequelize.query(
        'SELECT id, ids_listado, detalle FROM recepcion_puerto_recibos WHERE JSON_CONTAINS(ids_listado, CAST(:id AS JSON))',
        { replacements: { id: String(ultima.id) }, type: db.sequelize.QueryTypes.SELECT, transaction }
      );
      for (const r of recibos) {
        const idsL = typeof r.ids_listado === 'string' ? JSON.parse(r.ids_listado) : (r.ids_listado || []);
        const det = typeof r.detalle === 'string' ? JSON.parse(r.detalle || '[]') : (r.detalle || []);
        const k = idsL.map(Number).indexOf(ultima.id);
        if (k >= 0 && det[k]) det[k].cajas = nuevas;
        else if (idsL.length === 1) det.splice(0, det.length, { ...(det[0] || { producto: ultima.id_producto }), cajas: nuevas });
        const cajasRecibo = det.length ? det.reduce((s, d) => s + Number(d.cajas || 0), 0) : nuevas;
        await db.sequelize.query('UPDATE recepcion_puerto_recibos SET detalle = :det, cajas = :cajas, updatedAt = NOW() WHERE id = :id',
          { replacements: { det: JSON.stringify(det), cajas: cajasRecibo, id: r.id }, transaction });
      }
      await transaction.commit();
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
    const ListadoService = require('../../services/logistica/listado.service');
    await new ListadoService().registrarHistorialListado({
      listado_id: ultima.id, accion: 'editado', usuario: req.user?.username, datosAnteriores: ultima, datosNuevos: { ...ultima, cajas_unidades: nuevas },
    }).catch(() => {});
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Cambia la fruta de lineas del Listado (las de una fruta de un contenedor).
router.put('/llenados/producto', jwt, express.json(), async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    const idProducto = Number(req.body?.id_producto);
    if (!ids.length || !idProducto) throw boom.badRequest('Faltan las líneas o la fruta.');
    if (!(await db.combos.findByPk(idProducto, { attributes: ['id'] }))) throw boom.badRequest('La fruta no existe.');
    const lineas = await db.Listado.findAll({ where: { id: ids, habilitado: true }, raw: true });
    if (!lineas.length) throw boom.notFound('No se encontraron las líneas.');
    await db.Listado.update({ id_producto: idProducto }, { where: { id: lineas.map((l) => l.id) } });
    const ListadoService = require('../../services/logistica/listado.service');
    const listadoService = new ListadoService();
    for (const l of lineas) {
      await listadoService.registrarHistorialListado({
        listado_id: l.id, accion: 'editado', usuario: req.user?.username, datosAnteriores: l, datosNuevos: { ...l, id_producto: idProducto },
      }).catch(() => {});
    }
    res.json({ ok: true, lineas: lineas.length });
  } catch (error) {
    next(error);
  }
});

// Corrige el codigo de un contenedor (formato ABCD1234567, sin repetir otro existente).
router.put('/llenados/contenedor', jwt, express.json(), async (req, res, next) => {
  try {
    const id = Number(req.body?.id_contenedor);
    const codigo = String(req.body?.contenedor || '').trim().toUpperCase();
    if (!id) throw boom.badRequest('Falta el contenedor.');
    if (!FORMATO_CONTENEDOR.test(codigo)) throw boom.badRequest('El contenedor debe tener el formato ABCD1234567 (4 letras y 7 números).');
    const [actual] = await q(`SELECT id, contenedor FROM ${T('Contenedor')} WHERE id = :id`, { id });
    if (!actual) throw boom.notFound('El contenedor no existe.');
    if (actual.contenedor === codigo) return res.json({ ok: true });
    const [otro] = await q(`SELECT id FROM ${T('Contenedor')} WHERE contenedor = :codigo AND id <> :id AND COALESCE(habilitado, 1) = 1 LIMIT 1`, { codigo, id });
    if (otro) throw boom.conflict(`Ya existe el contenedor ${codigo}.`);
    const transaction = await db.sequelize.transaction();
    try {
      await db.sequelize.query(`UPDATE ${T('Contenedor')} SET contenedor = :codigo, updatedAt = NOW() WHERE id = :id`, { replacements: { codigo, id }, transaction });
      await db.sequelize.query('UPDATE recepcion_puerto_recibos SET contenedor = :codigo WHERE id_contenedor = :id', { replacements: { codigo, id }, transaction });
      await transaction.commit();
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
    res.json({ ok: true, anterior: actual.contenedor, contenedor: codigo });
  } catch (error) {
    next(error);
  }
});

// Asigna (o quita) el Booking de todas las lineas de un contenedor.
router.put('/llenados/booking', jwt, express.json(), async (req, res, next) => {
  try {
    const idContenedor = Number(req.body?.id_contenedor);
    let idEmbarque = req.body?.id_embarque ? Number(req.body.id_embarque) : null;
    if (!idContenedor) throw boom.badRequest('Falta el contenedor.');
    if (idEmbarque && !(await db.Embarque.findByPk(idEmbarque, { attributes: ['id'] }))) throw boom.badRequest('El Booking no existe.');
    if (!idEmbarque) {
      const pred = await db.Embarque.findOne({ where: { booking: 'N/A' }, attributes: ['id'], raw: true });
      idEmbarque = pred?.id || null;
    }
    const lineas = await db.Listado.findAll({ where: { id_contenedor: idContenedor, habilitado: true }, raw: true });
    if (!lineas.length) throw boom.notFound('El contenedor no tiene líneas.');
    await db.Listado.update({ id_embarque: idEmbarque }, { where: { id: lineas.map((l) => l.id) } });
    const [c] = await q(`SELECT contenedor FROM ${T('Contenedor')} WHERE id = :id`, { id: idContenedor });
    const ListadoService = require('../../services/logistica/listado.service');
    const listadoService = new ListadoService();
    for (const l of lineas) {
      await listadoService.registrarHistorialListado({
        listado_id: l.id, accion: 'editado', usuario: req.user?.username, datosAnteriores: l, datosNuevos: { ...l, id_embarque: idEmbarque }, contenedorCodigo: c?.contenedor,
      }).catch(() => {});
    }
    res.json({ ok: true, lineas: lineas.length });
  } catch (error) {
    next(error);
  }
});

router.put('/llenados/config', jwt, checkConfigLlenados, express.json(), async (req, res, next) => {
  try {
    const articulos = [...new Set((Array.isArray(req.body?.articulos) ? req.body.articulos : []).map((x) => String(x).trim()).filter(Boolean))];
    const detalles = JSON.stringify({ articulos });
    const fila = await db.configuracion.findOne({ where: { modulo: MODULO_LLENADOS } });
    if (fila) await fila.update({ detalles });
    else await db.configuracion.create({ modulo: MODULO_LLENADOS, detalles });
    res.json({ articulos });
  } catch (error) {
    next(error);
  }
});

// Contenedores llenados, creados desde Llenado de contenedor o Recepcion Puerto: una fila por linea del
// Listado, con los rechazos, los seriales usados en el llenado (no los de inspecciones) y evidencias. Filtros: semana, fechas, booking,
// contenedor y producto.
router.get('/llenados', jwt, async (req, res, next) => {
  try {
    const f = (k) => String(req.query[k] || '').trim().slice(0, 40);
    const semana = f('semana'); const booking = f('booking').toUpperCase(); const contenedor = f('contenedor').toUpperCase();
    const producto = f('producto'); const desde = f('fecha_inicial').slice(0, 10); const hasta = f('fecha_final').slice(0, 10);
    // Sin filtros: todos (predeterminados primero, luego los mas recientes; limite de lineas abajo).
    const where = [];
    // El Booking predeterminado (N/A, sin semana) siempre acompana a la semana filtrada.
    if (semana) where.push("(s.consecutivo = :semana OR (e.id IS NULL OR e.booking = 'N/A'))");
    if (desde) where.push('li.fecha >= :desde');
    if (hasta) where.push('li.fecha <= :hasta');
    if (booking) where.push('(e.booking LIKE :booking OR e.bl LIKE :booking)');
    if (contenedor) where.push('c.contenedor LIKE :contenedor');
    if (producto) where.push('co.nombre LIKE :producto');
    const lineas = await q(
      `SELECT li.id, li.fecha, s.consecutivo semana, COALESCE(NULLIF(e.booking, ''), e.bl) booking, (e.id IS NULL OR e.booking = 'N/A') predeterminado, c.id id_contenedor, c.contenedor,
              a.nombre llenado, de.destino, COALESCE(NULLIF(nv.cod, ''), nv.navieras) linea, li.id_producto, co.nombre producto, li.cajas_unidades cajas, ${SQL_CAPACIDAD} capacidad,
              li.evidencia_cargada, li.evidencia_total_fotos, li.evidencia_carpeta_url, li.evidencia_carpeta_id
         FROM ${T('Listado')} li
         JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
         LEFT JOIN ${T('Embarque')} e ON e.id = li.id_embarque
         LEFT JOIN ${T('semanas')} s ON s.id = e.id_semana
         LEFT JOIN ${T('almacenes')} a ON a.id = li.id_lugar_de_llenado
         LEFT JOIN ${T('Destino')} de ON de.id = e.id_destino
         LEFT JOIN ${T('Naviera')} nv ON nv.id = e.id_naviera
         LEFT JOIN ${T('combos')} co ON co.id = li.id_producto
        WHERE li.habilitado = 1 AND COALESCE(c.habilitado, 1) = 1 AND li.id_producto IS NOT NULL
          AND c.contenedor IN (
            SELECT contenedor FROM recepcion_puerto_recibos WHERE contenedor_creado = 1
            UNION
            SELECT contenedor FROM llenados_puerto WHERE estado = 'ok' AND JSON_EXTRACT(resultado, '$.contenedorCreado') = true)
          ${where.length ? `AND ${where.join(' AND ')}` : ''}
        ORDER BY (e.id IS NULL OR e.booking = 'N/A') DESC, c.id DESC, li.id LIMIT 1000`,
      { semana, desde, hasta, booking: `%${booking}%`, contenedor: `%${contenedor}%`, producto: `%${producto}%` }
    );
    const idsC = [...new Set(lineas.map((l) => l.id_contenedor))];
    const [rech, ser] = idsC.length ? await Promise.all([
      q(`SELECT r.id_contenedor, r.id, r.cantidad, r.serial_palet pallet, r.cod_productor, r.id_producto, r.id_motivo_de_rechazo, r.habilitado aprobado, a.nombre finca, co.nombre producto, m.motivo_rechazo motivo
           FROM ${T('Rechazo')} r LEFT JOIN ${T('combos')} co ON co.id = r.id_producto
           LEFT JOIN ${T('almacenes')} a ON a.consecutivo = r.cod_productor
           LEFT JOIN ${T('MotivoDeRechazo')} m ON m.id = r.id_motivo_de_rechazo
          WHERE r.id_contenedor IN (:idsC) AND COALESCE(r.eliminado, 0) = 0 AND r.origen = 'llenado' ORDER BY r.id`, { idsC }),
      articulosLlenados().then((arts) => q(`SELECT s.id_contenedor, s.bag_pack serial, s.cons_producto, p.name articulo
           FROM ${T('serial_de_articulos')} s LEFT JOIN ${T('productos')} p ON p.consecutivo = s.cons_producto
           JOIN ${T('MotivoDeUso')} mu ON mu.id = s.id_motivo_de_uso AND mu.motivo_de_uso = 'Lleneado de contenedor'
          WHERE s.id_contenedor IN (:idsC) ${arts.length ? 'AND s.cons_producto IN (:arts)' : ''} ORDER BY s.id`, { idsC, arts })),
    ]) : [[], []];
    // Cajas recepcionadas en Recepcion Puerto por linea del Listado (cada recibo guarda sus lineas en el
    // mismo orden que sus frutas; los recibos sin detalle dejaron una sola linea con todas sus cajas).
    const recibidas = {};
    const fincas = {}; // finca de origen (ruta del Programador) de cada linea recibida
    const codigosC = [...new Set(lineas.map((l) => l.contenedor))];
    if (codigosC.length) {
      const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
      const recibos = await q(
        `SELECT rc.cajas, rc.ids_listado, rc.detalle, uo.ubicacion finca
           FROM recepcion_puerto_recibos rc
           LEFT JOIN ${T('programacion')} p ON p.id = rc.programacion_id
           LEFT JOIN ${T('rutas')} ru ON ru.id = p.ruta_id
           LEFT JOIN ${T('ubicaciones')} uo ON uo.id = ru.ubicacion1
          WHERE rc.contenedor IN (:codigosC)`,
        { codigosC }
      );
      recibos.forEach((rc) => {
        const idsL = parse(rc.ids_listado, []);
        const det = parse(rc.detalle || 'null', null);
        idsL.forEach((idL, i) => {
          const cajas = Array.isArray(det) ? Number(det[i]?.cajas || 0) : (idsL.length === 1 ? Number(rc.cajas || 0) : 0);
          recibidas[idL] = (recibidas[idL] || 0) + cajas;
          if (rc.finca) (fincas[idL] = fincas[idL] || new Set()).add(rc.finca);
        });
      });
    }
    const agrupar = (filas) => filas.reduce((m, x) => { const { id_contenedor: k, ...resto } = x; (m[k] = m[k] || []).push(resto); return m; }, {});
    const R = agrupar(rech); const S = agrupar(ser);
    return res.json({
      lineas: lineas.map((l) => ({
        ...l,
        cajas: Number(l.cajas || 0),
        capacidad: Number(l.capacidad) > 0 ? Number(l.capacidad) : null,
        recepcionado: recibidas[l.id] ?? null,
        finca_origen: fincas[l.id] ? [...fincas[l.id]].join(', ') : null,
        evidencia_cargada: Boolean(l.evidencia_cargada),
        evidencia_total_fotos: Number(l.evidencia_total_fotos || 0),
        rechazos: R[l.id_contenedor] || [],
        seriales: S[l.id_contenedor] || [],
      })),
    });
  } catch (error) {
    return next(error);
  }
});

// Contenedores que el mismo usuario creo desde Recepcion Puerto en la semana indicada (la de la linea).
router.get('/mis-contenedores', jwt, async (req, res, next) => {
  try {
    const semana = String(req.query.semana || '').trim().toUpperCase();
    // Del dia: lineas del Programador con la misma fecha que la que se esta recibiendo.
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fecha || '')) ? String(req.query.fecha) : '';
    const propios = await q(
      `SELECT DISTINCT r.contenedor FROM recepcion_puerto_recibos r
         JOIN ${T('programacion')} p ON p.id = r.programacion_id
        WHERE r.contenedor_creado = 1 AND r.recibido_por = :u ${semana ? 'AND UPPER(TRIM(p.semana)) = :semana' : ''} ${fecha ? 'AND DATE(p.fecha) = :fecha' : ''}`,
      { u: req.user?.username || '', semana, fecha }
    );
    const lista = await resumenContenedores(propios.map((x) => x.contenedor));
    res.json({ contenedores: semana ? lista.filter((c) => !c.semana || c.booking === 'N/A' || c.semana.toUpperCase() === semana) : lista });
  } catch (error) {
    next(error);
  }
});

// Busqueda dinamica de contenedores (por contenedor, booking o semana) de las ultimas 5 semanas, minimo 3 caracteres.
router.get('/buscar-contenedores', jwt, async (req, res, next) => {
  try {
    const texto = String(req.query.q || '').trim().toUpperCase().slice(0, 30);
    if (texto.length < 3) return res.json({ contenedores: [] });
    const like = `%${texto}%`;
    const codigos = await q(
      `SELECT c.contenedor, MAX(li.id) ult
         FROM ${T('Listado')} li
         JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
         LEFT JOIN ${T('Embarque')} e ON e.id = li.id_embarque
         LEFT JOIN ${T('semanas')} s ON s.id = e.id_semana
        WHERE li.habilitado = 1 AND COALESCE(c.habilitado, 1) = 1
          AND (c.contenedor LIKE :like OR e.booking LIKE :like OR e.bl LIKE :like OR s.consecutivo LIKE :like)
          AND (CASE WHEN (e.id IS NULL OR e.booking = 'N/A') THEN li.fecha ELSE s.fecha_fin END) >= DATE_SUB(CURDATE(), INTERVAL 5 WEEK)
        GROUP BY c.contenedor ORDER BY ult DESC LIMIT 15`,
      { like }
    );
    return res.json({ contenedores: await resumenContenedores(codigos.map((x) => x.contenedor)) });
  } catch (error) {
    return next(error);
  }
});

// Contenedores del mismo Booking de la linea (para elegir uno existente).
router.get('/:id/contenedores', jwt, async (req, res, next) => {
  try {
    const [l] = await q(`SELECT p.bl, p.semana FROM ${T('programacion')} p WHERE p.id = :id`, { id: req.params.id });
    if (!l) throw boom.notFound('La línea no existe.');
    const filas = l.bl ? await q(
      `SELECT c.contenedor, SUM(li.cajas_unidades) cajas, MAX(li.fecha) fecha
         FROM ${T('Listado')} li
         JOIN ${T('Contenedor')} c ON c.id = li.id_contenedor
         JOIN ${T('Embarque')} e ON e.id = li.id_embarque
         JOIN ${T('semanas')} s ON s.id = e.id_semana
        WHERE li.habilitado = 1 AND COALESCE(c.habilitado, 1) = 1 AND (e.bl = :bl OR e.booking = :bl)
        GROUP BY c.contenedor ORDER BY MAX(li.id) DESC`,
      { bl: l.bl }
    ) : [];
    const contenedores = [];
    for (const f of filas) {
      const oc = await ocupacionContenedor(f.contenedor);
      contenedores.push({ contenedor: f.contenedor, cajas: Number(f.cajas || 0), fecha: f.fecha, ocupacion: Math.round(oc.ocupacion * 1000) / 1000, frutas: oc.frutas });
    }
    const prods = await q(`SELECT producto_id FROM ${T('productos_viajes')} WHERE programacion_id = :id`, { id: req.params.id });
    const caps = await capacidades(prods.map((x) => x.producto_id));
    res.json({ booking: l.bl || '', semana: l.semana || '', contenedores, capacidades: Object.fromEntries(Object.entries(caps).map(([k, v]) => [k, v.cap])) });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/recibir', jwt, express.json(), async (req, res, next) => {
  try {
    const ListadoService = require('../../services/logistica/listado.service');
    const SeguridadService = require('../../services/seguridad/seguridad.service');
    const LlenadoPuertoService = require('../../services/logistica/llenadoPuerto.service');
    const usuario = await db.usuarios.findOne({ where: { username: req.user?.username }, raw: true });
    if (!usuario) throw boom.unauthorized('Usuario no encontrado.');
    const user = { ...usuario, ...req.user, id: usuario.id };

    const [linea] = await q(`SELECT p.id, p.fecha, p.semana, p.bl FROM ${T('programacion')} p WHERE p.id = :id`, { id: req.params.id });
    if (!linea) throw boom.notFound('La línea no existe.');
    // Recepcion por fruta (body.producto) o de la linea completa.
    const fruta = req.body?.producto ? Number(req.body.producto) : null;
    // Una fruta se puede recibir en varias partes (saldo pendiente) hasta completar lo programado.
    let pendiente = null;
    if (fruta) {
      const [completa] = await q('SELECT contenedor FROM recepcion_puerto_recibos WHERE programacion_id = :id AND producto IS NULL LIMIT 1', { id: linea.id });
      if (completa) throw boom.conflict(`Esta línea ya se recibió completa en el contenedor ${completa.contenedor}.`);
      const [prog] = await q(`SELECT SUM(cantidad) cajas FROM ${T('productos_viajes')} WHERE programacion_id = :id AND producto_id = :fruta AND COALESCE(activo, 1) = 1`, { id: linea.id, fruta });
      const [rec] = await q('SELECT COALESCE(SUM(cajas), 0) cajas FROM recepcion_puerto_recibos WHERE programacion_id = :id AND producto = :fruta', { id: linea.id, fruta });
      pendiente = Number(prog?.cajas || 0) - Number(rec?.cajas || 0);
      if (pendiente <= 0) throw boom.conflict('Esta fruta ya se recibió completa.');
    } else {
      const [ya] = await q('SELECT contenedor FROM recepcion_puerto_recibos WHERE programacion_id = :id LIMIT 1', { id: linea.id });
      if (ya) throw boom.conflict(`Esta línea ya se recibió en el contenedor ${ya.contenedor}.`);
    }

    const codigo = String(req.body?.contenedor || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!codigo) throw boom.badRequest('Falta el contenedor.');
    const productos = (Array.isArray(req.body?.productos) ? req.body.productos : [])
      .map((p) => ({ producto: Number(p.producto), cajas: Math.round(Number(p.cajas)) }))
      .filter((p) => p.producto && p.cajas > 0);
    if (!productos.length) throw boom.badRequest('Indique las cajas recibidas.');
    if (fruta && productos.some((p) => p.producto !== fruta)) throw boom.badRequest('Solo se pueden recibir cajas de la fruta elegida.');
    if (pendiente != null && productos.reduce((s, p) => s + p.cajas, 0) > pendiente) throw boom.badRequest(`Solo quedan ${pendiente} cajas pendientes por recibir de esta fruta.`);
    const fecha = String(req.body?.fecha || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    // El Booking no se asigna al recibir: el contenedor conserva el suyo (uno nuevo queda con el predeterminado)
    // y se asigna a mano desde Contenedores Puerto.
    const lugar = await db.almacenes.findOne({ where: { consecutivo: LUGAR_PUERTO }, attributes: ['id'], raw: true });
    if (!lugar) throw boom.badRequest('No existe el almacén PORT (Puerto).');

    // 0. Capacidad: lo que ya tiene el contenedor mas lo recibido no puede pasar de su capacidad.
    const caps = await capacidades(productos.map((p) => p.producto));
    const sinCap = productos.filter((p) => !caps[p.producto]?.cap);
    if (sinCap.length) throw boom.badRequest(`La fruta ${sinCap.map((p) => caps[p.producto]?.nombre || p.producto).join(', ')} no tiene configurada la capacidad (palets y cajas por palet) en Combos.`);
    const previa = await ocupacionContenedor(codigo);
    const nueva = productos.reduce((s, p) => s + p.cajas / caps[p.producto].cap, 0);
    if (previa.ocupacion + nueva > 1.0001) {
      const libre = Math.max(0, 1 - previa.ocupacion);
      const detalle = productos.map((p) => `${caps[p.producto].nombre}: máximo ${Math.floor(libre * caps[p.producto].cap)} cajas`).join('; ');
      throw boom.badRequest(`Supera la capacidad del contenedor ${codigo} (${Math.round(previa.ocupacion * 100)}% ocupado). ${detalle}.`);
    }

    // 1. Contenedor: el existente (su linea mas reciente del Listado) o uno nuevo con inspeccion de vacio.
    const llenado = new LlenadoPuertoService();
    let base = await llenado.buscarLineaContenedor(codigo);
    let creado = false;
    if (!base) {
      if (!req.body?.crearContenedor) throw boom.badRequest(`El contenedor ${codigo} no existe. Marque «crear contenedor nuevo».`);
      if (!FORMATO_CONTENEDOR.test(codigo)) throw boom.badRequest('El contenedor debe tener el formato ABCD1234567 (4 letras y 7 números).');
      const hora = new Date().toTimeString().slice(0, 8);
      const r = await new SeguridadService().crearInspeccionVacio({
        fecha, contenedor: codigo, observaciones: 'Contenedor creado desde Recepción Puerto', seriales: [], semana: linea.semana,
        hora_inicio: hora, hora_fin: hora, agente: [user.nombre, user.apellido].filter(Boolean).join(' ').trim() || user.username, zona: 'Inspeccion vacio',
      }, user);
      const idListado = r?.data?.listado?.id;
      base = idListado ? await db.Listado.findByPk(idListado) : await llenado.buscarLineaContenedor(codigo);
      if (!base) throw boom.badRequest('No fue posible crear el contenedor.');
      creado = true;
    }

    // 2. Cajas: si la linea base del contenedor aun esta vacia se llena; si ya tiene fruta, se agregan
    //    lineas nuevas (no se sobrescribe lo que ya tenia).
    const historial = [];
    const ids = [];
    const transaction = await db.sequelize.transaction();
    try {
      const b = (await db.Listado.findByPk(base.id, { transaction })).toJSON();
      let vacia = !b.id_producto || !Number(b.cajas_unidades);
      for (const p of productos) {
        const cambios = { fecha, id_contenedor: b.id_contenedor, id_lugar_de_llenado: lugar.id, id_producto: p.producto, cajas_unidades: p.cajas, habilitado: true };
        if (vacia) {
          await db.Listado.update(cambios, { where: { id: b.id }, transaction });
          ids.push(b.id);
          historial.push({ id: b.id, accion: 'editado', anterior: b, nuevo: { ...b, ...cambios } });
          vacia = false;
        } else {
          const { id: _i, createdAt: _c, updatedAt: _u, ...copia } = b; // eslint-disable-line no-unused-vars
          const nueva = await db.Listado.create({ ...copia, ...cambios }, { transaction });
          ids.push(nueva.id);
          historial.push({ id: nueva.id, accion: 'creado', anterior: null, nuevo: { ...copia, ...cambios, id: nueva.id } });
        }
      }
      await db.sequelize.query(
        `INSERT INTO recepcion_puerto_recibos (programacion_id, producto, contenedor, id_contenedor, ids_listado, cajas, contenedor_creado, recibido_por, observaciones, detalle, createdAt, updatedAt)
         VALUES (:id, :fruta, :c, :idc, :ids, :cajas, :creado, :u, :obs, :det, NOW(), NOW())`,
        { replacements: { id: linea.id, fruta, c: codigo, idc: b.id_contenedor, ids: JSON.stringify(ids), cajas: productos.reduce((s, p) => s + p.cajas, 0), creado, u: user.username, obs: String(req.body?.observaciones || '').trim().slice(0, 1000) || null, det: JSON.stringify(productos) }, transaction }
      );
      await transaction.commit();
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
    const listadoService = new ListadoService();
    for (const h of historial) {
      await listadoService.registrarHistorialListado({
        listado_id: h.id, accion: h.accion, usuario: user.username, datosAnteriores: h.anterior, datosNuevos: h.nuevo, contenedorCodigo: codigo,
      }).catch(() => {});
    }
    res.json({ ok: true, contenedor: codigo, contenedorCreado: creado, ids_listado: ids });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
