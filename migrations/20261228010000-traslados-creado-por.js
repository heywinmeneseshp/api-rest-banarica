'use strict';

// Quien envia la transferencia: no puede aceptar la que el mismo envio.
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('traslados');
    if (!cols.creado_por) {
      await queryInterface.addColumn('traslados', 'creado_por', { type: Sequelize.STRING(100), allowNull: true });
    }
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('traslados', 'creado_por');
  },
};
