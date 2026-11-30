const db = require('../models');

// Evita registrar dos veces la misma operacion cuando la PWA (app-banarica sin internet) reintenta
// un envio de su cola. Solo actua si la solicitud trae el encabezado X-Idempotency-Key; sin el,
// la ruta funciona igual que siempre.
//
// - Primera vez: se guarda la clave como "procesando" y, al responder, se guarda la respuesta.
// - Repetida y ya respondida con exito: se devuelve la misma respuesta (no se vuelve a ejecutar).
// - Repetida mientras aun se procesa: 409 (la app reintenta despues).
// - Si la primera vez fallo (4xx/5xx), se permite volver a intentar.
const PROCESANDO_MAX_MS = 2 * 60 * 1000;

function idempotencia(req, res, next) {
  const clave = String(req.headers['x-idempotency-key'] || '').trim();
  if (!clave) return next();
  if (clave.length > 80) return res.status(400).json({ message: 'X-Idempotency-Key demasiado larga.' });

  (async () => {
    const previa = await db.solicitud_idempotente.findOne({ where: { clave } });
    if (previa?.estado === 'ok') {
      let cuerpo = null;
      try { cuerpo = JSON.parse(previa.respuesta); } catch { cuerpo = previa.respuesta; }
      res.set('X-Idempotent-Replay', 'true');
      return res.status(previa.status || 200).json(cuerpo);
    }
    if (previa?.estado === 'procesando' && Date.now() - new Date(previa.updatedAt).getTime() < PROCESANDO_MAX_MS) {
      return res.status(409).json({ message: 'Esta operacion se esta registrando. Intenta de nuevo en un momento.' });
    }

    const registro = previa
      ? await previa.update({ estado: 'procesando', status: null, respuesta: null })
      : await db.solicitud_idempotente.create({
        clave,
        ruta: `${req.method} ${req.baseUrl}${req.path}`.slice(0, 200),
        username: req.user?.username || null,
        estado: 'procesando',
      });

    // Se guarda lo que la ruta responda.
    const jsonOriginal = res.json.bind(res);
    res.json = (cuerpo) => {
      const exito = res.statusCode < 400;
      registro.update({
        estado: exito ? 'ok' : 'error',
        status: res.statusCode,
        respuesta: JSON.stringify(cuerpo ?? null),
      }).catch(() => {});
      return jsonOriginal(cuerpo);
    };
    res.on('close', () => {
      if (!res.writableEnded) registro.update({ estado: 'error' }).catch(() => {});
    });
    return next();
  })().catch(next);
}

module.exports = { idempotencia };
