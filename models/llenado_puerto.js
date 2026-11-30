'use strict';
const { Model } = require('sequelize');

// Llenados de contenedor recibidos desde la app de Puerto (ver migracion create-llenados-puerto).
module.exports = (sequelize, DataTypes) => {
  class llenado_puerto extends Model {
    static associate() {}
  }
  llenado_puerto.init({
    uuid: DataTypes.STRING,
    username: DataTypes.STRING,
    estado: DataTypes.STRING,
    contenedor: DataTypes.STRING,
    booking: DataTypes.STRING,
    id_listado: DataTypes.INTEGER,
    payload: DataTypes.TEXT('long'),
    resultado: DataTypes.TEXT('long'),
  }, {
    sequelize,
    modelName: 'llenado_puerto',
    tableName: 'llenados_puerto',
  });
  return llenado_puerto;
};
