const { Op } = require('sequelize');
const db = require('../../models');
const EmailService = require('../email.service');

// Alerta por correo cuando, DESPUES de "Actualizar pendientes" (estado_listado = actualizado), en una
// linea del Programador cambia la placa o el conductor, o se agrega/edita/quita otro vehiculo.
// Los destinatarios se configuran en el modal VUCE (modulo de configuracion "VUCE", campo
// alertaUsuarios: lista de usernames). Nunca bloquea ni hace fallar la edicion.

const MODULO = 'VUCE';
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const parse = (v) => {
  try {
    const r = typeof v === 'string' ? JSON.parse(v || '[]') : v;
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
};

class AlertaCambioVehiculoService {
  constructor() {
    this.email = new EmailService();
  }

  // Transportadoras de la linea: las de los vehiculos de antes y de despues (principal y otras placas).
  async transportadorasDeLinea(antes, despues) {
    const ids = new Set();
    [antes, despues].forEach((x) => {
      if (x?.vehiculo_id) ids.add(String(x.vehiculo_id));
      parse(x?.vehiculos_recogida).forEach((r) => { if (r?.vehiculo_id) ids.add(String(r.vehiculo_id)); });
    });
    if (!ids.size) return [];
    const vehiculos = await db.vehiculo.findAll({ where: { id: { [Op.in]: [...ids] } }, attributes: ['transportadoraId'], raw: true });
    return [...new Set(vehiculos.map((v) => Number(v.transportadoraId)).filter(Boolean))];
  }

  // Usuarios configurados en VUCE. Si el usuario tiene transportadoras asignadas, solo recibe las alertas de
  // esas transportadoras; si no tiene ninguna, recibe todas.
  async destinatarios(transportadorasLinea = []) {
    const conf = await db.configuracion.findOne({ where: { modulo: MODULO } });
    let usernames = [];
    try {
      const d = typeof conf?.detalles === 'string' ? JSON.parse(conf.detalles) : (conf?.detalles || {});
      usernames = Array.isArray(d.alertaUsuarios) ? d.alertaUsuarios.map(String) : [];
    } catch {
      usernames = [];
    }
    if (!usernames.length) return [];
    const usuarios = await db.usuarios.findAll({
      where: { username: { [Op.in]: usernames }, [Op.or]: [{ isBlock: false }, { isBlock: null }] },
      attributes: ['username', 'email'],
    });
    const asignaciones = await db.transportadoras_por_usuario.findAll({
      where: { username: { [Op.in]: usuarios.map((u) => u.username) }, habilitado: true },
      attributes: ['username', 'id_transportadora'],
      raw: true,
    });
    const porUsuario = new Map();
    asignaciones.forEach((a) => {
      if (!porUsuario.has(a.username)) porUsuario.set(a.username, new Set());
      porUsuario.get(a.username).add(Number(a.id_transportadora));
    });
    const linea = (transportadorasLinea || []).map(Number);
    return [...new Set(usuarios
      .filter((u) => {
        const propias = porUsuario.get(u.username);
        return !propias || !propias.size || linea.some((t) => propias.has(t));
      })
      .map((u) => String(u.email || '').trim())
      .filter((e) => e.includes('@')))];
  }

  // Compara antes/despues y devuelve la lista de cambios relevantes (vacia si no hay).
  async detectarCambios(antes, despues) {
    const ids = { veh: new Set(), cond: new Set() };
    const recAntes = parse(antes.vehiculos_recogida);
    const recDespues = parse(despues.vehiculos_recogida);
    [antes, despues].forEach((x) => { if (x.vehiculo_id) ids.veh.add(String(x.vehiculo_id)); if (x.conductor_id) ids.cond.add(String(x.conductor_id)); });
    [...recAntes, ...recDespues].forEach((x) => { if (x.vehiculo_id) ids.veh.add(String(x.vehiculo_id)); if (x.conductor_id) ids.cond.add(String(x.conductor_id)); });
    const placas = new Map();
    const nombres = new Map();
    if (ids.veh.size) (await db.vehiculo.findAll({ where: { id: { [Op.in]: [...ids.veh] } }, attributes: ['id', 'placa'] })).forEach((v) => placas.set(String(v.id), v.placa));
    if (ids.cond.size) (await db.conductores.findAll({ where: { id: { [Op.in]: [...ids.cond] } }, attributes: ['id', 'conductor'] })).forEach((c) => nombres.set(String(c.id), c.conductor));
    const placa = (id) => (id ? placas.get(String(id)) || `#${id}` : '—');
    const cond = (id) => (id ? nombres.get(String(id)) || `#${id}` : '—');

    const cambios = [];
    if (String(antes.vehiculo_id || '') !== String(despues.vehiculo_id || '')) {
      cambios.push({ tipo: 'Cambio de placa', antes: placa(antes.vehiculo_id), despues: placa(despues.vehiculo_id) });
    }
    if (String(antes.conductor_id || '') !== String(despues.conductor_id || '')) {
      cambios.push({ tipo: 'Cambio de conductor', antes: cond(antes.conductor_id), despues: cond(despues.conductor_id) });
    }
    const desc = (x) => (x ? `${placa(x.vehiculo_id)} · ${cond(x.conductor_id)}${x.observacion ? ` · ${x.observacion}` : ''}` : '—');
    const n = Math.max(recAntes.length, recDespues.length);
    for (let i = 0; i < n; i += 1) {
      const a = recAntes[i];
      const d = recDespues[i];
      if (a && d && JSON.stringify([a.vehiculo_id, a.conductor_id, a.observacion]) === JSON.stringify([d.vehiculo_id, d.conductor_id, d.observacion])) continue;
      if (!a && d) cambios.push({ tipo: 'Se agregó otra placa/conductor', antes: '—', despues: desc(d) });
      else if (a && !d) cambios.push({ tipo: 'Se quitó otra placa/conductor', antes: desc(a), despues: '—' });
      else cambios.push({ tipo: 'Se editó otra placa/conductor', antes: desc(a), despues: desc(d) });
    }
    return cambios;
  }

  // Llamar despues de guardar. antes/despues: objetos planos de la programacion.
  async notificar({ antes, despues, usuario }) {
    try {
      if (String(antes?.estado_listado || '') !== 'actualizado') return;
      const cambios = await this.detectarCambios(antes, despues);
      if (!cambios.length) return;
      const para = await this.destinatarios(await this.transportadorasDeLinea(antes, despues));
      if (!para.length) return;

      const contenedor = despues.contenedor || antes.contenedor || 'Sin contenedor';
      const fecha = String(despues.fecha || antes.fecha || '').slice(0, 10);
      const filas = cambios.map((c) => `<tr><td style="padding:6px 10px;border:1px solid #dee2e6"><b>${esc(c.tipo)}</b></td><td style="padding:6px 10px;border:1px solid #dee2e6">${esc(c.antes)}</td><td style="padding:6px 10px;border:1px solid #dee2e6">${esc(c.despues)}</td></tr>`).join('');
      const html = `
        <div style="font-family:Arial,sans-serif;font-size:14px;color:#212529">
          <p>Se modificó una línea del <b>Programador</b> que ya estaba actualizada en el Listado.</p>
          <table style="border-collapse:collapse;margin-bottom:12px">
            <tr><td style="padding:3px 10px 3px 0;color:#6c757d">Contenedor</td><td><b>${esc(contenedor)}</b></td></tr>
            <tr><td style="padding:3px 10px 3px 0;color:#6c757d">Fecha</td><td>${esc(fecha)}</td></tr>
            <tr><td style="padding:3px 10px 3px 0;color:#6c757d">Movimiento</td><td>${esc(despues.movimiento || '')}</td></tr>
            <tr><td style="padding:3px 10px 3px 0;color:#6c757d">BL / Booking</td><td>${esc(despues.bl || '')}</td></tr>
            <tr><td style="padding:3px 10px 3px 0;color:#6c757d">Modificado por</td><td>${esc(usuario || 'Desconocido')}</td></tr>
          </table>
          <table style="border-collapse:collapse">
            <tr style="background:#212529;color:#fff"><th style="padding:6px 10px;text-align:left">Cambio</th><th style="padding:6px 10px;text-align:left">Antes</th><th style="padding:6px 10px;text-align:left">Ahora</th></tr>
            ${filas}
          </table>
          <p style="color:#6c757d;font-size:12px;margin-top:14px">La línea quedó pendiente: recuerde presionar «Actualizar pendientes» y revisar la VUCE.</p>
        </div>`;
      const r = await this.email.send({
        destinatario: para.join(','),
        asunto: despues.contenedor || antes.contenedor
          ? `Cambio de placa/conductor en contenedor ${contenedor} (${fecha})`
          : `Cambio de placa/conductor en movimiento sin contenedor: ${despues.movimiento || ''} (${fecha})`,
        cuerpo: html,
      });
      if (r && r.success === false) console.error('Alerta cambio de vehiculo: no se envio el correo:', r.message);
    } catch (error) {
      console.error('Alerta cambio de vehiculo:', error?.message || error);
    }
  }
}

module.exports = AlertaCambioVehiculoService;
