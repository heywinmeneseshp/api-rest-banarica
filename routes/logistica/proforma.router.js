const express = require('express');
const passport = require('passport');
const db = require('../../models');

const router = express.Router();

// Formato "Proforma": una fila por embarque (booking) de una semana (consecutivo Sxx-yyyy), con
// motonave, viaje, SAE, anuncio, cajas de la Programacion de Corte, valor FOB y pesos (cajas x precio
// de venta / pesos del combo) y contenedores calculados con las cajas por contenedor del combo.
router.get('/', passport.authenticate('jwt', { session: false }), async (req, res, next) => {
  try {
    // La semana se consulta por su consecutivo (Sxx-yyyy, p. ej. S51-2026).
    const semana = String(req.query.semana || '').trim().toUpperCase().slice(0, 20);
    if (!semana) return res.json({ semana: '', filas: [] });
    // «TODAS»: todas las semanas, de la mas reciente a la mas antigua (la numeracion de cada proforma
    // sigue siendo por semana, igual que al consultar una sola).
    const todas = semana === 'TODAS';
    const filtroSemana = todas ? '1 = 1' : 's.consecutivo = :semana';
    const T = (m) => db[m].getTableName();
    // Cajas, FOB y pesos salen de la Programacion de Corte (cajas x precio/pesos del combo de cada
    // linea). Contenedores = cajas / cajas por contenedor del combo, donde un contenedor lleva
    // (palets_por_contenedor - 1) palets completos + 1 mini palet (Tucan 17 kg: 20x55 + 44 = 1144).
    // Cada embarque se separa en Finca y Puerto segun el proceso de empaque del corte. Que procesos son
    // Puerto se configura en el modulo "Proforma" (detalles.procesosPuerto); por defecto solo "Puerto".
    // Los demas son Finca.
    const conf = await db.configuracion.findOne({ where: { modulo: 'Proforma' } });
    let procesosPuerto = ['Puerto'];
    let firmanteUsername = null;
    try {
      const d = typeof conf?.detalles === 'string' ? JSON.parse(conf.detalles) : (conf?.detalles || {});
      firmanteUsername = d.firmante || null;
      if (Array.isArray(d.procesosPuerto)) procesosPuerto = d.procesosPuerto.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      // configuracion invalida: se usa la de por defecto
    }
    const LUGAR = procesosPuerto.length
      ? `(CASE WHEN TRIM(pc.proceso_empaque) IN (${procesosPuerto.map((x) => db.sequelize.escape(x)).join(', ')}) THEN 'Puerto' ELSE 'Finca' END)`
      : "'Finca'";
    // Procesos de empaque existentes (para la configuracion).
    const procesos = (await db.sequelize.query(
      `SELECT DISTINCT TRIM(proceso_empaque) p FROM ${T('programacionCorte')} WHERE proceso_empaque IS NOT NULL AND TRIM(proceso_empaque) <> '' ORDER BY p`,
      { type: db.Sequelize.QueryTypes.SELECT }
    )).map((r) => r.p);
    const filas = await db.sequelize.query(
      `SELECT e.id, s.semana, s.consecutivo semana_cons, s.fecha_inicio, ${LUGAR} lugar, e.booking, e.bl, e.viaje, e.sae_original sae, e.anuncio_original anuncio,
              c.cod cliente_cod, c.razon_social cliente, c.nit cliente_nit, c.domicilio cliente_direccion,
              c.telefono cliente_telefono, c.pais cliente_pais, n.navieras naviera, n.cod naviera_cod,
              d.cod destino_cod, d.destino, b.buque motonave,
              SUM(pc.cajas) cajas,
              SUM(pc.cajas * COALESCE(co.precio_de_venta, 0)) fob,
              SUM(pc.cajas * COALESCE(co.peso_neto, 0)) neto,
              SUM(pc.cajas * COALESCE(co.peso_bruto, 0)) bruto,
              SUM(pc.cajas / NULLIF((co.palets_por_contenedor - 1) * co.cajas_por_palet
                  + COALESCE(co.cajas_por_mini_palet, co.cajas_por_palet), 0)) contenedores
         FROM ${T('programacionCorte')} pc
         JOIN ${T('Embarque')} e ON e.id = pc.id_embarque
         JOIN ${T('semanas')} s ON s.id = e.id_semana
         LEFT JOIN ${T('combos')} co ON co.id = pc.id_combo
         LEFT JOIN ${T('clientes')} c ON c.id = e.id_cliente
         LEFT JOIN ${T('Naviera')} n ON n.id = e.id_naviera
         LEFT JOIN ${T('Destino')} d ON d.id = e.id_destino
         LEFT JOIN ${T('Buque')} b ON b.id = e.id_buque
        WHERE ${filtroSemana}
        GROUP BY e.id, s.semana, s.consecutivo, s.fecha_inicio, e.booking, e.bl, e.viaje, e.sae_original, e.anuncio_original, c.cod, c.razon_social,
                 c.nit, c.domicilio, c.telefono, c.pais,
                 n.navieras, n.cod, d.cod, d.destino, b.buque, ${LUGAR}
        ORDER BY s.fecha_inicio DESC, s.consecutivo DESC, c.cod, n.navieras, d.cod, e.booking, lugar`,
      { replacements: { semana }, type: db.Sequelize.QueryTypes.SELECT }
    );
    // Combos con cajas en la Programacion de Corte de la semana que no tienen precio FOB (precio de venta).
    const sinPrecio = await db.sequelize.query(
      `SELECT co.id, co.consecutivo, co.nombre, SUM(pc.cajas) cajas
         FROM ${T('programacionCorte')} pc
         JOIN ${T('Embarque')} e ON e.id = pc.id_embarque
         JOIN ${T('semanas')} s ON s.id = e.id_semana
         JOIN ${T('combos')} co ON co.id = pc.id_combo
        WHERE ${filtroSemana} AND COALESCE(co.precio_de_venta, 0) <= 0
        GROUP BY co.id, co.consecutivo, co.nombre
        ORDER BY co.nombre`,
      { replacements: { semana }, type: db.Sequelize.QueryTypes.SELECT }
    );
    const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
    // La SAE va por linea (embarque + lugar), no por embarque.
    // SAE y anuncio van por linea (Gestion Documental); si la linea no tiene, el valor viejo del embarque.
    const saeLinea = {};
    const anuncioLinea = {};
    const contLinea = {}; // contenedores ajustados a mano en Gestion Documental
    if (filas.length) {
      const claves = filas.map((f) => `${f.id}|${f.lugar}`);
      (await db.sequelize.query('SELECT fila_clave, sae, anuncio, contenedores FROM gd_lineas WHERE fila_clave IN (:claves)',
        { replacements: { claves }, type: db.Sequelize.QueryTypes.SELECT })).forEach((l) => { saeLinea[l.fila_clave] = l.sae || ''; anuncioLinea[l.fila_clave] = l.anuncio || ''; if (l.contenedores != null) contLinea[l.fila_clave] = Number(l.contenedores); });
    }
    // Firmante de la factura proforma (configurable): nombre y firma del usuario elegido.
    let firmante = null;
    if (firmanteUsername) {
      const [u] = await db.sequelize.query(
        `SELECT u.username, u.nombre, u.apellido, u.cargo, u.cedula, f.firma FROM ${T('usuarios')} u
           LEFT JOIN usuario_firmas f ON f.username = u.username
          WHERE u.username = :u`,
        { replacements: { u: firmanteUsername }, type: db.Sequelize.QueryTypes.SELECT }
      );
      if (u) firmante = { username: u.username, nombre: [u.nombre, u.apellido].filter(Boolean).join(' ').trim(), firma: u.firma || null, cargo: u.cargo || '', cedula: u.cedula || '' };
    }
    res.json({
      semana,
      firmante,
      procesos,
      procesosPuerto,
      sinPrecio: sinPrecio.map((c) => ({ id: c.id, consecutivo: c.consecutivo, nombre: c.nombre, cajas: Number(c.cajas || 0) })),
      filas: (() => {
        // Numero de linea dentro de su semana (para el numero de la proforma).
        const porSemana = {};
        return filas.map((f) => { porSemana[f.semana_cons] = (porSemana[f.semana_cons] || 0) + 1; return { ...f, nSemana: porSemana[f.semana_cons] }; });
      })().map((f, i) => ({
        n: i + 1,
        clave: `${f.id}|${f.lugar}`, // identifica la linea (embarque + lugar) para las columnas personalizadas
        semana: f.semana_cons, // consecutivo de la semana (Sxx-yyyy)
        lugar: f.lugar,
        embarque: [f.cliente_cod, String(f.naviera || '').split(' ')[0], f.destino_cod].filter(Boolean).join('  '),
        cliente: f.cliente,
        cliente_cod: f.cliente_cod || '',
        cliente_nit: f.cliente_nit || '',
        cliente_direccion: f.cliente_direccion || '',
        cliente_telefono: f.cliente_telefono != null ? String(f.cliente_telefono) : '',
        cliente_pais: String(f.cliente_pais || '').trim(),
        // Numero de la proforma: consecutivo de la semana + numero de linea (S51-2026-01).
        numero: `${f.semana_cons}-${String(f.nSemana).padStart(2, '0')}`,
        naviera: f.naviera,
        destino: f.destino,
        motonave: f.motonave || '',
        booking: f.booking || f.bl || '',
        viaje: f.viaje || '',
        // SAE de la linea (Gestion Documental); si la linea no tiene, la del embarque (vieja).
        sae: String(saeLinea[`${f.id}|${f.lugar}`] || f.sae || '').trim(),
        sae_embarque: !saeLinea[`${f.id}|${f.lugar}`] && Boolean(String(f.sae || '').trim()),
        anuncio: String(anuncioLinea[`${f.id}|${f.lugar}`] || f.anuncio || '').trim(),
        anuncio_embarque: !anuncioLinea[`${f.id}|${f.lugar}`] && Boolean(String(f.anuncio || '').trim()),
        // Si en Gestion Documental se ajustaron los contenedores de la linea, cajas, FOB y pesos se
        // recalculan en la misma proporcion (mismas cajas por contenedor y precio por caja).
        ...(() => {
          const orig = Number(f.contenedores || 0);
          const aj = contLinea[`${f.id}|${f.lugar}`];
          const k = aj != null && orig > 0 ? aj / orig : 1;
          const cajas = Math.round(Number(f.cajas || 0) * k);
          const kc = Number(f.cajas || 0) > 0 ? cajas / Number(f.cajas) : k; // proporcion real tras redondear cajas
          return {
            fob: r2(Number(f.fob || 0) * kc),
            cajas,
            neto: r2(Number(f.neto || 0) * kc),
            bruto: r2(Number(f.bruto || 0) * kc),
            contenedores: aj != null && orig > 0 ? r2(aj) : r2(orig),
            contenedores_original: r2(orig),
            cajas_original: Number(f.cajas || 0),
            fob_original: r2(f.fob),
            neto_original: r2(f.neto),
            bruto_original: r2(f.bruto),
            ajustado: aj != null && orig > 0,
          };
        })(),
      })),
    });
  } catch (error) {
    next(error);
  }
});

// ── Columnas personalizadas de Gestion Documental ──
// Crear/eliminar columnas: permiso de boton «proforma_columnas» (o Super administrador).
// Llenar valores: cualquier usuario con acceso a la pantalla.
const boom = require('@hapi/boom');
const { checkPermisoBoton, normalizeRole, ROLES } = require('../../middlewares/auth.handler');

// Adjuntar soportes: Super administrador, permiso «proforma_soportes» (cargue de soportes) o «proforma_columnas».
async function checkCargueSoportes(req, res, next) {
  try {
    if (normalizeRole(req.user?.id_rol) === ROLES.SUPER_ADMIN) return next();
    const fila = await db.configuracion.findOne({ where: { modulo: req.user?.username } });
    let botones = [];
    try { botones = JSON.parse(fila?.detalles || '{}').botones || []; } catch { botones = []; }
    if (Array.isArray(botones) && (botones.includes('proforma_soportes') || botones.includes('proforma_columnas'))) return next();
    return next(boom.forbidden('Usted no tiene permiso para adjuntar soportes'));
  } catch (error) {
    return next(error);
  }
}
// soporte = columna de archivo adjunto (se guarda en Drive); la linea queda «con soporte» al subirlo.
const TIPOS = ['bool', 'soporte', 'texto', 'numero'];
const jwt = passport.authenticate('jwt', { session: false });
const q = (sql, replacements, type = db.sequelize.QueryTypes.SELECT) => db.sequelize.query(sql, { replacements, type });

router.get('/columnas', jwt, async (req, res, next) => {
  try {
    res.json(await q('SELECT id, titulo, tipo, orden FROM gd_columnas ORDER BY orden, id'));
  } catch (error) {
    next(error);
  }
});

router.post('/columnas', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const titulo = String(req.body?.titulo || '').trim();
    const tipo = String(req.body?.tipo || '');
    if (!titulo) throw boom.badRequest('El título es obligatorio.');
    if (titulo.length > 60) throw boom.badRequest('El título admite máximo 60 caracteres.');
    if (!TIPOS.includes(tipo)) throw boom.badRequest('Tipo inválido (bool, soporte, texto o numero).');
    const [max] = await q('SELECT COALESCE(MAX(orden), 0) AS m FROM gd_columnas');
    await q('INSERT INTO gd_columnas (titulo, tipo, orden, creado_por, createdAt, updatedAt) VALUES (:titulo, :tipo, :orden, :u, NOW(), NOW())',
      { titulo, tipo, orden: Number(max?.m || 0) + 1, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    res.status(201).json(await q('SELECT id, titulo, tipo, orden FROM gd_columnas ORDER BY orden, id'));
  } catch (error) {
    next(error);
  }
});

// Orden de las columnas personalizadas: ids en el orden en que se muestran.
router.put('/columnas/orden', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) throw boom.badRequest('Indique el orden de las columnas.');
    await db.sequelize.transaction(async (transaction) => {
      for (const [i, id] of ids.entries()) {
        await db.sequelize.query('UPDATE gd_columnas SET orden = :orden, updatedAt = NOW() WHERE id = :id',
          { replacements: { orden: i + 1, id }, type: db.sequelize.QueryTypes.UPDATE, transaction });
      }
    });
    res.json(await q('SELECT id, titulo, tipo, orden FROM gd_columnas ORDER BY orden, id'));
  } catch (error) {
    next(error);
  }
});

// Editar columna: titulo y tipo. El tipo solo cambia si la columna aun no tiene valores.
router.patch('/columnas/:id', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const [col] = await q('SELECT id, titulo, tipo FROM gd_columnas WHERE id = :id', { id: req.params.id });
    if (!col) throw boom.notFound('La columna no existe.');
    const titulo = req.body?.titulo !== undefined ? String(req.body.titulo).trim() : col.titulo;
    if (!titulo) throw boom.badRequest('El título es obligatorio.');
    if (titulo.length > 60) throw boom.badRequest('El título admite máximo 60 caracteres.');
    let tipo = req.body?.tipo !== undefined ? String(req.body.tipo) : col.tipo;
    if (!TIPOS.includes(tipo)) throw boom.badRequest('Tipo inválido (bool, soporte, texto o numero).');
    if (tipo !== col.tipo) {
      const [n] = await q('SELECT COUNT(*) AS n FROM gd_valores WHERE columna_id = :id', { id: col.id });
      if (Number(n?.n)) throw boom.badRequest('No se puede cambiar el tipo: la columna ya tiene valores. Elimínela y créela de nuevo.');
    }
    await q('UPDATE gd_columnas SET titulo = :titulo, tipo = :tipo, updatedAt = NOW() WHERE id = :id',
      { titulo, tipo, id: col.id }, db.sequelize.QueryTypes.UPDATE);
    res.json(await q('SELECT id, titulo, tipo, orden FROM gd_columnas ORDER BY orden, id'));
  } catch (error) {
    next(error);
  }
});

router.delete('/columnas/:id', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    await q('DELETE FROM gd_valores WHERE columna_id = :id', { id: req.params.id }, db.sequelize.QueryTypes.DELETE);
    await q('DELETE FROM gd_columnas WHERE id = :id', { id: req.params.id }, db.sequelize.QueryTypes.DELETE);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Valores de las lineas indicadas: { "<clave>": { "<columna_id>": valor } }
router.post('/columnas/valores', jwt, async (req, res, next) => {
  try {
    const claves = Array.isArray(req.body?.claves) ? req.body.claves.map(String).slice(0, 2000) : [];
    if (!claves.length) return res.json({});
    const filas = await q('SELECT columna_id, fila_clave, valor, requerido FROM gd_valores WHERE fila_clave IN (:claves)', { claves });
    const archivos = await q('SELECT id, columna_id, fila_clave, drive_id, url, nombre, subido_por, createdAt FROM gd_soportes WHERE fila_clave IN (:claves) ORDER BY id', { claves });
    const out = {};
    filas.forEach((f) => {
      (out[f.fila_clave] = out[f.fila_clave] || {})[f.columna_id] = f.valor;
      if (Number(f.requerido)) (out[f.fila_clave].requeridos = out[f.fila_clave].requeridos || {})[f.columna_id] = true;
    });
    // soportes: { columnaId: [ { id, url, nombre, subido_por, fecha } ] }
    archivos.forEach((a) => {
      const o = (out[a.fila_clave] = out[a.fila_clave] || {});
      o.soportes = o.soportes || {};
      (o.soportes[a.columna_id] = o.soportes[a.columna_id] || []).push({ id: a.id, drive_id: a.drive_id, url: a.url, nombre: a.nombre, subido_por: a.subido_por, fecha: a.createdAt });
    });
    res.json(out);
  } catch (error) {
    next(error);
  }
});

router.put('/columnas/:id/valor', jwt, async (req, res, next) => {
  try {
    const [col] = await q('SELECT id, tipo FROM gd_columnas WHERE id = :id', { id: req.params.id });
    if (!col) throw boom.notFound('La columna no existe.');
    const clave = String(req.body?.clave || '').trim();
    // Columnas de soporte: el valor solo se pone subiendo el archivo (ruta /soporte); aqui solo se quita.
    if (col.tipo === 'soporte' && req.body?.valor !== null && req.body?.valor !== '' && req.body?.valor !== undefined) {
      throw boom.badRequest('En esta columna se debe adjuntar el archivo del soporte.');
    }
    if (!clave) throw boom.badRequest('Falta la línea.');
    let valor = req.body?.valor;
    if (valor === '' || valor === null || valor === undefined) valor = null;
    else if (col.tipo === 'bool') valor = valor === true || valor === 'true' || valor === 1 || valor === '1' ? '1' : '0';
    else if (col.tipo === 'numero') {
      const n = Number(String(valor).replace(',', '.'));
      if (!Number.isFinite(n)) throw boom.badRequest('Debe ser un número.');
      valor = String(n);
    } else valor = String(valor).slice(0, 1000);
    if (valor === null) {
      // Se borra el valor (y el enlace al soporte); la fila solo se elimina si la linea no esta marcada como «requiere soporte».
      // Quitar el soporte de la linea quita todos sus archivos (siguen en Drive).
      await q('DELETE FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave', { id: col.id, clave }, db.sequelize.QueryTypes.DELETE);
      await q('UPDATE gd_valores SET valor = NULL, actualizado_por = :u, updatedAt = NOW() WHERE columna_id = :id AND fila_clave = :clave',
        { id: col.id, clave, u: req.user?.username || null }, db.sequelize.QueryTypes.UPDATE);
      await q('DELETE FROM gd_valores WHERE columna_id = :id AND fila_clave = :clave AND COALESCE(requerido, 0) = 0', { id: col.id, clave }, db.sequelize.QueryTypes.DELETE);
    } else {
      await q(`INSERT INTO gd_valores (columna_id, fila_clave, valor, actualizado_por, createdAt, updatedAt)
               VALUES (:id, :clave, :valor, :u, NOW(), NOW())
               ON DUPLICATE KEY UPDATE valor = VALUES(valor), actualizado_por = VALUES(actualizado_por), updatedAt = NOW()`,
      { id: col.id, clave, valor, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    }
    res.json({ valor });
  } catch (error) {
    next(error);
  }
});

// Marca (o desmarca) que una linea debe llevar soporte en una columna de soporte. Solo quien configura columnas.
// SAE o anuncio de una linea (embarque + lugar): uno o varios, separados por coma, punto y coma o
// salto de linea. Vacio lo borra. Despues se sincroniza el embarque (Embarque.sae / .anuncio) con los
// valores de sus lineas, o con el valor viejo si ninguna linea tiene, para que las demas pantallas
// (cartas, VUCE, listados) muestren los de Gestion Documental.
// Contenedores de una linea para la proforma (cajas, FOB y pesos se recalculan en proporcion).
// Vacio vuelve al calculado desde la Programacion de Corte. No cambia la Programacion de Corte.
router.put('/lineas/contenedores', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const clave = String(req.body?.clave || '').trim().slice(0, 80);
    if (!/^\d+\|(Finca|Puerto)$/.test(clave)) throw boom.badRequest('Línea inválida.');
    const txt = String(req.body?.contenedores ?? '').trim().replace(',', '.');
    let valor = null;
    if (txt !== '') {
      valor = Number(txt);
      if (!Number.isFinite(valor) || valor <= 0 || valor > 9999) throw boom.badRequest('Cantidad de contenedores inválida.');
      valor = Math.round(valor * 100) / 100;
    }
    await q(`INSERT INTO gd_lineas (fila_clave, contenedores, actualizado_por, createdAt, updatedAt) VALUES (:clave, :valor, :u, NOW(), NOW())
             ON DUPLICATE KEY UPDATE contenedores = VALUES(contenedores), actualizado_por = VALUES(actualizado_por), updatedAt = NOW()`,
    { clave, valor, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    res.json({ clave, contenedores: valor });
  } catch (error) {
    next(error);
  }
});

router.put('/lineas/:campo', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const campo = req.params.campo;
    if (!['sae', 'anuncio'].includes(campo)) throw boom.badRequest('Campo inválido.');
    const clave = String(req.body?.clave || '').trim().slice(0, 80);
    if (!/^\d+\|(Finca|Puerto)$/.test(clave)) throw boom.badRequest('Línea inválida.');
    const lista = [...new Set(String(req.body?.[campo] ?? '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean))];
    const valor = lista.join(', ').slice(0, 500) || null;
    await q(`INSERT INTO gd_lineas (fila_clave, ${campo}, actualizado_por, createdAt, updatedAt) VALUES (:clave, :valor, :u, NOW(), NOW())
             ON DUPLICATE KEY UPDATE ${campo} = VALUES(${campo}), actualizado_por = VALUES(actualizado_por), updatedAt = NOW()`,
    { clave, valor, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    const idEmbarque = Number(clave.split('|')[0]);
    const lineas = await q(`SELECT ${campo} v FROM gd_lineas WHERE fila_clave IN (:claves) ORDER BY fila_clave`,
      { claves: [`${idEmbarque}|Finca`, `${idEmbarque}|Puerto`] });
    const deLineas = [...new Set(lineas.flatMap((l) => String(l.v || '').split(',').map((s) => s.trim()).filter(Boolean)))].join(', ');
    const E = db.Embarque.getTableName();
    await q(`UPDATE \`${E}\` SET ${campo} = COALESCE(NULLIF(:v, ''), ${campo}_original) WHERE id = :id`,
      { v: deLineas.slice(0, 255), id: idEmbarque }, db.sequelize.QueryTypes.UPDATE);
    res.json({ clave, [campo]: valor || '' });
  } catch (error) {
    next(error);
  }
});

router.put('/columnas/:id/requerido', jwt, checkPermisoBoton('proforma_columnas'), async (req, res, next) => {
  try {
    const [col] = await q('SELECT id, tipo FROM gd_columnas WHERE id = :id', { id: req.params.id });
    if (!col) throw boom.notFound('La columna no existe.');
    if (col.tipo !== 'soporte') throw boom.badRequest('Esta columna no es de soporte.');
    const clave = String(req.body?.clave || '').trim();
    if (!clave) throw boom.badRequest('Falta la línea.');
    const requerido = req.body?.requerido === true || req.body?.requerido === 'true' ? 1 : 0;
    await q(`INSERT INTO gd_valores (columna_id, fila_clave, requerido, actualizado_por, createdAt, updatedAt)
             VALUES (:id, :clave, :requerido, :u, NOW(), NOW())
             ON DUPLICATE KEY UPDATE requerido = VALUES(requerido), actualizado_por = VALUES(actualizado_por), updatedAt = NOW()`,
    { id: col.id, clave, requerido, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    await q('DELETE FROM gd_valores WHERE columna_id = :id AND fila_clave = :clave AND requerido = 0 AND valor IS NULL', { id: col.id, clave }, db.sequelize.QueryTypes.DELETE);
    res.json({ requerido: !!requerido });
  } catch (error) {
    next(error);
  }
});

// Soporte de una columna Si/No «con soporte»: se sube a Drive (carpeta configurada en la Proforma,
// subcarpeta por semana y columna) y la linea queda marcada con el enlace al archivo.
const multer = require('multer');
const path = require('path');
const subirSoporte = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (/\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(file.originalname || '')
    ? cb(null, true)
    : cb(boom.badRequest('El soporte debe ser PDF o imagen (JPG, PNG, WEBP).'))),
});

router.post('/columnas/:id/soporte', jwt, checkCargueSoportes, subirSoporte.single('archivo'), async (req, res, next) => {
  try {
    const [col] = await q('SELECT id, titulo, tipo FROM gd_columnas WHERE id = :id', { id: req.params.id });
    if (!col) throw boom.notFound('La columna no existe.');
    if (col.tipo !== 'soporte') throw boom.badRequest('Esta columna no es de soporte.');
    if (!req.file?.buffer?.length) throw boom.badRequest('Falta el archivo del soporte.');
    const clave = String(req.body?.clave || '').trim();
    if (!clave) throw boom.badRequest('Falta la línea.');
    const [req0] = await q('SELECT requerido FROM gd_valores WHERE columna_id = :id AND fila_clave = :clave', { id: col.id, clave });
    if (!Number(req0?.requerido)) throw boom.badRequest('Esta línea no está marcada para llevar soporte.');
    // Otras lineas a las que tambien aplica el mismo archivo (se sube una sola vez a Drive).
    let extra = [];
    try { extra = JSON.parse(req.body?.claves_extra || '[]'); } catch { extra = []; }
    extra = [...new Set((Array.isArray(extra) ? extra : []).map((c) => String(c).trim()).filter((c) => c && c !== clave))].slice(0, 50);
    if (extra.length) {
      const ok = await q('SELECT fila_clave FROM gd_valores WHERE columna_id = :id AND fila_clave IN (:extra) AND requerido = 1', { id: col.id, extra });
      if (ok.length !== extra.length) throw boom.badRequest('Alguna de las otras líneas no está marcada para llevar este soporte.');
    }
    const [conf] = await q(`SELECT detalles FROM ${db.configuracion.getTableName()} WHERE modulo = 'Proforma'`).catch(() => []);
    let carpeta = '';
    try { carpeta = JSON.parse(conf?.detalles || '{}').carpetaSoportes || ''; } catch { carpeta = ''; }
    carpeta = String(carpeta).trim().replace(/^.*\/folders\/([^/?#]+).*$/, '$1');
    if (!carpeta) throw boom.badRequest('Configure la carpeta de Drive para los soportes (⚙ Configuración de la proforma).');
    const limpio = (s) => String(s || '').replace(/[\\/:*?"<>|']/g, '').replace(/\s+/g, ' ').trim();
    const ext = path.extname(req.file.originalname || '').toLowerCase() || '.pdf';
    // modo: «agregar» (otro soporte mas) o «reemplazar» (quita los anteriores de la linea; siguen en Drive).
    const modo = req.body?.modo === 'reemplazar' ? 'reemplazar' : 'agregar';
    const [{ n: previos } = { n: 0 }] = await q('SELECT COUNT(*) AS n FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave', { id: col.id, clave });
    const sufijo = modo === 'agregar' && Number(previos) > 0 ? ` (${Number(previos) + 1})` : '';
    const nombre = [limpio(req.body?.semana), limpio(req.body?.embarque), limpio(req.body?.lugar), limpio(req.body?.booking), limpio(col.titulo)]
      .filter(Boolean).join(' - ') + sufijo + ext;
    const { subirArchivoASubcarpeta } = require('../../services/googleDrive/cargueFotos');
    const subido = await subirArchivoASubcarpeta({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      nombre,
      carpetaPadreId: carpeta,
      subcarpeta: `${limpio(req.body?.semana) || 'Sin semana'} - ${limpio(col.titulo)}`,
    });
    if (modo === 'reemplazar') {
      await q('DELETE FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave', { id: col.id, clave }, db.sequelize.QueryTypes.DELETE);
    }
    const porLinea = {};
    for (const c of [clave, ...extra]) {
      await q(`INSERT INTO gd_soportes (columna_id, fila_clave, drive_id, url, nombre, subido_por, createdAt, updatedAt)
               VALUES (:id, :clave, :sid, :surl, :snom, :u, NOW(), NOW())`,
      { id: col.id, clave: c, sid: subido.id, surl: subido.url, snom: nombre, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
      await q(`UPDATE gd_valores SET valor = '1', actualizado_por = :u, updatedAt = NOW() WHERE columna_id = :id AND fila_clave = :clave`,
        { id: col.id, clave: c, u: req.user?.username || null }, db.sequelize.QueryTypes.UPDATE);
      porLinea[c] = await q('SELECT id, drive_id, url, nombre, subido_por, createdAt AS fecha FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave ORDER BY id', { id: col.id, clave: c });
    }
    res.json({ valor: '1', soportes: porLinea[clave], porLinea });
  } catch (error) {
    next(error);
  }
});

// Asocia a una linea un soporte ya cargado en otra linea (mismo archivo de Drive, sin subirlo de nuevo).
router.post('/columnas/:id/soporte/vincular', jwt, checkCargueSoportes, express.json(), async (req, res, next) => {
  try {
    const clave = String(req.body?.clave || '').trim();
    const [origen] = await q('SELECT columna_id, drive_id, url, nombre FROM gd_soportes WHERE id = :sid AND columna_id = :id',
      { sid: req.body?.soporte_id, id: req.params.id });
    if (!origen) throw boom.notFound('El soporte no existe.');
    const [req0] = await q('SELECT requerido FROM gd_valores WHERE columna_id = :id AND fila_clave = :clave', { id: origen.columna_id, clave });
    if (!Number(req0?.requerido)) throw boom.badRequest('Esta línea no está marcada para llevar soporte.');
    const [ya] = await q('SELECT id FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave AND drive_id <=> :sid', { id: origen.columna_id, clave, sid: origen.drive_id });
    if (!ya) {
      await q(`INSERT INTO gd_soportes (columna_id, fila_clave, drive_id, url, nombre, subido_por, createdAt, updatedAt)
               VALUES (:id, :clave, :sid, :surl, :snom, :u, NOW(), NOW())`,
      { id: origen.columna_id, clave, sid: origen.drive_id, surl: origen.url, snom: origen.nombre, u: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    }
    await q(`UPDATE gd_valores SET valor = '1', actualizado_por = :u, updatedAt = NOW() WHERE columna_id = :id AND fila_clave = :clave`,
      { id: origen.columna_id, clave, u: req.user?.username || null }, db.sequelize.QueryTypes.UPDATE);
    const lista = await q('SELECT id, drive_id, url, nombre, subido_por, createdAt AS fecha FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave ORDER BY id', { id: origen.columna_id, clave });
    res.json({ valor: '1', soportes: lista });
  } catch (error) {
    next(error);
  }
});

// Quita un archivo de soporte de la linea (el archivo sigue en Drive). Si no quedan, la linea queda sin soporte.
router.delete('/columnas/:id/soporte/:soporteId', jwt, checkCargueSoportes, async (req, res, next) => {
  try {
    const [s] = await q('SELECT id, columna_id, fila_clave FROM gd_soportes WHERE id = :sid AND columna_id = :id', { sid: req.params.soporteId, id: req.params.id });
    if (!s) throw boom.notFound('El soporte no existe.');
    await q('DELETE FROM gd_soportes WHERE id = :sid', { sid: s.id }, db.sequelize.QueryTypes.DELETE);
    const lista = await q('SELECT id, drive_id, url, nombre, subido_por, createdAt AS fecha FROM gd_soportes WHERE columna_id = :id AND fila_clave = :clave ORDER BY id', { id: s.columna_id, clave: s.fila_clave });
    if (!lista.length) {
      await q('UPDATE gd_valores SET valor = NULL, actualizado_por = :u, updatedAt = NOW() WHERE columna_id = :id AND fila_clave = :clave',
        { id: s.columna_id, clave: s.fila_clave, u: req.user?.username || null }, db.sequelize.QueryTypes.UPDATE);
    }
    res.json({ valor: lista.length ? '1' : null, soportes: lista });
  } catch (error) {
    next(error);
  }
});

// Proforma (PDF generado en el navegador) guardada en Drive: carpeta de soportes / «<semana> - Proformas».
// Si la linea ya tenia su proforma en Drive, se reemplaza el contenido del mismo archivo (mismo enlace).
const subirProformaPdf = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (file.mimetype === 'application/pdf' ? cb(null, true) : cb(boom.badRequest('La proforma debe ser PDF.'))),
});

router.post('/drive/estado', jwt, express.json(), async (req, res, next) => {
  try {
    const claves = (Array.isArray(req.body?.claves) ? req.body.claves : []).map((c) => String(c).trim()).filter(Boolean).slice(0, 2000);
    if (!claves.length) return res.json({});
    const filas = await q('SELECT fila_clave, url, nombre, guardado_por, updatedAt FROM gd_proformas_drive WHERE fila_clave IN (:claves)', { claves });
    res.json(Object.fromEntries(filas.map((f) => [f.fila_clave, { url: f.url, nombre: f.nombre, guardado_por: f.guardado_por, fecha: f.updatedAt }])));
  } catch (error) {
    next(error);
  }
});

router.post('/drive', jwt, checkCargueSoportes, subirProformaPdf.single('archivo'), async (req, res, next) => {
  try {
    const clave = String(req.body?.clave || '').trim();
    if (!clave) throw boom.badRequest('Falta la línea de la proforma.');
    if (!req.file?.buffer?.length) throw boom.badRequest('Falta el PDF de la proforma.');
    const limpio = (s) => String(s || '').replace(/[\\/:*?"<>|']/g, '').replace(/\s+/g, ' ').trim();
    const nombre = `${limpio(req.body?.nombre) || 'Factura proforma'}.pdf`;
    const usuario = req.user?.username || null;
    const { subirArchivoASubcarpeta, actualizarArchivoDrive } = require('../../services/googleDrive/cargueFotos');
    const [previo] = await q('SELECT drive_id FROM gd_proformas_drive WHERE fila_clave = :clave', { clave });
    let subido = null;
    if (previo?.drive_id) {
      // Si el archivo anterior ya no existe en Drive, se sube uno nuevo.
      subido = await actualizarArchivoDrive({ id: previo.drive_id, buffer: req.file.buffer, mimetype: 'application/pdf', nombre }).catch(() => null);
    }
    if (!subido) {
      const [conf] = await q(`SELECT detalles FROM ${db.configuracion.getTableName()} WHERE modulo = 'Proforma'`).catch(() => []);
      let carpeta = '';
      try { carpeta = JSON.parse(conf?.detalles || '{}').carpetaSoportes || ''; } catch { carpeta = ''; }
      carpeta = String(carpeta).trim().replace(/^.*\/folders\/([^/?#]+).*$/, '$1');
      if (!carpeta) throw boom.badRequest('Configure la carpeta de Drive para los soportes (⚙ Configuración de la proforma).');
      subido = await subirArchivoASubcarpeta({
        buffer: req.file.buffer, mimetype: 'application/pdf', nombre, carpetaPadreId: carpeta,
        subcarpeta: `${limpio(req.body?.semana) || 'Sin semana'} - Proformas`,
      });
    }
    await q(`INSERT INTO gd_proformas_drive (fila_clave, drive_id, url, nombre, guardado_por, createdAt, updatedAt)
             VALUES (:clave, :id, :url, :nombre, :u, NOW(), NOW())
             ON DUPLICATE KEY UPDATE drive_id = VALUES(drive_id), url = VALUES(url), nombre = VALUES(nombre), guardado_por = VALUES(guardado_por), updatedAt = NOW()`,
    { clave, id: subido.id, url: subido.url, nombre, u: usuario }, db.sequelize.QueryTypes.INSERT);
    res.json({ url: subido.url, nombre, guardado_por: usuario, fecha: new Date(), actualizado: Boolean(previo) });
  } catch (error) {
    next(error);
  }
});

// Asignacion de la gestion de cada embarque a un usuario. La ven todos; la cambia quien configura (proforma_columnas).
router.get('/asignaciones/usuarios', jwt, async (req, res, next) => {
  try {
    res.json(await q(`SELECT username, TRIM(CONCAT(COALESCE(nombre, ''), ' ', COALESCE(apellido, ''))) AS nombre
                      FROM usuarios WHERE COALESCE(isBlock, 0) = 0 ORDER BY nombre, username`));
  } catch (error) {
    next(error);
  }
});

router.post('/asignaciones/estado', jwt, express.json(), async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.embarques) ? req.body.embarques : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 2000);
    if (!ids.length) return res.json({});
    const filas = await q(`SELECT a.id_embarque, a.username, a.asignado_por, a.updatedAt,
                                  TRIM(CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellido, ''))) AS nombre
                           FROM gd_asignaciones a LEFT JOIN usuarios u ON u.username = a.username
                           WHERE a.id_embarque IN (:ids)`, { ids });
    res.json(Object.fromEntries(filas.map((f) => [f.id_embarque, { username: f.username, nombre: f.nombre || f.username, asignado_por: f.asignado_por, fecha: f.updatedAt }])));
  } catch (error) {
    next(error);
  }
});

router.put('/asignaciones/:idEmbarque', jwt, checkPermisoBoton('proforma_columnas'), express.json(), async (req, res, next) => {
  try {
    const id = Number(req.params.idEmbarque);
    if (!Number.isInteger(id) || id <= 0) throw boom.badRequest('Embarque inválido.');
    const username = String(req.body?.username || '').trim();
    if (!username) {
      await q('DELETE FROM gd_asignaciones WHERE id_embarque = :id', { id }, db.sequelize.QueryTypes.DELETE);
      return res.json(null);
    }
    const [u] = await q(`SELECT username, TRIM(CONCAT(COALESCE(nombre, ''), ' ', COALESCE(apellido, ''))) AS nombre FROM usuarios WHERE username = :username`, { username });
    if (!u) throw boom.badRequest('El usuario no existe.');
    await q(`INSERT INTO gd_asignaciones (id_embarque, username, asignado_por, createdAt, updatedAt) VALUES (:id, :username, :por, NOW(), NOW())
             ON DUPLICATE KEY UPDATE username = VALUES(username), asignado_por = VALUES(asignado_por), updatedAt = NOW()`,
    { id, username, por: req.user?.username || null }, db.sequelize.QueryTypes.INSERT);
    res.json({ username, nombre: u.nombre || username, asignado_por: req.user?.username || null, fecha: new Date() });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
