const boom = require('@hapi/boom');
const { Op } = require('sequelize');
const db = require('../../models');
const { registrarHistorialListado } = require('../logistica/listadoHistorial.helper');
const ProgramacionSerialesService = require('./programacionSeriales.service');
const TermografoTiposService = require('../seguridad/termografoTipos.service');

const seriales = new ProgramacionSerialesService();
const termografos = new TermografoTiposService();

const PENDIENTE = 'pendiente';
const ACTUALIZADO = 'actualizado';
const LOCK = 'sincronizacion_programador_listado';

const norm = (v) => String(v ?? '').trim().toUpperCase();
const dia = (v) => String(v ?? '').trim().slice(0, 10);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

// Sincronizacion Programador -> Listado en la API. La vista previa y la aplicacion usan el MISMO
// plan (misma funcion de emparejamiento), asi lo que se muestra es exactamente lo que se escribe.
//
// Emparejamiento por dia (fecha) y contenedor, en este orden:
//   1. vinculada: la linea del Programador ya tiene listado_id y esa linea sigue activa.
//   2. exacta:    misma finca (almacen) y producto.
//   3. cambia:    otra linea libre del mismo contenedor; se le cambia finca/producto (se muestra antes).
//   4. nueva:     no queda linea libre; se crea copiando la del contenedor (se muestra antes).
// Si el contenedor no esta en el Listado ese dia, o el embarque no existe o es ambiguo, la linea
// queda sin sincronizar y se informa.
class SincronizacionListadoService {

  includeProgramacion() {
    return [
      { model: db.rutas, include: [{ model: db.ubicaciones, as: 'ubicacion_1' }, { model: db.ubicaciones, as: 'ubicacion_2' }] },
      { model: db.productos_viajes },
      { model: db.vehiculo, include: [{ model: db.transportadoras, as: 'transportadora' }] },
      { model: db.tipo_movimiento_vehiculos, as: 'tipoMovimiento', required: false },
    ];
  }

  // Mismo criterio que tenia la app: la finca es el lado de la ruta que indica "Finca en" del tipo de
  // movimiento (origen por defecto). Una fila por fecha, contenedor, BL, finca, producto y movimiento.
  construirFilas(programaciones, almacenes) {
    const grupos = new Map();
    const sinAlmacen = [];
    const buscarAlmacen = (u) => {
      const cod = norm(u?.cod);
      const nombre = norm(u?.ubicacion);
      return almacenes.find((a) => (cod && norm(a.consecutivo) === cod) || (nombre && norm(a.nombre) === nombre)) || null;
    };
    [...programaciones].sort((a, b) => Number(a.id) - Number(b.id)).forEach((p) => {
      const fecha = dia(p.fecha);
      const contenedor = String(p.contenedor || '').trim();
      const bl = String(p.bl || '').trim();
      if (!fecha || !contenedor) return;
      const fincaEnDestino = p.tipoMovimiento?.finca_en === 'destino';
      const ubic = fincaEnDestino ? p.ruta?.ubicacion_2 : p.ruta?.ubicacion_1;
      const almacen = buscarAlmacen(ubic);
      if (!almacen?.id) {
        sinAlmacen.push({ fecha, bl, contenedor, programacionIds: [p.id], reason: `No se encontro almacen para ${fincaEnDestino ? 'el destino' : 'el origen'} ${ubic?.ubicacion || 'sin nombre'}` });
        return;
      }
      const productos = Array.isArray(p.productos_viajes) && p.productos_viajes.length ? p.productos_viajes : [null];
      const transportadora = p.vehiculo?.transportadoraId || p.vehiculo?.transportadora?.id || null;
      productos.forEach((pv) => {
        const idProducto = pv?.producto_id || null;
        const cantidad = num(pv?.cantidad);
        const key = [fecha, norm(contenedor), bl, almacen.id, idProducto || '-', norm(p.movimiento) || '-'].join('__');
        const g = grupos.get(key) || {
          fecha, contenedor, bl, id_lugar_de_llenado: almacen.id, id_producto: idProducto,
          id_transportadora: null, cajas_unidades: null, programacionIds: [], listadoIds: [], pendiente: false,
        };
        g.id_transportadora = transportadora || g.id_transportadora;
        if (Number.isFinite(cantidad)) g.cajas_unidades = Number(g.cajas_unidades || 0) + cantidad;
        if (!g.programacionIds.includes(p.id)) g.programacionIds.push(p.id);
        if (p.listado_id && !g.listadoIds.includes(p.listado_id)) g.listadoIds.push(p.listado_id);
        if (p.estado_listado === PENDIENTE) g.pendiente = true;
        grupos.set(key, g);
      });
    });
    return { filas: [...grupos.values()], sinAlmacen };
  }

  async resolverEmbarque(ref, cache, t) {
    if (!ref) return { id: null };
    if (cache.has(ref)) return cache.get(ref);
    const embarques = await db.Embarque.findAll({ where: { [Op.or]: [{ bl: ref }, { booking: ref }] }, attributes: ['id', 'bl', 'booking'], transaction: t });
    let r;
    if (!embarques.length) r = { error: `Embarque con referencia ${ref} no encontrado` };
    else if (embarques.length === 1) r = { id: embarques[0].id };
    else {
      const porBl = embarques.filter((e) => String(e.bl || '').trim() === ref);
      r = porBl.length === 1 ? { id: porBl[0].id } : { error: `La referencia ${ref} corresponde a ${embarques.length} embarques` };
    }
    cache.set(ref, r);
    return r;
  }

  async listadoDelDia(fecha, t, lock = false) {
    const filas = await db.Listado.findAll({
      where: {
        habilitado: { [Op.ne]: false },
        [Op.and]: [db.sequelize.where(db.sequelize.fn('DATE', db.sequelize.col('Listado.fecha')), fecha)],
      },
      include: [{ model: db.Contenedor, required: true }, { model: db.Embarque, required: false }],
      order: [['id', 'ASC']],
      transaction: t,
      ...(lock && t ? { lock: t.LOCK.UPDATE } : {}),
    });
    return filas;
  }

  // Arma el plan completo. Con `t` se usa dentro de la transaccion de aplicar.
  async plan({ fechaInicio = null, fechaFin = null } = {}, t = null) {
    const wherePend = { estado_listado: PENDIENTE, eliminado: { [Op.not]: true } };
    if (fechaInicio || fechaFin) {
      wherePend.fecha = {
        ...(fechaInicio ? { [Op.gte]: fechaInicio } : {}),
        ...(fechaFin ? { [Op.lte]: `${fechaFin}~` } : {}),
      };
    }
    const [pendientes, almacenes] = await Promise.all([
      db.programacion.findAll({ where: wherePend, include: this.includeProgramacion(), transaction: t }),
      db.almacenes.findAll({ attributes: ['id', 'consecutivo', 'nombre'], raw: true, transaction: t }),
    ]);

    const sinContenedorIds = pendientes.filter((p) => dia(p.fecha) && !String(p.contenedor || '').trim()).map((p) => p.id);
    const fechas = [...new Set(pendientes.filter((p) => String(p.contenedor || '').trim()).map((p) => dia(p.fecha)).filter(Boolean))].sort();

    const embarques = new Map();
    const resultado = {
      fechas, sinContenedorIds, porDia: [], acciones: [], vinculos: [], noSincronizables: [], sobrantes: [],
      totales: { programacion: 0, coincidencias: 0, cajasDifieren: 0, soloProgramacion: 0, soloListado: 0, cambian: 0, nuevas: 0 },
    };

    for (const fecha of fechas) {
      const [todasDelDia, listado] = await Promise.all([
        db.programacion.findAll({
          where: {
            eliminado: { [Op.not]: true },
            contenedor: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] },
            [Op.and]: [db.sequelize.where(db.sequelize.fn('LEFT', db.sequelize.col('programacion.fecha'), 10), fecha)],
          },
          include: this.includeProgramacion(),
          transaction: t,
        }),
        this.listadoDelDia(fecha, t, Boolean(t)),
      ]);
      const { filas, sinAlmacen } = this.construirFilas(todasDelDia, almacenes);
      sinAlmacen.filter((s) => pendientes.some((p) => s.programacionIds.includes(p.id)))
        .forEach((s) => resultado.noSincronizables.push(s));

      const porContenedor = new Map();
      listado.forEach((l) => {
        const k = norm(l.Contenedor?.contenedor);
        if (!porContenedor.has(k)) porContenedor.set(k, []);
        porContenedor.get(k).push(l);
      });
      const porId = new Map(listado.map((l) => [l.id, l]));
      const usados = new Set();
      const asignacion = new Map();

      // 1. vinculadas
      filas.forEach((f) => {
        const l = f.listadoIds.map((id) => porId.get(id))
          .find((x) => x && !usados.has(x.id) && norm(x.Contenedor?.contenedor) === norm(f.contenedor));
        if (l) { usados.add(l.id); asignacion.set(f, { listado: l, tipo: 'vinculada' }); }
      });
      // 2. exactas
      filas.filter((f) => !asignacion.has(f)).forEach((f) => {
        const l = (porContenedor.get(norm(f.contenedor)) || []).find((x) => !usados.has(x.id)
          && Number(x.id_lugar_de_llenado) === Number(f.id_lugar_de_llenado)
          && (f.id_producto == null || Number(x.id_producto) === Number(f.id_producto)));
        if (l) { usados.add(l.id); asignacion.set(f, { listado: l, tipo: 'exacta' }); }
      });
      // 3. cambia / 4. nueva / sin listado
      filas.filter((f) => !asignacion.has(f)).forEach((f) => {
        const cands = porContenedor.get(norm(f.contenedor)) || [];
        const libre = cands.find((x) => !usados.has(x.id));
        if (libre) { usados.add(libre.id); asignacion.set(f, { listado: libre, tipo: 'cambia' }); }
        else if (cands.length) asignacion.set(f, { listado: null, base: cands[cands.length - 1], tipo: 'nueva' });
        else asignacion.set(f, { listado: null, tipo: 'sin_listado' });
      });

      const dato = { fecha, programacion: 0, coincidencias: 0, cajasDifieren: 0, detalleCajas: [], soloProgramacion: [], soloListado: [], cambian: [], nuevas: [] };

      for (const f of filas) {
        const a = asignacion.get(f);
        if (!f.pendiente) {
          // Ya sincronizada: solo se guarda el vinculo si falta (completa los datos viejos).
          if (a.listado && ['vinculada', 'exacta'].includes(a.tipo)) {
            const faltan = f.programacionIds.filter((id) => !todasDelDia.find((p) => p.id === id)?.listado_id);
            if (faltan.length) resultado.vinculos.push({ programacionIds: faltan, listado_id: a.listado.id });
          }
          if (a.listado) dato.coincidencias += 1;
          continue;
        }
        dato.programacion += 1;
        if (a.tipo === 'sin_listado') {
          dato.soloProgramacion.push(f.contenedor);
          resultado.noSincronizables.push({ ...this.publica(f), reason: `Listado no encontrado para fecha ${fecha} y contenedor ${f.contenedor}` });
          continue;
        }
        const emb = await this.resolverEmbarque(f.bl, embarques, t);
        if (emb.error) {
          resultado.noSincronizables.push({ ...this.publica(f), reason: emb.error });
          continue;
        }
        const l = a.listado || a.base;
        const cambios = { id_lugar_de_llenado: f.id_lugar_de_llenado };
        if (emb.id) cambios.id_embarque = emb.id;
        // Sin producto o sin cajas en el Programador no se borra lo que tenga el Listado.
        if (f.id_producto != null) cambios.id_producto = f.id_producto;
        if (f.cajas_unidades != null) cambios.cajas_unidades = f.cajas_unidades;
        const anterior = a.listado ? {
          id_lugar_de_llenado: a.listado.id_lugar_de_llenado, id_producto: a.listado.id_producto, cajas_unidades: a.listado.cajas_unidades,
        } : null;
        if (a.listado) dato.coincidencias += 1;
        if (anterior && cambios.cajas_unidades != null && anterior.cajas_unidades != null && Number(anterior.cajas_unidades) !== Number(cambios.cajas_unidades)) {
          dato.cajasDifieren += 1;
          dato.detalleCajas.push({ contenedor: f.contenedor, booking: f.bl, programador: Number(cambios.cajas_unidades), listado: Number(anterior.cajas_unidades) });
        }
        if (a.tipo === 'cambia') dato.cambian.push({ contenedor: f.contenedor, bl: f.bl, listado_id: l.id, antes: anterior, despues: cambios });
        if (a.tipo === 'nueva') dato.nuevas.push({ contenedor: f.contenedor, bl: f.bl, base_id: l.id, despues: cambios });
        resultado.acciones.push({
          tipo: a.tipo, listado_id: a.listado?.id || null, base_id: a.base?.id || null, cambios,
          contenedor: f.contenedor, id_contenedor: l.id_contenedor, id_transportadora: f.id_transportadora,
          programacionIds: f.programacionIds,
        });
      }

      const sobrantes = listado.filter((l) => !usados.has(l.id)).map((l) => ({
        id: l.id, fecha, contenedor: l.Contenedor?.contenedor || '', bl: l.Embarque?.bl || l.Embarque?.booking || '',
        id_lugar_de_llenado: l.id_lugar_de_llenado, id_producto: l.id_producto, cajas_unidades: l.cajas_unidades,
      }));
      dato.soloListado = [...new Set(sobrantes.map((s) => s.contenedor))];
      dato.soloProgramacion = [...new Set(dato.soloProgramacion)];
      resultado.sobrantes.push(...sobrantes);
      resultado.porDia.push(dato);

      const tt = resultado.totales;
      tt.programacion += dato.programacion;
      tt.coincidencias += dato.coincidencias;
      tt.cajasDifieren += dato.cajasDifieren;
      tt.soloProgramacion += dato.soloProgramacion.length;
      tt.soloListado += dato.soloListado.length;
      tt.cambian += dato.cambian.length;
      tt.nuevas += dato.nuevas.length;
    }
    // Nombres de finca y producto para mostrar los cambios.
    const cambios = resultado.porDia.flatMap((d) => d.cambian);
    if (cambios.length) {
      const idsProd = [...new Set(cambios.flatMap((c) => [c.antes?.id_producto, c.despues?.id_producto]).filter(Boolean))];
      const prods = idsProd.length ? await db.productos.findAll({ where: { id: { [Op.in]: idsProd } }, attributes: ['id', 'name'], raw: true, transaction: t }) : [];
      const nP = new Map(prods.map((x) => [Number(x.id), x.name]));
      const nA = new Map(almacenes.map((x) => [Number(x.id), x.nombre]));
      cambios.forEach((c) => {
        c.finca_antes = nA.get(Number(c.antes?.id_lugar_de_llenado)) || c.antes?.id_lugar_de_llenado || null;
        c.finca_despues = nA.get(Number(c.despues?.id_lugar_de_llenado)) || c.despues?.id_lugar_de_llenado || null;
        c.producto_antes = nP.get(Number(c.antes?.id_producto)) || c.antes?.id_producto || null;
        c.producto_despues = nP.get(Number(c.despues?.id_producto ?? c.antes?.id_producto)) || c.despues?.id_producto || c.producto_antes;
      });
    }
    resultado.hayDiferencias = Boolean(resultado.totales.soloProgramacion || resultado.totales.soloListado
      || resultado.totales.cajasDifieren || resultado.totales.cambian || resultado.totales.nuevas || resultado.noSincronizables.length);
    return resultado;
  }

  publica(f) {
    return { fecha: f.fecha, bl: f.bl, contenedor: f.contenedor, id_lugar_de_llenado: f.id_lugar_de_llenado, id_producto: f.id_producto, cajas_unidades: f.cajas_unidades };
  }

  async vistaPrevia(filtros = {}) {
    const p = await this.plan(filtros);
    // La vista previa no expone los detalles internos de las acciones.
    const { acciones, vinculos, ...resto } = p;
    return { ...resto, aSincronizar: acciones.length, pendientesSinContenedor: p.sinContenedorIds.length };
  }

  // Aplica el plan en una sola transaccion, con un candado para que no corran dos a la vez.
  async aplicar({ fechaInicio = null, fechaFin = null, quitarListadoIds = [] } = {}, username = null) {
    const t = await db.sequelize.transaction();
    let candado = false;
    const historial = [];
    try {
      const [{ ok }] = await db.sequelize.query('SELECT GET_LOCK(:n, 0) ok', { replacements: { n: LOCK }, type: db.sequelize.QueryTypes.SELECT, transaction: t });
      if (Number(ok) !== 1) throw boom.conflict('Ya hay una sincronizacion con el Listado en curso. Intenta de nuevo en un momento.');
      candado = true;

      const p = await this.plan({ fechaInicio, fechaFin }, t);
      const procesadas = [];
      const contenedores = new Set();

      for (const a of p.acciones) {
        let listado;
        let accion = 'editado';
        let antes = null;
        if (a.listado_id) {
          listado = await db.Listado.findByPk(a.listado_id, { include: [db.Contenedor], transaction: t });
          antes = listado.toJSON();
        } else {
          const base = await db.Listado.findByPk(a.base_id, { transaction: t });
          listado = await db.Listado.create({
            fecha: base.fecha, id_embarque: base.id_embarque, id_contenedor: base.id_contenedor,
            id_lugar_de_llenado: base.id_lugar_de_llenado, id_producto: base.id_producto, cajas_unidades: base.cajas_unidades,
            id_sae: base.id_sae, transbordado: base.transbordado, habilitado: true,
          }, { transaction: t });
          accion = 'creado';
        }
        await db.Listado.update(a.cambios, { where: { id: listado.id }, transaction: t });
        historial.push({ listado_id: listado.id, accion, datosAnteriores: antes, datosNuevos: { ...(antes || {}), ...a.cambios, id: listado.id }, contenedorCodigo: a.contenedor });

        const idTransp = Number(a.id_transportadora);
        if (a.id_transportadora && Number.isFinite(idTransp)) {
          const [c] = await db.carrusel.findOrCreate({ where: { id_contenedor: a.id_contenedor }, defaults: { id_transportadora: idTransp, id_contenedor: a.id_contenedor }, transaction: t });
          if (Number(c.id_transportadora) !== idTransp) await c.update({ id_transportadora: idTransp }, { transaction: t });
        }
        await db.programacion.update({ estado_listado: ACTUALIZADO, listado_id: listado.id }, { where: { id: { [Op.in]: a.programacionIds } }, transaction: t });
        procesadas.push(...a.programacionIds.map((id) => ({ programacion_id: id, contenedor: a.contenedor, id_contenedor: a.id_contenedor })));
        contenedores.add(a.contenedor);
      }

      for (const v of p.vinculos) {
        await db.programacion.update({ listado_id: v.listado_id }, { where: { id: { [Op.in]: v.programacionIds }, listado_id: null }, transaction: t });
      }
      if (p.sinContenedorIds.length) {
        await db.programacion.update({ estado_listado: ACTUALIZADO }, { where: { id: { [Op.in]: p.sinContenedorIds } }, transaction: t });
      }

      let serialesVinculados = { contenedorIds: [] };
      if (procesadas.length) serialesVinculados = await seriales.vincularEnTransaccion(procesadas, t);

      // Solo se quitan sobrantes que el usuario marco y que siguen siendo sobrantes en este plan.
      const sobrantesIds = new Set(p.sobrantes.map((s) => s.id));
      const quitar = [...new Set((quitarListadoIds || []).map(Number))].filter((id) => sobrantesIds.has(id));
      for (const id of quitar) {
        const l = await db.Listado.findByPk(id, { include: [db.Contenedor], transaction: t });
        const antes = l.toJSON();
        await l.update({ habilitado: false }, { transaction: t });
        historial.push({ listado_id: id, accion: 'deshabilitado', datosAnteriores: antes, datosNuevos: { ...antes, habilitado: false }, contenedorCodigo: antes.Contenedor?.contenedor });
      }

      const resumen = {
        fechas: p.fechas,
        actualizadas: p.acciones.filter((a) => a.listado_id).length,
        creadas: p.acciones.filter((a) => !a.listado_id).length,
        cambian: p.totales.cambian,
        deshabilitadas: quitar,
        programaciones: [...new Set(procesadas.map((x) => x.programacion_id))],
        sinContenedor: p.sinContenedorIds,
        vinculosCompletados: p.vinculos.reduce((s, v) => s + v.programacionIds.length, 0),
        noSincronizables: p.noSincronizables,
        lineas: p.acciones.map((a) => ({ tipo: a.tipo, listado_id: a.listado_id, contenedor: a.contenedor, cambios: a.cambios, programacionIds: a.programacionIds })),
      };
      await db.sequelize.query('INSERT INTO sincronizaciones_listado (username, resumen, createdAt, updatedAt) VALUES (:u, :r, NOW(), NOW())',
        { replacements: { u: username, r: JSON.stringify(resumen) }, transaction: t });

      await db.sequelize.query('SELECT RELEASE_LOCK(:n)', { replacements: { n: LOCK }, transaction: t });
      candado = false;
      await t.commit();

      await Promise.all(historial.map((h) => registrarHistorialListado({ ...h, usuario: username })));
      const alertasTermografo = serialesVinculados.contenedorIds.length
        ? await termografos.verificarYAvisar(serialesVinculados.contenedorIds, username).catch(() => [])
        : [];

      const ids = [...resumen.programaciones, ...resumen.sinContenedor];
      return {
        message: p.noSincronizables.length ? 'Listado actualizado parcialmente desde Programador' : 'Listado actualizado desde Programador',
        partial: p.noSincronizables.length > 0,
        total: p.acciones.length,
        actualizadas: resumen.actualizadas,
        creadas: resumen.creadas,
        deshabilitadas: quitar.length,
        missingCount: p.noSincronizables.length,
        missingRows: p.noSincronizables,
        programacionIds: ids,
        alertasTermografo,
      };
    } catch (e) {
      if (candado) await db.sequelize.query('SELECT RELEASE_LOCK(:n)', { replacements: { n: LOCK }, transaction: t }).catch(() => {});
      await t.rollback();
      throw e;
    }
  }

  async historial(limit = 50) {
    const filas = await db.sequelize.query('SELECT id, username, resumen, createdAt FROM sincronizaciones_listado ORDER BY id DESC LIMIT :l',
      { replacements: { l: Math.min(Number(limit) || 50, 500) }, type: db.sequelize.QueryTypes.SELECT });
    return filas.map((f) => {
      let r = {};
      try { r = JSON.parse(f.resumen); } catch { r = {}; }
      return { id: f.id, username: f.username, createdAt: f.createdAt, ...r };
    });
  }
}

module.exports = SincronizacionListadoService;
