'use strict';

// Claims del cliente en destino: cabecera (claims), lineas por contenedor y finca (claim_lineas), catalogo de
// motivos (claim_motivos) y soportes en Drive (claim_adjuntos).
const MOTIVOS = ['RIPE AND TURNING', 'HIGH TEMP, R+T', 'UNDER PEEL DISCOLORATION', 'PEEL ROT', 'DAMAGED', 'WET', 'SHORT', 'OVER'];

module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => String(t.tableName || t).toLowerCase());
    const ts = {
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    };
    if (!tablas.includes('claim_motivos')) {
      await queryInterface.createTable('claim_motivos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        nombre: { type: Sequelize.STRING(120), allowNull: false, unique: true },
        activo: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        ...ts,
      });
      const ahora = new Date();
      await queryInterface.bulkInsert('claim_motivos', MOTIVOS.map((nombre) => ({ nombre, activo: true, createdAt: ahora, updatedAt: ahora })));
    }
    if (!tablas.includes('claims')) {
      await queryInterface.createTable('claims', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        numero: { type: Sequelize.STRING(40), allowNull: false },
        tipo: { type: Sequelize.STRING(20), allowNull: false }, // CLAIM | ARRIVAL
        fecha: { type: Sequelize.DATEONLY, allowNull: false },
        id_cliente: { type: Sequelize.INTEGER, allowNull: true },
        semana_arribo: { type: Sequelize.STRING(12), allowNull: true }, // consecutivo de semanas, ej. S52-2026
        comentarios: { type: Sequelize.TEXT, allowNull: true },
        estado: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'Pendiente' },
        retiro_destino: { type: Sequelize.DATEONLY, allowNull: true },
        fecha_pago: { type: Sequelize.DATEONLY, allowNull: true },
        valor_pagado: { type: Sequelize.DECIMAL(14, 2), allowNull: true },
        creado_por: { type: Sequelize.STRING(100), allowNull: true },
        actualizado_por: { type: Sequelize.STRING(100), allowNull: true },
        eliminado: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        ...ts,
      });
      await queryInterface.addIndex('claims', ['numero', 'tipo'], { name: 'claims_numero_tipo' });
      await queryInterface.addIndex('claims', ['fecha'], { name: 'claims_fecha' });
    }
    if (!tablas.includes('claim_lineas')) {
      await queryInterface.createTable('claim_lineas', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        claim_id: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'claims', key: 'id' }, onDelete: 'CASCADE' },
        id_contenedor: { type: Sequelize.INTEGER, allowNull: true },
        contenedor: { type: Sequelize.STRING(20), allowNull: false },
        id_listado: { type: Sequelize.INTEGER, allowNull: true },
        id_lugar_de_llenado: { type: Sequelize.INTEGER, allowNull: true }, // finca
        id_producto: { type: Sequelize.INTEGER, allowNull: true }, // combo
        motivo_id: { type: Sequelize.INTEGER, allowNull: true, references: { model: 'claim_motivos', key: 'id' }, onDelete: 'SET NULL' },
        cajas: { type: Sequelize.INTEGER, allowNull: false },
        palet: { type: Sequelize.STRING(60), allowNull: true },
        valor_caja: { type: Sequelize.DECIMAL(12, 4), allowNull: false, defaultValue: 0 },
        ...ts,
      });
      await queryInterface.addIndex('claim_lineas', ['claim_id'], { name: 'claim_lineas_claim' });
      await queryInterface.addIndex('claim_lineas', ['id_contenedor'], { name: 'claim_lineas_contenedor' });
      await queryInterface.addIndex('claim_lineas', ['id_producto'], { name: 'claim_lineas_combo' });
    }
    if (!tablas.includes('claim_adjuntos')) {
      await queryInterface.createTable('claim_adjuntos', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        claim_id: { type: Sequelize.INTEGER, allowNull: false, references: { model: 'claims', key: 'id' }, onDelete: 'CASCADE' },
        drive_id: { type: Sequelize.STRING(120), allowNull: true },
        url: { type: Sequelize.STRING(500), allowNull: true },
        nombre: { type: Sequelize.STRING(255), allowNull: false },
        subido_por: { type: Sequelize.STRING(100), allowNull: true },
        ...ts,
      });
    }
  },
  async down(queryInterface) {
    await queryInterface.dropTable('claim_adjuntos');
    await queryInterface.dropTable('claim_lineas');
    await queryInterface.dropTable('claims');
    await queryInterface.dropTable('claim_motivos');
  },
};
