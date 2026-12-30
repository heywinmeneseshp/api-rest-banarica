const boom = require('@hapi/boom');
const TermografoTiposService = require('./termografoTipos.service');
const termografoTipos = new TermografoTiposService();
const db = require('../../models');
const { Op, where, json } = require('sequelize');
const serial_de_articulos = require('../../models/serial_de_articulos');
const { ROLES, normalizeRole } = require('../../middlewares/auth.handler');
const StockService = require('../stock.service');
const MovimientoService = require('../movimientos.service');
const HistorialMovimientosServiceService = require('../historialMovimientos.service');
const EmailService = require('../email.service');
const { registrarHistorialListado } = require('../logistica/listadoHistorial.helper');
const stockService = new StockService();
const historialMovimientoService = new HistorialMovimientosServiceService();
const movimientoService = new MovimientoService();
const emailService = new EmailService();

// Recepcion de seriales: campos que se sobrescriben cuando el serial ya existe.
const CAMPOS_SOBRESCRITURA = ['cons_producto', 'cons_almacen', 'bag_pack', 's_pack', 'm_pack', 'l_pack'];
const normalizarCampoSerial = (v) => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' || t === 'null' ? null : t;
};
// Diferencias entre el serial guardado y la fila del archivo (solo campos que el archivo trae).
const diferenciasSerial = (actual, nuevo) => CAMPOS_SOBRESCRITURA.map((campo) => {
  const n = normalizarCampoSerial(nuevo[campo]);
  if (n === null) return null;
  const a = normalizarCampoSerial(actual[campo]);
  return a === n ? null : { campo, anterior: a, nuevo: n };
}).filter(Boolean);
const INSPECCION_LLENO_ALERT_MODULE = 'Inspeccion_lleno_alertas';


class SeguridadService {
  async resolveUserId(userRef, transaction = null) {
    if (userRef === null || userRef === undefined || userRef === '') {
      return null;
    }

    if (typeof userRef === 'number' || /^\d+$/.test(String(userRef))) {
      return Number(userRef);
    }

    const user = await db.usuarios.findOne({
      where: { username: String(userRef).trim() },
      transaction,
    });

    return user?.id || null;
  }

  async resolveMotivoDeUsoId(motivoRef, transaction = null) {
    if (motivoRef === null || motivoRef === undefined || motivoRef === '') {
      return null;
    }

    if (typeof motivoRef === 'number' || /^\d+$/.test(String(motivoRef))) {
      return Number(motivoRef);
    }

    const motivo = await db.MotivoDeUso.findOne({
      where: { consecutivo: String(motivoRef).trim() },
      transaction,
    });

    return motivo?.id || null;
  }

  async normalizeSerialAssignmentFields(body = {}, transaction = null) {
    const normalized = { ...body };

    if (Object.prototype.hasOwnProperty.call(normalized, 'id_usuario')) {
      normalized.id_usuario = await this.resolveUserId(normalized.id_usuario, transaction);
    }

    if (Object.prototype.hasOwnProperty.call(normalized, 'id_motivo_de_uso')) {
      normalized.id_motivo_de_uso = await this.resolveMotivoDeUsoId(normalized.id_motivo_de_uso, transaction);
    }

    if (Object.prototype.hasOwnProperty.call(normalized, 'cons_movimiento')) {
      normalized.cons_movimiento = normalized.cons_movimiento
        ? String(normalized.cons_movimiento).trim()
        : null;
    }

    return normalized;
  }

  parseConfigDetails(detalles, fallback = {}) {
    if (!detalles) return fallback;
    if (typeof detalles === 'object') return detalles;

    try {
      return JSON.parse(detalles);
    } catch (error) {
      return fallback;
    }
  }

  async hasConfiguredButton(user, buttonName) {
    const normalizedRole = normalizeRole(user && user.id_rol);

    if (normalizedRole === ROLES.SUPER_ADMIN) {
      return true;
    }

    if (normalizedRole !== ROLES.OPERADOR || !user || !user.username) {
      return false;
    }

    const config = await db.configuracion.findOne({ where: { modulo: user.username } });
    const details = this.parseConfigDetails(config && config.detalles, {});
    const buttons = Array.isArray(details && details.botones) ? details.botones : [];

    return buttons.includes(buttonName);
  }

  async canCorrectSerials(user) {
    return this.hasConfiguredButton(user, 'disponibles_corregir_serial');
  }

  async canCorrectInspectedContainer(user) {
    return this.hasConfiguredButton(user, 'inspeccionados_corregir_contenedor');
  }

  async canBulkUploadEmptyInspection(user) {
    return this.hasConfiguredButton(user, 'inspeccion_vacio_cargue_masivo');
  }

  async canApproveFullInspection(user) {
    return normalizeRole(user && user.id_rol) === ROLES.SUPER_ADMIN;
  }

  async getFullInspectionAlertRecipients() {
    const config = await db.configuracion.findOne({
      where: { modulo: INSPECCION_LLENO_ALERT_MODULE }
    });
    const details = this.parseConfigDetails(config && config.detalles, {});
    return String(details && details.correos_alerta ? details.correos_alerta : '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  buildPendingFullInspectionEmail(formulario, user, previousFullInspectionCount) {
    const contenedor = String(formulario && formulario.contenedor ? formulario.contenedor : '').trim();
    const fecha = String(formulario && formulario.fecha ? formulario.fecha : '').trim();
    const agente = String(formulario && formulario.agente ? formulario.agente : '').trim();
    const zona = String(formulario && formulario.zona ? formulario.zona : '').trim();
    const usuario = String(user && user.username ? user.username : 'Usuario no identificado').trim();
    const numeroInspeccion = previousFullInspectionCount + 1;

    return {
      asunto: 'InspecciÃ³n lleno pendiente por aprobaciÃ³n',
      cuerpo: `
        <h3>InspecciÃ³n lleno pendiente por aprobaciÃ³n</h3>
        <p>Se registrÃ³ una inspecciÃ³n lleno que requiere autorizaciÃ³n de Super administrador.</p>
        <ul>
          <li><strong>Contenedor:</strong> ${contenedor || 'N/A'}</li>
          <li><strong>Fecha de inspecciÃ³n:</strong> ${fecha || 'N/A'}</li>
          <li><strong>NÃºmero de inspecciÃ³n:</strong> ${numeroInspeccion}</li>
          <li><strong>Agente:</strong> ${agente || 'N/A'}</li>
          <li><strong>Zona:</strong> ${zona || 'N/A'}</li>
          <li><strong>Registrada por:</strong> ${usuario}</li>
        </ul>
        <p>Por favor revise la inspecciÃ³n en el mÃ³dulo de Inspeccionados.</p>
      `
    };
  }

  async notifyPendingFullInspectionApproval(formulario, user, previousFullInspectionCount) {
    try {
      const destinatarios = await this.getFullInspectionAlertRecipients();
      if (destinatarios.length === 0) {
        return;
      }

      const emailPayload = this.buildPendingFullInspectionEmail(
        formulario,
        user,
        previousFullInspectionCount
      );

      await emailService.send({
        destinatario: destinatarios.join(','),
        asunto: emailPayload.asunto,
        cuerpo: emailPayload.cuerpo
      });
    } catch (error) {
      console.error('No fue posible enviar la alerta por correo de inspecciÃ³n lleno pendiente:', error);
    }
  }

  buildInspectionObservation(observaciones, consMovimiento) {
    const base = String(observaciones || '').trim();
    const marker = `[MOVIMIENTO:${consMovimiento}]`;
    return base ? `${base}\n${marker}` : marker;
  }

  extractInspectionMovement(observaciones = '') {
    const match = String(observaciones || '').match(/\[MOVIMIENTO:([^\]]+)\]/);
    return match ? match[1].trim() : null;
  }

  getInspectionMovementReference(inspeccion) {
    if (!inspeccion) {
      return null;
    }

    return inspeccion.cons_movimiento || this.extractInspectionMovement(inspeccion.observaciones);
  }

  extractVisibleObservation(observaciones = '') {
    return String(observaciones || '').replace(/\s*\[MOVIMIENTO:[^\]]+\]\s*/g, ' ').trim();
  }

  getEmptyInspectionRowValue(row = {}, candidates = []) {
    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined) continue;
      const value = row[candidate];
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        return String(value).trim();
      }
    }

    return '';
  }

  normalizeEmptyInspectionDate(value) {
    const rawValue = String(value || '').trim();
    if (!rawValue) {
      throw boom.badRequest('Debes indicar la fecha de la inspeccion.');
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) {
      return rawValue;
    }

    const parsedDate = new Date(rawValue);
    if (Number.isNaN(parsedDate.getTime())) {
      throw boom.badRequest('La fecha ' + rawValue + ' no es valida.');
    }

    return parsedDate.toISOString().slice(0, 10);
  }

  async ensureEmptyInspectionDefaults(transaction) {
    const defaults = {
      destino: { pais: 'Predeterminado', cod: 'PRE', habilitado: true },
      naviera: { cod: 'PRE', habilitado: true },
      buque: { habilitado: true },
      cliente: {
        razon_social: 'Predeterminado',
        nit: 999999999,
        domicilio: 'Calle predeterminada',
        telefono: 3000000000,
        email: 'predeterminado@default.ex',
        activo: true,
        pais: 'Predeterminado'
      },
      semana: { semana: 0, anho: 2000 },
      embarque: {
        viaje: 'N/A', anuncio: 'N/A', sae: 'N/A', booking: 'N/A', bl: 'N/A',
        fecha_zarpe: '2024-01-01 00:00:00', fecha_arribo: '2024-01-01 00:00:00',
        observaciones: '', habilitado: true
      },
      producto: { nombre: 'Predeterminado', isBlock: false },
      almacen: { nombre: 'Predeterminado', isBlock: false }
    };

    const [destino] = await db.Destino.findOrCreate({
      where: { destino: 'Predeterminado' },
      defaults: defaults.destino,
      transaction
    });
    const [naviera] = await db.Naviera.findOrCreate({
      where: { navieras: 'Predeterminado' },
      defaults: defaults.naviera,
      transaction
    });
    const [buque] = await db.Buque.findOrCreate({
      where: { buque: 'Predeterminado', id_naviera: naviera.id },
      defaults: defaults.buque,
      transaction
    });
    const [cliente] = await db.clientes.findOrCreate({
      where: { cod: 'PRE' },
      defaults: defaults.cliente,
      transaction
    });
    const [semana] = await db.semanas.findOrCreate({
      where: { consecutivo: 'S00-2000' },
      defaults: defaults.semana,
      transaction
    });
    const [combo] = await db.combos.findOrCreate({
      where: { consecutivo: 'PRE' },
      defaults: defaults.producto,
      transaction
    });
    const [almacen] = await db.almacenes.findOrCreate({
      where: { consecutivo: 'PRE' },
      defaults: defaults.almacen,
      transaction
    });
    const [embarque] = await db.Embarque.findOrCreate({
      where: { booking: 'N/A' },
      defaults: {
        ...defaults.embarque,
        id_semana: semana.id,
        id_cliente: cliente.id,
        id_destino: destino.id,
        id_naviera: naviera.id,
        id_buque: buque.id
      },
      transaction
    });

    return { embarque, combo, almacen };
  }

  async createEmptyInspectionMassiveRow(payload, user) {
    const transaction = await db.sequelize.transaction();

    try {
      const {
        semana,
        fecha,
        contenedor,
        seriales,
        observaciones,
        agente,
        hora_inicio,
        hora_fin,
        zona
      } = payload;
      const normalizedSerials = (Array.isArray(seriales) ? seriales : [])
        .map((item) => String(item || '').trim().toUpperCase())
        .filter(Boolean);

      if (!semana || !fecha || !contenedor) {
        throw boom.badRequest('Debes indicar semana, fecha y contenedor para la inspeccion vacio.');
      }


      const duplicates = [...new Set(normalizedSerials.filter((item, index) => normalizedSerials.indexOf(item) !== index))];
      if (duplicates.length > 0) {
        throw boom.conflict('La fila contiene seriales repetidos: ' + duplicates.join(', '));
      }

      const resolvedUserId = user?.id || await this.resolveUserId(user?.username, transaction);

      const { embarque, combo, almacen } = await this.ensureEmptyInspectionDefaults(transaction);

      const [motivoDeUso] = await db.MotivoDeUso.findOrCreate({
        where: { consecutivo: 'INSP01' },
        defaults: { consecutivo: 'INSP01', motivo_de_uso: 'Inspeccion vacio', habilitado: true },
        transaction
      });

      const contenedorRecord = await db.Contenedor.create({
        contenedor,
        habilitado: true
      }, { transaction });

      const serialRecords = normalizedSerials.length > 0
        ? await db.serial_de_articulos.findAll({
          where: {
            bag_pack: { [Op.in]: normalizedSerials },
            available: true
          },
          transaction
        })
        : [];

      if (normalizedSerials.length > 0) {
        const foundBagPacks = serialRecords.map((item) => String(item.bag_pack).trim());
        const missingSerials = normalizedSerials.filter((item) => !foundBagPacks.includes(item));
        if (missingSerials.length > 0) {
          throw boom.badRequest('No se encontraron disponibles todos los seriales requeridos: ' + missingSerials.join(', '));
        }
      }

      const movimiento = await movimientoService.create({
        prefijo: 'EX',
        pendiente: false,
        observaciones,
        cons_semana: semana,
        realizado_por: user && user.username ? user.username : null,
        aprobado_por: user && user.username ? user.username : null,
        vehiculo: 'N/A',
        fecha
      }, transaction);

      const serialesActualizados = await Promise.all(serialRecords.map(async (item) => {
        const payloadSerial = {
          serial: item.serial,
          cons_movimiento: movimiento.dataValues.consecutivo,
          available: false,
          revisado: false,
          id_contenedor: contenedorRecord.id,
          fecha_de_uso: fecha,
          id_motivo_de_uso: motivoDeUso.id,
          id_usuario: resolvedUserId,
          ubicacion_en_contenedor: item.ubicacion_en_contenedor
        };

        const { updatedItem } = await this.actualizarSerial(payloadSerial, transaction);
        return updatedItem || item;
      }));

      const conteoProductos = serialesActualizados.reduce((acc, item) => {
        const producto = item.cons_producto || 'Sin producto';
        acc[producto] = (acc[producto] || 0) + 1;
        return acc;
      }, {});

      await Promise.all(Object.entries(conteoProductos).map(async ([cons_producto, cantidad]) => {
        const articulo = serialesActualizados.find((item) => item.cons_producto === cons_producto);
        if (!articulo) {
          return;
        }

        await stockService.subtractAmounts(articulo.cons_almacen, cons_producto, { cantidad }, transaction);
        await historialMovimientoService.create({
          cons_movimiento: movimiento.dataValues.consecutivo,
          cons_producto,
          cons_almacen_gestor: articulo.cons_almacen,
          cons_almacen_receptor: articulo.cons_almacen,
          cons_lista_movimientos: 'EX',
          tipo_movimiento: 'Salida',
          razon_movimiento: 'Inspeccion vacio',
          cantidad,
          cons_pedido: null
        }, transaction);
      }));

      const listado = await db.Listado.create({
        fecha,
        id_contenedor: contenedorRecord.id,
        transbordado: false,
        habilitado: true,
        id_embarque: embarque.id,
        id_producto: combo.id,
        id_lugar_de_llenado: almacen.id
      }, { transaction });

      const agenteInspeccion = String(
        agente || [user && user.nombre, user && user.apellido].filter(Boolean).join(' ').trim() || (user && user.username) || 'Sistema'
      ).trim();

      const inspeccion = await db.Inspeccion.create({
        id_contenedor: contenedorRecord.id,
        id_usuario: resolvedUserId,
        fecha_inspeccion: fecha,
        hora_inicio: hora_inicio || '00:00:00',
        hora_fin: hora_fin || '00:00:00',
        agente: agenteInspeccion,
        zona: zona || 'Inspeccion vacio',
        observaciones,
        habilitado: true
      }, { transaction });

      await transaction.commit();

      // Se registra fuera de la transaccion: si el historial falla no debe
      // revertir la inspeccion vacio (registrarHistorialListado ya atrapa
      // sus propios errores).
      await registrarHistorialListado({
        listado_id: listado.id,
        accion: 'creado',
        usuario: user?.username || null,
        datosAnteriores: null,
        datosNuevos: listado.toJSON(),
        contenedorCodigo: contenedorRecord.contenedor,
      });

      return { listado, inspeccion, movimiento: movimiento.dataValues.consecutivo, contenedor: contenedorRecord.contenedor };
    } catch (error) {
      try { await transaction.rollback(); } catch {}
      throw error;
    }
  }

  async crearInspeccionVacio(payload, user) {
    const result = await this.createEmptyInspectionMassiveRow(payload, user);

    return {
      message: 'Inspeccion vacio guardada exitosamente.',
      data: result
    };
  }

  async cargarInspeccionVacioMasivo(rows, user) {
    const allowed = await this.canBulkUploadEmptyInspection(user);
    if (!allowed) {
      throw boom.unauthorized('Usted no esta autorizado para realizar el cargue masivo de inspeccion vacio');
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      throw boom.badRequest('No se recibieron filas para procesar.');
    }

    const moduloInsumos = await db.configuracion.findOne({ where: { modulo: 'Insumos_inspeccion_vacio' } });
    const insumosConfig = this.parseConfigDetails(moduloInsumos && moduloInsumos.detalles, []);

    if (!Array.isArray(insumosConfig) || insumosConfig.length === 0) {
      throw boom.badRequest('No hay insumos configurados para la inspeccion vacio.');
    }

    const results = [];

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index] || {};
      const fila = index + 1;
      const semana = this.getEmptyInspectionRowValue(row, ['semana', 'Semana']);
      const contenedor = this.getEmptyInspectionRowValue(row, ['contenedor', 'Contenedor']).toUpperCase();
      const observacionesFila = this.getEmptyInspectionRowValue(row, ['observaciones', 'Observaciones']);

      try {
        if (!semana) {
          throw boom.badRequest('Debes indicar la semana.');
        }

        const fecha = this.normalizeEmptyInspectionDate(this.getEmptyInspectionRowValue(row, ['fecha', 'Fecha']));

        if (!contenedor) {
          throw boom.badRequest('Debes indicar el contenedor.');
        }

        if (!/^[A-Z]{4}\d{7}$/.test(contenedor)) {
          throw boom.badRequest('El contenedor ' + contenedor + ' no cumple con el formato esperado.');
        }

        const seriales = insumosConfig.map((item) => {
          const nombre = String(item && item.name ? item.name : '').trim();
          const nombreCapitalizado = nombre ? nombre.charAt(0).toUpperCase() + nombre.slice(1) : '';
          const valor = this.getEmptyInspectionRowValue(row, [
            item && item.consecutivo,
            nombre,
            nombreCapitalizado,
            item && item.id != null ? String(item.id) : null
          ]);

          if (!valor) {
            throw boom.badRequest('Falta el serial del insumo ' + (nombre || item.consecutivo || item.id) + '.');
          }

          return valor;
        });

        const observaciones = [
          observacionesFila,
          'Registro generado por cargue masivo de inspeccion vacio.'
        ].filter(Boolean).join(' | ');

        const created = await this.createEmptyInspectionMassiveRow({
          semana,
          fecha,
          contenedor,
          seriales,
          observaciones
        }, user);

        results.push({
          fila,
          fecha,
          contenedor,
          error: false,
          message: 'Inspeccion vacio cargada correctamente.',
          cons_movimiento: created.movimiento
        });
      } catch (error) {
        results.push({
          fila,
          fecha: this.getEmptyInspectionRowValue(row, ['fecha', 'Fecha']),
          contenedor,
          error: true,
          message: error.message || 'No fue posible procesar la fila.'
        });
      }
    }

    const exitosas = results.filter((item) => !item.error).length;
    const fallidas = results.length - exitosas;

    return {
      message: 'Carga procesada. Exitosas: ' + exitosas + '. Fallidas: ' + fallidas + '.',
      results
    };
  }


  validateSerialUploadRows(rows = []) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw boom.badRequest('No se recibieron seriales para cargar.');
    }

    const almacenes = [...new Set(rows.map((item) => item?.cons_almacen).filter(Boolean))];
    if (almacenes.length !== 1) {
      throw boom.badRequest('Todos los seriales del archivo deben pertenecer al mismo almacen.');
    }

    const invalidRow = rows.findIndex((item) => !item?.cons_producto || !item?.serial);
    if (invalidRow !== -1) {
      throw boom.badRequest(`La fila ${invalidRow + 1} del archivo no tiene articulo o serial valido.`);
    }

    const repeatedSerials = rows.reduce((acc, item) => {
      acc[item.serial] = (acc[item.serial] || 0) + 1;
      return acc;
    }, {});

    const duplicates = Object.entries(repeatedSerials)
      .filter(([, count]) => count > 1)
      .map(([serial]) => serial);

    if (duplicates.length > 0) {
      throw boom.conflict(`El archivo contiene seriales repetidos: ${duplicates.join(', ')}`);
    }

    return almacenes[0];
  }

  async cargarSeriales({ data, remision, pedido, semana, fecha, observaciones, username, cons_movimiento, sobrescribir, tipoTermografoId }) {
    const consAlmacen = this.validateSerialUploadRows(data);
    // Los termografos deben llegar con su tipo (USB, Radio Frecuencia, ...): si falta, no se carga nada.
    const tiposTermografo = await termografoTipos.tiposDeCarga(data, tipoTermografoId);
    // La columna tipo_termografo no es del serial.
    data = data.map(({ tipo_termografo, ...fila }) => fila); // eslint-disable-line no-unused-vars

    const batchSize = 500; // TamaÃƒÂ±o del lote
    const t = await db.sequelize.transaction();

    try {
      // Si ya existe un movimiento (lote posterior de un mismo archivo grande dividido
      // automaticamente por el frontend), se reutiliza en vez de crear uno nuevo.
      let consecutivoMovimiento = cons_movimiento;

      if (!consecutivoMovimiento) {
        const dataMovimiento = {
          prefijo: "RC", remision: remision, pendiente: false, observaciones: observaciones, cons_semana: semana,
          realizado_por: username, aprobado_por: username, vehiculo: null, fecha: fecha
        };
        const movimiento = await movimientoService.create(dataMovimiento, t);
        consecutivoMovimiento = movimiento.dataValues.consecutivo;
      }

      // Seriales del archivo que YA existen: solo se sobrescriben si el usuario lo confirmo (con
      // motivo y observaciones); si no, se rechaza la carga indicando cuales son.
      const nombresSeriales = data.map((item) => String(item.serial).trim());
      const existentes = [];
      for (let i = 0; i < nombresSeriales.length; i += 1000) {
        const encontrados = await db.serial_de_articulos.findAll({
          where: { serial: { [Op.in]: nombresSeriales.slice(i, i + 1000) } },
          transaction: t,
        });
        existentes.push(...encontrados);
      }
      const existentePorSerial = new Map(existentes.map((e) => [e.serial, e]));

      const motivo = String(sobrescribir?.motivo || '').trim();
      const observacionesSobrescritura = String(sobrescribir?.observaciones || '').trim();
      if (existentes.length > 0) {
        if (!sobrescribir) {
          const muestra = existentes.slice(0, 20).map((e) => e.serial).join(', ');
          throw boom.conflict(`Seriales existentes: ${existentes.length} serial(es) del archivo ya existen y deben confirmarse para sobrescribirse (${muestra}${existentes.length > 20 ? '...' : ''}).`);
        }
        if (motivo.length < 3 || observacionesSobrescritura.length < 3) {
          throw boom.badRequest('Para sobrescribir seriales existentes se requiere el motivo y las observaciones.');
        }
      }

      const filasNuevas = data.filter((item) => !existentePorSerial.has(String(item.serial).trim()));
      const filasExistentes = data.filter((item) => existentePorSerial.has(String(item.serial).trim()));

      // Cada serial NUEVO queda etiquetado con su movimiento, para poder revertir el archivo
      // completo (todos los lotes ya cargados) si un lote posterior falla.
      const dataConMovimiento = filasNuevas.map((item) => ({ ...item, cons_movimiento: consecutivoMovimiento }));

      for (let i = 0; i < dataConMovimiento.length; i += batchSize) {
        const batch = dataConMovimiento.slice(i, i + batchSize);
        await db.serial_de_articulos.bulkCreate(batch, { transaction: t });
      }

      // Seriales existentes: se actualizan y cada campo cambiado queda en el historial.
      let sobrescritos = 0;
      let sinCambios = 0;
      for (const fila of filasExistentes) {
        const actual = existentePorSerial.get(String(fila.serial).trim());
        const diferencias = diferenciasSerial(actual, fila);
        if (diferencias.length === 0) { sinCambios += 1; continue; }
        const usado = actual.available === false || Boolean(actual.id_contenedor);
        await db.serial_historial.bulkCreate(diferencias.map((d) => ({
          id_serial: actual.id,
          serial: actual.serial,
          campo: d.campo,
          valor_anterior: d.anterior,
          valor_nuevo: d.nuevo,
          usado,
          motivo,
          observaciones: observacionesSobrescritura,
          cons_movimiento: consecutivoMovimiento,
          usuario: username || null,
        })), { transaction: t });
        const cambios = {};
        diferencias.forEach((d) => { cambios[d.campo] = d.nuevo; });
        await db.serial_de_articulos.update(cambios, { where: { id: actual.id }, transaction: t });
        sobrescritos += 1;
      }

      // Stock: por defecto solo se suman los seriales nuevos; el usuario puede elegir sumar todos.
      const filasParaStock = sobrescribir?.stockModo === 'todos' ? data : filasNuevas;
      const countConsProductos = filasParaStock.reduce((acc, item) => {
        acc[item.cons_producto] = (acc[item.cons_producto] || 0) + 1;
        return acc;
      }, {});

      for (const key in countConsProductos) {
        if (Object.prototype.hasOwnProperty.call(countConsProductos, key)) {
          const cons_producto = key;
          const cantidad = countConsProductos[key];
          await stockService.addAmounts(consAlmacen, cons_producto, { cantidad: cantidad }, t)
          const dataHistorial = {
            cons_movimiento: consecutivoMovimiento,
            cons_producto: cons_producto,
            cons_almacen_gestor: consAlmacen,
            cons_almacen_receptor: consAlmacen,
            cons_lista_movimientos: "RC",
            tipo_movimiento: "Entrada",
            razon_movimiento: null,
            cantidad: cantidad,
            cons_pedido: pedido || null,
          }
          await historialMovimientoService.create(dataHistorial, t);
        };
      }

      await termografoTipos.guardarTiposDeCarga(tiposTermografo, username, t);

      await t.commit();
      return {
        bool: true,
        message: sobrescritos || sinCambios
          ? `Datos cargados: ${filasNuevas.length} nuevo(s), ${sobrescritos} sobrescrito(s) y ${sinCambios} existente(s) sin cambios.`
          : 'Datos cargados exitosamente',
        cons_movimiento: consecutivoMovimiento,
        total_seriales: data.length,
        nuevos: filasNuevas.length,
        sobrescritos,
        sin_cambios: sinCambios,
      };
    } catch (e) {
      await t.rollback();
      if (e.isBoom) throw e;

      // Si es error de duplicados
      if (e.original && e.original.code === 'ER_DUP_ENTRY') {
        // Extraer el valor duplicado del mensaje de error
        const duplicatedValue = e.original.sqlMessage.match(/'([^']+)'/)[1];

        // Buscar todos los duplicados en los datos que intentamos insertar
        const allSerials = data.map(item => item.serial); // Asume que el campo se llama 'serial'
        const duplicateSerials = allSerials.filter(serial =>
          serial === duplicatedValue || // El que causÃƒÂ³ el error
          allSerials.indexOf(serial) !== allSerials.lastIndexOf(serial) // Otros duplicados en el lote
        );

        // Eliminar duplicados del array para mostrar lista ÃƒÂºnica
        const uniqueDuplicates = [...new Set(duplicateSerials)];


        throw new boom.conflict(`Seriales duplicados detectados: ${e.original.sqlMessage}`);
      }


      throw boom.badRequest(e.message || e.original?.sqlMessage || 'Error al cargar los datos.');
    }
  }

  // Pone el stock de los articulos de Seguridad con serial igual a la cantidad de seriales DISPONIBLES
  // (available = true) de cada almacen. Se hace con una sola consulta agrupada (no una por articulo).
  // Los articulos sin serial (cuyo stock no sale de seriales) no se tocan.
  async sincronizarStockDisponible({ almacenes = [], productos = [], username = null, origen = 'Ajuste con seriales disponibles' } = {}) {
    const filtroAlm = almacenes.length ? 'AND s.cons_almacen IN (:almacenes)' : '';
    const filtroProd = productos.length ? 'AND s.cons_producto IN (:productos)' : '';
    const filas = await db.sequelize.query(`
      SELECT s.id, s.cons_almacen, s.cons_producto, s.cantidad, COALESCE(d.disponibles, 0) AS disponibles
      FROM stocks s
      JOIN productos p ON p.consecutivo = s.cons_producto AND p.serial = 1
      JOIN categorias c ON c.consecutivo = p.cons_categoria AND c.nombre = 'Seguridad'
      LEFT JOIN (
        SELECT cons_almacen, cons_producto, COUNT(*) AS disponibles
        FROM serial_de_articulos WHERE available = 1
        GROUP BY cons_almacen, cons_producto
      ) d ON d.cons_almacen = s.cons_almacen AND d.cons_producto = s.cons_producto
      WHERE 1 = 1 ${filtroAlm} ${filtroProd}
    `, { replacements: { almacenes, productos }, type: db.sequelize.QueryTypes.SELECT });

    const cambios = filas.filter((f) => Number(f.cantidad) !== Number(f.disponibles));
    if (cambios.length > 0) {
      const t = await db.sequelize.transaction();
      try {
        for (const c of cambios) {
          await db.sequelize.query('UPDATE stocks SET cantidad = :cantidad, updatedAt = NOW() WHERE id = :id',
            { replacements: { cantidad: Number(c.disponibles), id: c.id }, transaction: t });
          // Rastro del ajuste: quien, cuando y cuanto habia antes.
          await db.sequelize.query(
            'INSERT INTO stock_ajustes (cons_almacen, cons_producto, anterior, nuevo, origen, username, createdAt, updatedAt) VALUES (:alm, :prod, :ant, :nuevo, :origen, :username, NOW(), NOW())',
            { replacements: { alm: c.cons_almacen, prod: c.cons_producto, ant: Number(c.cantidad), nuevo: Number(c.disponibles), origen, username }, transaction: t },
          );
        }
        await t.commit();
      } catch (e) {
        await t.rollback();
        throw boom.badRequest(e.message || 'No fue posible actualizar el stock.');
      }
    }

    return {
      revisados: filas.length,
      actualizados: cambios.length,
      cambios: cambios.map((c) => ({
        cons_almacen: c.cons_almacen,
        cons_producto: c.cons_producto,
        anterior: Number(c.cantidad),
        nuevo: Number(c.disponibles),
      })),
    };
  }

  // Compara el archivo con los seriales ya guardados SIN escribir nada: devuelve los que existen,
  // si ya fueron usados (contenedor) y que campos cambiarian.
  async verificarSeriales({ data }) {
    this.validateSerialUploadRows(data);
    const porSerial = new Map(data.map((r) => [String(r.serial).trim(), r]));
    const nombres = [...porSerial.keys()];
    const filas = [];
    for (let i = 0; i < nombres.length; i += 1000) {
      filas.push(...await db.serial_de_articulos.findAll({
        where: { serial: { [Op.in]: nombres.slice(i, i + 1000) } }, raw: true,
      }));
    }
    const idsContenedor = [...new Set(filas.map((f) => f.id_contenedor).filter(Boolean))];
    const contenedores = idsContenedor.length
      ? await db.Contenedor.findAll({ where: { id: { [Op.in]: idsContenedor } }, attributes: ['id', 'contenedor'], raw: true })
      : [];
    const nombreContenedor = new Map(contenedores.map((c) => [c.id, c.contenedor]));

    const existentes = filas.map((f) => {
      const cambios = diferenciasSerial(f, porSerial.get(f.serial) || {});
      return {
        serial: f.serial,
        usado: f.available === false || Boolean(f.id_contenedor),
        contenedor: nombreContenedor.get(f.id_contenedor) || null,
        cambios,
        sinCambios: cambios.length === 0,
      };
    });
    return {
      total: data.length,
      nuevos: data.length - existentes.length,
      existentes,
      conCambios: existentes.filter((e) => !e.sinCambios).length,
      usados: existentes.filter((e) => e.usado).length,
    };
  }

  // Historial de sobrescrituras de un serial (o de un movimiento de recepcion).
  async historialSerial({ serial, cons_movimiento }) {
    const where = {};
    if (serial) where.serial = serial;
    if (cons_movimiento) where.cons_movimiento = cons_movimiento;
    if (!serial && !cons_movimiento) throw boom.badRequest('Indica el serial o el movimiento.');
    return db.serial_historial.findAll({ where, order: [['createdAt', 'DESC'], ['id', 'DESC']], limit: 2000, raw: true });
  }

  // Revierte por completo un movimiento de recepcion (todos los lotes ya cargados bajo ese
  // consecutivo): elimina los seriales, revierte el stock sumado y elimina el historial y el
  // movimiento. Se usa cuando un archivo grande falla a mitad de la carga, para que el
  // resultado final sea todo o nada, sin importar cuantos lotes hayan alcanzado a subirse.
  async deshacerCargaSeriales(cons_movimiento) {
    if (!cons_movimiento) {
      throw boom.badRequest('Falta el consecutivo del movimiento a revertir.');
    }

    const t = await db.sequelize.transaction();

    try {
      const seriales = await db.serial_de_articulos.findAll({
        where: { cons_movimiento },
        transaction: t,
      });

      // 1) Restaurar los seriales que se sobrescribieron en este movimiento (y borrar ese historial).
      const cambios = await db.serial_historial.findAll({ where: { cons_movimiento }, transaction: t });
      for (const c of cambios) {
        await db.serial_de_articulos.update({ [c.campo]: c.valor_anterior }, { where: { id: c.id_serial }, transaction: t });
      }
      if (cambios.length > 0) {
        await db.serial_historial.destroy({ where: { cons_movimiento }, transaction: t });
      }

      // 2) Eliminar los seriales nuevos de este movimiento y revertir el stock que se sumo
      //    (segun lo registrado en el historial del movimiento).
      const sumados = await db.historial_movimientos.findAll({ where: { cons_movimiento }, transaction: t });
      const consAlmacen = seriales[0]?.cons_almacen;

      if (seriales.length > 0) {
        await db.serial_de_articulos.destroy({ where: { cons_movimiento }, transaction: t });
      }

      if (sumados.length > 0) {
        for (const h of sumados) {
          await stockService.subtractAmounts(h.cons_almacen_gestor, h.cons_producto, { cantidad: h.cantidad }, t);
        }
      } else if (consAlmacen) {
        const countConsProductos = seriales.reduce((acc, item) => {
          acc[item.cons_producto] = (acc[item.cons_producto] || 0) + 1;
          return acc;
        }, {});
        for (const cons_producto of Object.keys(countConsProductos)) {
          await stockService.subtractAmounts(consAlmacen, cons_producto, { cantidad: countConsProductos[cons_producto] }, t);
        }
      }

      await db.historial_movimientos.destroy({ where: { cons_movimiento }, transaction: t });
      await db.movimientos.destroy({ where: { consecutivo: cons_movimiento }, transaction: t });

      await t.commit();
      return {
        bool: true,
        message: `Se revirtio el movimiento ${cons_movimiento}. ${seriales.length} serial(es) eliminado(s).`,
        seriales_eliminados: seriales.length,
      };
    } catch (e) {
      await t.rollback();
      throw boom.badRequest(e.message || 'Error al revertir el movimiento.');
    }
  }


  async actualizarSeriales(data, user = null) {

    const batchSize = 100; // TamaÃ±o del lote, ajustable segÃºn tus necesidades
    const t = await db.sequelize.transaction();

    try {
      const resolvedUserId = await this.resolveUserId(user?.username, null);

      // Dividir los datos en lotes y procesar cada lote
      for (let i = 0; i < data.length; i += batchSize) {
        const batch = data.slice(i, i + batchSize);

        // Obtener todos los seriales en el lote actual
        const seriales = batch.map(item => item.serial);
        const existingRecords = await db.serial_de_articulos.findAll({
          where: { serial: seriales },
          transaction: t
        });

        // Crear un mapa para bÃƒÂºsquedas rÃƒÂ¡pidas
        const existingMap = new Map(existingRecords.map(record => [record.serial, record]));

        // Dividir los datos en actualizaciones e inserciones
        const updates = [];
        const creations = [];

        for (const item of batch) {
          if (existingMap.has(item.serial)) {
            updates.push(db.serial_de_articulos.update(item, {
              where: { serial: item.serial },
              transaction: t
            }));
          } else {
            creations.push(db.serial_de_articulos.create({
              cons_producto: item.cons_producto,
              serial: item.serial,
              bag_pack: 'null',
              s_pack: 'null',
              m_pack: 'null',
              l_pack: 'null',
              cons_almacen: item.cons_almacen,
              cons_movimiento: item?.cons_movimiento,
              available: false
            }, { transaction: t }));
          }
        }

        // Ejecutar todas las actualizaciones e inserciones en paralelo
        await Promise.all([...updates, ...creations]);
      }

      await t.commit();
      return { message: "Datos cargados con ÃƒÂ©xito" };
    } catch (error) {
      await t.rollback();
      throw new Error("Error al actualizar los datos: " + error.message);
    }
  }


  async encontrarUnserial(data) {
    const producto = data?.producto
    let include = []
    if (producto) include = [{
      model: db.productos,
      as: "producto",
      where: producto
    }]
    delete data.producto
    const seriales = await db.serial_de_articulos.findAll({
      where: data,
      include: include
    })

    // Un serial "no disponible" por estar reservado en un traslado que
    // todavia no fue aceptado (estado Pendiente) no es un uso real todavia
    // -- se anota el estado del traslado para que el caller (ej. validacion
    // de "seriales ya usados" en Inspeccion vacio) no lo trate como bloqueo.
    const movimientosTraslado = [...new Set(
      seriales.map((s) => s.cons_movimiento).filter((c) => c && c.startsWith('TR-'))
    )];
    if (movimientosTraslado.length === 0) {
      return seriales
    }

    const traslados = await db.traslados.findAll({
      where: { consecutivo: { [Op.in]: movimientosTraslado } },
      attributes: ['consecutivo', 'estado'],
      raw: true,
    });
    const estadoPorConsecutivo = new Map(traslados.map((t) => [t.consecutivo, t.estado]));

    return seriales.map((s) => {
      const json = s.toJSON();
      if (json.cons_movimiento && estadoPorConsecutivo.has(json.cons_movimiento)) {
        json.traslado_estado = estadoPorConsecutivo.get(json.cons_movimiento);
      }
      return json;
    })
  }


  async listarSeriales(pagination, body = {}) {

    const {
      cons_producto, serial, bag_pack, s_pack, m_pack, l_pack,
      cons_almacen, available, id_contenedor, id_motivo_de_uso, cons_movimiento, contenedor, dado_de_baja, seriales, campoSeriales
    } = body;

    // 1. ConstrucciÃƒÂ³n dinÃƒÂ¡mica de filtros para mejorar el rendimiento de la DB
    const filters = {};

    if (cons_producto) filters.cons_producto = cons_producto;
    if (serial) filters.serial = { [Op.like]: `%${serial}%` };
    if (bag_pack) filters.bag_pack = { [Op.like]: `%${bag_pack}%` };
    if (s_pack) filters.s_pack = { [Op.like]: `%${s_pack}%` };
    if (m_pack) filters.m_pack = { [Op.like]: `%${m_pack}%` };
    if (l_pack) filters.l_pack = { [Op.like]: `%${l_pack}%` };
    if (id_contenedor) filters.id_contenedor = id_contenedor;
    if (id_motivo_de_uso) filters.id_motivo_de_uso = id_motivo_de_uso;
    if (cons_movimiento) filters.cons_movimiento = cons_movimiento;
    // Lista exacta de seriales (agregar varios en transferencias): por serial externo (bag_pack) o interno.
    if (Array.isArray(seriales) && seriales.length) {
      const lista = [...new Set(seriales.map((v) => String(v ?? '').trim()).filter(Boolean))].slice(0, 2000);
      const campo = ['serial', 'bag_pack', 's_pack', 'm_pack', 'l_pack'].includes(campoSeriales) ? campoSeriales : 'bag_pack';
      filters[campo] = { [Op.in]: lista };
    }

    // Manejo de almacenes (Array o String)
    if (cons_almacen) {
      filters.cons_almacen = Array.isArray(cons_almacen)
        ? { [Op.in]: cons_almacen }
        : cons_almacen;
    }

    if (available !== undefined) {
      filters.available = Array.isArray(available)
        ? { [Op.in]: available }
        : available;
    }

    if (dado_de_baja !== undefined) {
      filters.dado_de_baja = dado_de_baja;
    }

    const includeModels = [
      { model: db.productos, as: 'producto' },
      { model: db.usuarios, as: 'usuario' },
      {
        model: db.Contenedor,
        as: 'contenedor',
        ...(contenedor
          ? {
              where: {
                contenedor: { [Op.like]: `%${contenedor}%` }
              },
              required: true
            }
          : {})
      },
      { model: db.MotivoDeUso },
    ];

    // 2. LÃƒÂ³gica de PaginaciÃƒÂ³n Centralizada
    if (pagination) {
      const limit = parseInt(pagination.limit) || 10;
      const page = parseInt(pagination.offset) || 1;
      const offset = (page - 1) * limit;


      // findAndCountAll ejecuta ambas consultas de forma ÃƒÂ³ptima
      const { count, rows } = await db.serial_de_articulos.findAndCountAll({
        where: filters,
        include: includeModels,
        limit: limit,
        offset: offset,
        order: [['updatedAt', 'DESC']],
        distinct: true // Necesario cuando hay includes (JOINs) para contar correctamente
      });

      return { data: rows, total: count };
    }

    // Retorno sin paginaciÃƒÂ³n
    return await db.serial_de_articulos.findAll({
      where: filters,
      include: includeModels,
      order: [['updatedAt', 'DESC']]
    });
  }



  async listarArticulosSeguridad() {
    const productos = await db.productos.findAll({
      include: [{
        model: db.categorias,
        as: 'categoria',
        where: { nombre: "Seguridad" }
      }]
    })

    if (!productos) throw boom.notFound('No existen productos en esta categoria')
    return productos;
  }

  async paginarUsuarios(offset, limit, username) {
    if (!username) username = ""
    let newlimit = parseInt(limit);
    let newoffset = (parseInt(offset) - 1) * newlimit;
    const total = await db.usuarios.count({
      where: {
        username: { [Op.like]: `%${username}%` },
        id_rol: { [Op.in]: [ROLES.OPERADOR, 'Administrador', 'Seguridad', 'Super seguridad'] }
      },
    });
    const result = await db.usuarios.findAll({
      where: {
        username: { [Op.like]: `%${username}%` },
        id_rol: { [Op.in]: [ROLES.OPERADOR, 'Administrador', 'Seguridad', 'Super seguridad'] }
      },
      limit: newlimit,
      offset: newoffset
    });
    return { data: result, total: total };
  }

  async actualizarSerial(body, transaction = null) {
    let t;
    try {
      // Usa la transacciÃƒÂ³n proporcionada o crea una nueva si no se proporciona
      if (!transaction) {
        t = await db.sequelize.transaction();
      } else {
        t = transaction;
      }

      // ObtÃƒÂ©n el registro antes de la actualizaciÃƒÂ³n
      const normalizedBody = await this.normalizeSerialAssignmentFields(body, t);

      const item = await db.serial_de_articulos.findOne({
        where: {
          serial: normalizedBody.serial
        },
        transaction: t
      });

      if (!item) {
        // Si no se encuentra el ÃƒÂ­tem, realiza un rollback si se creÃƒÂ³ una transacciÃƒÂ³n
        if (!transaction) {
          await t.rollback();
        }
        return { affectedRows: 0, updatedItem: null };
      }

      // Realiza la actualizaciÃƒÂ³n
      const [affectedRows] = await db.serial_de_articulos.update(normalizedBody, {
        where: {
          serial: normalizedBody.serial
        },
        transaction: t
      });

      let updatedItem = null;
      if (affectedRows > 0) {
        // Refresca el ÃƒÂ­tem para asegurarte de obtener los datos actualizados
        updatedItem = await item.reload({ transaction: t });
      }

      // Confirma la transacciÃƒÂ³n si se creÃƒÂ³ dentro de esta funciÃƒÂ³n
      if (!transaction) {
        await t.commit();
      }

      return { affectedRows, updatedItem };

    } catch (error) {
      // Realiza un rollback si se creÃƒÂ³ una transacciÃƒÂ³n
      if (t) {
        await t.rollback();
      }
      // Maneja el error
      throw boom.badRequest(error.message || 'Error al actualizar el serial');
    }
  }


  // El kit (bolsa) se da de salida completo, pero solo si por lo menos uno de sus seriales esta en un
  // almacen del usuario. Evita que alguien use un kit que no tiene nada que ver con su almacen.
  // El Super administrador queda exento.
  async validarKitEnAlmacenDelUsuario(kits, user, transaction) {
    if (!user || user.id_rol === 'Super administrador') return;
    const asignados = await db.almacenes_por_usuario.findAll({
      where: { username: user.username, habilitado: true },
      attributes: ['id_almacen'],
      raw: true,
      transaction,
    });
    const propios = new Set(asignados.map((a) => a.id_almacen));
    const hayUnoPropio = kits.some((k) => propios.has((k.dataValues || k).cons_almacen));
    if (!hayUnoPropio) {
      throw boom.forbidden('Ningun articulo de este kit esta en tu almacen: no puedes darle salida.');
    }
  }

  // Bloquea una segunda inspeccion lleno con el mismo contenedor, fecha y hora de inicio (las rechazadas
  // no cuentan). Bloquea la fila del contenedor para que dos envios simultaneos no pasen a la vez.
  async validarInspeccionNoDuplicada(formulario, transaction) {
    await db.Contenedor.findByPk(formulario.consecutivo, { transaction, lock: transaction.LOCK.UPDATE });
    const previas = await db.Inspeccion.findAll({
      where: {
        id_contenedor: formulario.consecutivo,
        fecha_inspeccion: new Date(formulario.fecha), // Date: igual que al guardar (UTC)
        hora_inicio: formulario.hora_inicio,
        [Op.or]: [{ zona: null }, { zona: { [Op.ne]: 'Inspeccion vacio' } }],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    for (const previa of previas) {
      const consecutivo = this.getInspectionMovementReference(previa);
      const movimiento = consecutivo
        ? await db.movimientos.findOne({ where: { consecutivo }, transaction })
        : null;
      if (String(movimiento?.respuesta || '').toLowerCase().includes('rechazada')) continue;
      throw boom.conflict(`Este contenedor ya tiene una inspección con la misma fecha y hora de inicio${consecutivo ? ` (${consecutivo})` : ''}. No se registró de nuevo.`);
    }
  }

  async inspeccionAntinarcoticos(body, user) {
    const { formulario, rechazos } = body;

    if (!formulario || !formulario.consecutivo || !formulario.fecha) {
      // boom (no Error generico): en produccion el manejador de errores
      // oculta el mensaje de cualquier Error comun por seguridad, pero los
      // errores boom si pasan su mensaje real al usuario — y este es un
      // error de validacion esperado, no una falla inesperada.
      throw boom.badRequest("Datos insuficientes para realizar la inspección.");
    }

    const approvedBySuperAdmin = await this.canApproveFullInspection(user);
    const previousFullInspectionCount = await db.Inspeccion.count({
      where: {
        id_contenedor: formulario.consecutivo,
        zona: { [Op.ne]: 'Inspeccion vacio' }
      }
    });
    const requiresSuperAdminApproval = !approvedBySuperAdmin && previousFullInspectionCount >= 1;
    const inspectionApproved = approvedBySuperAdmin || !requiresSuperAdminApproval;
    const transaction = await db.sequelize.transaction();
    const resolvedUserId = user?.id || await this.resolveUserId(formulario?.id_usuario, transaction);

    try {
      if (formulario.hora_inicio) await this.validarInspeccionNoDuplicada(formulario, transaction);

      const inspeccion = await db.Inspeccion.create(
        {
          id_contenedor: formulario.consecutivo,
          id_usuario: resolvedUserId,
          fecha_inspeccion: formulario.fecha,
          hora_inicio: formulario.hora_inicio,
          hora_fin: formulario.hora_fin,
          agente: formulario.agente,
          habilitado: inspectionApproved,
          zona: formulario.zona,
          observaciones: formulario.observaciones || null
        },
        { transaction }
      );

      const [moviRechazo] = await db.MotivoDeRechazo.findOrCreate({
        where: { motivo_rechazo: "Inspeccion antinarcoticos" },
        defaults: {
          habilitado: true,
        },
        transaction,
      });

      if (rechazos?.length) {
        await Promise.all(
          rechazos.map((item) =>
            db.Rechazo.create(
              {
                id_motivo_de_rechazo: moviRechazo.id,
                id_producto: item.producto,
                cantidad: item.totalCajas,
                serial_palet: item.codigoPallet,
                cod_productor: item.cod_productor,
                id_contenedor: formulario.consecutivo,
                id_usuario: resolvedUserId,
                habilitado: false,
                observaciones: formulario.observaciones,
                fecha_rechazo: formulario.fecha,
              },
              { transaction }
            )
          )
        );
      }

      const kitsInventario = await db.serial_de_articulos.findAll({
        where: { bag_pack: formulario.bolsa, available: true },
        transaction,
      });

      if (kitsInventario.length === 0) {
        throw boom.badRequest(`No se encontraron articulos disponibles para el kit "${formulario.bolsa}".`);
      }

      await this.validarKitEnAlmacenDelUsuario(kitsInventario, user, transaction);

      const [moviUso] = await db.MotivoDeUso.findOrCreate({
        where: { consecutivo: "INSP02" },
        defaults: {
          consecutivo: "INSP02",
          motivo_de_uso: "Inspeccion antinarcoticos",
          habilitado: true,
        },
        transaction,
      });

      const movimiento = await movimientoService.create(
        {
          prefijo: "EX",
          pendiente: false,
          fecha: formulario.fecha,
          cons_semana: formulario.semana,
          realizado_por: user && user.username ? user.username : null,
          aprobado_por: inspectionApproved && user && user.username ? user.username : null,
        },
        transaction
      );

      await db.Inspeccion.update(
        {
          cons_movimiento: movimiento.consecutivo,
          observaciones: this.buildInspectionObservation(formulario.observaciones, movimiento.consecutivo)
        },
        {
          where: { id: inspeccion.id },
          transaction
        }
      );

      // Se procesan en secuencia (no en paralelo con Promise.all) y
      // compartiendo la MISMA transaccion: antes cada kit llamaba
      // stockService.subtractAmounts sin pasarle la transaccion, asi que
      // cada uno abria su propia transaccion aparte y todas corrian al
      // mismo tiempo — si dos kits tocaban la misma fila de stock, MySQL
      // hacia deadlock/lock timeout en una de ellas, que quedaba con la
      // transaccion ya abortada, y el rollback propio de esa funcion volvia
      // a fallar con "Transaction cannot be rolled back...", tapando el
      // error real. Ademas, al no compartir transaccion, un fallo posterior
      // no revertia el stock ya descontado (quedaba inconsistente).
      for (const item of kitsInventario) {
        const article = item.dataValues;

        const [usados] = await db.serial_de_articulos.update(
          {
            available: false,
            fecha_de_uso: formulario.fecha,
            id_contenedor: formulario.consecutivo,
            cons_movimiento: movimiento.consecutivo,
            ubicacion_en_contenedor: "Exterior",
            id_usuario: resolvedUserId,
            id_motivo_de_uso: moviUso.id,
          },
          {
            where: { id: article.id, available: true },
            transaction,
          }
        );
        // Si el serial ya no estaba disponible (p. ej. otra inspeccion lo uso al mismo tiempo o es un
        // envio duplicado) no se registra: evita inspecciones duplicadas con los mismos seriales.
        if (!usados) {
          throw boom.conflict(`El serial ${article.serial} ya fue usado (¿inspección duplicada?). No se registró la inspección.`);
        }

        await stockService.subtractAmounts(article.cons_almacen, article.cons_producto, { cantidad: 1 }, transaction);

        await historialMovimientoService.create(
          {
            cons_movimiento: movimiento.consecutivo,
            cons_producto: article.cons_producto,
            cons_almacen_gestor: article.cons_almacen,
            cons_almacen_receptor: article.cons_almacen,
            cons_lista_movimientos: "EX",
            tipo_movimiento: "Salida",
            razon_movimiento: "Inspeccion antinarcoticos",
            cantidad: "1",
          },
          transaction
        );
      }

      await transaction.commit();
      if (!inspectionApproved) {
        await this.notifyPendingFullInspectionApproval(formulario, user, previousFullInspectionCount);
      }

      return {
        message: inspectionApproved
          ? 'Inspeccion guardada y aprobada exitosamente.'
          : 'Inspeccion guardada y pendiente por aprobacion del Super administrador.',
        approved: inspectionApproved,
        pending_approval: !inspectionApproved,
        data: inspeccion
      };
    } catch (error) {
      if (transaction) await transaction.rollback();
      console.error("Error en inspeccion antinarcoticos:", error);
      throw error;
    }
  }

  async aprobarInspeccionLleno(body, user) {
    const { id_inspeccion } = body || {};

    if (!id_inspeccion) {
      throw boom.badRequest('Debes indicar la inspecciÃ³n a aprobar');
    }

    if (!(await this.canApproveFullInspection(user))) {
      throw boom.unauthorized('Solo el Super administrador puede aprobar la inspecciÃ³n lleno');
    }

    const inspeccion = await db.Inspeccion.findByPk(id_inspeccion);
    if (!inspeccion) {
      throw boom.notFound('La inspecciÃ³n indicada no existe');
    }

    if (inspeccion.habilitado === true) {
      return {
        message: 'La inspecciÃ³n ya estaba aprobada.',
        data: inspeccion
      };
    }

    let consMovimiento = this.getInspectionMovementReference(inspeccion);
    if (!consMovimiento) {
      const serialAsociado = await db.serial_de_articulos.findOne({
        where: {
          id_contenedor: inspeccion.id_contenedor,
          fecha_de_uso: inspeccion.fecha_inspeccion,
          available: false
        },
        include: [{ model: db.MotivoDeUso, where: { consecutivo: 'INSP02' }, required: true }],
        order: [['updatedAt', 'DESC']]
      });
      consMovimiento = serialAsociado?.cons_movimiento || null;
    }

    if (consMovimiento) {
      const movimiento = await db.movimientos.findOne({ where: { consecutivo: consMovimiento } });
      const respuestaMovimiento = String(movimiento?.respuesta || '').toLowerCase();
      if (respuestaMovimiento.includes('rechazada')) {
        throw boom.badRequest('La inspecciÃ³n ya fue rechazada y no puede aprobarse.');
      }

      await db.movimientos.update(
        {
          pendiente: false,
          respuesta: 'Aprobada inspecciÃ³n lleno',
          aprobado_por: user?.username || null
        },
        { where: { consecutivo: consMovimiento } }
      );
    }

    await db.Inspeccion.update(
      { habilitado: true },
      { where: { id: id_inspeccion } }
    );

    const updatedInspection = await db.Inspeccion.findByPk(id_inspeccion);
    return {
      message: 'La inspecciÃ³n fue aprobada exitosamente.',
      data: updatedInspection
    };
  }

  async rechazarInspeccionLleno(body, user) {
    const { id_inspeccion, observaciones = '' } = body || {};

    if (!id_inspeccion) {
      throw boom.badRequest('Debes indicar la inspecciÃ³n a rechazar');
    }

    if (!(await this.canApproveFullInspection(user))) {
      throw boom.unauthorized('Solo el Super administrador puede rechazar la inspecciÃ³n lleno');
    }

    const inspeccion = await db.Inspeccion.findByPk(id_inspeccion);
    if (!inspeccion) {
      throw boom.notFound('La inspecciÃ³n indicada no existe');
    }

    if (inspeccion.habilitado === true) {
      throw boom.badRequest('No puedes rechazar una inspecciÃ³n ya aprobada');
    }

    const [moviUso] = await db.MotivoDeUso.findOrCreate({
      where: { consecutivo: 'INSP02' },
      defaults: {
        consecutivo: 'INSP02',
        motivo_de_uso: 'Inspeccion antinarcoticos',
        habilitado: true,
      }
    });

    let consMovimiento = this.getInspectionMovementReference(inspeccion);
    let movimiento = consMovimiento
      ? await db.movimientos.findOne({ where: { consecutivo: consMovimiento } })
      : null;

    const serialWhere = {
      id_contenedor: inspeccion.id_contenedor,
      id_motivo_de_uso: moviUso.id,
      available: false,
      dado_de_baja: false
    };

    if (movimiento?.consecutivo) {
      serialWhere.cons_movimiento = movimiento.consecutivo;
    } else {
      serialWhere.fecha_de_uso = inspeccion.fecha_inspeccion;
    }

    const transaction = await db.sequelize.transaction();

    try {
      const seriales = await db.serial_de_articulos.findAll({
        where: serialWhere,
        transaction
      });

      if (!seriales.length) {
        throw boom.badRequest('No se encontraron seriales de inspecciÃ³n lleno para revertir');
      }

      if (!movimiento && seriales[0]?.cons_movimiento) {
        movimiento = await db.movimientos.findOne({
          where: { consecutivo: seriales[0].cons_movimiento },
          transaction
        });
        consMovimiento = movimiento?.consecutivo || seriales[0].cons_movimiento;
      }

      const respuestaActual = String(movimiento?.respuesta || '').toLowerCase();
      if (respuestaActual.includes('rechazada')) {
        await transaction.rollback();
        return {
          message: 'La inspecciÃ³n ya estaba rechazada.',
          data: inspeccion
        };
      }

      const reverseMovement = await movimientoService.create(
        {
          prefijo: 'AJ',
          pendiente: false,
          observaciones: observaciones || `ReversiÃ³n inspecciÃ³n lleno ${consMovimiento || id_inspeccion}`,
          respuesta: 'ReversiÃ³n por inspecciÃ³n lleno rechazada',
          cons_semana: movimiento?.cons_semana || null,
          realizado_por: user?.username || null,
          aprobado_por: user?.username || null,
          vehiculo: null,
          fecha: new Date().toISOString().slice(0, 10),
        },
        transaction
      );

      // Si una inspeccion duplicada reutilizo seriales de otra inspeccion APROBADA del mismo contenedor
      // (quedaron a nombre del movimiento duplicado), esos seriales no se revierten: se devuelven a la
      // inspeccion aprobada a la que le faltan (salidas en su historial vs seriales que conserva).
      const otrasAprobadas = await db.Inspeccion.findAll({
        where: {
          id_contenedor: inspeccion.id_contenedor,
          habilitado: true,
          id: { [Op.ne]: inspeccion.id },
          cons_movimiento: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: consMovimiento || '' }] },
        },
        order: [['id', 'ASC']],
        transaction,
      });
      const faltantes = [];
      for (const otra of otrasAprobadas) {
        const salidas = await db.historial_movimientos.findAll({
          where: { cons_movimiento: otra.cons_movimiento },
          attributes: ['cons_producto', [db.sequelize.fn('SUM', db.sequelize.col('cantidad')), 'total']],
          group: ['cons_producto'],
          raw: true,
          transaction,
        });
        for (const s of salidas) {
          const conservados = await db.serial_de_articulos.count({
            where: { cons_movimiento: otra.cons_movimiento, cons_producto: s.cons_producto, available: false },
            transaction,
          });
          const n = Number(s.total || 0) - conservados;
          if (n > 0) faltantes.push({ inspeccion: otra, cons_producto: s.cons_producto, n });
        }
      }
      const aRevertir = [];
      for (const item of seriales) {
        const f = faltantes.find((x) => x.cons_producto === item.cons_producto && x.n > 0);
        if (!f) { aRevertir.push(item); continue; }
        f.n -= 1;
        await db.serial_de_articulos.update(
          { cons_movimiento: f.inspeccion.cons_movimiento, fecha_de_uso: f.inspeccion.fecha_inspeccion },
          { where: { id: item.id }, transaction }
        );
      }

      for (const item of aRevertir) {
        await db.serial_de_articulos.update(
          {
            available: true,
            id_contenedor: null,
            fecha_de_uso: null,
            id_usuario: null,
            id_motivo_de_uso: null,
            cons_movimiento: null,
            ubicacion_en_contenedor: null,
            revisado: false,
          },
          {
            where: { id: item.id },
            transaction
          }
        );

        await stockService.addAmounts(item.cons_almacen, item.cons_producto, { cantidad: 1 }, transaction);
        await this.desvincularDelProgramador([item.id], transaction);

        await historialMovimientoService.create(
          {
            cons_movimiento: reverseMovement.consecutivo,
            cons_producto: item.cons_producto,
            cons_almacen_gestor: item.cons_almacen,
            cons_almacen_receptor: item.cons_almacen,
            cons_lista_movimientos: 'AJ',
            tipo_movimiento: 'Entrada',
            razon_movimiento: `ReversiÃ³n inspecciÃ³n lleno no aprobada ${consMovimiento || ''}`.trim(),
            cantidad: 1,
            cons_pedido: null,
          },
          transaction
        );
      }

      if (consMovimiento) {
        await db.movimientos.update(
          {
            pendiente: false,
            respuesta: `Rechazada: inspecciÃ³n lleno no aprobada${observaciones ? ` - ${observaciones}` : ''}`,
            aprobado_por: user?.username || null
          },
          { where: { consecutivo: consMovimiento }, transaction }
        );
      }

      const visibleObservation = this.extractVisibleObservation(inspeccion.observaciones);
      const mergedObservation = [visibleObservation, observaciones ? `Rechazo: ${observaciones}` : null]
        .filter(Boolean)
        .join('\n');

      await db.Inspeccion.update(
        {
          cons_movimiento: consMovimiento || reverseMovement.consecutivo,
          habilitado: false,
          observaciones: this.buildInspectionObservation(mergedObservation, consMovimiento || reverseMovement.consecutivo)
        },
        { where: { id: id_inspeccion }, transaction }
      );

      await transaction.commit();
      return {
        message: 'La inspecciÃ³n fue rechazada y los seriales regresaron al inventario.',
        data: {
          id_inspeccion,
          movimiento_rechazado: consMovimiento || null,
          movimiento_reversion: reverseMovement.consecutivo,
          seriales_revertidos: seriales.length
        }
      };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  // Un serial que vuelve al inventario deja de estar usado en el Programador: se desactiva su
  // vinculo con la linea (programacion_seriales), para que no siga apareciendo en ella.
  async desvincularDelProgramador(serialIds = [], transaction = null) {
    const ids = [...new Set((serialIds || []).filter(Boolean))];
    if (!ids.length) return 0;
    const [n] = await db.programacion_serial.update(
      { activo: false },
      { where: { serial_articulo_id: { [Op.in]: ids }, activo: true }, ...(transaction ? { transaction } : {}) }
    );
    return n;
  }

  // Devuelve seriales usados al inventario como un movimiento real: AJ de entrada con historial,
  // suma al stock y limpia el uso (fecha, contenedor, movimiento).
  async revertirSeriales(where, user = null, observaciones = 'Reverso de uso de seriales') {
    const t = await db.sequelize.transaction();
    try {
      const seriales = await db.serial_de_articulos.findAll({ where, transaction: t, lock: t.LOCK.UPDATE });
      if (!seriales.length) {
        await t.commit();
        return { message: 'No hay seriales usados para revertir', count: 0 };
      }
      const hoy = new Date().toISOString().slice(0, 10);
      const mov = await movimientoService.create({
        prefijo: 'AJ', pendiente: false, fecha: hoy, observaciones,
        realizado_por: user?.username || null, aprobado_por: user?.username || null,
      }, t);
      const ids = seriales.map((s) => s.id);
      await db.serial_de_articulos.update(
        { available: true, id_contenedor: null, revisado: null, fecha_de_uso: null, cons_movimiento: mov.consecutivo, id_motivo_de_uso: null, ubicacion_en_contenedor: null },
        { where: { id: { [Op.in]: ids } }, transaction: t },
      );
      const cuenta = {};
      for (const s of seriales) {
        const k = `${s.cons_almacen}|${s.cons_producto}`;
        cuenta[k] = (cuenta[k] || 0) + 1;
      }
      for (const [k, cantidad] of Object.entries(cuenta)) {
        const [alm, cons_producto] = k.split('|');
        await stockService.ajustarCantidad(alm, cons_producto, cantidad, t);
        await historialMovimientoService.create({
          cons_movimiento: mov.consecutivo, cons_producto, cons_almacen_gestor: alm, cons_almacen_receptor: alm,
          cons_lista_movimientos: 'AJ', tipo_movimiento: 'Entrada', razon_movimiento: 'Reverso de uso', cantidad,
        }, t);
      }
      await this.desvincularDelProgramador(ids, t);
      await t.commit();
      return { message: `${seriales.length} serial(es) revertido(s) al inventario en ${mov.consecutivo}`, count: seriales.length, cons_movimiento: mov.consecutivo };
    } catch (e) {
      await t.rollback();
      throw e.isBoom ? e : boom.badRequest(e.message || 'No fue posible revertir los seriales');
    }
  }

  async revertirSerialsMasivo(seriales, user = null) {
    if (!Array.isArray(seriales) || seriales.length === 0) {
      throw boom.badRequest('Debe indicar al menos un serial');
    }
    // Un valor que sea un Serial Externo (bag_pack) revierte el kit completo; uno interno, solo esa pieza.
    const valores = seriales.map((x) => String(x || '').trim()).filter(Boolean);
    return this.revertirSeriales({
      available: false,
      dado_de_baja: false,
      [Op.or]: [{ serial: { [Op.in]: valores } }, { bag_pack: { [Op.in]: valores } }],
    }, user);
  }

  async transferirContenedor(seriales, id_contenedor) {
    if (!Array.isArray(seriales) || seriales.length === 0) {
      throw boom.badRequest('Debe indicar al menos un serial');
    }
    const contenedor = await db.Contenedor.findByPk(id_contenedor);
    if (!contenedor) {
      throw boom.notFound('Contenedor destino no encontrado');
    }
    const [updated] = await db.serial_de_articulos.update(
      { id_contenedor, revisado: false },
      { where: { serial: { [Op.in]: seriales }, available: false } }
    );
    return {
      message: `${updated} serial(es) transferido(s) a ${contenedor.contenedor}`,
      updated,
      contenedor: contenedor.contenedor
    };
  }

  async usarSeriales(body, user = null) {
    const { formulario, motivo_de_uso } = body;
    console.log(body);

    // Iniciar una transacciÃƒÂ³n
    const transaction = await db.sequelize.transaction();

    try {
      const resolvedUserId = user?.id || await this.resolveUserId(formulario?.id_usuario, transaction);

      // Ã°Å¸â€Â¹ Buscar kit de inventario
      const kitsInventario = await db.serial_de_articulos.findAll({
        where: { bag_pack: formulario.bolsa, available: true },
        transaction,
      });

      if (kitsInventario.length === 0) {
        throw boom.badRequest(`No se encontraron articulos disponibles para el kit "${formulario.bolsa}".`);
      }

      await this.validarKitEnAlmacenDelUsuario(kitsInventario, user, transaction);

      // Ã°Å¸â€Â¹ Contar cuÃƒÂ¡ntas veces aparece cada cons_producto
      const productosCantidad = {};
      kitsInventario.forEach(({ dataValues: article }) => {
        productosCantidad[article.cons_producto] = (productosCantidad[article.cons_producto] || 0) + 1;
      });

      // Ã°Å¸â€Â¹ Asegurar motivo de uso
      let cons_motivo_de_uso = motivo_de_uso?.consecutivo || "PRED01";

      if (cons_motivo_de_uso === "PRED01") {
        const [moviUso] = await db.MotivoDeUso.findOrCreate({
          where: { consecutivo: "PRED01" },
          defaults: {
            motivo_de_uso: "Predeterminado",
            habilitado: true,
          },
          transaction,
        });
        cons_motivo_de_uso = moviUso.id;
      } else {
        cons_motivo_de_uso = motivo_de_uso.id;
      }

      // Ã°Å¸â€Â¹ Crear movimiento de salida
      const movimiento = await movimientoService.create(
        {
          prefijo: "EX",
          pendiente: false,
          fecha: formulario.fecha,
          cons_semana: formulario.semana,
        },
        transaction
      );

      // 1. PRIMERO: Actualizar cada articulo individualmente.
      // Secuencial: varias queries concurrentes sobre la MISMA transaccion
      // (misma conexion) via Promise.all no es seguro, igual que paso 2.
      for (const { dataValues: article } of kitsInventario) {
        const updateResult = await db.serial_de_articulos.update(
          {
            available: false,
            revisado: false,
            fecha_de_uso: formulario.fecha,
            id_contenedor: formulario.contenedorId,
            cons_movimiento: movimiento.consecutivo,
            ubicacion_en_contenedor: "Exterior",
            id_usuario: resolvedUserId,
            id_motivo_de_uso: cons_motivo_de_uso,
          },
          {
            where: { id: article.id, available: true },
            transaction,
          }
        );

        if (updateResult[0] === 0) {
          throw boom.badRequest(`No se pudo actualizar el articulo con ID: ${article.id}`);
        }
      }

      // Ã°Å¸â€Â¹ 2. SEGUNDO: Restar del stock (SOLO UNA VEZ POR PRODUCTO)
      // Obtener productos ÃƒÂºnicos
      const productosUnicos = [...new Set(kitsInventario.map(item => item.dataValues.cons_producto))];

      // Secuencial y compartiendo la transaccion — igual que en
      // inspeccionAntinarcoticos, hacerlo en paralelo sin pasar la
      // transaccion abria una transaccion nueva por cada producto y varias
      // corrian al mismo tiempo sobre las mismas filas de stock, causando
      // deadlocks en MySQL (que salian como "Internal server error").
      for (const cons_producto of productosUnicos) {
        const primerArticulo = kitsInventario.find(
          (item) => item.dataValues.cons_producto === cons_producto
        );

        if (!primerArticulo) continue;

        await stockService.subtractAmounts(
          primerArticulo.dataValues.cons_almacen,
          cons_producto,
          { cantidad: productosCantidad[cons_producto] },
          transaction
        );
      }

      // Ã°Å¸â€Â¹ 3. Registrar movimientos en historial
      for (const [cons_producto, cantidad] of Object.entries(productosCantidad)) {
        const primerArticulo = kitsInventario.find(
          (item) => item.dataValues.cons_producto === cons_producto
        );

        await historialMovimientoService.create(
          {
            cons_movimiento: movimiento.consecutivo,
            cons_producto,
            cons_almacen_gestor: primerArticulo.dataValues.cons_almacen,
            cons_almacen_receptor: primerArticulo.dataValues.cons_almacen,
            cons_lista_movimientos: "EX",
            tipo_movimiento: "Salida",
            razon_movimiento: "Inspeccion antinarcoticos",
            cantidad: cantidad.toString(),
          },
          transaction
        );
      }

      // Ã°Å¸â€Â¹ Confirmar transacciÃƒÂ³n
      await transaction.commit();
      console.log("Inspeccion antinarcoticos completada con exito.");
      return true;

    } catch (error) {
      // Ã°Å¸â€Â¹ Revertir transacciÃƒÂ³n en caso de error
      if (transaction) await transaction.rollback();
      console.error("Error en inspeccion antinarcoticos:", error.message);
      throw error;
    }
  }

  async corregirInspeccionContenedor(body, user) {
    const {
      id_inspeccion,
      contenedor_correcto,
      observaciones = '',
    } = body || {};

    if (!id_inspeccion) {
      throw boom.badRequest('Debes indicar la inspeccion a corregir');
    }

    const contenedorCorrectoNormalizado = String(contenedor_correcto || '').trim().toUpperCase();
    if (!contenedorCorrectoNormalizado) {
      throw boom.badRequest('Debes indicar el contenedor correcto');
    }

    const allowed = await this.canCorrectInspectedContainer(user);
    if (!allowed) {
      throw boom.unauthorized('Usted no esta autorizado para corregir contenedores inspeccionados');
    }

    const transaction = await db.sequelize.transaction();

    try {
      const inspeccion = await db.Inspeccion.findByPk(id_inspeccion, { transaction });
      if (!inspeccion) {
        throw boom.notFound('La inspeccion no existe');
      }

      if (!inspeccion.id_contenedor) {
        throw boom.badRequest('La inspeccion no tiene un contenedor asociado');
      }

      const contenedorActual = await db.Contenedor.findByPk(inspeccion.id_contenedor, { transaction });
      if (!contenedorActual) {
        throw boom.notFound('El contenedor actual de la inspeccion no existe');
      }

      const contenedorNuevo = await db.Contenedor.findOne({
        where: { contenedor: contenedorCorrectoNormalizado },
        order: [['id', 'DESC']],
        transaction,
      });

      if (!contenedorNuevo) {
        throw boom.notFound('El contenedor correcto no existe');
      }

      if (contenedorNuevo.id === contenedorActual.id) {
        throw boom.badRequest('La inspeccion ya esta asociada a ese contenedor');
      }

      const fechaInspeccion = new Date(inspeccion.fecha_inspeccion);
      if (Number.isNaN(fechaInspeccion.getTime())) {
        throw boom.badRequest('La inspeccion no tiene una fecha valida para realizar la correccion');
      }

      const inicioDia = new Date(fechaInspeccion);
      inicioDia.setUTCHours(0, 0, 0, 0);
      const finDia = new Date(fechaInspeccion);
      finDia.setUTCHours(23, 59, 59, 999);

      const motivoUsoInspeccion = await db.MotivoDeUso.findOne({
        where: { consecutivo: 'INSP02' },
        transaction,
      });

      const motivoRechazoInspeccion = await db.MotivoDeRechazo.findOne({
        where: { motivo_rechazo: 'Inspeccion antinarcoticos' },
        transaction,
      });

      const serialWhere = {
        id_contenedor: contenedorActual.id,
        fecha_de_uso: { [Op.between]: [inicioDia.toISOString(), finDia.toISOString()] },
      };

      if (motivoUsoInspeccion) {
        serialWhere.id_motivo_de_uso = motivoUsoInspeccion.id;
      }

      const rechazoWhere = {
        id_contenedor: contenedorActual.id,
        fecha_rechazo: { [Op.between]: [inicioDia.toISOString(), finDia.toISOString()] },
      };

      if (motivoRechazoInspeccion) {
        rechazoWhere.id_motivo_de_rechazo = motivoRechazoInspeccion.id;
      }

      await db.Inspeccion.update(
        { id_contenedor: contenedorNuevo.id },
        { where: { id: inspeccion.id }, transaction }
      );

      const [rechazosActualizados] = await db.Rechazo.update(
        { id_contenedor: contenedorNuevo.id },
        { where: rechazoWhere, transaction }
      );

      const [serialesActualizados] = await db.serial_de_articulos.update(
        { id_contenedor: contenedorNuevo.id },
        { where: serialWhere, transaction }
      );

      await transaction.commit();

      return {
        message: 'El contenedor inspeccionado fue corregido exitosamente',
        data: {
          id_inspeccion: inspeccion.id,
          contenedor_anterior: contenedorActual.contenedor,
          contenedor_nuevo: contenedorNuevo.contenedor,
          seriales_actualizados: serialesActualizados,
          rechazos_actualizados: rechazosActualizados,
          observaciones: observaciones,
        }
      };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

    async corregirAsignacionSerial(body, user) {
    const {
      serial_errado,
      serial_correcto,
      observaciones = '',
    } = body || {};

    if (!serial_errado) {
      throw boom.badRequest('Debes indicar el serial a corregir');
    }

    const allowed = await this.canCorrectSerials(user);
    if (!allowed) {
      throw boom.unauthorized('Usted no esta autorizado para corregir seriales');
    }

    const transaction = await db.sequelize.transaction();

    try {
      const wrongSerial = await db.serial_de_articulos.findOne({
        where: { serial: serial_errado },
        include: [
          { model: db.productos, as: 'producto' },
          { model: db.Contenedor, as: 'contenedor' },
          { model: db.MotivoDeUso },
        ],
        transaction,
      });

      const wrongSerialIsAvailable = wrongSerial?.available === true
        || wrongSerial?.available === 1
        || wrongSerial?.available === '1';

      if (!wrongSerial) {
        throw boom.notFound('El serial a corregir no existe');
      }

      if (wrongSerialIsAvailable || !wrongSerial.id_contenedor) {
        throw boom.badRequest('El serial indicado no esta asignado a un contenedor');
      }

      let replacementSerial = null;
      if (serial_correcto) {
        const normalizedReplacementSerial = String(serial_correcto).trim().toUpperCase();
        replacementSerial = await db.serial_de_articulos.findOne({
          where: { serial: normalizedReplacementSerial },
          include: [
            { model: db.productos, as: 'producto' },
            { model: db.MotivoDeUso },
          ],
          transaction,
        });

        const replacementSerialIsAvailable = replacementSerial?.available === true
          || replacementSerial?.available === 1
          || replacementSerial?.available === '1';

        if (!replacementSerial) {
          throw boom.notFound('El serial correcto no existe');
        }

        if (!replacementSerialIsAvailable) {
          throw boom.badRequest('El serial correcto no esta disponible');
        }

        if (replacementSerial.cons_producto !== wrongSerial.cons_producto) {
          throw boom.badRequest('El serial correcto debe ser del mismo articulo que el serial errado');
        }
      }

      const movement = await movimientoService.create({
        prefijo: 'AJ',
        pendiente: false,
        observaciones: `Correccion de serial ${serial_errado}${serial_correcto ? ` por ${serial_correcto}` : ''}. ${observaciones}`.trim(),
        cons_semana: null,
        realizado_por: user?.username || null,
        aprobado_por: user?.username || null,
        vehiculo: null,
        fecha: new Date().toISOString().slice(0, 10),
      }, transaction);

      await db.serial_de_articulos.update(
        {
          available: true,
          id_contenedor: null,
          fecha_de_uso: null,
          id_usuario: null,
          id_motivo_de_uso: null,
          cons_movimiento: null,
          ubicacion_en_contenedor: null,
        },
        {
          where: { id: wrongSerial.id },
          transaction,
        }
      );

      // En el Programador: si hay serial correcto, la linea pasa a tenerlo; si no, se quita el errado.
      if (replacementSerial) {
        await db.programacion_serial.update(
          { serial_articulo_id: replacementSerial.id },
          { where: { serial_articulo_id: wrongSerial.id, activo: true }, transaction }
        );
      } else {
        await this.desvincularDelProgramador([wrongSerial.id], transaction);
      }

      await stockService.addAmounts(
        wrongSerial.cons_almacen,
        wrongSerial.cons_producto,
        { cantidad: 1 },
        transaction
      );

      await historialMovimientoService.create(
        {
          cons_movimiento: movement.consecutivo,
          cons_producto: wrongSerial.cons_producto,
          cons_almacen_gestor: wrongSerial.cons_almacen,
          cons_almacen_receptor: wrongSerial.cons_almacen,
          cons_lista_movimientos: 'AJ',
          tipo_movimiento: 'Entrada',
          razon_movimiento: `Reversion serial errado ${serial_errado}`,
          cantidad: 1,
          cons_pedido: null,
        },
        transaction
      );

      if (replacementSerial) {
        await db.serial_de_articulos.update(
          {
            available: false,
            id_contenedor: wrongSerial.id_contenedor,
            fecha_de_uso: wrongSerial.fecha_de_uso,
            id_usuario: await this.resolveUserId(user?.username || wrongSerial.id_usuario, null),
            id_motivo_de_uso: wrongSerial.id_motivo_de_uso,
            cons_movimiento: wrongSerial.cons_movimiento,
            ubicacion_en_contenedor: wrongSerial.ubicacion_en_contenedor,
          },
          {
            where: { id: replacementSerial.id, available: true },
            transaction,
          }
        );

        await stockService.subtractAmounts(
          replacementSerial.cons_almacen,
          replacementSerial.cons_producto,
          { cantidad: 1 },
          transaction
        );

        await historialMovimientoService.create(
          {
            cons_movimiento: movement.consecutivo,
            cons_producto: replacementSerial.cons_producto,
            cons_almacen_gestor: replacementSerial.cons_almacen,
            cons_almacen_receptor: replacementSerial.cons_almacen,
            cons_lista_movimientos: 'AJ',
            tipo_movimiento: 'Salida',
            razon_movimiento: `Reasignacion serial correcto ${replacementSerial.serial} al contenedor ${wrongSerial.id_contenedor}`,
            cantidad: 1,
            cons_pedido: null,
          },
          transaction
        );
      }

      await transaction.commit();

      return {
        message: replacementSerial
          ? 'El serial fue corregido y reemplazado exitosamente'
          : 'La asignacion del serial fue revertida exitosamente',
        data: {
          serial_errado,
          serial_correcto: replacementSerial?.serial || serial_correcto || null,
          id_contenedor: wrongSerial.id_contenedor,
          cons_movimiento: movement.consecutivo,
        }
      };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }




  async darDeBajaSerial(body, user) {
    const { serial_ids, motivo, observacion, fecha, semana } = body;

    if (!Array.isArray(serial_ids) || !serial_ids.length) {
      throw boom.badRequest('Debes seleccionar al menos un serial');
    }
    if (!motivo) throw boom.badRequest('Debes indicar el motivo de baja');

    const MOTIVOS_BAJA = {
      'Averia': 'BAJA01', 'Avería': 'BAJA01',
      'Obsolescencia': 'BAJA02',
      'Perdida': 'BAJA03', 'Pérdida': 'BAJA03',
      'Robo': 'BAJA04',
      'Destruccion': 'BAJA05', 'Destrucción': 'BAJA05',
      'Donacion': 'BAJA06', 'Donación': 'BAJA06',
      'Otro': 'BAJA07',
    };

    const consecutivoBaja = MOTIVOS_BAJA[motivo];
    if (!consecutivoBaja) throw boom.badRequest('Motivo de baja no valido');

    const [motivoDeUso] = await db.MotivoDeUso.findOrCreate({
      where: { consecutivo: consecutivoBaja },
      defaults: { consecutivo: consecutivoBaja, motivo_de_uso: motivo, habilitado: true }
    });

    const seriales = await db.serial_de_articulos.findAll({
      where: { id: { [Op.in]: serial_ids }, available: true, dado_de_baja: false },
      include: [{ model: db.programacion_serial, as: 'programacion_seriales', required: false }]
    });

    if (!seriales.length) {
      throw boom.badRequest('No se encontraron seriales disponibles para dar de baja');
    }

    const conProcesos = seriales.filter(s => s.programacion_seriales?.length > 0);
    if (conProcesos.length) {
      throw boom.conflict(
        `${conProcesos.length} serial(es) tienen procesos pendientes: ${conProcesos.map(s => s.serial).join(', ')}`
      );
    }

    const fechaBaja = fecha || new Date().toISOString().slice(0, 10);
    const transaction = await db.sequelize.transaction();

    try {
      // Re-verificar disponibilidad con lock DENTRO de la transaccion. El
      // findAll de arriba (linea ~1907) corre ANTES de abrir la
      // transaccion, sin lock — dos solicitudes de baja para los mismos
      // seriales en paralelo (doble clic, reintento de red) pueden pasar
      // ambas esa validacion antes de que cualquiera confirme, y terminar
      // dando de baja el mismo serial dos veces y descontando el stock dos
      // veces por un solo articulo fisico.
      const serialesLock = await db.serial_de_articulos.findAll({
        where: { id: { [Op.in]: seriales.map((s) => s.id) }, available: true, dado_de_baja: false },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (serialesLock.length !== seriales.length) {
        throw boom.conflict('Uno o mas de los seriales seleccionados ya fueron procesados por otra solicitud.');
      }

      const movimiento = await movimientoService.create(
        {
          prefijo: 'AJ',
          pendiente: false,
          observaciones: observacion || `Baja de seriales por: ${motivo}`,
          respuesta: `Baja por: ${motivo}`,
          cons_semana: semana || null,
          realizado_por: user?.username || null,
          aprobado_por: user?.username || null,
          vehiculo: null,
          fecha: fechaBaja,
        },
        transaction
      );

      // Secuencial, no Promise.all: varias llamadas concurrentes compartiendo
      // la misma transaccion/conexion pueden pisarse (lecturas obsoletas en
      // subtractAmounts, deadlocks) — mismo patron ya corregido antes en
      // inspeccionAntinarcoticos/usarSeriales.
      for (const serial of seriales) {
        await db.serial_de_articulos.update(
          {
            dado_de_baja: true,
            available: false,
            id_motivo_de_uso: motivoDeUso.id,
            id_usuario: user?.id || null,
            fecha_de_uso: fechaBaja,
            cons_movimiento: movimiento.consecutivo,
          },
          { where: { id: serial.id }, transaction }
        );

        await historialMovimientoService.create(
          {
            cons_movimiento: movimiento.consecutivo,
            cons_producto: serial.cons_producto,
            cons_almacen_gestor: serial.cons_almacen,
            cons_almacen_receptor: serial.cons_almacen,
            cons_lista_movimientos: 'AJ',
            tipo_movimiento: 'Salida',
            razon_movimiento: `Baja por ${motivo}`,
            cantidad: 1,
            cons_pedido: null,
          },
          transaction
        );

        await stockService.subtractAmounts(serial.cons_almacen, serial.cons_producto, { cantidad: 1 }, transaction);
      }

      await transaction.commit();

      return {
        message: `${seriales.length} serial(es) dado(s) de baja. Movimiento: ${movimiento.consecutivo}`,
        count: seriales.length,
        consecutivo: movimiento.consecutivo,
      };
    } catch (error) {
      await transaction.rollback();
      // Preservar el tipo de error real (conflict/notFound/etc) en vez de
      // aplanar todo a badRequest. Nota: boom.badImplementation (500)
      // oculta el mensaje real en produccion por diseno de @hapi/boom, asi
      // que para un error inesperado seguimos usando badRequest — pierde
      // precision en el codigo HTTP pero mantiene visible el mensaje real,
      // que es lo que de verdad hace falta para diagnosticar.
      if (error.isBoom) throw error;
      throw boom.badRequest(error.message || 'Error al dar de baja los seriales');
    }
  }

  async revertirSerialesContenedor(id_contenedor, serial_ids = [], user = null) {
    if (!id_contenedor) throw boom.badRequest('Debes indicar el id del contenedor');
    const where = { id_contenedor, available: false, dado_de_baja: false };
    if (Array.isArray(serial_ids) && serial_ids.length > 0) {
      where.id = { [Op.in]: serial_ids };
    }
    return this.revertirSeriales(where, user, `Reverso de seriales del contenedor ${id_contenedor}`);
  }
}

module.exports = SeguridadService;





