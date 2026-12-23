'use strict';

// Tipos de termografo (USB, Radio Frecuencia u otros), el tipo de cada serial de termografo y los
// tipos que acepta cada combo (fruta del cliente).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName));
    const ts = {
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    };
    if (!tablas.includes('termografo_tipos')) {
      await queryInterface.createTable('termografo_tipos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        nombre: { type: Sequelize.STRING(80), allowNull: false, unique: true },
        activo: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        ...ts,
      });
    }
    if (!tablas.includes('termografo_serial_tipos')) {
      await queryInterface.createTable('termografo_serial_tipos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        serial_articulo_id: { type: Sequelize.INTEGER, allowNull: false, unique: true },
        tipo_id: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'termografo_tipos', key: 'id' }, onDelete: 'CASCADE' },
        asignado_por: { type: Sequelize.STRING(100), allowNull: true },
        ...ts,
      });
      await queryInterface.addIndex('termografo_serial_tipos', ['tipo_id'], { name: 'termografo_serial_tipos_tipo' });
    }
    if (!tablas.includes('termografo_combo_tipos')) {
      await queryInterface.createTable('termografo_combo_tipos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        combo_id: { type: Sequelize.INTEGER, allowNull: false },
        tipo_id: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'termografo_tipos', key: 'id' }, onDelete: 'CASCADE' },
        ...ts,
      });
      await queryInterface.addIndex('termografo_combo_tipos', ['combo_id', 'tipo_id'], { unique: true, name: 'termografo_combo_tipos_combo_tipo' });
    }
  },
  async down(queryInterface) {
    await queryInterface.dropTable('termografo_combo_tipos');
    await queryInterface.dropTable('termografo_serial_tipos');
    await queryInterface.dropTable('termografo_tipos');
  },
};
