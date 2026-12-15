'use strict';

// Cargo y numero de cedula del usuario (se muestran en la firma de formatos como la factura proforma).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tabla = await queryInterface.describeTable('usuarios');
    if (!tabla.cargo) await queryInterface.addColumn('usuarios', 'cargo', { type: Sequelize.STRING, allowNull: true });
    if (!tabla.cedula) await queryInterface.addColumn('usuarios', 'cedula', { type: Sequelize.STRING(30), allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('usuarios', 'cargo');
    await queryInterface.removeColumn('usuarios', 'cedula');
  },
};
