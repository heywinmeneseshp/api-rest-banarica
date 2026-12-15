'use strict';

// Tipos de caja (ids de combos) y clientes (ids) a los que aplica un item de costo, en JSON. Vacio = todos.
// Ej.: "Servicio de transporte de cajas Fairtrade" solo se reparte entre cajas Fairtrade.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tabla = await queryInterface.describeTable('costos_items_catalog');
    if (!tabla.tipos_caja) await queryInterface.addColumn('costos_items_catalog', 'tipos_caja', { type: Sequelize.TEXT, allowNull: true });
    if (!tabla.clientes) await queryInterface.addColumn('costos_items_catalog', 'clientes', { type: Sequelize.TEXT, allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('costos_items_catalog', 'tipos_caja');
    await queryInterface.removeColumn('costos_items_catalog', 'clientes');
  },
};
