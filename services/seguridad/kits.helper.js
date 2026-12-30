const { Op } = require('sequelize');
const db = require('../../models');

// Cuando una operacion llega por Serial Externo (bag_pack), completa la lista con las demas piezas
// de ese kit que cumplan el filtro, para que el kit no quede partido. `porBagPack` son los Serial
// Externo que se pidieron; los seriales pedidos por serial interno o id no se expanden.
async function expandirKits(seriales, where = {}, transaction = null, porBagPack = []) {
  const pedidos = new Set(porBagPack.map((b) => String(b || '').trim()).filter(Boolean));
  const bps = [...new Set(seriales.map((s) => String(s.bag_pack || '').trim()).filter((b) => b && b.toLowerCase() !== 'null' && pedidos.has(b)))];
  if (!bps.length) return seriales;
  const ids = seriales.map((s) => s.id);
  const extra = await db.serial_de_articulos.findAll({
    where: { ...where, bag_pack: { [Op.in]: bps }, id: { [Op.notIn]: ids } },
    transaction,
  });
  return [...seriales, ...extra];
}

module.exports = { expandirKits };
