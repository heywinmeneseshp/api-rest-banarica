# Asistente de IA (Nemotron / NVIDIA) — solo lectura

Asistente conversacional integrado en la barra de navegación del front (`app-banarica`)
que responde preguntas sobre la operación consultando **directamente la base de datos
MySQL en modo lectura**.

- **Modelo:** `nvidia/nemotron-3.5-lightning-30b-a3b` vía `https://integrate.api.nvidia.com/v1`.
- **Backend:** `POST /api/v1/asistente/chat` (requiere JWT).
- **Frontend:** icono de robot en el navbar, justo antes del perfil del usuario.

---

## 1. Cómo funciona

```
Navbar (icono IA)
   └─ POST /api/v1/asistente/chat  { mensajes: [{role, content}, ...] }
        └─ AsistenteService (routes/ai/asistente.router.js → services/ai/asistente.service.js)
             ├─ Nemotron (OpenAI SDK + function calling)
             └─ MySQL con usuario AI_DATABASE_USER (GRANT SELECT)
                  herramientas: listar_tablas · describir_tabla · consultar_datos
```

El modelo **no recibe un volcado de la base**: recibe herramientas. Primero descubre el
esquema real (`SHOW TABLES`, `SHOW COLUMNS`) y luego ejecuta `SELECT` acotados.

### Defensas en profundidad (3 capas)

1. **Usuario MySQL de solo lectura.** `scripts/crear-usuario-lectura.js` crea
   `banarica_ai_ro` y concede `SELECT` tabla por tabla. No tiene `INSERT/UPDATE/DELETE/DDL`.
2. **Validador de SQL en la app** (`prepararConsulta`):
   - una sola sentencia (sin `;` intermedio);
   - debe empezar por `SELECT` o `WITH`;
   - bloquea palabras de escritura/DDL (`insert`, `update`, `delete`, `drop`, `alter`,
     `create`, `truncate`, `grant`, `call`, `into outfile`, …);
   - bloquea las tablas de `AI_TABLAS_PROHIBIDAS`;
   - añade `LIMIT 200` si la consulta no trae límite y recorta la respuesta.
3. **Tablas prohibidas por defecto:** `usuarios` (hashes de contraseña, tokens de
   recuperación), `configuracion` (contraseña SMTP) y `solicitud_idempotente`.

Además el endpoint exige JWT y aplica un throttle simple por usuario (2 s entre preguntas).

---

## 2. Configuración

### 2.1 Variables de entorno

Añadir al `.env` de la API (ver `.env.example`):

```env
# Nemotron / NVIDIA
NEMOTRON_API_KEY=nvapi-...
NEMOTRON_BASE_URL=https://integrate.api.nvidia.com/v1
NEMOTRON_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b

# Usuario MySQL de solo lectura
AI_DATABASE_USER=banarica_ai_ro
AI_DATABASE_PASSWORD=<clave larga y aleatoria>
#AI_DATABASE_HOST=banarica-mysql
#AI_DATABASE_PORT=3306
#AI_DATABASE_NAME=logistica
AI_TABLAS_PROHIBIDAS=usuarios,configuracion,solicitud_idempotente

# Opcional: limitar el asistente a ciertos roles (vacío = cualquier usuario con sesión)
#AI_ROLES_PERMITIDOS=Super administrador
```

Si `AI_DATABASE_HOST/NAME/PORT` quedan vacíos se reutilizan los `DATABASE_*` del
entorno activo (`NODE_ENV`).

### 2.2 Crear el usuario de solo lectura

Con el usuario de la aplicación (debe poder hacer `CREATE USER` / `GRANT`):

```bash
npm run db:crear-usuario-lectura
```

Salida esperada:

```
OK: SELECT concedido sobre N tablas.
Excluidas (sin acceso): usuarios, configuracion, solicitud_idempotente
```

El script es **idempotente**: vuelve a ejecutarlo si añades tablas nuevas o cambias la
contraseña. Revoca permisos previos antes de conceder los actuales.

### 2.3 Verificar

```bash
# debe poder leer
mysql -h <host> -u banarica_ai_ro -p -e "SELECT COUNT(*) FROM productos" logistica

# debe fallar (permiso denegado)
mysql -h <host> -u banarica_ai_ro -p -e "DELETE FROM productos" logistica
```

---

## 3. API

### `POST /api/v1/asistente/chat`

Requiere `Authorization: Bearer <jwt>`.

```json
{
  "mensajes": [
    { "role": "user", "content": "¿Cuántos contenedores hay por naviera este mes?" }
  ]
}
```

Respuesta:

```json
{
  "respuesta": "| Naviera | Contenedores |\n|---|---|\n| ... | ... |",
  "consultas": [
    { "sql": "SELECT ...", "filas": 12, "motivo": "..." }
  ]
}
```

- `consultas` sirve para auditar qué se ejecutó (el front lo muestra en un desplegable).
- Errores: `400` pregunta inválida, `401` sin JWT, `403` rol no permitido,
  `424` configuración faltante (clave/modelo/usuario), `429` throttling, `502` fallo del proveedor.

### `GET /api/v1/asistente/estado`

Devuelve `{ disponible, modelo, soloLectura }` para diagnóstico.

---

## 4. Frontend

- `src/components/shared/Header/AsistenteIA.jsx`: modal de chat, sugerencias, historial en
  memoria y visualización de las consultas SQL ejecutadas.
- `src/services/api/asistente.js`: cliente HTTP (`preguntarAlAsistente`, `estadoAsistente`).
- `src/components/shared/Header/Header.jsx`: icono `FaRobot` antes del botón de perfil.

El historial vive solo en memoria del modal: al cerrar sesión o recargar se pierde. No se
persiste en `localStorage` para no dejar respuestas con datos operativos en el equipo.

---

## 5. Limitaciones conocidas

- El modelo puede tardar varios segundos (razonamiento). El cliente tiene timeout de 180 s.
- No hay streaming: la respuesta llega completa.
- El throttle es en memoria por proceso; con varias réplicas hay que moverlo a Redis o a un
  middleware de rate limiting.
- Si `NODE_ENV=production` y `SWAGGER_ENABLED` está apagado, la documentación no se publica
  (comportamiento existente).
- El asistente **no** conoce el contexto del usuario (almacén asignado, rol) más allá del JWT:
  responde sobre toda la base a la que el usuario de lectura tenga acceso. Si se requiere
  aislamiento por almacén/rol, hay que añadir filtros obligatorios en `prepararConsulta`.

---

## 6. Rotación de la clave

La clave de NVIDIA se compartió en texto plano durante el desarrollo. Debe rotarse en
<https://build.nvidia.com> y actualizarse solo en el `.env` del servidor (nunca en el repo).
`.env` está en `.gitignore`; `.env.example` solo lleva placeholders.
