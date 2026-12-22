'use strict';

// PQR (peticiones, quejas, reclamos y sugerencias): cualquier usuario las envia; las ven y gestionan
// quienes tienen el permiso «pqr_responder» (o el Super administrador). La conversacion va en
// pqr_mensajes (quien envia puede escribir mientras no este cerrada) y los soportes en pqr_adjuntos (Drive).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => String(t.tableName || t).toLowerCase());
    if (!tablas.includes('pqrs')) {
      await queryInterface.createTable('pqrs', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        tipo: { type: Sequelize.STRING(20), allowNull: false },
        asunto: { type: Sequelize.STRING(150), allowNull: false },
        descripcion: { type: Sequelize.TEXT, allowNull: false },
        username: { type: Sequelize.STRING, allowNull: false },
        estado: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'Abierta' },
        respuesta: { type: Sequelize.TEXT, allowNull: true },
        respondido_por: { type: Sequelize.STRING, allowNull: true },
        fecha_respuesta: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('pqrs', ['username']);
      await queryInterface.addIndex('pqrs', ['estado']);
    }
    if (!tablas.includes('pqr_mensajes')) {
      await queryInterface.createTable('pqr_mensajes', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        pqr_id: { type: Sequelize.INTEGER, allowNull: false },
        username: { type: Sequelize.STRING, allowNull: false },
        mensaje: { type: Sequelize.TEXT, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('pqr_mensajes', ['pqr_id']);
    }
    if (!tablas.includes('pqr_adjuntos')) {
      await queryInterface.createTable('pqr_adjuntos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        pqr_id: { type: Sequelize.INTEGER, allowNull: false },
        mensaje_id: { type: Sequelize.INTEGER, allowNull: true }, // null = adjunto de la PQR inicial
        drive_id: { type: Sequelize.STRING(100), allowNull: true },
        url: { type: Sequelize.STRING(500), allowNull: true },
        nombre: { type: Sequelize.STRING(255), allowNull: true },
        subido_por: { type: Sequelize.STRING, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('pqr_adjuntos', ['pqr_id']);
    }
  },
  async down(queryInterface) {
    await queryInterface.dropTable('pqr_adjuntos');
    await queryInterface.dropTable('pqr_mensajes');
    await queryInterface.dropTable('pqrs');
  },
};
