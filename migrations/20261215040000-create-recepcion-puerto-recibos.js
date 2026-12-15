'use strict';

// Recepcion en Puerto: a que contenedor se llevo la fruta de cada linea del Programador.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    if (tablas.includes('recepcion_puerto_recibos')) {
      const cols = await queryInterface.describeTable('recepcion_puerto_recibos');
      if (!cols.observaciones) await queryInterface.addColumn('recepcion_puerto_recibos', 'observaciones', { type: Sequelize.TEXT, allowNull: true });
      if (!cols.detalle) await queryInterface.addColumn('recepcion_puerto_recibos', 'detalle', { type: Sequelize.TEXT, allowNull: true });
      return;
    }
    await queryInterface.createTable('recepcion_puerto_recibos', {
      programacion_id: { type: Sequelize.INTEGER, primaryKey: true },
      contenedor: { type: Sequelize.STRING(20), allowNull: false },
      id_contenedor: { type: Sequelize.INTEGER, allowNull: true },
      ids_listado: { type: Sequelize.TEXT, allowNull: true }, // JSON con las lineas del Listado creadas/actualizadas
      cajas: { type: Sequelize.INTEGER, allowNull: true },
      contenedor_creado: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      recibido_por: { type: Sequelize.STRING, allowNull: true },
      observaciones: { type: Sequelize.TEXT, allowNull: true },
      detalle: { type: Sequelize.TEXT, allowNull: true }, // JSON [{ producto, cajas }] recibidas por fruta
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('recepcion_puerto_recibos');
  },
};
