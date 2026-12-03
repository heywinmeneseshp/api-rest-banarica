'use strict';

// Un conductor puede pertenecer a varias transportadoras. conductores.cons_transportadora se
// mantiene como la transportadora principal (compatibilidad); esta tabla guarda todas.
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    if (!tablas.includes('conductor_transportadoras')) {
      await queryInterface.createTable('conductor_transportadoras', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        conductor_id: { type: Sequelize.INTEGER, allowNull: false },
        transportadora_id: { type: Sequelize.INTEGER, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      });
      await queryInterface.addIndex('conductor_transportadoras', ['conductor_id', 'transportadora_id'], { unique: true, name: 'uq_conductor_transportadora' });
      await queryInterface.addIndex('conductor_transportadoras', ['transportadora_id'], { name: 'idx_ct_transportadora' });
    }
    // Copia la transportadora actual de cada conductor.
    await queryInterface.sequelize.query(`
      INSERT IGNORE INTO conductor_transportadoras (conductor_id, transportadora_id, createdAt, updatedAt)
      SELECT id, CAST(cons_transportadora AS UNSIGNED), NOW(), NOW()
      FROM conductores
      WHERE cons_transportadora REGEXP '^[0-9]+$'
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('conductor_transportadoras');
  },
};
