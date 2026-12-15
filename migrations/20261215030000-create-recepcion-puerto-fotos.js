'use strict';

// Fotos de evidencia de la Recepcion en Puerto (por linea del Programador), guardadas en Google Drive.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (tablas.includes('recepcion_puerto_fotos')) return;
    await queryInterface.createTable('recepcion_puerto_fotos', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      programacion_id: { type: Sequelize.INTEGER, allowNull: false },
      drive_id: { type: Sequelize.STRING(100), allowNull: true },
      url: { type: Sequelize.STRING(500), allowNull: true },
      nombre: { type: Sequelize.STRING(255), allowNull: true },
      subido_por: { type: Sequelize.STRING, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
    await queryInterface.addIndex('recepcion_puerto_fotos', ['programacion_id']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('recepcion_puerto_fotos');
  },
};
