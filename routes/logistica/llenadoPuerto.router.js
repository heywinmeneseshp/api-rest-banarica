const express = require('express');
const passport = require('passport');
const LlenadoPuertoService = require('../../services/logistica/llenadoPuerto.service');

// App de Puerto (app-puerto): llenado de contenedores que funciona sin internet.
const router = express.Router();
const service = new LlenadoPuertoService();
const jwt = passport.authenticate('jwt', { session: false });

/**
 * @swagger
 * /llenado-puerto/catalogos:
 *   get:
 *     summary: Catalogos para trabajar sin internet (semanas, embarques, contenedores, productos, motivos, insumos)
 *     tags: [LlenadoPuerto]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: OK }
 */
router.get('/catalogos', jwt, async (req, res, next) => {
  try {
    res.json(await service.catalogos(req.user, { semanas: req.query.semanas, version: req.query.version }));
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /llenado-puerto/registrar:
 *   post:
 *     summary: Registra un llenado de contenedor (idempotente por uuid)
 *     tags: [LlenadoPuerto]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Resultado del llenado (id_listado para subir las fotos, avisos) }
 */
router.post('/registrar', jwt, async (req, res, next) => {
  try {
    res.json(await service.registrar(req.body || {}, req.user));
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /llenado-puerto/estado:
 *   post:
 *     summary: Estado de varios llenados enviados (por uuid)
 *     tags: [LlenadoPuerto]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: OK }
 */
router.post('/estado', jwt, async (req, res, next) => {
  try {
    res.json(await service.estado(req.body?.uuids));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
