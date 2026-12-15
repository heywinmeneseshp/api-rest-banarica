'use strict';

// SAE y anuncio pasan a escribirse por linea en Gestion Documental (gd_lineas). Se guarda el valor
// que tenia cada embarque (sae_original / anuncio_original) para seguir mostrandolo; Embarque.sae y
// Embarque.anuncio quedan como el valor vigente (el de Gestion Documental o, si no hay, el viejo).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tabla = queryInterface.sequelize.models?.Embarque?.getTableName?.() || 'Embarques';
    const cols = await queryInterface.describeTable(tabla);
    if (!cols.sae_original) {
      await queryInterface.addColumn(tabla, 'sae_original', { type: Sequelize.STRING, allowNull: true });
      await queryInterface.sequelize.query(`UPDATE \`${tabla}\` SET sae_original = sae`);
    }
    if (!cols.anuncio_original) {
      await queryInterface.addColumn(tabla, 'anuncio_original', { type: Sequelize.STRING, allowNull: true });
      await queryInterface.sequelize.query(`UPDATE \`${tabla}\` SET anuncio_original = anuncio`);
    }
    const gd = await queryInterface.describeTable('gd_lineas').catch(() => null);
    if (gd && !gd.anuncio) await queryInterface.addColumn('gd_lineas', 'anuncio', { type: Sequelize.STRING(500), allowNull: true });
    if (gd && !gd.contenedores) await queryInterface.addColumn('gd_lineas', 'contenedores', { type: Sequelize.DECIMAL(10, 2), allowNull: true });
  },

  async down(queryInterface) {
    const tabla = queryInterface.sequelize.models?.Embarque?.getTableName?.() || 'Embarques';
    await queryInterface.removeColumn(tabla, 'sae_original');
    await queryInterface.removeColumn(tabla, 'anuncio_original');
  },
};
