'use strict';

// Vinculo fijo entre una linea del Programador y su linea del Listado (listado_id), y registro de
// cada sincronizacion Programador -> Listado.
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('programacions');
    if (!cols.listado_id) {
      await queryInterface.addColumn('programacions', 'listado_id', { type: Sequelize.INTEGER, allowNull: true });
      await queryInterface.addIndex('programacions', ['listado_id'], { name: 'programacions_listado_id' });
    }
    const tablas = await queryInterface.showAllTables();
    if (!tablas.map((t) => (typeof t === 'string' ? t : t.tableName)).includes('sincronizaciones_listado')) {
      await queryInterface.createTable('sincronizaciones_listado', {
        id: { allowNull: false, autoIncrement: true, primaryKey: true, type: Sequelize.INTEGER },
        username: { type: Sequelize.STRING(100), allowNull: true },
        resumen: { type: Sequelize.TEXT('long'), allowNull: true },
        createdAt: { allowNull: false, type: Sequelize.DATE },
        updatedAt: { allowNull: false, type: Sequelize.DATE },
      });
    }
  },
  async down(queryInterface) {
    await queryInterface.dropTable('sincronizaciones_listado');
    await queryInterface.removeIndex('programacions', 'programacions_listado_id');
    await queryInterface.removeColumn('programacions', 'listado_id');
  },
};
