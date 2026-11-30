'use strict';
const { Model } = require('sequelize');

// Ver migracion create-solicitudes-idempotentes y middlewares/idempotencia.handler.js
module.exports = (sequelize, DataTypes) => {
  class solicitud_idempotente extends Model {
    static associate() {}
  }
  solicitud_idempotente.init({
    clave: DataTypes.STRING,
    ruta: DataTypes.STRING,
    username: DataTypes.STRING,
    estado: DataTypes.STRING,
    status: DataTypes.INTEGER,
    respuesta: DataTypes.TEXT('long'),
  }, {
    sequelize,
    modelName: 'solicitud_idempotente',
    tableName: 'solicitudes_idempotentes',
  });
  return solicitud_idempotente;
};
