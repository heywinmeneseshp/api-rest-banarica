const express = require("express");
const UsuariosService = require('../../services/usuarios.service');
const validatorHandler = require('../../middlewares/validator.handler');
const {
  crearUsuario,
  actualizarUsuario,
  agregarAlmacenParaUsuario,
  actualizarUsuarioPorAlmacen,
  agregarTransportadoraParaUsuario,
  actualizarUsuarioPorTransportadora,
  regenerarPasswordLote
} = require('../../schema/usuario.schema');

const passport = require("passport");
const boom = require('@hapi/boom');
const db = require('../../models');
const { checkSuperAdminRole } = require('../../middlewares/auth.handler');

const router = express.Router();
const service = new UsuariosService();

/**
 * @swagger
 * /usuarios:
 *   get:
 *     summary: Lista todos los registros
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: OK }
 */
// ── Firma del usuario (imagen) ──
// Se guarda como data URL (PNG/JPEG) en la tabla usuario_firmas. Cada usuario solo maneja la suya.
const FIRMA_MAX = 2 * 1024 * 1024;
const FIRMA_REGEX = /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/;

router.get("/firma/mia", passport.authenticate('jwt', { session: false }), async (req, res, next) => {
  try {
    const [fila] = await db.sequelize.query(
      `SELECT u.cargo, u.cedula, f.firma FROM ${db.usuarios.getTableName()} u
         LEFT JOIN usuario_firmas f ON f.username = u.username WHERE u.username = :u`,
      { replacements: { u: req.user.username }, type: db.Sequelize.QueryTypes.SELECT });
    res.json({ firma: fila?.firma || null, cargo: fila?.cargo || '', cedula: fila?.cedula || '' });
  } catch (error) {
    next(error);
  }
});

// Guarda (o quita con null) la firma de un usuario. Valida que sea PNG/JPG y su tamaño.
async function guardarFirma(username, firma) {
  if (firma === null || firma === '') {
    await db.sequelize.query('DELETE FROM usuario_firmas WHERE username = :u', { replacements: { u: username } });
    return null;
  }
  if (typeof firma !== 'string' || !FIRMA_REGEX.test(firma)) throw boom.badRequest('La firma debe ser una imagen PNG o JPG.');
  if (firma.length > FIRMA_MAX) throw boom.badRequest('La imagen de la firma es muy grande (máximo 1,5 MB).');
  await db.sequelize.query(
    `INSERT INTO usuario_firmas (username, firma, createdAt, updatedAt) VALUES (:u, :f, NOW(), NOW())
     ON DUPLICATE KEY UPDATE firma = VALUES(firma), updatedAt = NOW()`,
    { replacements: { u: username, f: firma } }
  );
  return firma;
}

router.put("/firma/mia", passport.authenticate('jwt', { session: false }), async (req, res, next) => {
  try {
    res.json({ firma: await guardarFirma(req.user.username, req.body?.firma) });
  } catch (error) {
    next(error);
  }
});

// El super administrador puede ver y cargar la firma de cualquier usuario (desde Usuarios > Editar).
router.get("/firma/de/:username", passport.authenticate('jwt', { session: false }), checkSuperAdminRole, async (req, res, next) => {
  try {
    const [fila] = await db.sequelize.query('SELECT firma FROM usuario_firmas WHERE username = :u',
      { replacements: { u: req.params.username }, type: db.sequelize.QueryTypes.SELECT });
    res.json({ firma: fila?.firma || null });
  } catch (error) {
    next(error);
  }
});

router.put("/firma/de/:username", passport.authenticate('jwt', { session: false }), checkSuperAdminRole, async (req, res, next) => {
  try {
    const [existe] = await db.sequelize.query(`SELECT username FROM ${db.usuarios.getTableName()} WHERE username = :u`,
      { replacements: { u: req.params.username }, type: db.sequelize.QueryTypes.SELECT });
    if (!existe) throw boom.notFound('El usuario no existe');
    res.json({ firma: await guardarFirma(req.params.username, req.body?.firma) });
  } catch (error) {
    next(error);
  }
});

// Usuarios activos, indicando si tienen firma cargada (para elegir el firmante de un formato).
router.get("/firma/usuarios", passport.authenticate('jwt', { session: false }), async (req, res, next) => {
  try {
    const filas = await db.sequelize.query(
      `SELECT u.username, u.nombre, u.apellido, (f.username IS NOT NULL) AS tiene_firma
         FROM ${db.usuarios.getTableName()} u
         LEFT JOIN usuario_firmas f ON f.username = u.username
        WHERE COALESCE(u.isBlock, 0) = 0
        ORDER BY u.nombre, u.apellido`,
      { type: db.Sequelize.QueryTypes.SELECT }
    );
    res.json(filas);
  } catch (error) {
    next(error);
  }
});

router.get("/",
  passport.authenticate('jwt', { session: false }),
  checkSuperAdminRole,
  async (req, res, next) => {
    try {
      const items = await service.find();
      res.send(items);
    } catch (error) {
      next(error);
    }
  });
// Ejemplo http://localhost:3000/api/v1/usuarios/paginar?page=1&limit=4
//Paginar
/**
 * @swagger
 * /usuarios/paginar:
 *   get:
 *     summary: Pagina y filtra registros
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: OK }
 */
router.get("/paginar",
  passport.authenticate('jwt', { session: false }),
  checkSuperAdminRole,
  async (req, res, next) => {
    try {
      const { page, limit, username } = req.query;
      const items = await service.paginate(page, limit, username);
      res.json(items);
    } catch (error) {
      next(error);
    }
  });

/**
 * @swagger
 * /usuarios/almacen:
 *   get:
 *     summary: GET /almacen
 *     tags: [Usuarios]
 *     security: []
 *     responses:
 *       200: { description: OK }
 */
router.get("/almacen", async (req, res, next) => {
  try {
    const items = await service.findAllAlmacenesassigned();
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/almacen/actualizar:
 *   patch:
 *     summary: PATCH /almacen/actualizar
 *     tags: [Usuarios]
 *     security: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.patch("/almacen/actualizar", validatorHandler(actualizarUsuarioPorAlmacen, "body"), async (req, res, next) => {
  const { username, id_almacen, habilitado } = req.body;
  try {
    const item = await service.updateAlmacenFromUser(username, id_almacen, habilitado);
    res.json(item);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/almacen:
 *   post:
 *     summary: POST /almacen
 *     tags: [Usuarios]
 *     security: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.post("/almacen", validatorHandler(agregarAlmacenParaUsuario, "body"), async (req, res, next) => {
  const body = req.body;
  try {
    const item = await service.addAlmacenToUser(body);
    res.json(item);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/almacen/cons/{id_almacen}:
 *   get:
 *     summary: Trae un registro por id
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id_almacen
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.get("/almacen/cons/:id_almacen", async (req, res, next) => {
  const { id_almacen } = req.params;
  try {
    const items = await service.findUsersByAlmacen(id_almacen);
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/almacen/{username}:
 *   get:
 *     summary: Trae un registro por id
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.get("/almacen/:username", async (req, res, next) => {
  const { username } = req.params;
  try {
    const items = await service.findByUser(username);
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/almacen/{username}/{id_almacen}:
 *   delete:
 *     summary: Elimina un registro
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: id_almacen
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.delete("/almacen/:username/:id_almacen", async (req, res, next) => {
  const { username, id_almacen } = req.params;
  try {
    const item = await service.deleteAlmacenFromUser(username, id_almacen);
    res.json(item);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora:
 *   get:
 *     summary: GET /transportadora
 *     tags: [Usuarios]
 *     security: []
 *     responses:
 *       200: { description: OK }
 */
router.get("/transportadora", async (req, res, next) => {
  try {
    const items = await service.findAllTransportadorasAssigned();
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora/actualizar:
 *   patch:
 *     summary: PATCH /transportadora/actualizar
 *     tags: [Usuarios]
 *     security: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.patch("/transportadora/actualizar", validatorHandler(actualizarUsuarioPorTransportadora, "body"), async (req, res, next) => {
  const { username, id_transportadora, habilitado } = req.body;
  try {
    const item = await service.updateTransportadoraFromUser(username, id_transportadora, habilitado);
    res.json(item);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora:
 *   post:
 *     summary: POST /transportadora
 *     tags: [Usuarios]
 *     security: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.post("/transportadora", validatorHandler(agregarTransportadoraParaUsuario, "body"), async (req, res, next) => {
  const body = req.body;
  try {
    const item = await service.addTransportadoraToUser(body);
    res.json(item);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora/cons/{id_transportadora}:
 *   get:
 *     summary: Trae un registro por id
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id_transportadora
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.get("/transportadora/cons/:id_transportadora", async (req, res, next) => {
  const { id_transportadora } = req.params;
  try {
    const items = await service.findUsersByTransportadora(id_transportadora);
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora/{username}:
 *   get:
 *     summary: Trae un registro por id
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.get("/transportadora/:username", async (req, res, next) => {
  const { username } = req.params;
  try {
    const items = await service.findTransportadorasByUser(username);
    res.json(items);
  } catch (error) {
    next(error);
  }
});

/**
 * @swagger
 * /usuarios/transportadora/{username}/{id_transportadora}:
 *   delete:
 *     summary: Elimina un registro
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: id_transportadora
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.delete("/transportadora/:username/:id_transportadora", async (req, res, next) => {
  const { username, id_transportadora } = req.params;
  try {
    const item = await service.deleteTransportadoraFromUser(username, id_transportadora);
    res.json(item);
  } catch (error) {
    next(error);
  }
});


//Crear
/**
 * @swagger
 * /usuarios:
 *   post:
 *     summary: Crea un registro
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.post("/",
  passport.authenticate('jwt', { session: false }),
  checkSuperAdminRole,
  validatorHandler(crearUsuario, "body"),
  async (req, res, next) => {
    try {
      const body = req.body;
      const itemNuevo = await service.create(body);
      res.json({
        message: "item creado",
        data: itemNuevo
      })
    } catch (error) {
      next(error);
    }

  });

/**
 * @swagger
 * /usuarios/{username}:
 *   get:
 *     summary: Trae un registro por id
 *     tags: [Usuarios]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.get("/:username", async (req, res, next) => {
  const { username } = req.params;
  try {
    const item = await service.findOne(username);
    res.json(item);
  } catch (error) {
    next(error)
  }
});


//REGENERAR CONTRASEÑAS EN LOTE
/**
 * @swagger
 * /usuarios/regenerar-password-lote:
 *   patch:
 *     summary: Regenera la contraseña de varios usuarios a la vez
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               usernames:
 *                 type: array
 *                 items: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.patch("/regenerar-password-lote",
  passport.authenticate('jwt', { session: false }),
  checkSuperAdminRole,
  validatorHandler(regenerarPasswordLote, "body"),
  async (req, res, next) => {
    try {
      const { usernames } = req.body;
      const resultados = await service.regeneratePasswordsBulk(usernames);
      res.json({
        message: 'Contraseñas regeneradas',
        data: resultados
      });
    } catch (error) {
      next(error);
    }
  });

//ACTUALIZACIONES PARCIALES
/**
 * @swagger
 * /usuarios/{username}:
 *   patch:
 *     summary: Actualiza un registro
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema: { type: object }
 *     responses:
 *       200: { description: OK }
 */
router.patch("/:username",
  passport.authenticate('jwt', { session: false }),
  validatorHandler(actualizarUsuario, "body"),
  async (req, res, next) => {
    try {
      const { username } = req.params
      const body = req.body;
      const item = await service.update(username, body)
      res.json({
        message: 'El item fue actualizado',
        data: item,
        username
      })
    } catch (error) {
      next(error);
    }
  });



//ELIMINAR
/**
 * @swagger
 * /usuarios/{username}:
 *   delete:
 *     summary: Elimina un registro
 *     tags: [Usuarios]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: username
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: OK }
 */
router.delete("/:username",
  passport.authenticate('jwt', { session: false }),
  checkSuperAdminRole,
  async (req, res, next) => {
    const { username } = req.params
    try {
      const result = await service.delete(username)
      res.json(result)
    } catch (error) {
      next(error);
    }
  });

module.exports = router;
