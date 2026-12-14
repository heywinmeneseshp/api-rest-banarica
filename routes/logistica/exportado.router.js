const express = require('express');
const passport = require('passport');
const db = require('../../models');

const router = express.Router();

// Informe "Exportado": cajas exportadas por semana de un año (lineas habilitadas del Listado,
// por la semana de su embarque) y totales por semestre. El primer semestre termina en la ultima semana
// de junio: una semana es del primer semestre si termina (fecha_fin) en junio o antes (2026: semanas 1-26).
router.get('/', passport.authenticate('jwt', { session: false }), async (req, res, next) => {
  try {
    const anho = String(req.query.anho || new Date().getFullYear()).replace(/\D/g, '').slice(0, 4);
    const filas = await db.sequelize.query(
      `SELECT s.semana, s.consecutivo, MIN(s.fecha_inicio) fecha_inicio, MAX(s.fecha_fin) fecha_fin,
              SUM(l.cajas_unidades) cajas, COUNT(DISTINCT l.id_contenedor) contenedores,
              COUNT(DISTINCT CASE WHEN a.consecutivo = 'PORT' THEN l.id_contenedor END) contenedores_puerto
         FROM ${db.Listado.getTableName()} l
         JOIN ${db.Embarque.getTableName()} e ON e.id = l.id_embarque
         LEFT JOIN ${db.almacenes.getTableName()} a ON a.id = l.id_lugar_de_llenado
         JOIN ${db.semanas.getTableName()} s ON s.id = e.id_semana
        WHERE s.anho = :anho AND l.habilitado = 1
        GROUP BY s.semana, s.consecutivo
        ORDER BY CAST(s.semana AS UNSIGNED)`,
      { replacements: { anho }, type: db.Sequelize.QueryTypes.SELECT }
    );
    const semanas = filas.map((f) => ({
      semana: Number(f.semana),
      consecutivo: f.consecutivo,
      fecha_inicio: f.fecha_inicio,
      fecha_fin: f.fecha_fin,
      cajas: Number(f.cajas || 0),
      contenedores: Number(f.contenedores || 0),
      contenedores_puerto: Number(f.contenedores_puerto || 0),
    }));
    const esPrimerSemestre = (f) => {
      const fin = f.fecha_fin ? String(f.fecha_fin instanceof Date ? f.fecha_fin.toISOString() : f.fecha_fin).slice(0, 10) : '';
      return fin ? fin <= `${anho}-06-30` : f.semana <= 26;
    };
    semanas.forEach((f) => { f.semestre = esPrimerSemestre(f) ? 1 : 2; });
    // Contenedor de puerto: alguna de sus lineas se lleno en el almacen PORT; los demas son de finca.
    const sumar = (lista) => {
      const r = lista.reduce((a, f) => ({
        cajas: a.cajas + f.cajas,
        contenedores: a.contenedores + f.contenedores,
        contenedores_puerto: a.contenedores_puerto + f.contenedores_puerto,
      }), { cajas: 0, contenedores: 0, contenedores_puerto: 0 });
      r.contenedores_finca = r.contenedores - r.contenedores_puerto;
      r.porcentaje_puerto = r.contenedores ? Math.round((r.contenedores_puerto / r.contenedores) * 1000) / 10 : 0;
      r.porcentaje_finca = r.contenedores ? Math.round((r.contenedores_finca / r.contenedores) * 1000) / 10 : 0;
      return r;
    };
    // Desglose por cliente, destino y naviera del embarque: cajas, contenedores y porcentaje de cajas.
    const desglose = async (join, nombre) => {
      const rows = await db.sequelize.query(
        `SELECT ${nombre} nombre, SUM(l.cajas_unidades) cajas, COUNT(DISTINCT l.id_contenedor) contenedores
           FROM ${db.Listado.getTableName()} l
           JOIN ${db.Embarque.getTableName()} e ON e.id = l.id_embarque
           JOIN ${db.semanas.getTableName()} s ON s.id = e.id_semana
           ${join}
          WHERE s.anho = :anho AND l.habilitado = 1
          GROUP BY ${nombre}
          ORDER BY cajas DESC`,
        { replacements: { anho }, type: db.Sequelize.QueryTypes.SELECT }
      );
      const totalCajas = rows.reduce((a, r) => a + Number(r.cajas || 0), 0);
      return rows.map((r) => ({
        nombre: r.nombre || 'Sin asignar',
        cajas: Number(r.cajas || 0),
        contenedores: Number(r.contenedores || 0),
        porcentaje: totalCajas ? Math.round((Number(r.cajas || 0) / totalCajas) * 1000) / 10 : 0,
      }));
    };
    const [porCliente, porDestino, porNaviera] = await Promise.all([
      desglose(`LEFT JOIN ${db.clientes.getTableName()} c ON c.id = e.id_cliente`, 'c.razon_social'),
      desglose(`LEFT JOIN ${db.Destino.getTableName()} d ON d.id = e.id_destino`, 'd.destino'),
      desglose(`LEFT JOIN ${db.Naviera.getTableName()} n ON n.id = e.id_naviera`, 'n.navieras'),
    ]);
    res.json({
      anho,
      porCliente,
      porDestino,
      porNaviera,
      semanas,
      primerSemestre: sumar(semanas.filter((f) => f.semestre === 1)),
      segundoSemestre: sumar(semanas.filter((f) => f.semestre === 2)),
      total: sumar(semanas),
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
