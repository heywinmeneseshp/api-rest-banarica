require('dotenv').config();

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  autoBootstrap: process.env.AUTO_BOOTSTRAP !== 'false',
  apiKey: process.env.API_KEY,
  secret: process.env.SECRET,
  recoverySecret: process.env.RECOVERY_SECRET || process.env.SECRET,
  email: process.env.EMAIL,
  password: process.env.PASSWORD,
  smtpHost: process.env.SMTP_HOST || 'smtp.gmail.com',
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpSecure: process.env.SMTP_SECURE !== 'false',
  corsOrigin: process.env.CORS_ORIGIN || '',
  frontendUrl: process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:3000',
  seedAdminUsername: process.env.SEED_ADMIN_USERNAME || 'admin',
  seedAdminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@banarica.local',
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || 'Admin123*',
  // Webhook a api-rest-corbana: se llama al terminar de cargar un Excel de
  // Programación de Corte, para avisarle a Corbana que traiga esa semana de
  // nuevo — así no tienen que apretar "Sincronizar" a mano allá. En espejo
  // de nuestro propio API_KEY, pero para el sentido inverso.
  corbanaApiUrl: process.env.CORBANA_API_URL || '',
  corbanaApiKey: process.env.CORBANA_API_KEY || '',
  // Docs de Swagger en /api-docs. Prendidas por defecto fuera de produccion;
  // en produccion quedan apagadas salvo que se ponga SWAGGER_ENABLED=true
  // explicitamente (evita exponer el mapa completo de endpoints por defecto).
  swaggerEnabled: process.env.SWAGGER_ENABLED === 'true',
  // Asistente de IA (Nemotron de NVIDIA). El asistente NUNCA escribe: usa una
  // conexion MySQL aparte con un usuario que solo tiene GRANT SELECT.
  nemotronApiKey: process.env.NEMOTRON_API_KEY || '',
  nemotronBaseUrl: process.env.NEMOTRON_BASE_URL || 'https://integrate.api.nvidia.com/v1',
  nemotronModel: process.env.NEMOTRON_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  aiDbUser: process.env.AI_DATABASE_USER || '',
  aiDbPassword: process.env.AI_DATABASE_PASSWORD || '',
  aiDbName: process.env.AI_DATABASE_NAME || '',
  aiDbHost: process.env.AI_DATABASE_HOST || '',
  aiDbPort: process.env.AI_DATABASE_PORT || '',
  // Tablas que el asistente no puede leer ni siquiera con el usuario de solo
  // lectura (credenciales, hashes de contrasena, secretos de configuracion).
  // Tablas ADICIONALES que el asistente no puede ver (las obligatorias estan en services/ai/tablasProhibidas.js).
  aiTablasProhibidas: process.env.AI_TABLAS_PROHIBIDAS || '',
  // Lista separada por comas de roles que pueden usar el asistente. Vacio =
  // cualquier usuario autenticado.
  aiRolesPermitidos: process.env.AI_ROLES_PERMITIDOS || '',
  // Alcance del asistente: 'contenedores' (solo contenedores, bookings/BL y termografos; por defecto)
  // o 'completo' (ademas puede hacer consultas SQL de lectura sobre el resto de la base).
  aiAlcance: process.env.AI_ALCANCE || 'contenedores',
};

module.exports = env;

