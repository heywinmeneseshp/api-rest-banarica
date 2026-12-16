const boom = require('@hapi/boom');
const { Op } = require('sequelize');
const db = require('../../models');

// Informe VUCE del Programador: contenedores (o movimientos sin contenedor) de un dia con los datos
// que pide la VUCE. El contenedor se toma de la relacion programacion_contenedores (se llena al
// "Actualizar pendientes"), y de ahi el Listado (naviera, buque, booking, semana, pesos) y los
// sellos (seriales del programador). Por contenedor se muestra la ULTIMA placa registrada y la
// lista completa de placas.

const texto = (v) => String(v ?? '').trim();
const fechaISO = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? texto(v).slice(0, 10) : d.toISOString().slice(0, 10);
};
const siguienteDia = (f) => {
  const d = new Date(`${f}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const parseRecogida = (valor) => {
  try {
    const items = JSON.parse(valor || '[]');
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
};

class VuceService {
  constructor(programacionesService) {
    this.programaciones = programacionesService;
  }

  async generar(body = {}, user = null) {
    const fecha = texto(body.fecha);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw boom.badRequest('Fecha invalida (AAAA-MM-DD).');
    const vista = body.vista === 'sin_contenedor' ? 'sin_contenedor' : 'contenedores';
    const movimientos = (Array.isArray(body.movimientos) ? body.movimientos : []).map(Number).filter(Boolean);
    const productosSello = new Set((Array.isArray(body.productosSello) ? body.productosSello : []).map(texto).filter(Boolean));

    const where = {
      fecha: { [Op.gte]: fecha, [Op.lt]: siguienteDia(fecha) },
      [Op.or]: [{ eliminado: false }, { eliminado: null }],
    };
    if (movimientos.length) where.movimiento_id = { [Op.in]: movimientos };
    const conContenedor = { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] };
    if (vista === 'contenedores') where.contenedor = conContenedor;
    else where[Op.and] = [{ [Op.or]: [{ contenedor: null }, { contenedor: '' }] }];

    const vehiculoWhere = await this.programaciones.getTransportadoraWhere({}, user);
    const rows = await db.programacion.findAll({
      where,
      order: [['id', 'ASC']],
      include: [
        { model: db.conductores, as: 'conductor', required: false },
        {
          model: db.vehiculo,
          required: Object.keys(vehiculoWhere || {}).length > 0,
          ...(Object.keys(vehiculoWhere || {}).length ? { where: vehiculoWhere } : {}),
          include: [{ model: db.transportadoras, as: 'transportadora' }],
        },
        { model: db.tipo_movimiento_vehiculos, as: 'tipoMovimiento', required: false },
        { model: db.programacion_contenedor, as: 'contenedores_vinculados', required: false, where: { activo: true } },
        this.programaciones.getProgramacionSerialesInclude(),
      ],
    });

    const placasPorProg = await this.placasPorProgramacion(rows);

    if (vista === 'sin_contenedor') {
      // Sin contenedor no hay Listado del contenedor: el booking sale del BL del movimiento y,
      // con el, el embarque (naviera, buque, semana, SAE, anuncio) y la fecha de llenado mas
      // reciente de ese booking en el Listado.
      const bookings = [...new Set(rows.map((p) => texto(p.bl)).filter(Boolean))];
      const embarques = bookings.length ? await db.Embarque.findAll({
        where: { booking: { [Op.in]: bookings } },
        include: [{ model: db.Naviera }, { model: db.Buque }, { model: db.semanas }],
        order: [['id', 'ASC']],
      }) : [];
      const embPorBooking = new Map();
      embarques.forEach((e) => embPorBooking.set(texto(e.booking), e)); // gana el mas reciente
      // SAE/anuncio de la linea Puerto del embarque en Gestion Documental.
      const gdPuerto = new Map();
      if (embarques.length) {
        (await db.sequelize.query('SELECT fila_clave, sae, anuncio FROM gd_lineas WHERE fila_clave IN (:claves)',
          { replacements: { claves: embarques.map((e) => `${e.id}|Puerto`) }, type: db.Sequelize.QueryTypes.SELECT }))
          .forEach((x) => gdPuerto.set(Number(String(x.fila_clave).split('|')[0]), x));
      }
      const fechaPorEmbarque = new Map();
      if (embarques.length) {
        const ult = await db.Listado.findAll({
          where: { id_embarque: { [Op.in]: embarques.map((e) => e.id) }, [Op.or]: [{ habilitado: true }, { habilitado: null }] },
          attributes: ['id_embarque', [db.sequelize.fn('MAX', db.sequelize.col('fecha')), 'ultima']],
          group: ['id_embarque'],
          raw: true,
        });
        ult.forEach((r) => fechaPorEmbarque.set(r.id_embarque, fechaISO(r.ultima)));
      }
      // Peso: productos del viaje en el Programador (cajas x peso del producto).
      const pvs = await db.productos_viajes.findAll({
        where: { programacion_id: { [Op.in]: rows.map((p) => String(p.id)) }, [Op.or]: [{ activo: true }, { activo: null }] },
        raw: true,
      });
      const combos = new Map();
      const idsCombo = [...new Set(pvs.map((x) => x.producto_id).filter(Boolean))];
      if (idsCombo.length) {
        (await db.combos.findAll({ where: { id: { [Op.in]: idsCombo } }, attributes: ['id', 'peso_neto', 'peso_bruto'], raw: true }))
          .forEach((c) => combos.set(String(c.id), c));
      }
      const pesoPorProg = new Map();
      pvs.forEach((x) => {
        const c = combos.get(String(x.producto_id));
        const cant = Number(x.cantidad) || 0;
        const acc = pesoPorProg.get(String(x.programacion_id)) || { cajas: 0, neto: 0, bruto: 0 };
        acc.cajas += cant;
        acc.neto += cant * (Number(c?.peso_neto) || 0);
        acc.bruto += cant * (Number(c?.peso_bruto) || 0);
        pesoPorProg.set(String(x.programacion_id), acc);
      });

      return {
        vista,
        fecha,
        filas: rows.map((p) => {
          const booking = texto(p.bl);
          const peso = pesoPorProg.get(String(p.id));
          const emb = embPorBooking.get(booking);
          return this.filaBase({
            clave: `M${p.id}`,
            contenedor: '',
            booking,
            naviera: texto(emb?.Naviera?.navieras),
            buque: texto(emb?.Buque?.buque),
            semana: texto(emb?.semana?.consecutivo || p.semana),
            lugar: emb ? 'Puerto' : '',
            sae: texto(gdPuerto.get(emb?.id)?.sae || emb?.sae),
            anuncio: texto(gdPuerto.get(emb?.id)?.anuncio || emb?.anuncio),
            fecha_embarque: (emb && fechaPorEmbarque.get(emb.id)) || '',
            cajas: peso?.cajas || 0,
            peso_neto: peso ? Math.round(peso.neto * 100) / 100 : null,
            peso_bruto: peso ? Math.round(peso.bruto * 100) / 100 : null,
            placas: placasPorProg.get(p.id) || [],
            movimiento: this.nombreMovimiento(p),
          });
        }),
      };
    }

    // Agrupar movimientos por codigo de contenedor.
    const porContenedor = new Map();
    for (const p of rows) {
      const codigo = texto(p.contenedor).toUpperCase();
      if (!porContenedor.has(codigo)) porContenedor.set(codigo, []);
      porContenedor.get(codigo).push(p);
    }

    // Contenedores vinculados (programacion_contenedores) -> listados habilitados.
    const idsContenedor = new Set();
    rows.forEach((p) => (p.contenedores_vinculados || []).forEach((v) => idsContenedor.add(v.id_contenedor)));
    const listados = idsContenedor.size ? await db.Listado.findAll({
      where: { id_contenedor: { [Op.in]: [...idsContenedor] }, [Op.or]: [{ habilitado: true }, { habilitado: null }] },
      include: [
        { model: db.Contenedor, required: true, where: { [Op.or]: [{ habilitado: true }, { habilitado: null }] } },
        { model: db.combos, required: false },
        { model: db.almacenes, as: 'almacen', required: false, attributes: ['consecutivo'] },
        {
          model: db.Embarque,
          required: false,
          include: [{ model: db.Naviera }, { model: db.Buque }, { model: db.semanas }],
        },
      ],
    }) : [];
    // Sellos: seriales asignados al contenedor (los del Listado), filtrados por los productos configurados.
    const serialesContenedor = idsContenedor.size ? await db.serial_de_articulos.findAll({
      where: {
        id_contenedor: { [Op.in]: [...idsContenedor] },
        [Op.or]: [{ dado_de_baja: false }, { dado_de_baja: null }],
        ...(productosSello.size ? { cons_producto: { [Op.in]: [...productosSello] } } : {}),
      },
      attributes: ['serial', 'id_contenedor', 'cons_producto'],
      order: [['serial', 'ASC']],
    }) : [];
    const serialesPorContenedor = new Map();
    serialesContenedor.forEach((sr) => {
      if (!serialesPorContenedor.has(sr.id_contenedor)) serialesPorContenedor.set(sr.id_contenedor, []);
      serialesPorContenedor.get(sr.id_contenedor).push(texto(sr.serial));
    });

    // SAE/anuncio: el de la linea del Listado (id_sae) o, si no tiene, el del embarque.
    const idsSae = [...new Set(listados.map((l) => l.id_sae).filter(Boolean))];
    const saePorId = new Map();
    if (idsSae.length) {
      (await db.SAE.findAll({ where: { id: { [Op.in]: idsSae } }, attributes: ['id', 'sae', 'anuncio'] }))
        .forEach((x) => saePorId.set(x.id, x));
    }

    // Lugar de llenado de cada linea (Puerto = almacen PORT, lo demas Finca) y la SAE/anuncio de la
    // linea en Gestion Documental (embarque + lugar), que tiene prioridad.
    const lugarDe = (l) => (texto(l.almacen?.consecutivo).toUpperCase() === 'PORT' ? 'Puerto' : 'Finca');
    const gdLinea = new Map();
    // Vista contenedores: SAE/anuncio de la linea Finca del embarque en Gestion Documental.
    const clavesGd = [...new Set(listados.filter((l) => l.id_embarque).map((l) => `${l.id_embarque}|Finca`))];
    if (clavesGd.length) {
      (await db.sequelize.query('SELECT fila_clave, sae, anuncio FROM gd_lineas WHERE fila_clave IN (:claves)',
        { replacements: { claves: clavesGd }, type: db.Sequelize.QueryTypes.SELECT }))
        .forEach((x) => gdLinea.set(x.fila_clave, x));
    }

    const listadosPorContenedor = new Map();
    listados.forEach((l) => {
      if (!listadosPorContenedor.has(l.id_contenedor)) listadosPorContenedor.set(l.id_contenedor, []);
      listadosPorContenedor.get(l.id_contenedor).push(l);
    });

    const filas = [];
    for (const [codigo, progs] of porContenedor) {
      const placas = progs.flatMap((p) => placasPorProg.get(p.id) || []);
      const ids = new Set();
      progs.forEach((p) => (p.contenedores_vinculados || []).forEach((v) => ids.add(v.id_contenedor)));
      const lineas = [...ids].flatMap((id) => listadosPorContenedor.get(id) || []);
      const sellos = [...new Set([
        ...[...ids].flatMap((id) => serialesPorContenedor.get(id) || []),
        ...this.sellos(progs, productosSello),
      ])];
      const movimiento = [...new Set(progs.map((p) => this.nombreMovimiento(p)).filter(Boolean))].join(', ');

      if (!lineas.length) {
        filas.push(this.filaBase({
          clave: codigo, contenedor: codigo, placas, sellos, movimiento,
          nota: ids.size ? 'El contenedor no tiene lineas habilitadas en el Listado.' : 'Sin vinculo con el Listado: presione "Actualizar pendientes".',
        }));
        continue;
      }

      // Una fila por contenedor | naviera | semana | lugar (Finca / Puerto), con los pesos sumados.
      const grupos = new Map();
      for (const l of lineas) {
        const emb = l.Embarque;
        const naviera = texto(emb?.Naviera?.navieras);
        const semana = texto(emb?.semana?.consecutivo || emb?.semana?.semana);
        const lugar = lugarDe(l);
        const clave = `${codigo}|${naviera}|${semana}|${lugar}`;
        if (!grupos.has(clave)) {
          grupos.set(clave, { naviera, semana, lugar, saes: new Set(), anuncios: new Set(), buques: new Set(), bookings: new Set(), fecha: '', neto: 0, bruto: 0, cajas: 0 });
        }
        const g = grupos.get(clave);
        const saeLinea = saePorId.get(l.id_sae);
        const gd = gdLinea.get(`${l.id_embarque}|Finca`);
        const sae = texto(gd?.sae || saeLinea?.sae || emb?.sae);
        const anuncio = texto(gd?.anuncio || saeLinea?.anuncio || emb?.anuncio);
        sae.split(/[,;]/).map(texto).filter(Boolean).forEach((x) => g.saes.add(x));
        anuncio.split(/[,;]/).map(texto).filter(Boolean).forEach((x) => g.anuncios.add(x));
        if (emb?.Buque?.buque) g.buques.add(texto(emb.Buque.buque));
        if (emb?.booking) g.bookings.add(texto(emb.booking));
        const f = fechaISO(l.fecha);
        if (f > g.fecha) g.fecha = f;
        const cajas = Number(l.cajas_unidades) || 0;
        g.cajas += cajas;
        g.neto += cajas * (Number(l.combo?.peso_neto) || 0);
        g.bruto += cajas * (Number(l.combo?.peso_bruto) || 0);
      }
      for (const [clave, g] of grupos) {
        filas.push(this.filaBase({
          clave,
          contenedor: codigo,
          naviera: g.naviera,
          semana: g.semana,
          lugar: g.lugar,
          sae: [...g.saes].join(', '),
          anuncio: [...g.anuncios].join(', '),
          buque: [...g.buques].join(', '),
          booking: [...g.bookings].join(', '),
          fecha_embarque: g.fecha,
          cajas: g.cajas,
          peso_neto: Math.round(g.neto * 100) / 100,
          peso_bruto: Math.round(g.bruto * 100) / 100,
          placas,
          sellos,
          movimiento,
        }));
      }
    }
    filas.sort((a, b) => a.contenedor.localeCompare(b.contenedor) || a.semana.localeCompare(b.semana) || a.lugar.localeCompare(b.lugar));
    return { vista, fecha, filas };
  }

  nombreMovimiento(p) {
    return texto(p.tipoMovimiento?.movimiento || p.movimiento);
  }

  // Seriales del programador de esos movimientos, filtrados por los productos configurados.
  sellos(progs, productosSello) {
    const vistos = new Set();
    const lista = [];
    for (const p of progs) {
      for (const rel of p.seriales_programador || []) {
        if (rel.activo === false) continue;
        const serial = rel.serial_articulo;
        if (!serial?.serial || serial.dado_de_baja) continue;
        if (productosSello.size && !productosSello.has(texto(serial.cons_producto))) continue;
        if (vistos.has(serial.serial)) continue;
        vistos.add(serial.serial);
        lista.push(texto(serial.serial));
      }
    }
    return lista;
  }

  // Placas de cada movimiento en orden de registro: vehiculo principal y luego los vehiculos de
  // recogida. La ultima de la lista es la "ultima placa registrada".
  async placasPorProgramacion(rows) {
    const vehiculoIds = new Set();
    const conductorIds = new Set();
    rows.forEach((p) => parseRecogida(p.vehiculos_recogida).forEach((it) => {
      if (it?.vehiculo_id) vehiculoIds.add(String(it.vehiculo_id));
      if (it?.conductor_id) conductorIds.add(String(it.conductor_id));
    }));
    const vehiculos = new Map();
    const conductores = new Map();
    if (vehiculoIds.size) {
      (await db.vehiculo.findAll({
        where: { id: { [Op.in]: [...vehiculoIds] } },
        include: [{ model: db.transportadoras, as: 'transportadora' }],
      })).forEach((v) => vehiculos.set(String(v.id), v));
    }
    if (conductorIds.size) {
      (await db.conductores.findAll({ where: { id: { [Op.in]: [...conductorIds] } } }))
        .forEach((c) => conductores.set(String(c.id), c));
    }

    const resultado = new Map();
    for (const p of rows) {
      const movimiento = this.nombreMovimiento(p);
      const lista = [];
      if (p.vehiculo || p.conductor) {
        lista.push({
          placa: texto(p.vehiculo?.placa),
          conductor: texto(p.conductor?.conductor),
          cedula: texto(p.conductor?.licencia),
          transportadora: texto(p.vehiculo?.transportadora?.razon_social),
          movimiento,
          observacion: 'Vehiculo principal',
          programacion_id: p.id,
        });
      }
      parseRecogida(p.vehiculos_recogida).forEach((it) => {
        const v = vehiculos.get(String(it.vehiculo_id));
        const c = conductores.get(String(it.conductor_id));
        lista.push({
          placa: texto(v?.placa),
          conductor: texto(c?.conductor),
          cedula: texto(c?.licencia),
          transportadora: texto(v?.transportadora?.razon_social),
          movimiento,
          observacion: texto(it.observacion),
          programacion_id: p.id,
        });
      });
      resultado.set(p.id, lista);
    }
    return resultado;
  }

  filaBase({ clave, contenedor, lugar = '', sae = '', anuncio = '', naviera = '', semana = '', buque = '', booking = '', fecha_embarque = '', cajas = 0,
    peso_neto = null, peso_bruto = null, placas = [], sellos = [], movimiento = '', nota = '' }) {
    const ultima = placas[placas.length - 1] || {};
    return {
      clave,
      contenedor,
      lugar,
      sae,
      anuncio,
      naviera,
      semana,
      buque,
      booking,
      fecha_embarque,
      cajas,
      peso_neto,
      peso_bruto,
      conductor: ultima.conductor || '',
      cedula: ultima.cedula || '',
      placa: ultima.placa || '',
      sellos,
      carga_refrigerada: true,
      transportadora: ultima.transportadora || '',
      movimiento,
      placas,
      nota,
    };
  }
}

module.exports = VuceService;
