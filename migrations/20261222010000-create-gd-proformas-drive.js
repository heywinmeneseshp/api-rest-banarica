'use strict';

// Proformas (PDF) guardadas en Drive desde Gestion Documental: una por linea (fila_clave) o por embarque.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (tablas.includes('gd_proformas_drive')) return;
    await queryInterface.createTable('gd_proformas_drive', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      fila_clave: { type: Sequelize.STRING(100), allowNull: false, unique: true },
      drive_id: { type: Sequelize.STRING(100), allowNull: false },
      url: { type: Sequelize.STRING(500), allowNull: true },
      nombre: { type: Sequelize.STRING(255), allowNull: true },
      guardado_por: { type: Sequelize.STRING(100), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
  },
  async down(queryInterface) {
    await queryInterface.dropTable('gd_proformas_drive');
  },
};
