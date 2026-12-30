'use strict';
const {
  Model
} = require('sequelize');
module.exports = (sequelize, DataTypes) => {
  class programacion extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      // define association here
      programacion.hasMany(models.productos_viajes, {
        foreignKey: 'programacion_id'
      });

      programacion.hasMany(models.programacion_serial, {
        foreignKey: 'programacion_id',
        as: 'seriales_programador'
      });

      programacion.hasMany(models.programacion_contenedor, {
        foreignKey: 'programacion_id',
        as: 'contenedores_vinculados'
      });

      programacion.hasOne(models.conductores, {
        foreignKey: "id",
        sourceKey: "conductor_id",
        as: "conductor"
      })

      programacion.hasOne(models.clientes, {
        foreignKey: "id",
        sourceKey: "id_pagador_flete",
      })

      programacion.hasOne(models.rutas, {
        foreignKey: "id",
        sourceKey: "ruta_id",
      })

      programacion.hasOne(models.vehiculo, {
        foreignKey: "id",
        sourceKey: "vehiculo_id",
      })

      // "movimiento" (texto) sigue siendo la fuente de verdad para reportes y
      // exports existentes; "movimiento_id" es la relacion real agregada
      // despues, para no depender de comparar texto.
      programacion.hasOne(models.tipo_movimiento_vehiculos, {
        foreignKey: "id",
        sourceKey: "movimiento_id",
        as: "tipoMovimiento",
      })

    }
  }
  programacion.init({
    ruta_id: DataTypes.STRING,
    cobrar: DataTypes.BOOLEAN,
    id_pagador_flete: DataTypes.STRING,
    activo: DataTypes.BOOLEAN,
    movimiento: DataTypes.STRING,
    movimiento_id: DataTypes.INTEGER,
    conductor_id: DataTypes.STRING,
    vehiculo_id: DataTypes.STRING,
    // Lista JSON de ids de vehiculos de recogida (ver migracion).
    vehiculos_recogida: DataTypes.TEXT,
    contenedor: DataTypes.STRING,
    bl: DataTypes.STRING,
    semana: DataTypes.STRING,
    fecha: DataTypes.STRING,
    detalles: DataTypes.STRING,
    llegada_origen: DataTypes.STRING,
    salida_origen: DataTypes.STRING,
    llegada_patio: DataTypes.STRING,
    retiro_patio: DataTypes.STRING,
    llegada_destino: DataTypes.STRING,
    cierre: DataTypes.STRING,
    salida_destino: DataTypes.STRING,
    estado_listado: DataTypes.STRING,
    listado_id: DataTypes.INTEGER,
    evidencia_cargada: DataTypes.BOOLEAN,
    evidencia_carpeta_id: DataTypes.STRING,
    evidencia_carpeta_url: DataTypes.STRING,
    evidencia_fecha: DataTypes.DATE,
    evidencia_total_fotos: DataTypes.INTEGER,
    eliminado: DataTypes.BOOLEAN
  }, {
    sequelize,
    modelName: 'programacion',
  });
  return programacion;
};


