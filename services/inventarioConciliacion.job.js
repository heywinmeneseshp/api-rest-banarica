const { Op } = require('sequelize');
const db = require('../models');
const InventarioService = require('./inventario.service');
const EmailService = require('./email.service');

// Conciliacion diaria del inventario (6:00 a.m. hora de Colombia): compara stock vs seriales disponibles
// y vs historial desde el corte. Si hay diferencias, avisa por correo a los destinatarios configurados en
// configuracion (modulo 'ConciliacionInventario', detalles: { correos: [...], usuarios: [username] }). No cambia datos.
const MODULO = 'ConciliacionInventario';
const HORA = 6;
const REVISION_MS = 30 * 60 * 1000;
const ZONA = 'America/Bogota';
const fechaColombia = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: ZONA });
const horaColombia = (d = new Date()) => Number(d.toLocaleString('en-US', { timeZone: ZONA, hour: 'numeric', hour12: false })) % 24;

const inventario = new InventarioService();
const email = new EmailService();
let corriendo = false;

async function leerConfig() {
  const fila = await db.configuracion.findOne({ where: { modulo: MODULO } });
  let detalles = {};
  try { detalles = JSON.parse(fila?.detalles || '{}'); } catch { detalles = {}; }
  return { fila, detalles };
}

async function guardar(detalles) {
  const texto = JSON.stringify(detalles);
  const fila = await db.configuracion.findOne({ where: { modulo: MODULO } });
  if (fila) await db.configuracion.update({ detalles: texto }, { where: { modulo: MODULO } });
  else await db.configuracion.create({ modulo: MODULO, habilitado: true, detalles: texto });
}

const td = (v) => `<td style="padding:2px 6px;border:1px solid #ddd">${v ?? ''}</td>`;

async function revisar({ forzar = false } = {}) {
  if (corriendo) return null;
  const hoy = fechaColombia();
  const { detalles } = await leerConfig();
  if (!forzar && (detalles.ultima === hoy || horaColombia() < HORA)) return null;
  corriendo = true;
  try {
    const { corte, filas } = await inventario.conciliacion({ soloDiferencias: true });
    // Destinatarios: correos sueltos + correo de los usuarios elegidos (no bloqueados).
    const usuarios = (detalles.usuarios || []).length
      ? await db.usuarios.findAll({ attributes: ['email'], where: { username: detalles.usuarios, isBlock: { [Op.not]: true } }, raw: true })
      : [];
    const correos = [...new Set([...(detalles.correos || []), ...usuarios.map((u) => u.email)].map((c) => String(c || '').trim()).filter(Boolean))];
    if (filas.length && correos.length) {
      const cuerpo = `<p>Conciliacion de inventario ${hoy}: ${filas.length} diferencia(s). Historial comparado desde ${corte}.</p>
        <table style="border-collapse:collapse;font-size:12px"><tr>${['Almacen', 'Codigo', 'Articulo', 'Stock', 'Seriales disp.', 'Dif. seriales', 'Esperado historial', 'Dif. historial'].map((h) => `<th style="padding:2px 6px;border:1px solid #ddd">${h}</th>`).join('')}</tr>
        ${filas.slice(0, 300).map((f) => `<tr>${[f.cons_almacen, f.cons_producto, f.producto, f.stock, f.disponibles, f.dif_seriales, f.historial, f.dif_historial].map(td).join('')}</tr>`).join('')}</table>`;
      await email.send(correos.join(', '), `Conciliacion de inventario ${hoy} - ${filas.length} diferencia(s)`, cuerpo);
    }
    console.log(`[Inventario] Conciliacion ${hoy}: ${filas.length} diferencia(s).`);
    await guardar({ ...detalles, ultima: hoy, diferencias: filas.length });
    return { fecha: hoy, diferencias: filas.length };
  } catch (e) {
    console.error('[Inventario] Error en la conciliacion diaria:', e.message);
    return null;
  } finally {
    corriendo = false;
  }
}

function iniciar() {
  if (process.env.NODE_ENV !== 'production') return;
  const tick = () => revisar().catch((e) => console.error('[Inventario] Error al revisar la conciliacion:', e.message));
  setTimeout(tick, 3 * 60 * 1000).unref();
  setInterval(tick, REVISION_MS).unref();
}

module.exports = { iniciar, revisar };
