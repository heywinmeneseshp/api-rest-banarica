const express = require('express');
const passport = require('passport');
const InventarioService = require('../services/inventario.service');
const { idempotencia } = require('../middlewares/idempotencia.handler');
const { Op } = require('sequelize');
const { checkSuperAdminRole, normalizeRole, ROLES } = require('../middlewares/auth.handler');

const db = require('../models');

const router = express.Router();
const service = new InventarioService();

router.use(passport.authenticate('jwt', { session: false }));

// Ajuste (Sobrante/Faltante): movimiento AJ + historial + stock en una transaccion.
router.post('/ajuste', idempotencia, async (req, res, next) => {
  try { res.json(await service.registrar('AJ', req.body, req.user)); } catch (e) { next(e); }
});

// Recepcion: movimiento RC + historial + stock en una transaccion.
router.post('/recepcion', idempotencia, async (req, res, next) => {
  try { res.json(await service.registrar('RC', req.body, req.user)); } catch (e) { next(e); }
});

// Devolucion / Liquidacion pendientes de aprobacion.
router.post('/devolucion', idempotencia, async (req, res, next) => {
  try { res.json(await service.crearPendiente('DV', req.body, req.user)); } catch (e) { next(e); }
});
router.post('/liquidacion', idempotencia, async (req, res, next) => {
  try { res.json(await service.crearPendiente('LQ', req.body, req.user)); } catch (e) { next(e); }
});

// Aprobar o rechazar una devolucion/liquidacion: { aprobar: true|false, respuesta }.
router.post('/pendiente/:consecutivo/resolver', checkSuperAdminRole, async (req, res, next) => {
  try {
    res.json(await service.resolverPendiente(req.params.consecutivo, { aprobar: req.body?.aprobar === true, respuesta: req.body?.respuesta }, req.user));
  } catch (e) { next(e); }
});

// Conciliacion: stock vs seriales disponibles vs historial. Solo lectura.
router.post('/conciliacion', async (req, res, next) => {
  try {
    const { almacenes = [], soloDiferencias = true } = req.body || {};
    res.json(await service.conciliacion({ almacenes, soloDiferencias }));
  } catch (e) { next(e); }
});

// Reinicia el corte de la conciliacion (la base pasa a ser el stock actual).
router.post('/conciliacion/base', checkSuperAdminRole, async (req, res, next) => {
  try {
    const base = await service.obtenerBase({ reiniciar: true, username: req.user?.username });
    res.json({ corte: base.corte });
  } catch (e) { next(e); }
});

// Destinatarios del aviso diario de conciliacion: correos sueltos y/o usuarios (se usa su correo).
const leerConfig = async () => {
  const fila = await db.configuracion.findOne({ where: { modulo: 'ConciliacionInventario' } });
  try { return { fila, d: JSON.parse(fila?.detalles || '{}') }; } catch { return { fila, d: {} }; }
};
const esSuperReq = (req) => normalizeRole(req.user?.id_rol) === ROLES.SUPER_ADMIN;

router.get('/conciliacion/config', async (req, res, next) => {
  try {
    const { d } = await leerConfig();
    const resp = { correos: d.correos || [], usuarios: d.usuarios || [], ultima: d.ultima || null, diferencias: d.diferencias ?? null };
    if (esSuperReq(req)) {
      resp.opciones = await db.usuarios.findAll({
        attributes: ['username', 'nombre', 'apellido', 'email'],
        where: { isBlock: { [Op.not]: true } },
        order: [['nombre', 'ASC']],
        raw: true,
      });
    }
    res.json(resp);
  } catch (e) { next(e); }
});
router.put('/conciliacion/config', checkSuperAdminRole, async (req, res, next) => {
  try {
    const correos = (Array.isArray(req.body?.correos) ? req.body.correos : [])
      .map((c) => String(c || '').trim()).filter((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)).slice(0, 20);
    const pedidos = (Array.isArray(req.body?.usuarios) ? req.body.usuarios : []).map((u) => String(u || '').trim()).filter(Boolean);
    const usuarios = pedidos.length
      ? (await db.usuarios.findAll({ attributes: ['username'], where: { username: { [Op.in]: pedidos } }, raw: true })).map((u) => u.username)
      : [];
    const { fila, d } = await leerConfig();
    const detalles = JSON.stringify({ ...d, correos, usuarios });
    if (fila) await db.configuracion.update({ detalles }, { where: { modulo: 'ConciliacionInventario' } });
    else await db.configuracion.create({ modulo: 'ConciliacionInventario', habilitado: true, detalles });
    res.json({ correos, usuarios });
  } catch (e) { next(e); }
});

module.exports = router;
