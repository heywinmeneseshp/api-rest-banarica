const express = require('express');
const passport = require('passport');
const boom = require('@hapi/boom');

const AsistenteService = require('../../services/ai/asistente.service');
const { normalizeRole } = require('../../middlewares/auth.handler');
const env = require('../../config/env');

const router = express.Router();
const service = new AsistenteService();

// El asistente siempre exige sesion: la base de datos de solo lectura no debe
// quedar expuesta a traves de un endpoint publico.
const requiereSesion = passport.authenticate('jwt', { session: false });

// AI_ROLES_PERMITIDOS vacio = cualquier usuario autenticado. Si se define, solo
// esos roles (separados por coma) pueden usar el asistente.
function rolPermitido(user) {
  const permitidos = String(env.aiRolesPermitidos || '')
    .split(',')
    .map((rol) => rol.trim())
    .filter(Boolean);
  return permitidos.length === 0 || permitidos.includes(normalizeRole(user?.id_rol));
}

function soloRolesPermitidos(req, res, next) {
  if (rolPermitido(req.user)) return next();
  return next(boom.forbidden('Usted no tiene permiso para usar el asistente de IA.'));
}

/**
 * @swagger
 * /asistente/estado:
 *   get:
 *     summary: Indica si el asistente de IA esta configurado
 *     tags: [Asistente IA]
 *     responses:
 *       200: { description: OK }
 */
// "permitido": si el usuario actual puede usarlo (la app solo muestra el boton en ese caso).
router.get('/estado', requiereSesion, (req, res) => {
  res.json({ ...service.estado(), permitido: rolPermitido(req.user) });
});

/**
 * @swagger
 * /asistente/chat:
 *   post:
 *     summary: Pregunta al asistente de IA (solo lectura sobre la base de datos)
 *     tags: [Asistente IA]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               mensajes:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     role: { type: string, enum: [user, assistant] }
 *                     content: { type: string }
 *     responses:
 *       200: { description: Respuesta del asistente }
 *       400: { description: Pregunta invalida }
 *       401: { description: No autenticado }
 *       403: { description: Sin permiso }
 */
router.post('/chat', requiereSesion, soloRolesPermitidos, async (req, res, next) => {
  try {
    const resultado = await service.chat({
      mensajes: req.body?.mensajes,
      usuario: req.user,
    });
    res.json(resultado);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
