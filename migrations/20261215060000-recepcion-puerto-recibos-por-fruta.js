'use strict';

// Recepcion por fruta: una linea del Programador puede recibirse fruta por fruta (cada una en su
// contenedor). La llave pasa a un id propio y se guarda la fruta (producto) de cada recibo;
// producto NULL = recibo de la linea completa (recibos anteriores con varias frutas).
module.exports = {
  async up(queryInterface, Sequelize) {
    const cols = await queryInterface.describeTable('recepcion_puerto_recibos');
    if (!cols.id) {
      await queryInterface.sequelize.query('ALTER TABLE recepcion_puerto_recibos DROP PRIMARY KEY, ADD COLUMN id INT NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST');
      await queryInterface.addIndex('recepcion_puerto_recibos', ['programacion_id']);
    }
    if (!cols.producto) {
      await queryInterface.addColumn('recepcion_puerto_recibos', 'producto', { type: Sequelize.INTEGER, allowNull: true });
      await queryInterface.sequelize.query(
        "UPDATE recepcion_puerto_recibos SET producto = JSON_EXTRACT(detalle, '$[0].producto') WHERE detalle IS NOT NULL AND JSON_VALID(detalle) AND JSON_LENGTH(detalle) = 1"
      );
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('recepcion_puerto_recibos', 'producto');
  },
};
