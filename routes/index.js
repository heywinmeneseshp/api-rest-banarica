const express = require('express');
const passport = require('passport');

const authRouter = require('./auth.router');
const productosRouter = require("./administrador/productos.router.js");
const usuariosRouter = require("./administrador/usuarios.router.js");
const combosRouter = require("./administrador/combos.router.js");
const categoriasRouter = require("./administrador/categorias.router.js");
const proveedoresRouter = require("./administrador/proveedores.router.js");
const almacenesRouter = require("./administrador/almacenes.router.js");
const transportadorasRouter = require("./administrador/transportadoras.router");
const conductoresRouter = require("./administrador/conductores.router.js");
const notificacionesRouter = require("./administrador/notificaciones.router");
const avisosRouter = require("./administrador/avisos.router.js");
const etiquetasRouter = require('./administrador/etiquetas.router');
const comunicadosRouter = require('./administrador/comunicados.router');
const costosLogisticosRouter = require('./costos/costosLogisticos.router');

const recepcionRouter = require("./recepcion.router.js");
const pedidosRouter = require("./pedidos.router.js");
const trasladosRouter = require("./traslados.router.js");
const movimientosRouter = require("./movimientos.router.js");

const historialMovimientosRouter = require("./historialMovimientos.router.js");
const deudasRouter = require("./deudas.router.js");
const stock = require("./stock.router.js");
const inventarioRouter = require("./inventario.router.js");

const semanasRouter = require("./administrador/semanas.router.js");
const documentosRouter = require("./documentos.router")

const seguridadRouter = require('./seguridad/seguridad.router');
const confiRouter = require('./configuracion.router');
//TRANSPORTE
const categoriaVehiculosRouter = require('./transporte/categoriaVehiculos.router.js');
const clientesRouter = require('./transporte/clientes.router.js');
const galonesPorRutaRouter = require('./transporte/galonesPorRuta.router.js');
const recordConsumoRouter = require('./transporte/record_consumo.router.js');
const programacionesRouter = require('./transporte/programaciones.router.js');
const programacionSerialesRouter = require('./transporte/programacionSeriales.router.js');
const rutasRouter = require('./transporte/rutas.router.js');
const tipoMovimientoVehiculosRouter = require('./transporte/tipoMovimientoVehiculos.router.js');
const ubicacionesRouter = require('./transporte/ubicaciones.router.js');
const vehiculosRouter = require('./transporte/vehiculos.router.js');
const productosViajesRouter = require('./transporte/productos-viaje.router.js');
const tanqueoRouter = require('./transporte/tanqueos.router.js');
const consumoRutaVehiculoRouter = require('./transporte/consumoRutaVehiculo.router.js');
//LOGISTICA
const buqueRouter = require('./logistica/buque.router.js');
const caidaRouter = require('./logistica/caida.router.js');
const contenedorRouter = require('./logistica/contenedor.router.js');
const destinoRouter = require('./logistica/destino.router.js');
const embarqueRouter = require('./logistica/embarque.router.js');
const inspeccionRouter = require('./logistica/inspeccion.router.js');
const listadoRouter = require('./logistica/listado.router.js');
const motivoDeRechazoRouter = require('./logistica/motivoDeRechazo.router.js');
const navieraRouter = require('./logistica/naviera.router.js');
const rechazoRouter = require('./logistica/rechazo.router.js');
const saeRouter = require('./logistica/sae.router.js');
const transbordoRouter = require('./logistica/transbordo.router.js');
const MotivoDeUsoRouter = require(`./logistica/motivoDeUso.router.js`);
const registroTemperaturaRouter = require('./logistica/registroTemperatura.router.js');
const exportadoRouter = require('./logistica/exportado.router.js');
const proformaRouter = require('./logistica/proforma.router.js');
const recepcionPuertoRouter = require('./logistica/recepcionPuerto.router.js');
const pqrRouter = require('./pqr.router.js');
const termografoTiposRouter = require('./seguridad/termografoTipos.router.js');
const claimsRouter = require('./logistica/claims.router.js');
const programacionCorteRouter = require('./logistica/programacionCorte.router.js');
const llenadoPuertoRouter = require('./logistica/llenadoPuerto.router.js');

const emailRouter = require('./email.router.js')
const carruselRouter = require('./carrusel.router.js');
//CONFIGURACION
const empresaRouter = require('./configuracion/empresa.router.js');
//GOOGLE DRIVE
const googleDriveRouter = require('./googleDrive/cargueFotos.router.js');
//ASISTENTE IA
const asistenteRouter = require('./ai/asistente.router.js');


function routerApi(app) {
  const router = express.Router();
  app.use('/api/v1', router);
  router.use('/auth', authRouter);
  router.use('/productos', productosRouter);
  router.use('/usuarios', usuariosRouter);
  router.use('/comunicados', comunicadosRouter);
  router.use('/costos', costosLogisticosRouter);
  router.use('/combos', combosRouter);
  router.use('/categorias', categoriasRouter);
  router.use('/proveedores', proveedoresRouter);
  router.use('/almacenes', almacenesRouter);
  router.use('/transportadoras', transportadorasRouter);
  router.use('/conductores', conductoresRouter);
  router.use('/notificaciones', notificacionesRouter);
  router.use('/avisos', avisosRouter);
  router.use('/etiquetas', etiquetasRouter);

  router.use('/recepcion', recepcionRouter);
  router.use('/pedidos', pedidosRouter);
  router.use('/traslados', trasladosRouter);
  router.use('/movimientos', movimientosRouter);

  router.use('/historial-movimientos', historialMovimientosRouter);
  router.use('/deudas', deudasRouter);
  router.use('/stock', stock);
  router.use('/inventario', inventarioRouter);

  router.use('/semanas', semanasRouter);
  router.use('/documentos', documentosRouter);

  
  //TRANSPORTE
  router.use('/categoriaVehiculos', categoriaVehiculosRouter);
  router.use('/clientes', clientesRouter);
  router.use('/galonesPorRuta', galonesPorRutaRouter);
  router.use('/record_consumo', recordConsumoRouter);
  router.use('/programaciones', programacionesRouter);
  router.use('/programacion-seriales', programacionSerialesRouter);
  router.use('/rutas', rutasRouter);
  router.use('/tipoMovimientoVehiculos', tipoMovimientoVehiculosRouter);
  router.use('/ubicaciones', ubicacionesRouter);
  router.use('/vehiculos', vehiculosRouter);
  router.use('/productos-viaje', productosViajesRouter);
  router.use('/tanqueo', tanqueoRouter);
  router.use('/consumoRutaVehiculo', consumoRutaVehiculoRouter);
  //LOGISTICA
  router.use('/buque', buqueRouter);
  router.use('/caida', caidaRouter);
  router.use('/contenedor', contenedorRouter);
  router.use('/destino', destinoRouter);
  router.use('/embarque', embarqueRouter);
  router.use('/inspeccion', inspeccionRouter); 
  router.use('/listado', listadoRouter);
  router.use('/motivoDeRechazo', motivoDeRechazoRouter);
  router.use('/naviera', navieraRouter);
  router.use('/rechazo', rechazoRouter);
  router.use('/sae', saeRouter);
  router.use('/transbordo', transbordoRouter);
  router.use('/motivoDeUso',MotivoDeUsoRouter);
  router.use('/registro-temperatura', registroTemperaturaRouter);
  router.use('/informes/exportado', exportadoRouter);
  router.use('/formatos/proforma', proformaRouter);
  router.use('/recepcion-puerto', recepcionPuertoRouter);
  router.use('/pqr', pqrRouter);
  router.use('/termografos', termografoTiposRouter);
  router.use('/claims', claimsRouter);
  router.use('/programacion-corte', programacionCorteRouter);
  router.use('/llenado-puerto', llenadoPuertoRouter);

  router.use('/email', emailRouter);
  router.use('/carrusel', carruselRouter);
  //CONFIGURACION
  router.use('/empresa', empresaRouter);
  router.use('/seguridad', seguridadRouter);
  router.use('/confi', confiRouter);
   //GOOGLEDRIVE
  router.use('/googleDrive', googleDriveRouter);
  //ASISTENTE IA (solo lectura sobre la base de datos)
  router.use('/asistente', asistenteRouter);

}

module.exports = routerApi;
