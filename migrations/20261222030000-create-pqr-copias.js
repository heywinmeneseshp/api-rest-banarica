'use strict';

// PQRS: usuarios en copia (ven la PQRS, le hacen seguimiento y escriben mientras no este cerrada).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (tablas.includes('pqr_copias')) return;
    await queryInterface.createTable('pqr_copias', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      pqr_id: { type: Sequelize.INTEGER, allowNull: false },
      username: { type: Sequelize.STRING(100), allowNull: false },
      agregado_por: { type: Sequelize.STRING(100), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('pqr_copias', ['pqr_id', 'username'], { unique: true, name: 'pqr_copias_pqr_usuario' });
    await queryInterface.addIndex('pqr_copias', ['username'], { name: 'pqr_copias_usuario' });
  },
  async down(queryInterface) {
    await queryInterface.dropTable('pqr_copias');
  },
};
