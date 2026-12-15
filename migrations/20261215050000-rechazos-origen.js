'use strict';

// Origen del rechazo ('llenado' = creado desde Llenado de contenedor / Contenedores llenados).
// Marca los que ya existen a partir del historial de llenados (llenados_puerto).
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('Rechazos');
    if (!cols.origen) await queryInterface.addColumn('Rechazos', 'origen', { type: Sequelize.STRING(20), allowNull: true });

    const [llenados] = await queryInterface.sequelize.query("SELECT payload, resultado FROM llenados_puerto WHERE estado = 'ok'");
    for (const l of llenados) {
      let payload = {}; let resultado = {};
      try { payload = JSON.parse(l.payload || '{}'); resultado = JSON.parse(l.resultado || '{}'); } catch { continue; }
      const idContenedor = resultado.id_contenedor;
      const rechazos = Array.isArray(payload.rechazos) ? payload.rechazos : [];
      if (!idContenedor || !rechazos.length) continue;
      for (const r of rechazos) {
        await queryInterface.sequelize.query(
          `UPDATE Rechazos SET origen = 'llenado'
            WHERE origen IS NULL AND id_contenedor = :c AND id_producto = :p AND cantidad = :n
              AND COALESCE(cod_productor, '') = :cod AND COALESCE(serial_palet, '') = :pallet
            ORDER BY id LIMIT 1`,
          { replacements: { c: idContenedor, p: Number(r.producto), n: Number(r.cajas), cod: String(r.cod_productor || ''), pallet: String(r.pallet || '') } }
        );
      }
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('Rechazos', 'origen');
  },
};
