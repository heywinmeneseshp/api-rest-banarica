'use strict';

// Llenados de contenedor enviados desde la app de Puerto (app-puerto). La app puede trabajar sin
// internet y reintentar el envio: el uuid (generado en el celular) evita que un mismo llenado se
// registre dos veces. Aqui queda lo que se envio y lo que el servidor hizo con el.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (tablas.includes('llenados_puerto')) return;
    await queryInterface.createTable('llenados_puerto', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      uuid: { type: Sequelize.STRING(64), allowNull: false, unique: true },
      username: { type: Sequelize.STRING(80), allowNull: true },
      estado: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'procesando' },
      contenedor: { type: Sequelize.STRING(20), allowNull: true },
      booking: { type: Sequelize.STRING(60), allowNull: true },
      id_listado: { type: Sequelize.INTEGER, allowNull: true },
      payload: { type: Sequelize.TEXT('long'), allowNull: true },
      resultado: { type: Sequelize.TEXT('long'), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('llenados_puerto');
  },
};
