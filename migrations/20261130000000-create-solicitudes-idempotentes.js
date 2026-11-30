'use strict';

// Solicitudes enviadas desde la cola offline de app-banarica (PWA). La app manda el encabezado
// X-Idempotency-Key: si el envio se repite (se corto la senal y la app reintenta), el servidor
// devuelve la respuesta guardada en vez de registrar dos veces la inspeccion o el transbordo.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (tablas.includes('solicitudes_idempotentes')) return;
    await queryInterface.createTable('solicitudes_idempotentes', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      clave: { type: Sequelize.STRING(80), allowNull: false, unique: true },
      ruta: { type: Sequelize.STRING(200), allowNull: true },
      username: { type: Sequelize.STRING(80), allowNull: true },
      estado: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'procesando' },
      status: { type: Sequelize.INTEGER, allowNull: true },
      respuesta: { type: Sequelize.TEXT('long'), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('solicitudes_idempotentes');
  },
};
