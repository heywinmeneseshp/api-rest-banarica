// Relaciona las lineas existentes del Programador con la tabla de contenedores (por codigo).
// Uso: node scripts/backfill-programacion-contenedores.js
const { Op } = require('sequelize');
const db = require('../models');

(async () => {
  const programaciones = await db.programacion.findAll({
    where: {
      contenedor: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] },
      [Op.or]: [{ eliminado: false }, { eliminado: null }],
    },
    attributes: ['id', 'contenedor'],
    raw: true,
  });
  const codigos = [...new Set(programaciones.map((p) => String(p.contenedor).trim().toUpperCase()).filter(Boolean))];
  const contenedores = await db.Contenedor.findAll({
    where: { contenedor: { [Op.in]: codigos } },
    order: [['habilitado', 'ASC'], ['id', 'ASC']],
    attributes: ['id', 'contenedor', 'habilitado'],
    raw: true,
  });
  const idPorCodigo = new Map();
  contenedores.forEach((c) => idPorCodigo.set(String(c.contenedor).trim().toUpperCase(), c.id)); // gana habilitado y mas reciente

  const existentes = new Set((await db.programacion_contenedor.findAll({ attributes: ['programacion_id', 'id_contenedor'], raw: true }))
    .map((r) => `${r.programacion_id}|${r.id_contenedor}`));
  const nuevos = [];
  for (const p of programaciones) {
    const codigo = String(p.contenedor).trim().toUpperCase();
    const idc = idPorCodigo.get(codigo);
    if (!idc || existentes.has(`${p.id}|${idc}`)) continue;
    existentes.add(`${p.id}|${idc}`);
    nuevos.push({ programacion_id: p.id, id_contenedor: idc, contenedor: codigo, activo: true });
  }
  for (let i = 0; i < nuevos.length; i += 500) await db.programacion_contenedor.bulkCreate(nuevos.slice(i, i + 500));
  console.log(`Programaciones con contenedor: ${programaciones.length}. Relaciones nuevas: ${nuevos.length}.`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
