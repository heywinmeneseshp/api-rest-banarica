
const boom = require('@hapi/boom');
const db = require('../models');
const { Op } = require('sequelize');
const HistorialMovimientosService = require('./historialMovimientos.service');
const MovimientosService = require('./movimientos.service');
const emailService = require('./email.service');
const serviceHistorial = new HistorialMovimientosService();
const serviceMovimiento = new MovimientosService();
const serviceEmail = new emailService();

class StockServices {

  constructor() { }

  async create(data) {
    const item = await db.stock.findOrCreate({ where: { cons_almacen: data.cons_almacen, cons_producto: data.cons_producto }, defaults: data });
    if (!item[1]) throw boom.conflict('El item ya existe')
    return item[0];
  }

  async filter(cons_almacen, cons_producto) {
    const item = await db.stock.findOne({ where: { cons_almacen: cons_almacen, cons_producto: cons_producto }, include: ['almacen', 'producto'] });
    if (!item) throw boom.notFound('El item no existe')
    return item;
  }

  async generalFilter(body) {
    const { pagination, stock = {}, producto = {}, almacen = {} } = body;
    const { includeZero, ...stockFilters } = stock;

    const stockWhere = {
      ...stockFilters,
      ...(includeZero ? {} : { cantidad: { [Op.ne]: 0 } })
    };

    const productoWhere = {
      cons_categoria: Array.isArray(producto.cons_categoria)
        ? { [Op.in]: producto.cons_categoria }
        : { [Op.like]: `%${producto.cons_categoria || ''}%` },
      name: { [Op.like]: producto.name ? `%${producto.name}%` : '%%' },
      consecutivo: Array.isArray(producto.consecutivo)
        ? { [Op.in]: producto.consecutivo }
        : { [Op.like]: producto.consecutivo ? `%${producto.consecutivo}%` : '%%' }
    };

    const almacenWhere = {
      ...almacen,
      consecutivo: Array.isArray(almacen?.consecutivo)
        ? { [Op.in]: almacen.consecutivo }
        : almacen?.consecutivo || { [Op.like]: '%%' }
    };

    const include = [
      {
        model: db.productos,
        as: "producto",
        where: productoWhere
      },
      {
        model: db.almacenes,
        as: "almacen",
        where: almacenWhere
      }
    ];

    if (pagination) {
      const limit = parseInt(pagination.limit, 10) || 10;
      const offset = ((parseInt(pagination.offset, 10) || 1) - 1) * limit;
      const [data, total] = await Promise.all([
        db.stock.findAll({
          where: stockWhere,
          include,
          limit,
          offset,
          order: [
            ['cons_almacen', 'ASC'],
            ['cons_producto', 'ASC']
          ]
        }),
        db.stock.count({
          where: stockWhere,
          include,
          distinct: true,
          col: 'id'
        })
      ]);
      return { data, total };
    }

    const data = await db.stock.findAll({
      where: stockWhere,
      include,
      order: [
        ['cons_almacen', 'ASC'],
        ['cons_producto', 'ASC']
      ]
    });
    return data;
  }


  async find() {
    return await db.stock.findAll({ include: ['almacen', 'producto'] });
  }

  async update(cons_almacen, cons_producto, changes) {
    const where = { cons_almacen: cons_almacen, cons_producto: cons_producto };
    // Se comprueba la existencia con un conteo: el numero de filas "afectadas" de MySQL es 0 tambien
    // cuando el valor nuevo es igual al guardado (p. ej. dos sincronizaciones seguidas con la misma
    // cantidad), y eso no significa que el item no exista.
    const existe = await db.stock.count({ where });
    if (!existe) throw boom.conflict('El item no existe')
    await db.stock.update(changes, { where });
    return changes;
  }

  async findOneAlmacen(cons_almacen) {
    return await db.stock.findAll({ where: { cons_almacen: cons_almacen }, include: ['almacen', 'producto'] });
  }

  async findOneProductInAll(cons_producto) {
    return await db.stock.findAll({ where: { cons_producto: cons_producto }, include: ['almacen', 'producto'] });
  }

  // Unico punto que cambia la cantidad de stock. Bloquea la fila (SELECT ... FOR UPDATE) dentro de la
  // transaccion para que dos movimientos simultaneos no se pisen, y crea la fila si no existe.
  async ajustarCantidad(cons_almacen, cons_producto, delta, transaction = null) {
    const t = transaction || await db.sequelize.transaction();
    try {
      const n = parseFloat(delta);
      if (!Number.isFinite(n)) throw boom.badRequest(`Cantidad invalida para ${cons_producto}`);
      let item = await db.stock.findOne({ where: { cons_almacen, cons_producto }, transaction: t, lock: t.LOCK.UPDATE });
      if (!item) {
        item = await db.stock.create({ cons_almacen, cons_producto, cantidad: 0, no_disponible: 0, aviso: null, isBlock: false }, { transaction: t });
      }
      const nuevaCantidad = parseFloat(item.cantidad || 0) + n;
      await db.stock.update({ cantidad: nuevaCantidad }, { where: { cons_almacen, cons_producto }, transaction: t });
      await this.handlePre33Alert(cons_almacen, cons_producto, nuevaCantidad, item, t);
      if (!transaction) await t.commit();
      return { message: 'El item fue actualizado', data: { cons_almacen, cons_producto, cantidad: nuevaCantidad } };
    } catch (error) {
      if (!transaction) await t.rollback();
      throw error.isBoom ? error : boom.badRequest(error.message || 'Error al actualizar el stock');
    }
  }

  async addAmounts(cons_almacen, cons_producto, body, transaction = null) {
    return this.ajustarCantidad(cons_almacen, cons_producto, Math.abs(parseFloat(body.cantidad)), transaction);
  }

  async subtractAmounts(cons_almacen, cons_producto, body, transaction = null) {
    return this.ajustarCantidad(cons_almacen, cons_producto, -Math.abs(parseFloat(body.cantidad)), transaction);
  }

  async handlePre33Alert(cons_almacen, cons_producto, nuevaCantidad, item, transaction) {
    if (cons_producto !== "PRE33") return;

    const itemActual = item || await db.stock.findOne({
      where: { cons_almacen, cons_producto },
      transaction
    });

    if (nuevaCantidad < 11) {
      if (itemActual?.aviso == null || itemActual?.aviso == 1) {
        console.log(`Alerta PRE33: Stock bajo en ${cons_almacen} (${nuevaCantidad} unidades)`);

        await serviceEmail.send(
          'hmeneses@banarica.com, jtaite@banarica.com',
          `Alerta Precintos - ${cons_almacen} ${new Date().getTime()}`,
          `<h3>Almacen <b>${cons_almacen}</b></h3>
          <p>Cantidad de precintos plasticos inferior a 11 unidades en el almacen <b>${cons_almacen}</b></p>
          <p>Cantidad actual: <b>${nuevaCantidad}</b> unidades</p>`
        );

        await db.stock.update(
          { aviso: 0 },
          { where: { cons_almacen, cons_producto }, transaction }
        );
      }
    } else if (nuevaCantidad >= 11) {
      if (itemActual?.aviso == null || itemActual?.aviso == 0) {
        await db.stock.update(
          { aviso: 1 },
          { where: { cons_almacen, cons_producto }, transaction }
        );
      }
    }
  }

  // Seriales (precintos, etc.) usados en una exportacion: quedan como usados con el EX y, si su articulo
  // no se desconto ya por el combo, se descuenta aqui con su historial. Todo en la transaccion del EX.
  async exportarSeriales(seriales, almacen, movimiento, yaDescontados, t) {
    const descontar = {};
    for (const s of seriales) {
      const serial = String(s?.serial || '').trim();
      const cons_producto = s?.cons_producto;
      if (!serial || !cons_producto) continue;
      const item = await db.serial_de_articulos.findOne({ where: { serial, cons_producto }, transaction: t, lock: t.LOCK.UPDATE });
      if (!item) {
        await db.serial_de_articulos.create({
          cons_producto, serial, bag_pack: 'null', s_pack: 'null', m_pack: 'null', l_pack: 'null',
          cons_almacen: almacen, cons_movimiento: movimiento.consecutivo, fecha_de_uso: movimiento.fecha, available: false,
        }, { transaction: t });
        continue;
      }
      if (item.available && !yaDescontados.has(cons_producto)) {
        const k = `${item.cons_almacen}|${cons_producto}`;
        descontar[k] = (descontar[k] || 0) + 1;
      }
      await item.update({ available: false, cons_almacen: almacen, cons_movimiento: movimiento.consecutivo, fecha_de_uso: movimiento.fecha }, { transaction: t });
    }
    for (const [k, cantidad] of Object.entries(descontar)) {
      const [alm, cons_producto] = k.split('|');
      await this.ajustarCantidad(alm, cons_producto, -cantidad, t);
      await serviceHistorial.create({
        cons_movimiento: movimiento.consecutivo, cons_producto, cons_almacen_gestor: alm, cons_almacen_receptor: alm,
        cons_lista_movimientos: 'EX', tipo_movimiento: 'Salida', razon_movimiento: 'Exportacion', cantidad,
      }, t);
    }
  }

  async exportCombo(body) {
    const almacen = body.cons_almacen;
    const comboList = body.comboList;

    // Todo el movimiento (crear el "EX", restar stock producto por
    // producto, dejar el historial) queda en UNA sola transaccion. Antes
    // cada paso confirmaba por su cuenta: si el producto 2 de 3 fallaba, el
    // movimiento y el descuento del producto 1 ya habian quedado guardados
    // y no se podian deshacer.
    const t = await db.sequelize.transaction();
    try {
      const movimiento = {
        prefijo: "EX", pendiente: false,
        cons_semana: body.cons_semana,
        fecha: body.fecha,
        realizado_por: body.realizado_por,
        aprobado_por: body.aprobado_por,
        observaciones: body.observaciones,
        vehiculo: body?.vehiculo
      };
      const movimientoR = await serviceMovimiento.create(movimiento, t);

      const comboCons = comboList.map(c => c.cons_combo);
      const tablaCombos = await db.tabla_combos.findAll({
        where: { cons_combo: { [Op.in]: comboCons } },
        transaction: t,
      });

      const comboQuantities = new Map(comboList.map(c => [c.cons_combo, c.cantidad]));

      const productMap = new Map();
      for (const tc of tablaCombos) {
        const qty = comboQuantities.get(tc.cons_combo);
        if (qty) {
          const key = tc.cons_producto;
          productMap.set(key, (productMap.get(key) || 0) + parseFloat(qty));
        }
      }

      for (const [cons_producto, cantidad] of productMap) {
        await this.subtractAmounts(almacen, cons_producto, { cantidad }, t);
        const historial = {
          cons_movimiento: movimientoR.consecutivo,
          cons_producto,
          cons_almacen_gestor: almacen,
          cons_lista_movimientos: "EX",
          tipo_movimiento: "Salida",
          razon_movimiento: "Exportacion",
          cantidad,
        };
        await serviceHistorial.create(historial, t);
      }

      if (Array.isArray(body.seriales) && body.seriales.length) {
        await this.exportarSeriales(body.seriales, almacen, movimientoR, new Set(productMap.keys()), t);
      }

      await t.commit();
      return {
        cons_almacen: almacen,
        tipo_movimiento: "Salida",
        razon_movimiento: "Exportacion",
        movimiento: movimientoR
      };
    } catch (error) {
      await t.rollback();
      throw error;
    }
  }

  async deleteStock(cons_almacen, cons_producto) {
    const item = await db.stock.destroy({ where: { cons_almacen: cons_almacen, cons_producto: cons_producto } });
    if (!item) throw boom.notFound('El item no existe')
    return { message: "El item fue eliminado" };
  }

  async paginate(offset, limit, almacenes) {
    let almacenesCons = almacenes.map(almacen => almacen.consecutivo);
    let newlimit = parseInt(limit);
    let newoffset = (parseInt(offset) - 1) * newlimit;
    const total = await db.stock.count({ where: { cons_almacen: { [Op.in]: almacenesCons } } });
    const result = await db.stock.findAll({
      limit: newlimit,
      offset: newoffset,
      where: {
        cons_almacen: {
          [Op.in]: almacenesCons
        }
      },
      include: ['almacen', 'producto']
    });
    return { data: result, total: total };
  }
}

module.exports = StockServices
