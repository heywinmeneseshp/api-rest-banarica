const express = require('express');
const passport = require('passport');
const { checkSuperAdminRole } = require('../../middlewares/auth.handler');
const TermografoTiposService = require('../../services/seguridad/termografoTipos.service');

// Tipos de termografo (USB, Radio Frecuencia, ...), tipo de cada serial, tipos por combo y destinatarios de la alerta.
const router = express.Router();
const service = new TermografoTiposService();
const jwt = passport.authenticate('jwt', { session: false });
const ruta = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

router.get('/tipos', jwt, ruta(async (req, res) => res.json({ tipos: await service.tipos(), sinTipo: await service.sinTipo(), articulos: await service.articulos() })));
router.get('/articulos', jwt, ruta(async (req, res) => res.json({ articulos: await service.articulos(), productos: await service.productosConSerial() })));
router.put('/articulos', jwt, checkSuperAdminRole, ruta(async (req, res) => res.json(await service.guardarArticulos(req.body?.productos))));
router.post('/tipos', jwt, checkSuperAdminRole, ruta(async (req, res) => res.json(await service.guardarTipo(req.body || {}))));
router.get('/disponibles', jwt, ruta(async (req, res) => res.json(await service.disponibles())));
router.post('/seriales', jwt, checkSuperAdminRole, ruta(async (req, res) => res.json(await service.asignarSeriales(req.body || {}, req.user?.username))));
router.get('/combos', jwt, ruta(async (req, res) => res.json(await service.tiposPorCombo())));
router.get('/combo/:consecutivo', jwt, ruta(async (req, res) => res.json(await service.tiposDeCombo(req.params.consecutivo))));
router.put('/combo/:consecutivo', jwt, checkSuperAdminRole, ruta(async (req, res) => res.json(await service.guardarTiposDeCombo(req.params.consecutivo, req.body?.tipoIds))));
router.get('/alerta', jwt, ruta(async (req, res) => res.json(await service.usuariosAlerta())));
router.put('/alerta', jwt, checkSuperAdminRole, ruta(async (req, res) => res.json(await service.guardarUsuariosAlerta(req.body?.usuarios))));
router.post('/verificar', jwt, ruta(async (req, res) => res.json(await service.verificarContenedores(req.body?.contenedorIds))));

module.exports = router;
