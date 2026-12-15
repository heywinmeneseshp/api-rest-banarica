const boom = require('@hapi/boom');
const { Op } = require('sequelize');
const db = require('../../models');
const ListadoService = require('./listado.service');
const RechazoService = require('./rechazo.service');
const SeguridadService = require('../seguridad/seguridad.service');

// Llenado de contenedores desde la app de Puerto (app-puerto, React Native).
//
// La app trabaja sin internet: descarga los catalogos (catalogos()) cuando hay senal, guarda cada
// llenado en el celular y lo envia despues (registrar()). Cada llenado trae un uuid generado en el
// celular: si la app reintenta el envio (se corto la senal a mitad, etc.) no se registra dos veces.
//
// registrar() hace lo mismo que Seguridad > Llenado en la web (LlenadoContenedor.jsx), pero en el
// servidor y en una sola llamada:
//   1. Busca el embarque por Booking (BL) y el contenedor (ultima linea del Listado). Si el
//      contenedor no existe y el codigo es valido, lo crea con una inspeccion de vacio.
//   2. Cajas recibidas: la primera actualiza la linea del Listado, las demas la duplican.
//   3. Cajas rechazadas: crea los rechazos.
//   4. Seriales del kit: da salida a los que esten disponibles (los que no, quedan como aviso).
// Los pasos 2 y 3 van en una transaccion: o se guardan todos o ninguno.

const MOTIVO_LLENADO = 'Lleneado de contenedor';
const MODULO_INSUMOS_LLENADO = 'Insumos_llenado_contenedor';
const MODULO_DRIVE_LISTADO = 'Google_drive_evidencias_listado';
const DIAS_VENTANA = 35; // semanas/contenedores de +-5 semanas alrededor de hoy
const FORMATO_CONTENEDOR = /^[A-Z]{4}\d{7}$/;

const normalizar = (v) => String(v || '').trim().toUpperCase();
const hoyISO = () => new Date().toISOString().slice(0, 10);
const sumarDias = (iso, dias) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};
const parseJSON = (texto, porDefecto) => {
  try { return JSON.parse(texto); } catch { return porDefecto; }
};

class LlenadoPuertoService {
  constructor() {
    this.listadoService = new ListadoService();
    this.rechazoService = new RechazoService();
    this.seguridadService = new SeguridadService();
  }

  async leerModulo(modulo, porDefecto) {
    const fila = await db.configuracion.findOne({ where: { modulo }, raw: true });
    return parseJSON(fila?.detalles, porDefecto);
  }

  // Todo lo que la app necesita para trabajar sin internet.
  // opciones.semanas: si viene (ej. 2), solo la semana actual y las anteriores hasta completar ese
  // numero (paquete offline de app-banarica en el movil). Sin el, +-5 semanas (app-puerto).
  async catalogos(user, opciones = {}) {
    const hoy = hoyISO();
    const nSemanas = Math.min(Math.max(parseInt(opciones.semanas, 10) || 0, 0), 8);
    // Con "semanas" (paquete offline de app-banarica): esas semanas hacia atras, la actual y esas
    // mismas hacia adelante (los llenados suelen ser de bookings de la semana siguiente).
    const desde = sumarDias(hoy, nSemanas ? -7 * nSemanas : -DIAS_VENTANA);
    const hasta = sumarDias(hoy, nSemanas ? 7 * nSemanas : DIAS_VENTANA);

    const semanasTodas = await db.semanas.findAll({
      where: { fecha_fin: { [Op.gte]: desde }, fecha_inicio: { [Op.lte]: hasta } },
      attributes: ['id', 'consecutivo', 'fecha_inicio', 'fecha_fin'],
      order: [['fecha_inicio', 'ASC']],
      raw: true,
    });
    const semanas = semanasTodas;
    const idsSemana = semanas.map((s) => s.id);

    const embarques = idsSemana.length ? await db.Embarque.findAll({
      where: { id_semana: { [Op.in]: idsSemana } },
      attributes: ['id', 'id_semana', 'bl', 'booking'],
      include: [
        { model: db.clientes, attributes: ['cod'], required: false },
        { model: db.Buque, attributes: ['buque'], required: false },
        { model: db.Destino, attributes: ['destino'], required: false },
      ],
    }) : [];
    const semanaPorId = new Map(semanas.map((s) => [s.id, s.consecutivo]));

    // Contenedores con linea activa en el Listado de esas semanas (para elegirlos sin internet).
    const idsEmbarque = embarques.map((e) => e.id);
    const listado = idsEmbarque.length ? await db.Listado.findAll({
      where: { id_embarque: { [Op.in]: idsEmbarque }, habilitado: true },
      attributes: ['id', 'id_embarque', 'id_contenedor', 'id_lugar_de_llenado', 'id_producto', 'cajas_unidades', 'fecha'],
      include: [{ model: db.Contenedor, attributes: ['contenedor', 'habilitado'], required: true }],
      order: [['id', 'DESC']],
    }) : [];
    // Un registro por contenedor (su linea mas reciente) con todas sus lineas activas (Transbordar
    // necesita las lineas del contenedor de origen).
    const contenedores = new Map();
    listado.forEach((l) => {
      const codigo = normalizar(l.Contenedor?.contenedor);
      if (!codigo || l.Contenedor?.habilitado === false) return;
      if (!contenedores.has(codigo)) {
        contenedores.set(codigo, { contenedor: codigo, id_contenedor: l.id_contenedor, id_listado: l.id, id_embarque: l.id_embarque, lineas: [] });
      }
      contenedores.get(codigo).lineas.push({
        id: l.id,
        id_contenedor: l.id_contenedor,
        id_embarque: l.id_embarque,
        id_lugar_de_llenado: l.id_lugar_de_llenado,
        id_producto: l.id_producto,
        cajas_unidades: l.cajas_unidades,
        fecha: l.fecha,
      });
    });

    // Seriales de cada contenedor (el Dashboard los muestra sin internet).
    const idsContenedor = [...new Set(Array.from(contenedores.values()).map((c) => c.id_contenedor))];
    const seriales = idsContenedor.length ? await db.serial_de_articulos.findAll({
      where: { id_contenedor: { [Op.in]: idsContenedor } },
      attributes: ['id_contenedor', 'serial', 'bag_pack', 'cons_producto', 'revisado'],
      raw: true,
    }) : [];
    const serialesPorContenedor = new Map();
    seriales.forEach((x) => {
      if (!serialesPorContenedor.has(x.id_contenedor)) serialesPorContenedor.set(x.id_contenedor, []);
      serialesPorContenedor.get(x.id_contenedor).push({ serial: x.serial, bag_pack: x.bag_pack, cons_producto: x.cons_producto, revisado: x.revisado });
    });
    contenedores.forEach((c) => { c.seriales = serialesPorContenedor.get(c.id_contenedor) || []; });

    const [combos, motivosRechazo, almacenes, asignados, insumos, drive] = await Promise.all([
      db.combos.findAll({ attributes: ['id', 'nombre', 'isBlock'], order: [['nombre', 'ASC']], raw: true }),
      db.MotivoDeRechazo.findAll({ attributes: ['id', 'motivo_rechazo', 'habilitado'], raw: true }),
      db.almacenes.findAll({ attributes: ['id', 'consecutivo', 'nombre', 'isBlock'], raw: true }),
      db.almacenes_por_usuario.findAll({ where: { username: user.username, habilitado: true }, attributes: ['id_almacen'], raw: true }),
      this.leerModulo(MODULO_INSUMOS_LLENADO, []),
      this.leerModulo(MODULO_DRIVE_LISTADO, {}),
    ]);
    const propios = new Set(asignados.map((a) => a.id_almacen));

    const datos = {
      semanas: semanas.map((s) => ({ id: s.id, consecutivo: s.consecutivo, fecha_inicio: s.fecha_inicio, fecha_fin: s.fecha_fin })),
      embarques: embarques.map((e) => ({
        id: e.id,
        semana: semanaPorId.get(e.id_semana) || '',
        bl: e.bl || '',
        booking: e.booking || '',
        consignee: e.cliente?.cod || '',
        buque: e.Buque?.buque || '',
        destino: e.Destino?.destino || '',
      })),
      contenedores: Array.from(contenedores.values()),
      productos: combos.filter((c) => !c.isBlock).map((c) => ({ id: c.id, nombre: c.nombre })),
      motivosRechazo: motivosRechazo.filter((m) => m.habilitado !== false).map((m) => ({ id: m.id, nombre: m.motivo_rechazo })),
      // Productor de las cajas recibidas: almacenes del usuario (como en la web).
      productores: almacenes.filter((a) => propios.has(a.consecutivo) && !a.isBlock).map((a) => ({ id: a.id, consecutivo: a.consecutivo, nombre: a.nombre })),
      // Codigo de productor de los rechazos: todos los almacenes.
      almacenes: almacenes.filter((a) => !a.isBlock).map((a) => ({ id: a.id, consecutivo: a.consecutivo, nombre: a.nombre })),
      insumos: (Array.isArray(insumos) ? insumos : []).map((i) => ({ id: i.consecutivo || i.id, nombre: i.name })),
      carpetaEvidencias: drive?.carpetaID || '',
    };
    // Version del contenido: si el celular ya tiene esta misma version, no se le vuelve a enviar.
    const version = require('crypto').createHash('sha1').update(JSON.stringify(datos)).digest('hex').slice(0, 20);
    if (opciones.version && opciones.version === version) {
      return { sinCambios: true, version, generado: new Date().toISOString() };
    }
    return { ...datos, version, generado: new Date().toISOString() };
  }

  // Busca la linea del Listado mas reciente del contenedor (activa).
  async buscarLineaContenedor(codigo) {
    const filas = await db.Listado.findAll({
      where: { habilitado: true },
      include: [{ model: db.Contenedor, where: { contenedor: codigo }, required: true }],
      order: [['id', 'DESC']],
      limit: 10,
    });
    return filas.find((f) => f.Contenedor?.habilitado !== false) || null;
  }

  async registrar(body, userToken) {
    // El token solo trae username y rol: se completa con el usuario de la base (id, nombre).
    const usuarioDb = await db.usuarios.findOne({ where: { username: userToken?.username }, raw: true });
    if (!usuarioDb) throw boom.unauthorized('Usuario no encontrado.');
    const user = { ...usuarioDb, ...userToken, id: usuarioDb.id };
    const uuid = String(body?.uuid || '').trim();
    if (!uuid || uuid.length > 64) throw boom.badRequest('Falta el identificador del llenado (uuid).');

    // Idempotencia: si ya se registro, se devuelve lo mismo.
    const previo = await db.llenado_puerto.findOne({ where: { uuid } });
    if (previo?.estado === 'ok') return { ...parseJSON(previo.resultado, {}), repetido: true };
    if (previo?.estado === 'procesando' && Date.now() - new Date(previo.updatedAt).getTime() < 2 * 60 * 1000) {
      throw boom.conflict('Este llenado se esta registrando en este momento. Intenta de nuevo en un minuto.');
    }

    const semana = String(body.semana || '').trim();
    const fecha = String(body.fecha || '').slice(0, 10) || hoyISO();
    const booking = normalizar(body.booking);
    const codigo = normalizar(body.contenedor);
    const productos = (Array.isArray(body.productos) ? body.productos : []).filter((p) => p && (p.producto || p.cajas));
    const rechazos = (Array.isArray(body.rechazos) ? body.rechazos : []).filter((r) => r && (r.producto || r.cajas));
    const seriales = [...new Set((Array.isArray(body.seriales) ? body.seriales : []).map(normalizar).filter(Boolean))];

    if (!semana) throw boom.badRequest('Falta la semana.');
    if (!booking) throw boom.badRequest('Falta el Booking.');
    if (!codigo) throw boom.badRequest('Falta el contenedor.');
    // Complemento: rechazos y/o seriales a un contenedor ya llenado (sin tocar sus cajas).
    const complemento = Boolean(body.complemento);
    if (complemento && productos.length) throw boom.badRequest('El complemento no recibe cajas.');
    if (complemento && rechazos.length === 0 && seriales.length === 0) throw boom.badRequest('Agrega al menos un rechazo o un serial.');
    if (!complemento && productos.length === 0 && rechazos.length === 0) throw boom.badRequest('Agrega al menos una caja recibida o un rechazo.');
    productos.forEach((p, i) => {
      if (!p.productor || !p.producto || !(Number(p.cajas) > 0)) throw boom.badRequest(`Caja recibida ${i + 1}: falta productor, producto o cajas.`);
    });
    rechazos.forEach((r, i) => {
      if (!r.producto || !r.motivo || !(Number(r.cajas) > 0)) throw boom.badRequest(`Rechazo ${i + 1}: falta producto, motivo o cajas.`);
    });

    const registro = previo || await db.llenado_puerto.create({
      uuid, username: user.username, estado: 'procesando', contenedor: codigo, booking, payload: JSON.stringify(body),
    });
    if (previo) await previo.update({ estado: 'procesando', payload: JSON.stringify(body) });

    const avisos = [];
    try {
      const semanaFila = await db.semanas.findOne({ where: { consecutivo: semana }, attributes: ['id'], raw: true });
      if (!semanaFila) throw boom.badRequest(`La semana ${semana} no existe.`);
      const embarque = await db.Embarque.findOne({
        where: { id_semana: semanaFila.id, [Op.or]: [{ bl: booking }, { booking }] },
        attributes: ['id'],
        raw: true,
      });
      if (!embarque) throw boom.badRequest(`El Booking ${booking} no existe en la semana ${semana}.`);

      // 1. Contenedor
      let linea = await this.buscarLineaContenedor(codigo);
      let contenedorCreado = false;
      if (!linea && complemento) throw boom.badRequest(`El contenedor ${codigo} no existe.`);
      if (!linea) {
        if (!FORMATO_CONTENEDOR.test(codigo)) throw boom.badRequest('El contenedor debe tener el formato ABCD1234567 (4 letras y 7 numeros).');
        if (!body.crearContenedor) throw boom.badRequest(`El contenedor ${codigo} no existe. Marca "crear contenedor" para crearlo.`);
        const ahora = new Date().toTimeString().slice(0, 8);
        const res = await this.seguridadService.crearInspeccionVacio({
          fecha,
          contenedor: codigo,
          observaciones: 'Contenedor creado desde la app de Puerto (llenado de contenedor)',
          seriales: [],
          semana,
          hora_inicio: ahora,
          hora_fin: ahora,
          agente: [user.nombre, user.apellido].filter(Boolean).join(' ').trim() || user.username || 'App Puerto',
          zona: 'Inspeccion vacio',
        }, user);
        const idListado = res?.data?.listado?.id;
        linea = idListado ? await db.Listado.findByPk(idListado) : await this.buscarLineaContenedor(codigo);
        if (!linea) throw boom.badRequest('No fue posible crear el contenedor.');
        contenedorCreado = true;
      }

      // 2 y 3. Cajas recibidas y rechazos (transaccion)
      const historial = [];
      const idsListado = [];
      const transaction = await db.sequelize.transaction();
      let rechazosCreados = [];
      try {
        const base = (await db.Listado.findByPk(linea.id, { include: [db.Contenedor], transaction })).toJSON();
        for (let i = 0; i < productos.length; i += 1) {
          const p = productos[i];
          const cambios = {
            fecha,
            id_embarque: embarque.id,
            id_contenedor: linea.id_contenedor,
            id_lugar_de_llenado: Number(p.productor),
            id_producto: Number(p.producto),
            cajas_unidades: Number(p.cajas),
            habilitado: true,
          };
          let id = linea.id;
          let anterior = base;
          if (i > 0) {
            const { id: _omitir, Contenedor: _c, createdAt: _ca, updatedAt: _ua, ...copia } = base;
            const nueva = await db.Listado.create(copia, { transaction });
            id = nueva.id;
            anterior = { ...copia, id };
          }
          await db.Listado.update(cambios, { where: { id }, transaction });
          idsListado.push(id);
          historial.push({ id, anterior, nuevo: { ...anterior, ...cambios }, contenedor: base.Contenedor?.contenedor || codigo });
        }
        for (const r of rechazos) {
          rechazosCreados.push(await db.Rechazo.create({
            id_producto: Number(r.producto),
            id_motivo_de_rechazo: Number(r.motivo),
            cantidad: Number(r.cajas),
            serial_palet: r.pallet || null,
            cod_productor: r.cod_productor || null,
            id_contenedor: linea.id_contenedor,
            id_usuario: user.id,
            fecha_rechazo: fecha,
            origen: 'llenado',
          }, { transaction }));
        }
        await transaction.commit();
      } catch (e) {
        await transaction.rollback();
        rechazosCreados = [];
        throw e;
      }

      // Historial del Listado y aviso a Corbana de los rechazos (como hacen los servicios normales).
      for (const h of historial) {
        await this.listadoService.registrarHistorialListado({
          listado_id: h.id,
          accion: 'editado',
          usuario: user.username,
          datosAnteriores: h.anterior,
          datosNuevos: h.nuevo,
          contenedorCodigo: h.contenedor,
        }).catch(() => {});
      }
      if (rechazosCreados.length) {
        this.rechazoService._obtenerSemanaRechazo(rechazosCreados[0])
          .then((s) => this.rechazoService._avisarCorbanaRechazos(s))
          .catch(() => {});
      }

      // 4. Seriales del kit (si falla, el llenado ya quedo guardado: se informa como aviso)
      let serialesUsados = [];
      if (seriales.length) {
        const disponibles = await db.serial_de_articulos.findAll({
          where: { bag_pack: { [Op.in]: seriales }, available: true },
          attributes: ['bag_pack'],
          raw: true,
        });
        const encontrados = new Set(disponibles.map((s) => normalizar(s.bag_pack)));
        const noEncontrados = seriales.filter((s) => !encontrados.has(s));
        if (noEncontrados.length) avisos.push(`Seriales no encontrados o ya usados: ${noEncontrados.join(', ')}.`);
        const usar = seriales.filter((s) => encontrados.has(s));
        if (usar.length) {
          try {
            const motivo = await db.MotivoDeUso.findOne({ where: { motivo_de_uso: MOTIVO_LLENADO }, raw: true });
            await this.seguridadService.usarSeriales({
              formulario: { bolsa: usar, fecha, semana, contenedorId: linea.id_contenedor, id_usuario: user.id },
              motivo_de_uso: motivo || undefined,
            }, user);
            serialesUsados = usar;
          } catch (e) {
            avisos.push(`No se pudo dar salida a los seriales: ${e?.output?.payload?.message || e.message}`);
          }
        }
      }

      const resultado = {
        ok: true,
        uuid,
        id_listado: idsListado[0] || linea.id,
        ids_listado: idsListado,
        id_contenedor: linea.id_contenedor,
        contenedor: codigo,
        contenedorCreado,
        rechazos: rechazosCreados.length,
        serialesUsados,
        avisos,
      };
      await registro.update({ estado: 'ok', id_listado: resultado.id_listado, resultado: JSON.stringify(resultado) });
      return resultado;
    } catch (error) {
      const mensaje = error?.output?.payload?.message || error.message || 'Error al registrar el llenado';
      await registro.update({ estado: 'error', resultado: JSON.stringify({ ok: false, mensaje }) }).catch(() => {});
      throw error.isBoom ? error : boom.badRequest(mensaje);
    }
  }

  // Estado de varios llenados (la app pregunta por los que envio).
  async estado(uuids = []) {
    const lista = (Array.isArray(uuids) ? uuids : []).map(String).filter(Boolean).slice(0, 200);
    if (!lista.length) return [];
    const filas = await db.llenado_puerto.findAll({ where: { uuid: { [Op.in]: lista } }, raw: true });
    return filas.map((f) => ({ uuid: f.uuid, estado: f.estado, resultado: parseJSON(f.resultado, null) }));
  }
}

module.exports = LlenadoPuertoService;
