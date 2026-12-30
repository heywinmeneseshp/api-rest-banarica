const boom = require('@hapi/boom');
const { Op } = require('sequelize');
const db = require('../models');
const MovimientosService = require('./movimientos.service');
const HistorialMovimientosService = require('./historialMovimientos.service');
const StockService = require('./stock.service');
const { normalizeRole, ROLES } = require('../middlewares/auth.handler');

const movimientos = new MovimientosService();
const historial = new HistorialMovimientosService();
const stock = new StockService();

const MODULO_BASE = 'ConciliacionInventarioBase';
const esSuper = (user) => normalizeRole(user?.id_rol) === ROLES.SUPER_ADMIN;

// Movimientos de inventario hechos en una sola transaccion: el encabezado (movimiento), el detalle
// (historial) y el stock quedan juntos o no queda nada. Antes la app los armaba con 3-4 llamadas sueltas.
class InventarioService {

  async validarAlmacen(cons_almacen, user, t) {
    if (!cons_almacen) throw boom.badRequest('Debes indicar el almacen');
    if (esSuper(user)) return;
    const asignado = await db.almacenes_por_usuario.findOne({
      where: { username: user?.username, id_almacen: cons_almacen, habilitado: true }, transaction: t,
    });
    if (!asignado) throw boom.forbidden(`No tienes asignado el almacen ${cons_almacen}`);
  }

  normalizarLineas(lineas) {
    if (!Array.isArray(lineas) || !lineas.length) throw boom.badRequest('Debes enviar al menos un articulo');
    const vistos = new Set();
    return lineas.map((l) => {
      const cons_producto = String(l.cons_producto || '').trim();
      const cantidad = parseFloat(l.cantidad);
      if (!cons_producto) throw boom.badRequest('Hay un articulo sin codigo');
      if (!Number.isFinite(cantidad) || cantidad <= 0) throw boom.badRequest(`Cantidad invalida para ${cons_producto}`);
      if (vistos.has(cons_producto)) throw boom.badRequest(`El articulo ${cons_producto} esta repetido`);
      vistos.add(cons_producto);
      return { cons_producto, cantidad };
    });
  }

  // Ajuste (AJ) o Recepcion (RC): se aplican de inmediato.
  async registrar(tipo, body, user) {
    const lineas = this.normalizarLineas(body.lineas);
    const almacen = body.cons_almacen;
    let signo;
    let encabezado;
    let detalle;
    if (tipo === 'AJ') {
      const razon = body.razon_movimiento;
      if (!['Sobrante', 'Faltante'].includes(razon)) throw boom.badRequest('El ajuste debe ser Sobrante o Faltante');
      signo = razon === 'Sobrante' ? 1 : -1;
      encabezado = { prefijo: 'AJ', pendiente: false, aprobado_por: user?.username };
      detalle = { cons_lista_movimientos: 'AJ', tipo_movimiento: signo > 0 ? 'Entrada' : 'Salida', razon_movimiento: razon };
    } else if (tipo === 'RC') {
      signo = 1;
      encabezado = { prefijo: 'RC', pendiente: false, remision: body.remision, aprobado_por: user?.username };
      detalle = { cons_lista_movimientos: 'RC', tipo_movimiento: 'Entrada', cons_pedido: body.cons_pedido || null };
    } else {
      throw boom.badRequest('Tipo de movimiento no soportado');
    }

    const t = await db.sequelize.transaction();
    try {
      await this.validarAlmacen(almacen, user, t);
      const mov = await movimientos.create({
        ...encabezado,
        fecha: body.fecha,
        cons_semana: body.cons_semana,
        observaciones: body.observaciones,
        realizado_por: user?.username,
      }, t);
      for (const l of lineas) {
        await stock.ajustarCantidad(almacen, l.cons_producto, signo * l.cantidad, t);
        await historial.create({
          ...detalle,
          cons_movimiento: mov.consecutivo,
          cons_producto: l.cons_producto,
          cons_almacen_gestor: almacen,
          cons_almacen_receptor: almacen,
          cantidad: l.cantidad,
        }, t);
      }
      await t.commit();
      return { consecutivo: mov.consecutivo, movimiento: mov };
    } catch (e) {
      await t.rollback();
      throw e;
    }
  }

  // Devolucion (DV) o Liquidacion (LQ): queda pendiente; el stock se descuenta al aprobar.
  async crearPendiente(prefijo, body, user) {
    if (!['DV', 'LQ'].includes(prefijo)) throw boom.badRequest('Tipo de movimiento no soportado');
    const lineas = this.normalizarLineas(body.lineas);
    const almacen = body.cons_almacen;
    const t = await db.sequelize.transaction();
    try {
      await this.validarAlmacen(almacen, user, t);
      const mov = await movimientos.create({
        prefijo,
        pendiente: true,
        fecha: body.fecha,
        cons_semana: body.cons_semana,
        observaciones: body.observaciones,
        realizado_por: user?.username,
      }, t);
      for (const l of lineas) {
        await historial.create({
          cons_movimiento: mov.consecutivo,
          cons_producto: l.cons_producto,
          cons_almacen_gestor: almacen,
          cons_lista_movimientos: prefijo,
          tipo_movimiento: 'Salida',
          razon_movimiento: body.razon_movimiento,
          cantidad: l.cantidad,
        }, t);
      }
      await t.commit();
      return { consecutivo: mov.consecutivo, movimiento: mov };
    } catch (e) {
      await t.rollback();
      throw e;
    }
  }

  // Aprobar o rechazar un DV/LQ pendiente. El detalle se lee de la base, no de lo que mande la app,
  // y el movimiento se bloquea para que dos aprobaciones simultaneas no descuenten dos veces.
  async resolverPendiente(consecutivo, { aprobar, respuesta }, user) {
    if (!esSuper(user)) throw boom.forbidden('Solo el Super administrador puede aprobar o rechazar');
    const t = await db.sequelize.transaction();
    try {
      const mov = await db.movimientos.findOne({ where: { consecutivo }, transaction: t, lock: t.LOCK.UPDATE });
      if (!mov) throw boom.notFound('El movimiento no existe');
      if (!['DV', 'LQ'].includes(String(consecutivo).split('-')[0])) throw boom.badRequest('Solo aplica a devoluciones y liquidaciones');
      if (!mov.pendiente) throw boom.conflict('El movimiento ya fue resuelto');
      const lineas = await db.historial_movimientos.findAll({ where: { cons_movimiento: consecutivo }, transaction: t });
      await mov.update({ pendiente: false, respuesta: respuesta || null, aprobado_por: user.username }, { transaction: t });
      for (const l of lineas) {
        if (aprobar) {
          await stock.ajustarCantidad(l.cons_almacen_gestor, l.cons_producto, -Math.abs(parseFloat(l.cantidad)), t);
        } else {
          await l.update({ razon_movimiento: 'Rechazado' }, { transaction: t });
        }
      }
      await t.commit();
      return { consecutivo, aprobado: Boolean(aprobar) };
    } catch (e) {
      await t.rollback();
      throw e;
    }
  }

  // Conciliacion: compara el stock contra los seriales disponibles (articulos con serial) y contra
  // la suma del historial (entradas - salidas). Solo informa; no cambia nada.
  // Base de la conciliacion contra el historial: el historial antiguo no esta completo (cargas viejas sin
  // historial), asi que se compara desde un corte. La base es el stock en ese momento.
  async obtenerBase({ reiniciar = false, username = null } = {}) {
    const fila = await db.configuracion.findOne({ where: { modulo: MODULO_BASE } });
    if (fila && !reiniciar) {
      try { return JSON.parse(fila.detalles); } catch { /* se regenera */ }
    }
    const filas = await db.sequelize.query('SELECT cons_almacen, cons_producto, cantidad FROM stocks',
      { type: db.sequelize.QueryTypes.SELECT });
    // La hora del corte se toma de la base para que se compare igual que createdAt (Sequelize guarda en UTC).
    const [{ ahora }] = await db.sequelize.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s') ahora", { type: db.sequelize.QueryTypes.SELECT });
    const corte = ahora;
    const base = { corte, username, stock: Object.fromEntries(filas.map((f) => [`${f.cons_almacen}|${f.cons_producto}`, Number(f.cantidad) || 0])) };
    const detalles = JSON.stringify(base);
    if (fila) await db.configuracion.update({ detalles }, { where: { modulo: MODULO_BASE } });
    else await db.configuracion.create({ modulo: MODULO_BASE, habilitado: false, detalles });
    return base;
  }

  async conciliacion({ almacenes = [], soloDiferencias = true } = {}) {
    const base = await this.obtenerBase();
    const filtro = almacenes.length ? 'AND s.cons_almacen IN (:almacenes)' : '';
    const filas = await db.sequelize.query(`
      SELECT s.cons_almacen, s.cons_producto, p.name producto, p.serial con_serial, s.cantidad stock,
        CASE WHEN p.serial = 1 THEN COALESCE(d.disponibles, 0) END disponibles,
        COALESCE(h.neto, 0) historial
      FROM stocks s
      JOIN productos p ON p.consecutivo = s.cons_producto
      LEFT JOIN (SELECT cons_almacen, cons_producto, COUNT(*) disponibles FROM serial_de_articulos
                 WHERE available = 1 GROUP BY cons_almacen, cons_producto) d
        ON d.cons_almacen = s.cons_almacen AND d.cons_producto = s.cons_producto
      LEFT JOIN (
        SELECT alm cons_almacen, cons_producto, SUM(c) neto FROM (
          SELECT CASE WHEN h.tipo_movimiento = 'Entrada' THEN COALESCE(h.cons_almacen_receptor, h.cons_almacen_gestor)
                      ELSE h.cons_almacen_gestor END alm,
                 h.cons_producto,
                 CASE WHEN h.tipo_movimiento = 'Entrada' THEN h.cantidad ELSE -h.cantidad END c
          FROM historial_movimientos h
          LEFT JOIN movimientos m ON m.consecutivo = h.cons_movimiento
          LEFT JOIN traslados tr ON tr.consecutivo = h.cons_movimiento
          WHERE h.createdAt > :corte AND COALESCE(tr.estado, 'Completado') = 'Completado' AND h.tipo_movimiento IN ('Entrada', 'Salida', 'Traslado')
            AND COALESCE(h.razon_movimiento, '') <> 'Rechazado'
            AND NOT (h.cons_lista_movimientos IN ('DV', 'LQ') AND COALESCE(m.pendiente, 0) = 1)
          UNION ALL
          SELECT h.cons_almacen_receptor alm, h.cons_producto, h.cantidad c
          FROM historial_movimientos h
          LEFT JOIN traslados tr ON tr.consecutivo = h.cons_movimiento
          WHERE h.createdAt > :corte AND COALESCE(tr.estado, 'Completado') = 'Completado' AND h.tipo_movimiento = 'Traslado' AND h.cons_almacen_receptor IS NOT NULL
        ) x GROUP BY alm, cons_producto
      ) h ON h.cons_almacen = s.cons_almacen AND h.cons_producto = s.cons_producto
      WHERE 1 = 1 ${filtro}
      ORDER BY s.cons_almacen, s.cons_producto
    `, { replacements: { almacenes, corte: base.corte }, type: db.sequelize.QueryTypes.SELECT });

    const datos = filas.map((f) => {
      const stockN = Number(f.stock) || 0;
      const disp = f.disponibles === null || f.disponibles === undefined ? null : Number(f.disponibles);
      const hist = (base.stock[`${f.cons_almacen}|${f.cons_producto}`] || 0) + (Number(f.historial) || 0);
      return {
        ...f,
        stock: stockN,
        disponibles: disp,
        historial: hist,
        dif_seriales: disp === null ? null : stockN - disp,
        dif_historial: Math.round((stockN - hist) * 1000) / 1000,
      };
    });
    const filas2 = soloDiferencias ? datos.filter((d) => d.dif_seriales || d.dif_historial) : datos;
    return { corte: base.corte, filas: filas2 };
  }

  async ultimosAjustesDeStock(limit = 200) {
    return db.sequelize.query(
      'SELECT * FROM stock_ajustes ORDER BY id DESC LIMIT :limit',
      { replacements: { limit: Number(limit) || 200 }, type: db.sequelize.QueryTypes.SELECT },
    ).catch(() => []);
  }
}

InventarioService.Op = Op;
module.exports = InventarioService;
