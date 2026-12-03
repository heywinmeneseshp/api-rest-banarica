'use strict';

// Relacion real entre las lineas del Programador y la tabla de contenedores. Se llena al
// "Actualizar pendientes" (vincular-contenedores) y la usa el informe VUCE del Programador.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (tablas.includes('programacion_contenedores')) return;
    await queryInterface.createTable('programacion_contenedores', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      programacion_id: { type: Sequelize.INTEGER, allowNull: false },
      id_contenedor: { type: Sequelize.INTEGER, allowNull: false },
      contenedor: { type: Sequelize.STRING(30), allowNull: true },
      activo: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });
    await queryInterface.addIndex('programacion_contenedores', ['programacion_id', 'id_contenedor'], { unique: true, name: 'uq_prog_contenedor' });
    await queryInterface.addIndex('programacion_contenedores', ['id_contenedor'], { name: 'idx_prog_contenedor_cont' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('programacion_contenedores');
  },
};
