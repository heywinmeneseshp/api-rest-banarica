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
    const sinPlaca = new Set((Array.isArray(body.movimientosSinPlaca) ? body.movimientosSinPlaca : []).map(Number).filter(Boolean));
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
      // Lugar de llenado: la ubicacion de la ruta que no es el Puerto (la finca de donde sale la fruta).
      const fincaPorProg = new Map();
      if (rows.length) {
        const T = (m) => db[m].getTableName();
        (await db.sequelize.query(
          `SELECT p.id, CASE WHEN UPPER(COALESCE(u2.cod, '')) = 'PORT' OR UPPER(COALESCE(u2.ubicacion, '')) = 'PUERTO' THEN u1.ubicacion ELSE u2.ubicacion END finca
             FROM ${T('programacion')} p
             LEFT JOIN ${T('rutas')} r ON r.id = p.ruta_id
             LEFT JOIN ${T('ubicaciones')} u1 ON u1.id = r.ubicacion1
             LEFT JOIN ${T('ubicaciones')} u2 ON u2.id = r.ubicacion2
            WHERE p.id IN (:ids)`,
          { replacements: { ids: rows.map((p) => p.id) }, type: db.Sequelize.QueryTypes.SELECT }
        )).forEach((x) => fincaPorProg.set(x.id, texto(x.finca)));
      }
      // Peso: productos del viaje en el Programador (cajas x peso del producto).
      const pvs = await db.productos_viajes.findAll({
        where: { programacion_id: { [Op.in]: rows.map((p) => String(p.id)) }, [Op.or]: [{ activo: true }, { activo: null }] },
        raw: true,
      });
      const combos = new Map();
      const idsCombo = [...new Set(pvs.map((x) => x.producto_id).filter(Boolean))];
      if (idsCombo.length) {
        (await db.combos.findAll({ where: { id: { [Op.in]: idsCombo } }, attributes: ['id', 'peso_neto', 'peso_bruto', 'cajas_por_palet', 'palets_por_contenedor'], raw: true }))
          .forEach((c) => combos.set(String(c.id), c));
      }
      const pesoPorProg = new Map();
      pvs.forEach((x) => {
        const c = combos.get(String(x.producto_id));
        const cant = Number(x.cantidad) || 0;
        const acc = pesoPorProg.get(String(x.programacion_id)) || { cajas: 0, neto: 0, bruto: 0, cont: 0 };
        acc.cajas += cant;
        // Fraccion de contenedor de este producto (cajas / cajas por contenedor).
        const cap = (Number(c?.cajas_por_palet) || 0) * (Number(c?.palets_por_contenedor) || 0);
        if (cap) acc.cont += cant / cap;
        acc.neto += cant * (Number(c?.peso_neto) || 0);
        acc.bruto += cant * (Number(c?.peso_bruto) || 0);
        pesoPorProg.set(String(x.programacion_id), acc);
      });

      const filasPuerto = rows.map((p) => {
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
            lugar: 'Puerto',
            lugar_llenado: fincaPorProg.get(p.id) || '',
            sae: texto(gdPuerto.get(emb?.id)?.sae || emb?.sae_original),
            anuncio: texto(gdPuerto.get(emb?.id)?.anuncio || emb?.anuncio_original),
            fecha_embarque: (emb && fechaPorEmbarque.get(emb.id)) || '',
            cajas: peso?.cajas || 0,
            peso_neto: peso ? Math.round(peso.neto * 100) / 100 : null,
            peso_bruto: peso ? Math.round(peso.bruto * 100) / 100 : null,
            placas: placasPorProg.get(p.id) || [],
            movimiento: this.nombreMovimiento(p),
          }, { cont_equiv: peso?.cont || 0 });
      });
      // Puerto: cada movimiento es un viaje con parte de la fruta, asi que el avance por SAE (linea
      // Puerto) es en contenedores equivalentes acumulados (con decimales), en el orden de registro.
      const ordenPuerto = new Map(rows.map((p) => [`M${p.id}`, p.id]));
      const resumenSae = await this.avanceSae(filasPuerto, fecha, 'Puerto', (f) => ordenPuerto.get(f.clave) || 0, true);
      return { vista, fecha, filas: filasPuerto, resumenSae };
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
        { model: db.almacenes, as: 'almacen', required: false, attributes: ['consecutivo', 'nombre'] },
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

    // SAE/anuncio: el de la linea en Gestion Documental, luego el del Listado (id_sae) y por ultimo el original del embarque
    // (embarque.sae junta las SAE de Finca y Puerto, por eso no se usa).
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
      // Placas: sin las de los movimientos configurados como "sin placa" (ej. camion local que lleva
      // el contenedor entre fincas); si el contenedor solo tiene esos movimientos, se dejan.
      const conPlaca = progs.filter((p) => !sinPlaca.has(Number(p.movimiento_id)));
      const placas = (conPlaca.length ? conPlaca : progs).flatMap((p) => placasPorProg.get(p.id) || []);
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
          grupos.set(clave, { naviera, semana, lugar, almacenes: new Set(), saes: new Set(), anuncios: new Set(), buques: new Set(), bookings: new Set(), fecha: '', neto: 0, bruto: 0, cajas: 0 });
        }
        const g = grupos.get(clave);
        const saeLinea = saePorId.get(l.id_sae);
        if (l.almacen?.nombre) g.almacenes.add(texto(l.almacen.nombre));
        const gd = gdLinea.get(`${l.id_embarque}|Finca`);
        const sae = texto(gd?.sae || saeLinea?.sae || emb?.sae_original);
        const anuncio = texto(gd?.anuncio || saeLinea?.anuncio || emb?.anuncio_original);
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
          lugar_llenado: [...g.almacenes].join(', '),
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
    // Avance por SAE (ej. 3/12): orden de registro en el Programador contra los contenedores que
    // le tocan a la SAE segun la Programacion de Corte del dia.
    const ordenContenedor = new Map([...porContenedor].map(([c, progs]) => [c, Math.min(...progs.map((p) => p.id))]));
    const resumenSae = await this.avanceSae(filas, fecha, 'Finca', (f) => ordenContenedor.get(f.contenedor) || 0);
    return { vista, fecha, filas, resumenSae };
  }

  // Avance por SAE (ej. 3/12): orden de registro en el Programador contra los contenedores que le
  // tocan a la SAE segun la Programacion de Corte del dia (Finca o Puerto). Agrega sae_avance a cada
  // fila, ordena las filas agrupadas por SAE y en orden de registro, y devuelve el resumen.
  // fraccion: cada fila suma su fraccion de contenedor (Puerto) en vez de 1; se muestra con 1 decimal.
  async avanceSae(filas, fecha, lugar, ordenDe, fraccion = false) {
    const totales = await this.contenedoresPorSae(fecha, lugar, fraccion);
    const dec = (v) => (fraccion ? String(Math.round(v * 10) / 10) : String(v));
    const llegados = new Map();
    const orden = new Map(filas.map((f) => [f, ordenDe(f)]));
    [...filas].sort((a, b) => orden.get(a) - orden.get(b)).forEach((f) => {
      if (!f.sae) return;
      const n = (llegados.get(f.sae) || 0) + (fraccion ? Number(f.cont_equiv) || 0 : 1);
      llegados.set(f.sae, n);
      f.sae_pos = n;
      f.sae_avance = `${dec(n)}/${totales.has(f.sae) ? dec(totales.get(f.sae)) : '?'}`;
    });
    const pos = (f) => (f.sae_avance ? f.sae_pos : Infinity);
    filas.sort((a, b) => (!a.sae) - (!b.sae) || a.sae.localeCompare(b.sae) || pos(a) - pos(b) || orden.get(a) - orden.get(b) || a.lugar.localeCompare(b.lugar));
    return [...new Set([...totales.keys(), ...llegados.keys()])]
      .map((sae) => {
        const red = (v) => (fraccion ? Math.round(v * 10) / 10 : v);
        return { sae, llegados: red(llegados.get(sae) || 0), total: totales.has(sae) ? red(totales.get(sae)) : null };
      })
      .sort((a, b) => a.sae.localeCompare(b.sae));
  }

  // Contenedores que le tocan a cada SAE en el dia segun la Programacion de Corte: por embarque y
  // embarque: suma de (cajas del corte / cajas por contenedor de cada producto), redondeada hacia
  // arriba una vez (asi un contenedor con varios productos o de dos fincas cuenta una vez).
  // La SAE del embarque es la de su linea en Gestion Documental (Finca o Puerto segun el proceso de
  // empaque) o la original del embarque. Devuelve Map sae -> contenedores.
  // fraccion: suma exacta de contenedores (con decimales), sin redondear hacia arriba.
  async contenedoresPorSae(fecha, soloLugar = null, fraccion = false) {
    const T = (m) => db[m].getTableName();
    const conf = await db.configuracion.findOne({ where: { modulo: 'Proforma' } });
    let procesosPuerto = ['Puerto'];
    try {
      const d = typeof conf?.detalles === 'string' ? JSON.parse(conf.detalles) : (conf?.detalles || {});
      if (Array.isArray(d.procesosPuerto)) procesosPuerto = d.procesosPuerto.map(texto).filter(Boolean);
    } catch { /* configuracion invalida: la de por defecto */ }
    const corte = await db.sequelize.query(
      `SELECT pc.id_embarque, TRIM(pc.booking) booking, pc.id_combo, TRIM(COALESCE(pc.proceso_empaque, '')) proceso, SUM(pc.cajas) cajas,
              MAX(COALESCE(c.cajas_por_palet, 0) * COALESCE(c.palets_por_contenedor, 0)) cap
         FROM ${T('programacionCorte')} pc
         LEFT JOIN ${T('combos')} c ON c.id = pc.id_combo
        WHERE pc.fecha = :fecha
        GROUP BY pc.id_embarque, TRIM(pc.booking), pc.id_combo, TRIM(COALESCE(pc.proceso_empaque, ''))`,
      { replacements: { fecha }, type: db.Sequelize.QueryTypes.SELECT }
    );
    const totales = new Map();
    if (!corte.length) return totales;
    // Embarque de cada fila: id_embarque del corte o, si falta, por booking.
    const bookings = [...new Set(corte.filter((c) => !c.id_embarque && c.booking).map((c) => c.booking))];
    const embPorBooking = new Map();
    if (bookings.length) {
      (await db.Embarque.findAll({ where: { booking: { [Op.in]: bookings } }, attributes: ['id', 'booking'], order: [['id', 'ASC']] }))
        .forEach((e) => embPorBooking.set(texto(e.booking), e.id));
    }
    const filasCorte = corte.map((c) => ({
      ...c,
      emb: c.id_embarque || embPorBooking.get(c.booking) || null,
      lugar: procesosPuerto.includes(texto(c.proceso)) ? 'Puerto' : 'Finca',
    })).filter((c) => c.emb && (!soloLugar || c.lugar === soloLugar));
    const ids = [...new Set(filasCorte.map((c) => c.emb))];
    if (!ids.length) return totales;
    const embs = new Map();
    (await db.Embarque.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'sae_original'] }))
      .forEach((e) => embs.set(e.id, e));
    const gd = new Map();
    (await db.sequelize.query('SELECT fila_clave, sae FROM gd_lineas WHERE fila_clave IN (:claves)',
      { replacements: { claves: ids.flatMap((id) => [`${id}|Finca`, `${id}|Puerto`]) }, type: db.Sequelize.QueryTypes.SELECT }))
      .forEach((x) => gd.set(x.fila_clave, texto(x.sae)));
    // Cajas por embarque + lugar + producto (sumando todas las fincas).
    const grupos = new Map();
    filasCorte.forEach((c) => {
      const k = `${c.emb}|${c.lugar}|${c.id_combo || ''}`;
      const g = grupos.get(k) || { emb: c.emb, lugar: c.lugar, cajas: 0, cap: Number(c.cap) || 0 };
      g.cajas += Number(c.cajas) || 0;
      grupos.set(k, g);
    });
    // Fraccion de contenedor de cada producto, sumada por embarque + lugar y redondeada una sola vez:
    // un contenedor con varios productos (o de varias fincas) cuenta como uno.
    const porEmbarque = new Map();
    grupos.forEach((g) => {
      if (!g.cajas || !g.cap) return;
      const k = `${g.emb}|${g.lugar}`;
      porEmbarque.set(k, { emb: g.emb, lugar: g.lugar, fraccion: (porEmbarque.get(k)?.fraccion || 0) + g.cajas / g.cap });
    });
    porEmbarque.forEach((g) => {
      const sae = texto(gd.get(`${g.emb}|${g.lugar}`) || gd.get(`${g.emb}|Finca`) || embs.get(g.emb)?.sae_original);
      if (!sae) return;
      totales.set(sae, (totales.get(sae) || 0) + (fraccion ? g.fraccion : Math.ceil(g.fraccion - 1e-9)));
    });
    return totales;
  }

  // Compara por fruta las cajas de la Programacion de Corte del dia (Finca o Puerto segun la vista,
  // con los procesos de empaque configurados en el modulo "Proforma") contra las cajas del Programador
  // (productos de los viajes del dia en los movimientos configurados para esa vista).
  async compararCajas(body = {}, user = null) {
    const fecha = texto(body.fecha);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw boom.badRequest('Fecha invalida (AAAA-MM-DD).');
    const puerto = body.vista === 'sin_contenedor';
    const movimientos = (Array.isArray(body.movimientos) ? body.movimientos : []).map(Number).filter(Boolean);
    const T = (m) => db[m].getTableName();
    const sel = (sql, replacements) => db.sequelize.query(sql, { replacements, type: db.Sequelize.QueryTypes.SELECT });

    const conf = await db.configuracion.findOne({ where: { modulo: 'Proforma' } });
    let procesosPuerto = ['Puerto'];
    try {
      const d = typeof conf?.detalles === 'string' ? JSON.parse(conf.detalles) : (conf?.detalles || {});
      if (Array.isArray(d.procesosPuerto)) procesosPuerto = d.procesosPuerto.map(texto).filter(Boolean);
    } catch { /* configuracion invalida: la de por defecto */ }
    const esPuerto = procesosPuerto.length ? 'COALESCE(TRIM(pc.proceso_empaque), \'\') IN (:procesos)' : '1 = 0';
    const corte = await sel(
      `SELECT TRIM(pc.booking) booking, TRIM(pc.finca) finca, pc.id_combo id, SUM(pc.cajas) cajas FROM ${T('programacionCorte')} pc
        WHERE pc.fecha = :fecha AND ${puerto ? esPuerto : `NOT (${esPuerto})`}
        GROUP BY TRIM(pc.booking), TRIM(pc.finca), pc.id_combo`,
      { fecha, procesos: procesosPuerto.length ? procesosPuerto : [''] }
    );

    // Programador: booking = BL del viaje; finca = la ubicacion de la ruta que no es el Puerto.
    const vehiculoWhere = await this.programaciones.getTransportadoraWhere({}, user);
    const filtroVeh = Object.keys(vehiculoWhere || {}).length
      ? await db.vehiculo.findAll({ where: vehiculoWhere, attributes: ['id'], raw: true }).then((v) => v.map((x) => String(x.id)))
      : null;
    const prog = await sel(
      `SELECT TRIM(p.bl) booking, p.vehiculo_id,
              CASE WHEN UPPER(COALESCE(u2.cod, '')) = 'PORT' OR UPPER(COALESCE(u2.ubicacion, '')) = 'PUERTO' THEN u1.ubicacion ELSE u2.ubicacion END finca,
              pv.producto_id id, SUM(pv.cantidad) cajas
         FROM ${T('programacion')} p
         JOIN ${T('productos_viajes')} pv ON pv.programacion_id = p.id AND COALESCE(pv.activo, 1) = 1
         LEFT JOIN ${T('rutas')} r ON r.id = p.ruta_id
         LEFT JOIN ${T('ubicaciones')} u1 ON u1.id = r.ubicacion1
         LEFT JOIN ${T('ubicaciones')} u2 ON u2.id = r.ubicacion2
        WHERE p.fecha >= :fecha AND p.fecha < :sig AND COALESCE(p.eliminado, 0) = 0
          ${movimientos.length ? 'AND p.movimiento_id IN (:movimientos)' : ''}
        GROUP BY TRIM(p.bl), p.vehiculo_id, finca, pv.producto_id`,
      { fecha, sig: siguienteDia(fecha), movimientos: movimientos.length ? movimientos : [0] }
    );

    const norm = (v) => texto(v).toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const filas = new Map();
    const fila = (booking, finca, id) => {
      const k = `${norm(booking)}|${norm(finca)}|${id || ''}`;
      if (!filas.has(k)) filas.set(k, { booking: texto(booking), finca: texto(finca), id_combo: id, corte: 0, programador: 0 });
      return filas.get(k);
    };
    corte.forEach((c) => { fila(c.booking, c.finca, String(c.id || '')).corte += Number(c.cajas) || 0; });
    prog.filter((x) => !filtroVeh || filtroVeh.includes(String(x.vehiculo_id)))
      .forEach((x) => { fila(x.booking, x.finca, String(x.id || '')).programador += Number(x.cajas) || 0; });
    const ids = [...new Set([...filas.values()].map((f) => f.id_combo).filter(Boolean))];
    const nombres = new Map();
    if (ids.length) {
      (await db.combos.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'nombre'], raw: true }))
        .forEach((c) => nombres.set(String(c.id), texto(c.nombre)));
    }
    const lista = [...filas.values()]
      .map((f) => ({ booking: f.booking, finca: f.finca, producto: nombres.get(String(f.id_combo)) || 'Sin producto', corte: f.corte, programador: f.programador, diferencia: f.programador - f.corte }))
      .sort((a, b) => a.booking.localeCompare(b.booking) || a.finca.localeCompare(b.finca) || a.producto.localeCompare(b.producto));
    return { fecha, lugar: puerto ? 'Puerto' : 'Finca', filas: lista };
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

  filaBase({ clave, contenedor, lugar = '', lugar_llenado = '', sae = '', anuncio = '', naviera = '', semana = '', buque = '', booking = '', fecha_embarque = '', cajas = 0,
    peso_neto = null, peso_bruto = null, placas = [], sellos = [], movimiento = '', nota = '' }, extra = {}) {
    const ultima = placas[placas.length - 1] || {};
    return {
      clave,
      contenedor,
      lugar,
      lugar_llenado,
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
      ...extra,
    };
  }
}

module.exports = VuceService;
