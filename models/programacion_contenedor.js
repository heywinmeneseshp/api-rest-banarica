'use strict';
const { Model } = require('sequelize');

// Linea del Programador <-> contenedor (tabla contenedors). Ver migracion 20261203000000.
module.exports = (sequelize, DataTypes) => {
  class programacion_contenedor extends Model {
    static associate(models) {
      programacion_contenedor.belongsTo(models.programacion, { foreignKey: 'programacion_id', as: 'programacion' });
      programacion_contenedor.belongsTo(models.Contenedor, { foreignKey: 'id_contenedor', as: 'contenedorRel' });
    }
  }
  programacion_contenedor.init({
    programacion_id: DataTypes.INTEGER,
    id_contenedor: DataTypes.INTEGER,
    contenedor: DataTypes.STRING,
    activo: DataTypes.BOOLEAN,
  }, {
    sequelize,
    modelName: 'programacion_contenedor',
    tableName: 'programacion_contenedores',
  });
  return programacion_contenedor;
};
