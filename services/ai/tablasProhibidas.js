// Tablas que el asistente de IA NUNCA puede ver (credenciales, hashes, secretos, datos internos).
// La usan el asistente (para filtrar y validar el SQL) y scripts/crear-usuario-lectura.js (para NO
// conceder SELECT sobre ellas al usuario de solo lectura).
//
// Esta lista es obligatoria: AI_TABLAS_PROHIBIDAS (.env) solo puede AGREGAR tablas, nunca quitar
// estas. Asi un .env mal escrito no expone la tabla de usuarios ni la configuracion (que guarda,
// entre otras cosas, la clave del correo SMTP).
const OBLIGATORIAS = [
  'usuarios', // hashes de contrasenas
  'configuracions', // configuracion del sistema: SMTP con contrasena, carpetas de Drive, permisos
  'almacenes_por_usuarios',
  'transportadoras_por_usuarios',
  'solicitudes_idempotentes', // respuestas guardadas de la cola offline
  'llenados_puerto', // envios completos de la app de puerto
  'sequelizemeta',
  'sequelizedata',
  'tmp_actualizacion',
];

function tablasProhibidas(extraDesdeEnv = process.env.AI_TABLAS_PROHIBIDAS) {
  const extra = String(extraDesdeEnv || '')
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...OBLIGATORIAS, ...extra])];
}

module.exports = { tablasProhibidas, OBLIGATORIAS };
