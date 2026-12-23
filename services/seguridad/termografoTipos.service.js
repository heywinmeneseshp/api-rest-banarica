const boom = require('@hapi/boom');
const { QueryTypes } = require('sequelize');
const db = require('../../models');
const EmailService = require('../email.service');

// Tipos de termografo: catalogo, tipo de cada serial, tipos que acepta cada combo (fruta del cliente) y
// la verificacion que se hace al sincronizar el Programador con el Listado (aviso + correo).
// Articulos de termografo por defecto si no se han configurado (detalles.productos del modulo TERMOGRAFOS).
const TERMOGRAFOS_DEFECTO = ['TER9'];
const MODULO = 'TERMOGRAFOS';
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const q = (sql, replacements = {}, transaction) => db.sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });
const exec = (sql, replacements = {}, transaction) => db.sequelize.query(sql, { replacements, transaction });

class TermografoTiposService {
  constructor() {
    this.email = new EmailService();
  }

  // ── Catalogo ──
  async tipos() {
    return q(`SELECT t.id, t.nombre, t.activo,
        (SELECT COUNT(*) FROM termografo_serial_tipos s WHERE s.tipo_id = t.id) seriales
      FROM termografo_tipos t ORDER BY t.nombre`);
  }

  async guardarTipo({ id, nombre, activo }) {
    const n = String(nombre || '').trim();
    if (!n) throw boom.badRequest('Escribe el nombre del tipo');
    const [dup] = await q('SELECT id FROM termografo_tipos WHERE nombre = :n AND id <> :id', { n, id: id || 0 });
    if (dup) throw boom.conflict('Ya existe un tipo con ese nombre');
    if (id) {
      await exec('UPDATE termografo_tipos SET nombre = :n, activo = :a, updatedAt = NOW() WHERE id = :id', { n, a: activo === false ? 0 : 1, id });
    } else {
      await exec('INSERT INTO termografo_tipos (nombre, activo, createdAt, updatedAt) VALUES (:n, 1, NOW(), NOW())', { n });
    }
    return this.tipos();
  }

  // Seriales de termografo sin tipo (para saber que falta clasificar).
  async sinTipo() {
    const [r] = await q(`SELECT COUNT(*) n FROM serial_de_articulos sa
      LEFT JOIN termografo_serial_tipos st ON st.serial_articulo_id = sa.id
      WHERE sa.cons_producto IN (:t) AND st.id IS NULL`, { t: await this.articulos() });
    return Number(r?.n || 0);
  }

  // Termografos disponibles (sin usar ni dados de baja) con su almacen y su tipo actual, para elegirlos en la lista.
  async disponibles() {
    return q(`SELECT sa.id, sa.cons_producto articulo, sa.serial, sa.bag_pack, sa.s_pack, sa.m_pack, sa.l_pack, sa.cons_almacen almacen, sa.createdAt creado, st.tipo_id tipoId, t.nombre tipo
      FROM serial_de_articulos sa
      LEFT JOIN termografo_serial_tipos st ON st.serial_articulo_id = sa.id
      LEFT JOIN termografo_tipos t ON t.id = st.tipo_id
      WHERE sa.cons_producto IN (:t) AND sa.available = 1 AND sa.id_contenedor IS NULL AND (sa.dado_de_baja IS NULL OR sa.dado_de_baja = 0)
      ORDER BY (st.tipo_id IS NULL) DESC, sa.cons_almacen, sa.serial`, { t: await this.articulos() });
  }

  // Asigna un tipo a una lista de seriales de termografo (reemplaza el que tuvieran).
  async asignarSeriales({ seriales = [], tipoId }, username) {
    const lista = [...new Set((seriales || []).map((s) => String(s || '').trim()).filter(Boolean))];
    if (!lista.length) throw boom.badRequest('Escribe al menos un serial');
    const [tipo] = await q('SELECT id FROM termografo_tipos WHERE id = :id', { id: tipoId || 0 });
    if (!tipo) throw boom.badRequest('Elige un tipo de termografo');
    const encontrados = await q('SELECT id, serial FROM serial_de_articulos WHERE cons_producto IN (:t) AND serial IN (:lista)', { t: await this.articulos(), lista });
    for (const s of encontrados) {
      await exec(`INSERT INTO termografo_serial_tipos (serial_articulo_id, tipo_id, asignado_por, createdAt, updatedAt)
        VALUES (:sid, :tid, :u, NOW(), NOW())
        ON DUPLICATE KEY UPDATE tipo_id = VALUES(tipo_id), asignado_por = VALUES(asignado_por), updatedAt = NOW()`,
      { sid: s.id, tid: tipo.id, u: username || null });
    }
    const hallados = new Set(encontrados.map((s) => String(s.serial)));
    return { asignados: encontrados.length, noEncontrados: lista.filter((s) => !hallados.has(s)) };
  }

  // ── Recepcion de seriales ──
  // Cada termografo de la carga debe tener tipo: el de la columna "tipo_termografo" de la fila (por nombre) o el
  // elegido para toda la carga. Si alguno queda sin tipo, no se deja cargar. Devuelve Map serial -> tipo_id.
  async tiposDeCarga(data = [], tipoTermografoId = null, transaction) {
    const articulos = new Set(await this.articulos());
    const termografos = (data || []).filter((f) => articulos.has(String(f?.cons_producto || '').trim()));
    if (!termografos.length) return new Map();
    const tipos = await q('SELECT id, nombre FROM termografo_tipos WHERE activo = 1', {}, transaction);
    const porNombre = new Map(tipos.map((t) => [t.nombre.trim().toLowerCase(), Number(t.id)]));
    const porId = new Set(tipos.map((t) => Number(t.id)));
    const general = porId.has(Number(tipoTermografoId)) ? Number(tipoTermografoId) : null;
    const resultado = new Map();
    const sinTipo = [];
    const desconocidos = new Set();
    termografos.forEach((f) => {
      const nombre = String(f.tipo_termografo || '').trim();
      let id = general;
      if (nombre) {
        id = porNombre.get(nombre.toLowerCase()) || null;
        if (!id) desconocidos.add(nombre);
      }
      if (id) resultado.set(String(f.serial).trim(), id);
      else if (!nombre) sinTipo.push(String(f.serial).trim());
    });
    if (desconocidos.size) {
      throw boom.badRequest(`Tipo de termógrafo no registrado: ${[...desconocidos].join(', ')}. Créalo en Maestros > Tipos de termógrafos o corrige el archivo.`);
    }
    if (sinTipo.length) {
      throw boom.badRequest(`Especifica el tipo de termógrafo: ${sinTipo.length} serial(es) de termógrafo sin tipo (${sinTipo.slice(0, 10).join(', ')}${sinTipo.length > 10 ? '...' : ''}). No se cargó nada.`);
    }
    return resultado;
  }

  async guardarTiposDeCarga(tiposPorSerial, username, transaction) {
    if (!tiposPorSerial?.size) return;
    const seriales = [...tiposPorSerial.keys()];
    for (let i = 0; i < seriales.length; i += 1000) {
      const filas = await q('SELECT id, serial FROM serial_de_articulos WHERE cons_producto IN (:t) AND serial IN (:s)', { t: await this.articulos(), s: seriales.slice(i, i + 1000) }, transaction);
      for (const f of filas) {
        await exec(`INSERT INTO termografo_serial_tipos (serial_articulo_id, tipo_id, asignado_por, createdAt, updatedAt)
          VALUES (:sid, :tid, :u, NOW(), NOW())
          ON DUPLICATE KEY UPDATE tipo_id = VALUES(tipo_id), asignado_por = VALUES(asignado_por), updatedAt = NOW()`,
        { sid: f.id, tid: tiposPorSerial.get(String(f.serial).trim()), u: username || null }, transaction);
      }
    }
  }

  // ── Tipos que acepta cada combo ──
  // Tipos de termografo de todos los combos: { consecutivo: "USB, Radio Frecuencia" } (para la tabla de Combos).
  async tiposPorCombo() {
    const filas = await q(`SELECT co.consecutivo, GROUP_CONCAT(t.nombre ORDER BY t.nombre SEPARATOR ', ') tipos
      FROM termografo_combo_tipos ct
      JOIN combos co ON co.id = ct.combo_id
      JOIN termografo_tipos t ON t.id = ct.tipo_id
      GROUP BY co.consecutivo`);
    return Object.fromEntries(filas.map((f) => [f.consecutivo, f.tipos]));
  }

  async tiposDeCombo(consecutivo) {
    const [combo] = await q('SELECT id FROM combos WHERE consecutivo = :c', { c: consecutivo });
    if (!combo) throw boom.notFound('Combo no encontrado');
    const filas = await q('SELECT tipo_id FROM termografo_combo_tipos WHERE combo_id = :id', { id: combo.id });
    return filas.map((f) => Number(f.tipo_id));
  }

  async guardarTiposDeCombo(consecutivo, tipoIds = []) {
    const [combo] = await q('SELECT id FROM combos WHERE consecutivo = :c', { c: consecutivo });
    if (!combo) throw boom.notFound('Combo no encontrado');
    const ids = [...new Set((tipoIds || []).map(Number).filter(Boolean))];
    const t = await db.sequelize.transaction();
    try {
      await exec('DELETE FROM termografo_combo_tipos WHERE combo_id = :id', { id: combo.id }, t);
      for (const tid of ids) {
        await exec('INSERT INTO termografo_combo_tipos (combo_id, tipo_id, createdAt, updatedAt) VALUES (:c, :t, NOW(), NOW())', { c: combo.id, t: tid }, t);
      }
      await t.commit();
    } catch (e) {
      await t.rollback();
      throw e;
    }
    return ids;
  }

  // ── Configuracion (modulo TERMOGRAFOS): { alertaUsuarios: [usernames], productos: [consecutivos de articulo] } ──
  async config() {
    const conf = await db.configuracion.findOne({ where: { modulo: MODULO } });
    try {
      const d = typeof conf?.detalles === 'string' ? JSON.parse(conf.detalles || '{}') : (conf?.detalles || {});
      return d && typeof d === 'object' ? d : {};
    } catch {
      return {};
    }
  }

  async guardarConfig(cambios) {
    const detalles = JSON.stringify({ ...(await this.config()), ...cambios });
    const conf = await db.configuracion.findOne({ where: { modulo: MODULO } });
    if (conf) await conf.update({ detalles });
    else await db.configuracion.create({ modulo: MODULO, habilitado: true, detalles });
  }

  // Articulos (productos con serial) que son termografos.
  async articulos() {
    const d = await this.config();
    const lista = Array.isArray(d.productos) ? d.productos.map(String).filter(Boolean) : [];
    return lista.length ? lista : TERMOGRAFOS_DEFECTO;
  }

  async guardarArticulos(productos = []) {
    const lista = [...new Set((productos || []).map((p) => String(p || '').trim()).filter(Boolean))];
    if (!lista.length) throw boom.badRequest('Marca al menos un artículo de termógrafo');
    const validos = await q('SELECT consecutivo FROM productos WHERE consecutivo IN (:l)', { l: lista });
    if (validos.length !== lista.length) throw boom.badRequest('Algún artículo no existe');
    await this.guardarConfig({ productos: lista });
    return lista;
  }

  // Productos con serial, para elegir cuales son termografos.
  async productosConSerial() {
    return q('SELECT consecutivo, name FROM productos WHERE serial = 1 ORDER BY name');
  }

  async usuariosAlerta() {
    const d = await this.config();
    return Array.isArray(d.alertaUsuarios) ? d.alertaUsuarios.map(String) : [];
  }

  async guardarUsuariosAlerta(usuarios = []) {
    const lista = [...new Set((usuarios || []).map((u) => String(u || '').trim()).filter(Boolean))];
    await this.guardarConfig({ alertaUsuarios: lista });
    return lista;
  }

  // ── Verificacion ──
  // Para cada contenedor: los termografos que tiene y las frutas (combos) del Listado. Si un combo tiene tipos
  // configurados y un termografo no es de esos tipos (o no tiene tipo), es una diferencia.
  async verificarContenedores(contenedorIds = []) {
    const ids = [...new Set((contenedorIds || []).map(Number).filter(Boolean))];
    if (!ids.length) return [];
    const termografos = await q(`SELECT sa.id_contenedor, sa.serial, st.tipo_id, t.nombre tipo
      FROM serial_de_articulos sa
      LEFT JOIN termografo_serial_tipos st ON st.serial_articulo_id = sa.id
      LEFT JOIN termografo_tipos t ON t.id = st.tipo_id
      WHERE sa.cons_producto IN (:t) AND sa.id_contenedor IN (:ids) AND (sa.dado_de_baja IS NULL OR sa.dado_de_baja = 0)`, { t: await this.articulos(), ids });
    if (!termografos.length) return [];
    const frutas = await q(`SELECT DISTINCT l.id_contenedor, c.contenedor, l.id_producto combo_id, co.nombre combo, cl.cod cliente
      FROM Listados l
      JOIN Contenedors c ON c.id = l.id_contenedor
      JOIN combos co ON co.id = l.id_producto
      LEFT JOIN clientes cl ON cl.id = co.id_cliente
      WHERE l.id_contenedor IN (:ids) AND (l.habilitado IS NULL OR l.habilitado = 1)`, { ids });
    if (!frutas.length) return [];
    const config = await q(`SELECT ct.combo_id, ct.tipo_id, t.nombre FROM termografo_combo_tipos ct
      JOIN termografo_tipos t ON t.id = ct.tipo_id WHERE ct.combo_id IN (:c)`, { c: [...new Set(frutas.map((f) => f.combo_id))] });
    const permitidos = new Map();
    config.forEach((c) => {
      if (!permitidos.has(c.combo_id)) permitidos.set(c.combo_id, []);
      permitidos.get(c.combo_id).push({ id: Number(c.tipo_id), nombre: c.nombre });
    });
    const diferencias = [];
    for (const f of frutas) {
      const lista = permitidos.get(f.combo_id);
      if (!lista?.length) continue;
      const ok = new Set(lista.map((x) => x.id));
      termografos
        .filter((tg) => Number(tg.id_contenedor) === Number(f.id_contenedor) && !ok.has(Number(tg.tipo_id)))
        .forEach((tg) => diferencias.push({
          contenedor: f.contenedor,
          cliente: f.cliente || '',
          combo: f.combo,
          serial: tg.serial,
          tipo: tg.tipo || 'Sin tipo registrado',
          permitidos: lista.map((x) => x.nombre).join(', '),
        }));
    }
    return diferencias;
  }

  // Verifica y, si hay diferencias, envia el correo a los usuarios configurados. Nunca hace fallar la sincronizacion.
  async verificarYAvisar(contenedorIds, usuario) {
    try {
      const diferencias = await this.verificarContenedores(contenedorIds);
      if (diferencias.length) await this.enviarCorreo(diferencias, usuario);
      return diferencias;
    } catch (error) {
      console.error('Verificacion de termografos:', error?.message || error);
      return [];
    }
  }

  async enviarCorreo(diferencias, usuario) {
    const usernames = await this.usuariosAlerta();
    if (!usernames.length) return;
    const usuarios = await q(`SELECT email FROM usuarios WHERE username IN (:u) AND (isBlock IS NULL OR isBlock = 0)`, { u: usernames });
    const para = [...new Set(usuarios.map((u) => String(u.email || '').trim()).filter((e) => e.includes('@')))];
    if (!para.length) return;
    const td = 'padding:6px 10px;border:1px solid #dee2e6';
    const filas = diferencias.map((d) => `<tr><td style="${td}"><b>${esc(d.contenedor)}</b></td><td style="${td}">${esc(d.cliente)}</td><td style="${td}">${esc(d.combo)}</td><td style="${td}">${esc(d.serial)}</td><td style="${td};color:#dc3545"><b>${esc(d.tipo)}</b></td><td style="${td}">${esc(d.permitidos)}</td></tr>`).join('');
    const contenedores = [...new Set(diferencias.map((d) => d.contenedor))];
    const html = `
      <div style="font-family:Arial,sans-serif;font-size:14px;color:#212529">
        <p>Al sincronizar el <b>Programador</b> con el <b>Listado</b> se encontraron frutas con un termógrafo de un tipo que el cliente no usa.</p>
        <table style="border-collapse:collapse">
          <tr style="background:#212529;color:#fff"><th style="padding:6px 10px;text-align:left">Contenedor</th><th style="padding:6px 10px;text-align:left">Cliente</th><th style="padding:6px 10px;text-align:left">Fruta (combo)</th><th style="padding:6px 10px;text-align:left">Termógrafo</th><th style="padding:6px 10px;text-align:left">Tipo asignado</th><th style="padding:6px 10px;text-align:left">Tipos del cliente</th></tr>
          ${filas}
        </table>
        <p style="color:#6c757d;font-size:12px;margin-top:14px">Sincronizado por ${esc(usuario || 'Desconocido')}. La sincronización no se detuvo.</p>
      </div>`;
    const r = await this.email.send({
      destinatario: para.join(','),
      asunto: `Termógrafo diferente al del cliente: ${contenedores.slice(0, 3).join(', ')}${contenedores.length > 3 ? ` y ${contenedores.length - 3} más` : ''}`,
      cuerpo: html,
    });
    if (r && r.success === false) console.error('Alerta de termografos: no se envio el correo:', r.message);
  }
}

module.exports = TermografoTiposService;
