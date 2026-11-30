'use strict';

// Historial de ajustes automaticos del stock (Consulta de disponibles > "Ajustar todas las
// cantidades" y la correccion al abrir el Resumen): quien, cuando, cuanto habia y cuanto quedo.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (tablas.includes('stock_ajustes')) return;
    await queryInterface.createTable('stock_ajustes', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
      cons_almacen: { type: Sequelize.STRING(40), allowNull: false },
      cons_producto: { type: Sequelize.STRING(40), allowNull: false },
      anterior: { type: Sequelize.DECIMAL(14, 2), allowNull: true },
      nuevo: { type: Sequelize.DECIMAL(14, 2), allowNull: true },
      origen: { type: Sequelize.STRING(60), allowNull: true },
      username: { type: Sequelize.STRING(80), allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
    });
    await queryInterface.addIndex('stock_ajustes', ['cons_almacen', 'cons_producto'], { name: 'idx_stock_ajustes_item' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('stock_ajustes');
  },
};
