'use strict';

// Firma (imagen PNG/JPEG en data URL) de cada usuario. Se usa en formatos como la factura proforma.
// Tabla aparte para no cargar la imagen en cada consulta de usuarios.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (!tablas.includes('usuario_firmas')) {
      await queryInterface.createTable('usuario_firmas', {
        username: { type: Sequelize.STRING, primaryKey: true },
        firma: { type: 'MEDIUMTEXT', allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('usuario_firmas');
  },
};
