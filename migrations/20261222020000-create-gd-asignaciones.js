'use strict';

// Gestion Documental: usuario asignado para gestionar cada embarque.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (tablas.includes('gd_asignaciones')) return;
    await queryInterface.createTable('gd_asignaciones', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      id_embarque: { type: Sequelize.INTEGER, allowNull: false, unique: true },
      username: { type: Sequelize.STRING(100), allowNull: false },
      asignado_por: { type: Sequelize.STRING(100), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
  },
  async down(queryInterface) {
    await queryInterface.dropTable('gd_asignaciones');
  },
};
