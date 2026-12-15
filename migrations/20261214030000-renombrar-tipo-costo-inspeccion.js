'use strict';

// El tipo de costo de inspeccion se refiere a la inspeccion antinarcoticos (serial INSP02).
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      "UPDATE costos_tipos_costo SET nombre = 'Inspección antinarcóticos' WHERE codigo = 'INSPECCION' AND nombre = 'Inspección'"
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      "UPDATE costos_tipos_costo SET nombre = 'Inspección' WHERE codigo = 'INSPECCION' AND nombre = 'Inspección antinarcóticos'"
    );
  },
};
