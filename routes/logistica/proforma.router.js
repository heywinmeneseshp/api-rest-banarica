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
      `SELECT e.id, s.semana, ${LUGAR} lugar, e.booking, e.bl, e.viaje, e.sae, e.anuncio,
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
        WHERE s.consecutivo = :semana
        GROUP BY e.id, s.semana, e.booking, e.bl, e.viaje, e.sae, e.anuncio, c.cod, c.razon_social,
                 c.nit, c.domicilio, c.telefono, c.pais,
                 n.navieras, n.cod, d.cod, d.destino, b.buque, ${LUGAR}
        ORDER BY c.cod, n.navieras, d.cod, e.booking, lugar`,
      { replacements: { semana }, type: db.Sequelize.QueryTypes.SELECT }
    );
    // Combos con cajas en la Programacion de Corte de la semana que no tienen precio FOB (precio de venta).
    const sinPrecio = await db.sequelize.query(
      `SELECT co.id, co.consecutivo, co.nombre, SUM(pc.cajas) cajas
         FROM ${T('programacionCorte')} pc
         JOIN ${T('Embarque')} e ON e.id = pc.id_embarque
         JOIN ${T('semanas')} s ON s.id = e.id_semana
         JOIN ${T('combos')} co ON co.id = pc.id_combo
        WHERE s.consecutivo = :semana AND COALESCE(co.precio_de_venta, 0) <= 0
        GROUP BY co.id, co.consecutivo, co.nombre
        ORDER BY co.nombre`,
      { replacements: { semana }, type: db.Sequelize.QueryTypes.SELECT }
    );
    const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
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
      filas: filas.map((f, i) => ({
        n: i + 1,
        semana: semana, // consecutivo de la semana (Sxx-yyyy)
        lugar: f.lugar,
        embarque: [f.cliente_cod, String(f.naviera || '').split(' ')[0], f.destino_cod].filter(Boolean).join('  '),
        cliente: f.cliente,
        cliente_cod: f.cliente_cod || '',
        cliente_nit: f.cliente_nit || '',
        cliente_direccion: f.cliente_direccion || '',
        cliente_telefono: f.cliente_telefono != null ? String(f.cliente_telefono) : '',
        cliente_pais: String(f.cliente_pais || '').trim(),
        // Numero de la proforma: consecutivo de la semana + numero de linea (S51-2026-01).
        numero: `${semana}-${String(i + 1).padStart(2, '0')}`,
        naviera: f.naviera,
        destino: f.destino,
        motonave: f.motonave || '',
        booking: f.booking || f.bl || '',
        viaje: f.viaje || '',
        sae: String(f.sae || '').trim(),
        anuncio: String(f.anuncio || '').trim(),
        fob: r2(f.fob),
        cajas: Number(f.cajas || 0),
        neto: r2(f.neto),
        bruto: r2(f.bruto),
        contenedores: r2(f.contenedores),
      })),
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
