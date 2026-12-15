'use strict';

// Columnas personalizadas de Gestion Documental (tabla de proformas) y sus valores por linea.
// tipo: bool (Si/No), soporte (archivo adjunto en Drive), texto, numero.
// fila_clave = "<id embarque>|<lugar>" (cada linea de la proforma).
module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = (await queryInterface.showAllTables()).map((t) => String(t.tableName || t).toLowerCase());
    if (!tablas.includes('gd_columnas')) {
      await queryInterface.createTable('gd_columnas', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        titulo: { type: Sequelize.STRING(60), allowNull: false },
        tipo: { type: Sequelize.STRING(10), allowNull: false },
        orden: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        creado_por: { type: Sequelize.STRING, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
    }
    if (!tablas.includes('gd_valores')) {
      await queryInterface.createTable('gd_valores', {
        columna_id: { type: Sequelize.INTEGER, allowNull: false, primaryKey: true },
        fila_clave: { type: Sequelize.STRING(80), allowNull: false, primaryKey: true },
        valor: { type: Sequelize.TEXT, allowNull: true },
        // Columnas de soporte: la linea debe llevar soporte (lo marca quien configura; solo esas se pueden adjuntar).
        requerido: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        actualizado_por: { type: Sequelize.STRING, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('gd_valores', ['fila_clave']);
    }
    // Archivos de soporte (puede haber varios por linea y columna), guardados en Google Drive.
    // Datos propios de cada linea de Gestion Documental (embarque + lugar), p. ej. la SAE.
    if (!tablas.includes('gd_lineas')) {
      await queryInterface.createTable('gd_lineas', {
        fila_clave: { type: Sequelize.STRING(80), primaryKey: true },
        sae: { type: Sequelize.STRING(500), allowNull: true }, // una o varias SAE separadas por coma
        anuncio: { type: Sequelize.STRING(500), allowNull: true }, // uno o varios anuncios separados por coma
        contenedores: { type: Sequelize.DECIMAL(10, 2), allowNull: true }, // ajuste manual para la proforma
        actualizado_por: { type: Sequelize.STRING, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
    }
    if (!tablas.includes('gd_soportes')) {
      await queryInterface.createTable('gd_soportes', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true },
        columna_id: { type: Sequelize.INTEGER, allowNull: false },
        fila_clave: { type: Sequelize.STRING(80), allowNull: false },
        drive_id: { type: Sequelize.STRING(100), allowNull: true },
        url: { type: Sequelize.STRING(500), allowNull: true },
        nombre: { type: Sequelize.STRING(255), allowNull: true },
        subido_por: { type: Sequelize.STRING, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('gd_soportes', ['columna_id', 'fila_clave']);
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('gd_lineas');
    await queryInterface.dropTable('gd_soportes');
    await queryInterface.dropTable('gd_valores');
    await queryInterface.dropTable('gd_columnas');
  },
};
