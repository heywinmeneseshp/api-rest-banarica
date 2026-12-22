'use strict';

// PQRS: ultima vez que cada usuario abrio cada PQRS y quien hizo el ultimo cambio (para el contador de novedades).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (!tablas.includes('pqr_vistas')) {
      await queryInterface.createTable('pqr_vistas', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        pqr_id: { type: Sequelize.INTEGER, allowNull: false },
        username: { type: Sequelize.STRING(100), allowNull: false },
        visto_en: { type: Sequelize.DATE, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('pqr_vistas', ['pqr_id', 'username'], { unique: true, name: 'pqr_vistas_pqr_usuario' });
    }
    const cols = await queryInterface.describeTable('pqrs');
    if (!cols.actualizado_por) {
      await queryInterface.addColumn('pqrs', 'actualizado_por', { type: Sequelize.STRING(100), allowNull: true });
      await queryInterface.sequelize.query('UPDATE pqrs SET actualizado_por = COALESCE(respondido_por, username)');
    }
  },
  async down(queryInterface) {
    await queryInterface.dropTable('pqr_vistas');
    await queryInterface.removeColumn('pqrs', 'actualizado_por');
  },
};
