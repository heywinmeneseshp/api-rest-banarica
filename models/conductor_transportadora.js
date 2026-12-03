'use strict';
const { Model } = require('sequelize');

// Conductor <-> transportadora (un conductor puede estar en varias). Ver migracion 20261204000000.
module.exports = (sequelize, DataTypes) => {
  class conductor_transportadora extends Model {
    static associate() {}
  }
  conductor_transportadora.init({
    conductor_id: DataTypes.INTEGER,
    transportadora_id: DataTypes.INTEGER,
  }, {
    sequelize,
    modelName: 'conductor_transportadora',
    tableName: 'conductor_transportadoras',
  });
  return conductor_transportadora;
};
