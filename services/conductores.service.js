
const boom = require('@hapi/boom');
const { Op } = require('sequelize');
const db = require("../models");

class ConductoresService {

  constructor() { }

  async buildConsecutivo() {
    const last = await db.conductores.findOne({
      order: [['id', 'DESC']]
    });
    let nextId = Number(last?.id || 0) + 1;
    let consecutivo = `CO-${nextId}`;

    while (await db.conductores.findOne({ where: { consecutivo } })) {
      nextId += 1;
      consecutivo = `CO-${nextId}`;
    }

    return consecutivo;
  }

  async findByIdentifier(identifier) {
    const where = /^\d+$/.test(String(identifier))
      ? { id: identifier }
      : { consecutivo: identifier };

    const item = await db.conductores.findOne({
      where,
      include: [
        {
          model: db.transportadoras,
          as: "transportadora",
          attributes: ['id', 'razon_social']
        }
      ]
    });

    if (!item) throw boom.notFound('El item no existe');
    return item;
  }

  // ---- Varias transportadoras por conductor (tabla conductor_transportadoras) ----
  // Acepta transportadoras_ids como arreglo o texto "1,3". Devuelve null si no vino en el payload.
  leerTransportadoras(data = {}) {
    if (!Object.prototype.hasOwnProperty.call(data, 'transportadoras_ids')) return null;
    let v = data.transportadoras_ids;
    if (typeof v === 'string') v = v.split(',');
    if (!Array.isArray(v)) v = [];
    return [...new Set(v.map((x) => String(x ?? '').trim()).filter((x) => /^\d+$/.test(x)))];
  }

  async guardarTransportadoras(conductorId, ids) {
    const lista = [...new Set((ids || []).map(String).filter(Boolean))];
    await db.conductor_transportadora.destroy({ where: { conductor_id: conductorId, transportadora_id: { [Op.notIn]: lista.length ? lista : [-1] } } });
    const actuales = new Set((await db.conductor_transportadora.findAll({ where: { conductor_id: conductorId }, raw: true }))
      .map((r) => String(r.transportadora_id)));
    const nuevas = lista.filter((id) => !actuales.has(id)).map((id) => ({ conductor_id: conductorId, transportadora_id: Number(id) }));
    if (nuevas.length) await db.conductor_transportadora.bulkCreate(nuevas);
  }

  // Agrega a cada conductor transportadoras_ids (todas) y transportadoras_nombres.
  async adjuntarTransportadoras(items) {
    const lista = (Array.isArray(items) ? items : [items]).filter(Boolean);
    if (!lista.length) return items;
    const ids = lista.map((c) => c.id);
    const rel = await db.conductor_transportadora.findAll({ where: { conductor_id: { [Op.in]: ids } }, raw: true });
    const tIds = [...new Set(rel.map((r) => r.transportadora_id))];
    const nombres = new Map();
    if (tIds.length) {
      (await db.transportadoras.findAll({ where: { id: { [Op.in]: tIds } }, attributes: ['id', 'razon_social'], raw: true }))
        .forEach((t) => nombres.set(String(t.id), t.razon_social));
    }
    const porConductor = new Map();
    rel.forEach((r) => {
      if (!porConductor.has(r.conductor_id)) porConductor.set(r.conductor_id, []);
      porConductor.get(r.conductor_id).push(String(r.transportadora_id));
    });
    lista.forEach((c) => {
      let tids = porConductor.get(c.id) || [];
      const principal = String(c.cons_transportadora || '').trim();
      if (principal && /^\d+$/.test(principal) && !tids.includes(principal)) tids = [principal, ...tids];
      const destino = c.dataValues || c;
      destino.transportadoras_ids = tids;
      destino.transportadoras_nombres = tids.map((t) => nombres.get(t) || '').filter(Boolean).join(', ');
    });
    return items;
  }

  // Cedula sin puntos, espacios ni guiones: "1.082.867.730" == "1082867730".
  normalizarCedula(valor) {
    return String(valor || '').replace(/[\s.\-,]/g, '').toUpperCase();
  }

  async findByCedula(cedula, excluirId = null) {
    const limpia = this.normalizarCedula(cedula);
    if (!limpia) return null;
    const where = {
      [Op.and]: [
        db.sequelize.where(
          db.sequelize.fn('REPLACE', db.sequelize.fn('REPLACE', db.sequelize.fn('REPLACE', db.sequelize.fn('REPLACE',
            db.sequelize.fn('UPPER', db.sequelize.col('licencia')), '.', ''), ' ', ''), '-', ''), ',', ''),
          limpia
        ),
      ],
    };
    if (excluirId) where[Op.and].push({ id: { [Op.ne]: excluirId } });
    return db.conductores.findOne({ where, order: [['id', 'ASC']] });
  }

  normalizePayload(data = {}, partial = false) {
    const payload = {};
    const assignIfPresent = (field, value) => {
      if (!partial || Object.prototype.hasOwnProperty.call(data, field)) {
        payload[field] = value;
      }
    };

    assignIfPresent('consecutivo', data?.consecutivo ? String(data.consecutivo).trim().toUpperCase() : undefined);
    assignIfPresent('conductor', data?.conductor ? String(data.conductor).trim().toUpperCase() : data?.conductor);
    assignIfPresent('cons_transportadora', String(data?.cons_transportadora || '').trim());
    assignIfPresent('email', String(data?.email || '').trim());
    assignIfPresent('tel', String(data?.tel || data?.telefono || '').trim());
    assignIfPresent('licencia', this.normalizarCedula(data?.licencia));
    assignIfPresent('isBlock', Boolean(data?.isBlock));

    Object.keys(payload).forEach((key) => {
      if (typeof payload[key] === 'undefined') {
        delete payload[key];
      }
    });

    return payload;
  }

  async create(data) {
    // No pueden existir dos conductores con la misma cedula: si ya existe, se actualiza ese conductor.
    const existente = await this.findByCedula(data?.licencia);
    if (existente) {
      const cambios = this.normalizePayload(data);
      delete cambios.consecutivo;
      Object.keys(cambios).forEach((k) => {
        if (k !== 'isBlock' && (cambios[k] === '' || cambios[k] == null)) delete cambios[k];
      });
      const nuevasT = this.leerTransportadoras(data) || (cambios.cons_transportadora ? [cambios.cons_transportadora] : []);
      // La transportadora principal no se reemplaza: la nueva se SUMA a las que ya tenia.
      if (existente.cons_transportadora) delete cambios.cons_transportadora;
      await existente.update(cambios);
      if (nuevasT.length) {
        const actuales = (await db.conductor_transportadora.findAll({ where: { conductor_id: existente.id }, raw: true }))
          .map((r) => String(r.transportadora_id));
        const principal = String(existente.cons_transportadora || '');
        await this.guardarTransportadoras(existente.id, [...(principal ? [principal] : []), ...actuales, ...nuevasT]);
        if (!principal) await existente.update({ cons_transportadora: nuevasT[0] });
      }
      return existente;
    }

    const consecutivo = data?.consecutivo
      ? String(data.consecutivo).trim().toUpperCase()
      : await this.buildConsecutivo();

    const exists = await db.conductores.findOne({ where: { consecutivo } });
    if (exists) {
      throw boom.conflict(`Ya existe un conductor con el codigo ${consecutivo}`);
    }

    const tIds = this.leerTransportadoras(data);
    const conductor = {
      ...this.normalizePayload(data),
      consecutivo,
    };
    if (tIds && tIds.length) conductor.cons_transportadora = tIds[0];
    const created = await db.conductores.create(conductor);
    const lista = tIds || (conductor.cons_transportadora ? [conductor.cons_transportadora] : []);
    if (lista.length) await this.guardarTransportadoras(created.id, lista);
    return created;
  }

  async find() {
    const rows = await db.conductores.findAll({
      include: [
        {
          model: db.transportadoras,
          as: "transportadora",
          attributes: ['id', 'razon_social']
        }
      ],
      order: [['id', 'DESC']]
    });
    await this.adjuntarTransportadoras(rows);
    return rows;
  }

  async findOne(identifier) {
    const item = await this.findByIdentifier(identifier);
    await this.adjuntarTransportadoras(item);
    return item;
  }

  async update(identifier, changes) {
    try {
      const item = await this.findByIdentifier(identifier);
      const payload = this.normalizePayload(changes, true);
      // Solo se valida si la cedula realmente cambia (al guardar otros campos llega la misma cedula).
      if (payload.licencia && payload.licencia !== this.normalizarCedula(item.licencia)) {
        const otro = await this.findByCedula(payload.licencia, item.id);
        if (otro) throw boom.conflict(`Ya existe otro conductor con la cedula ${payload.licencia} (${otro.conductor})`);
      }
      const tIds = this.leerTransportadoras(changes);
      if (tIds) {
        // La principal es la que venga como cons_transportadora si esta en la lista, si no la primera.
        const principal = payload.cons_transportadora && tIds.includes(String(payload.cons_transportadora))
          ? String(payload.cons_transportadora)
          : (tIds[0] || '');
        payload.cons_transportadora = principal;
      }
      await item.update(payload);
      if (tIds) {
        await this.guardarTransportadoras(item.id, tIds);
      } else if (payload.cons_transportadora) {
        // Formularios viejos que solo envian una transportadora: se agrega sin quitar las demas.
        await db.conductor_transportadora.findOrCreate({
          where: { conductor_id: item.id, transportadora_id: Number(payload.cons_transportadora) },
        }).catch(() => {});
      }
      return { message: "El item fue actualizado", id: item.id, consecutivo: item.consecutivo, changes: payload }
    } catch (error) {
      if (error?.isBoom) throw error;
      throw boom.badRequest(error);
    }
  };

  async delete(identifier) {
    try {
      const item = await this.findByIdentifier(identifier);
      await item.destroy();
      return { message: "El item fue eliminado", id: item.id, consecutivo: item.consecutivo }
    } catch (error) {
      throw boom.badRequest(error);
    }
  }

  async paginate(offset, limit, nombre, transportadoraId = '') {
    if (!nombre) nombre = ""
    let newlimit = parseInt(limit);
    let newoffset = (parseInt(offset) - 1) * newlimit;
    const where = {
      [Op.and]: [
        {
          [Op.or]: [
            { conductor: { [Op.like]: `%${nombre}%` } },
            { consecutivo: { [Op.like]: `%${nombre}%` } },
            { licencia: { [Op.like]: `%${nombre}%` } },
            { tel: { [Op.like]: `%${nombre}%` } },
            { email: { [Op.like]: `%${nombre}%` } },
          ]
        }
      ]
    };

    if (transportadoraId) {
      where[Op.and].push({
        [Op.or]: [
          { cons_transportadora: String(transportadoraId) },
          { id: { [Op.in]: db.sequelize.literal(`(SELECT conductor_id FROM conductor_transportadoras WHERE transportadora_id = ${Number(transportadoraId) || 0})`) } },
        ],
      });
    }

    const result = await db.conductores.findAll({
      where,
      include: [
        {
          model: db.transportadoras, 
          as: "transportadora",
          attributes: ['id', 'razon_social']
        }
      ],
      order: [['id', 'DESC']],
      limit: newlimit,
      offset: newoffset
    });
    const total = await db.conductores.count({
      where
    });
    await this.adjuntarTransportadoras(result);
    return { data: result, total: total };
  }
}

module.exports = ConductoresService
