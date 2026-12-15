'use strict';

// Articulo (consecutivo de producto) cuyos seriales usados definen el reparto de un item de costo.
// Ej.: "Kit de alta seguridad" -> BOTELLA KIT: un contenedor llenado e inspeccionado uso 2 kits y lleva 2 partes.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tabla = await queryInterface.describeTable('costos_items_catalog');
    if (!tabla.reparto_articulo) {
      await queryInterface.addColumn('costos_items_catalog', 'reparto_articulo', { type: Sequelize.STRING(50), allowNull: true });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('costos_items_catalog', 'reparto_articulo');
  },
};
