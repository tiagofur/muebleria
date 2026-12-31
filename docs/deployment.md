# Granete — Guía Operativa de Despliegue en VPS (Producción)

> **Documento canónico de infraestructura y operaciones (F174 / #412).**
> Describe el aprovisionamiento, despliegue, seguridad, copias de seguridad y ciclo de vida de Granete en un servidor VPS dedicado.

---

## 1. Arquitectura de Producción

El stack de producción está empaquetado en contenedores Docker orquestados por `docker-compose.prod.yml`:

```text
               Internet (HTTPS 443 / HTTP 80 / HTTP/3 443-UDP)
                                  │
                         ┌────────▼────────┐
                         │   Caddy 2.8     │ (TLS automático, HSTS, Gzip/Zstd,
                         │ (Reverse Proxy) │  SPA Static Files & Header Security)
                         └───┬─────────┬───┘
                             │         │
               /api/*, /media/*         Static Assets (/srv)
                             │
                     ┌───────▼────────┐
                     │ Go Backend API │ (Multi-stage Alpine, Go 1.22,
                     │  (Puerto 8080) │  Migraciones embebidas al boot)
                     └───────┬────────┘
                             │ (Red interna privada)
                     ┌───────▼────────┐
                     │ PostgreSQL 16  │ (Volumen persistente,
                     │    (Alpine)    │  Healthchecks automáticos)
                     └────────────────┘
```

---

## 2. Requisitos Previos del Servidor

- **Hardware mínimo recomendado**:
  - 2 vCPU / 4 GB RAM (apto para 10–20 talleres concurrentes).
  - 40 GB SSD / NVMe (con backups offsite).
- **Sistema Operativo**:
  - Ubuntu 22.04 LTS / 24.04 LTS o Debian 12 (Bookworm).
- **Dominio y DNS**:
  - Registro DNS tipo `A` apuntando `app.granete.io` (o el dominio asignado) a la IP pública del VPS.
  - Puertos 80 (TCP), 443 (TCP/UDP) y 22 (SSH) abiertos.

---

## 3. Preparación Inicial del VPS

### 3.1 Actualización del sistema y firewall

```bash
# Conectar al VPS como root
ssh root@tu-ip-vps

# Actualizar repositorios y paquetes
apt update && apt upgrade -y

# Instalar utilidades esenciales
apt install -y curl git ufw htop ca-certificates gnupg

# Configurar Firewall UFW (Seguridad estricta)
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp    # SSH
ufw allow 80/tcp    # HTTP (Caddy ACME challenge)
ufw allow 443/tcp   # HTTPS
ufw allow 443/udp   # HTTP/3 QUIC
ufw enable
```

### 3.2 Instalación de Docker y Docker Compose

```bash
# Agregar la clave GPG oficial de Docker
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc

# Agregar el repositorio de Docker a las fuentes de APT
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  tee /etc/apt/sources.list.d/docker.list > /dev/null

apt update
apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

# Habilitar servicio Docker
systemctl enable --now docker
```

---

## 4. Despliegue de Granete

### 4.1 Clonar el repositorio y configurar variables de entorno

```bash
# Crear directorio de despliegue
mkdir -p /opt/granete && cd /opt/granete

# Clonar el repositorio
git clone https://github.com/tiagofur/muebleria.git .

# Crear el archivo .env a partir de la plantilla de producción
cp .env.production.example .env

# Generar secretos criptográficos reales
JWT_SECRET_GEN=$(openssl rand -base64 48)
REFRESH_TOKEN_PEPPER_GEN=$(openssl rand -base64 48)
MEDIA_SIGNING_KEY_GEN=$(openssl rand -base64 48)
DB_PASS_GEN=$(openssl rand -base64 32)

# Editar el archivo .env con los valores de tu dominio y secretos
nano .env
```

Asegúrate de que `.env` contenga:
```ini
DOMAIN=app.granete.io
POSTGRES_USER=granete_prod
POSTGRES_PASSWORD=tu_password_generado
POSTGRES_DB=granete_prod
JWT_SECRET=tu_jwt_secret_generado
REFRESH_TOKEN_PEPPER=tu_pepper_refresh_independiente
MEDIA_SIGNING_KEY=tu_media_signing_key_independiente
CORS_ALLOWED_ORIGINS=https://app.granete.io
RATE_LIMIT_RPS=0.5
RATE_LIMIT_BURST=10
MEDIA_DIR=/data/media
```

Proteger permisos del archivo de configuración:
```bash
chmod 600 .env
```

### 4.2 Construir e Iniciar los Servicios

```bash
# Construir imágenes e iniciar contenedores en segundo plano
docker compose -f docker-compose.prod.yml --env-file .env up -d --build

# Verificar el estado de los contenedores
docker compose -f docker-compose.prod.yml ps
```

### 4.3 Inicializar el Administrador Global (SuperAdmin)

El backend Go no crea cuentas por defecto al arrancar. Ejecuta el CLI administrativo dentro del contenedor. Son **dos pasos** separados:

```bash
# Paso 1: Crear el usuario admin
docker compose -f docker-compose.prod.yml exec backend \
  /app/admin create --email admin@granete.io --name "Super Admin"

# Paso 2: Promoverlo a platform admin (consola /platform)
docker compose -f docker-compose.prod.yml exec backend \
  /app/admin create-platform-admin --email admin@granete.io
```

El CLI solicitará la contraseña de forma segura sin eco en terminal.

### 4.4 Verificar que todo funciona

```bash
# Verificar que el backend puede trabajar (ver «Salud del servidor»)
docker compose -f docker-compose.prod.yml exec backend \
  wget -qO- http://localhost:8080/api/health/ready
# Si no responde nada, la causa está en: logs backend | grep "health component"

# Verificar logs de arranque
docker compose -f docker-compose.prod.yml logs --tail=20 backend
```

### 4.5 Datos demo (opcional y explícito)

**Política:** ni las migraciones ni el arranque del backend insertan NUNCA
datos de negocio (materiales, componentes, módulos, clientes, cotizaciones…).
Una instalación fresca queda vacía y lista para el onboarding real del taller
(`docs/pilot-onboarding.md`). Esto está pineado por
`TestMigrations_NoBusinessData` — ninguna migración puede volver a sembrar
ítems.

El catálogo demo (plantilla: tableros, herrajes, módulos, clientes y obra
"Demo plantilla") existe sólo como **comando explícito**, para cuando quieras
una base con datos para probar o expandir:

```bash
# Dentro del contenedor (o en local contra la DB destino):
docker compose -f docker-compose.prod.yml exec backend /app/admin seed
#   o, desde el repo:  cd backend-go && go run ./cmd/admin seed

# Por API, sólo fuera de producción (requiere sesión de taller con rol que
# muta catálogo). Con GRANETE_ENV=production responde 403 (#1833):
curl -X POST https://TU_HOST/api/seed -H "Authorization: Bearer <token>"
```

El seed es idempotente (si la organización ya tiene tableros, no duplica) y
sembría UNA organización: `admin seed --org <slug>` (por defecto la inicial).
Al terminar, `admin seed` asigna dueño (el primer admin activo) sólo a la obra
y los clientes que creó el seed; una obra o cliente real sin dueño queda igual.
Para un taller piloto real NO lo corras: el flujo canónico es clonar el
catálogo base desde la consola de plataforma.

**Limpiar el demo** (F181): `admin clean-demo-data [--apply] [--org <slug>]`.
Dry-run por defecto — reporta exactamente qué borraría sin tocar nada; con
`--apply` elimina todos los rows del seed (catálogo demo, clientes "Cliente
Plantilla"/"Cliente Demo", obra "Demo plantilla", template "Cocina estándar
3 m") en la organización indicada —o en todas—. La obra, los clientes y la
plantilla se reconocen por el id que les dio el seed, no por el nombre: una obra
real de un cliente que se llame "Cliente Demo" no se toca. Cualquier row demo que data
REAL referencie (obras, plantillas o módulos del usuario) se conserva y se
reporta como skipped. Ejemplo de ciclo completo sobre una base de prueba:

```bash
go run ./cmd/admin clean-demo-data            # 1. revisar el reporte
go run ./cmd/admin clean-demo-data --apply    # 2. borrar el demo
go run ./cmd/admin seed                       # 3. (opcional) volver a sembrar
```

> Histórico: `admin seed` comenzaba con un `TRUNCATE` global que borraba el
> catálogo de TODAS las organizaciones antes de sembrar (y su backfill de
> owners cruzaba orgs). Desde F181 ya no trunca — respeta lo existente y el
> reset explícito es `clean-demo-data`.

---

## 5. Mantenimiento y Operaciones Diarias

### 5.1 Verificación de Logs en Tiempo Real

```bash
# Ver logs del backend
docker compose -f docker-compose.prod.yml logs -f backend

# Ver logs de acceso y certificados de Caddy
docker compose -f docker-compose.prod.yml logs -f caddy

# Ver logs de la base de datos
docker compose -f docker-compose.prod.yml logs -f postgres
```

### 5.2 Copias de Seguridad Automatizadas (Backups)

El script versionado `scripts/backup.sh` ejecuta backup de **PostgreSQL y media** con rotación automática.

1. Copiar el script al VPS (o ejecutarlo desde el repo clonado):

```bash
# Desde /opt/granete
scripts/backup.sh

# Opciones:
#   --db-only              Solo PostgreSQL
#   --media-only           Solo archivos media
#   --retention-days=7     Rotación personalizada
#   BACKUP_DIR=/otra/ruta  Directorio de destino
```

2. Configurar un cron job nocturno:

```bash
(crontab -l 2>/dev/null; echo "0 3 * * * /opt/granete/scripts/backup.sh >> /var/log/granete-backup.log 2>&1") | crontab -
```

3. Verificar que el backup funciona:

```bash
scripts/backup.sh --dry-run  # Solo muestra el plan, no ejecuta
scripts/backup.sh            # Ejecuta el backup completo
ls -la /var/backups/granete/  # Ver archivos generados
```

**Nota importante**: `scripts/backup.sh` cubre PostgreSQL Y archivos media. Antes de este cambio, el backup inline del runbook solo protegía PostgreSQL y afirmaba que era un backup completo sin incluir los archivos de catálogo e imágenes de proyectos. Los scripts versionados corrigen esto.

### 5.3 Actualización de Versión (Deploy Rolling)

Para actualizar a una nueva versión del código sin pérdida de datos:

```bash
cd /opt/granete

# 1. Obtener los últimos cambios de git
git pull origin main

# 2. PASO OBLIGATORIO: gate de Pilot Readiness (aislamiento multi-org + backup/restore).
#    Sin DB alcanzable FALLA — nunca desplegar con el gate en rojo (docs/pilot-readiness.md).
scripts/pilot-gate.sh --fresh-container   # o --dsn postgres://… contra una base de staging
#    Si hay fábricas y tiendas vinculadas, también el de la red de talleres (§6 de ese documento):
scripts/sales-network-gate-b.sh --stage postgres

# 3. Reconstruir frontend y backend y reiniciar servicios
docker compose -f docker-compose.prod.yml --env-file .env up -d --build

# 4. Las migraciones de base de datos se ejecutan automáticamente en el arranque del backend
docker compose -f docker-compose.prod.yml logs --tail=50 backend
```

El contenedor `web` reemplaza en cada arranque el contenido del volumen `web_dist`
con el build de su imagen (#1766): tras `--build`, Caddy sirve la versión nueva sin
borrar el volumen a mano. La imagen web se construye con base de assets absoluta
(`GRANETE_WEB_BASE=/`), de modo que recargar una URL profunda como
`/proyectos/<id>` carga el bundle correcto.

### 5.4 Rollback

Si una actualización causa problemas, revertir a una versión anterior:

```bash
cd /opt/granete

# 1. Identificar la versión anterior (commit hash o tag)
git log --oneline -5

# 2. Revertir al código conocido
git checkout <commit-hash-or-tag>

# 3. Reconstruir y reiniciar
docker compose -f docker-compose.prod.yml --env-file .env up -d --build

# 4. Verificar que el backend arranca correctamente
docker compose -f docker-compose.prod.yml logs --tail=20 backend

# 5. Si hay migraciones nuevas en la versión rota que no se pueden revertir,
#    restaurar la base de datos desde el último backup conocido (ver §6)
```

**Nota**: Las migraciones de base de datos son unidireccionales. Si la versión rota aplicó migraciones nuevas, el rollback de código puede dejar la DB in-compatible. En ese caso, restaurar desde backup con `scripts/restore.sh` es la ruta segura.

---

## 6. Recuperación ante Desastres (Disaster Recovery)

Para restaurar una copia de seguridad completa (PostgreSQL + archivos media):

### 6.1 Restauración completa

```bash
cd /opt/granete

# Ver qué backups existen
ls -la /var/backups/granete/

# Restaurar (reemplaza DB actual y archivos media)
scripts/restore.sh /var/backups/granete/granete_YYYY-MM-DD_HHMMSS.sql.gz
```

El script `restore.sh` ejecuta automáticamente:
1. Comprueba los archivos y la imagen del backend antes de cambiar nada.
2. Backup de seguridad de la DB actual (por si acaso).
3. Detiene el backend para evitar escrituras concurrentes.
4. Reemplaza la base completa en una sola transacción. Si el backup falla a la
   mitad, la base queda como estaba y el backend vuelve a arrancar.
5. Aplica las migraciones que le falten al backup y repone los permisos de la
   base. Si no puede, el backend **queda detenido** y el script dice cómo seguir.
6. Restaura archivos media al volumen Docker y corrige su dueño.
7. Reinicia el backend y espera a `/api/health/ready`.
8. Reporta conteo de tablas y archivos media vs URLs en DB (para detectar huérfanos).

#### Permisos de la base

Un backup no guarda los permisos del rol de la aplicación (`granete_app`). Antes
de #461, `restore.sh` no los reponía: la aplicación funcionaba, pero su rol podía
leer los tokens de cambio de contraseña y modificar la auditoría. **Si alguna
vez restauraste con una versión anterior del script, o con `pg_restore` a mano**,
revisalo y corregilo. No hace falta detener nada:

```bash
# Sólo muestra lo que está mal
docker compose -f docker-compose.prod.yml exec backend /app/admin repair-permissions
# Lo corrige
docker compose -f docker-compose.prod.yml exec backend /app/admin repair-permissions --apply
```

El comando compara la base con otra temporal, creada sólo con las migraciones y
borrada al terminar. Corrige lo que tienen de más o de menos `granete_app` y
`PUBLIC`; los permisos que hayas dado a otros roles no se tocan, pero un backup
tampoco los guarda. Aun sin `--apply`, deja al rol `granete_app` sin atributos
especiales, como `BYPASSRLS`, igual que las migraciones.

El script restaura el esquema `public`, el único que usa Granete. Si agregaste
otro esquema a la base, la restauración se detiene sin cambiar nada.

Esa versión anterior también podía dejar las fotos sin permiso de escritura. Si
`/api/health/ready` muestra `media` en `degraded`:

```bash
docker compose -f docker-compose.prod.yml exec -u root backend chown -R appuser:appgroup /data/media
```

### 6.2 Verificación post-restore

Después de restaurar, verificar manualmente:

1. Abrir la aplicación en el navegador y verificar que carga.
2. Iniciar sesión como admin.
3. Revisar que las imágenes de catálogo aparezcan (no broken images).
4. Si hay URLs huérfanas (archivos perdidos), corre primero `admin clean-media`
   sin `--apply`: lista cada URL del catálogo cuyo archivo falta en la partición de
   su organización (`MEDIA_DIR/<orgId>/<nombre>`, ADR-0004), con la organización y
   el id. Si la media se restauró en otra ruta, corrige `MEDIA_DIR` antes de seguir.
   Sólo cuando la lista sea la esperada, `--apply` vacía esas columnas (cada fila,
   acotada a su organización) para que el catálogo muestre «Sin foto». Antes de
   #1835 el comando buscaba en `MEDIA_DIR/<nombre>` y vaciaba el catálogo entero.

### 6.3 Qué cubre y qué NO cubre el restore

| Componente | Cubierto | Notas |
|-----------|----------|-------|
| PostgreSQL (todos los datos) | ✅ | Reemplazo completo en una transacción, con sus permisos |
| Archivos media (catálogo, fotos) | ✅ | Volumen `granete_media_data` |
| Caddy certificates | ❌ | Caddy los regenera automáticamente via ACME |
| Docker images | ❌ | Re-build con `--build` en el compose |
| Configuración `.env` | ❌ | Nunca se backup (secrets); re-crear manualmente |

---

## 7. Estrategia de Copias de Seguridad Offsite

Las copias locales en el VPS no protegen contra fallo del disco o pérdida del servidor.

**Recomendaciones para talleres piloto (2–5 instancias):**

```bash
# Opción A: rsync a un segundo servidor (recomendado)
# Configurar SSH key-based auth al servidor de backup
rsync -avz --delete /var/backups/granete/ user@backup-server:/backups/granete/

# Opción B: Upload a bucket S3-compatible (MinIO, Backblaze B2, etc.)
aws s3 sync /var/backups/granete/ s3://mi-bucket-granete/backups/ \
  --storage-class STANDARD_IA

# Opción C: Copia a disco USB externo (mínimo viable)
mount /dev/sdb1 /mnt/usb
rsync -avz /var/backups/granete/ /mnt/usb/granete-backup/
umount /mnt/usb
```

**Frecuencia recomendada**: sincronizar offsite al menos una vez por día (puede ser otro cron job con rsync). Para talleres piloto, un rsync diario al segundo servidor es suficiente.

---

## 8. Variables de Entorno — Referencia

| Variable | Requerida | Default | Descripción |
|----------|-----------|---------|-------------|
| `DOMAIN` | Sí | `localhost` | Dominio público (Caddy TLS + CORS) |
| `POSTGRES_USER` | Sí | `granete_prod` | Usuario PostgreSQL |
| `POSTGRES_PASSWORD` | Sí | — | Contraseña PostgreSQL (requerida) |
| `POSTGRES_DB` | Sí | `granete_prod` | Nombre de la base de datos |
| `APP_DATABASE_PASSWORD` | Sí | — | Contraseña del login de runtime `granete_app` (sin superuser ni `BYPASSRLS`). Distinta de `POSTGRES_PASSWORD`; ver [PostgreSQL RLS operations](postgresql-rls-operations.md) |
| `DATABASE_URL` / `MIGRATION_DATABASE_URL` | Fijado | (compose) | `docker-compose.prod.yml` los arma: runtime = `granete_app`, migraciones = `POSTGRES_USER`. El backend corre migraciones con el segundo, cierra ese pool y sirve HTTP sólo con el primero |
| `JWT_SECRET` | Sí | — | Secreto JWT, >= 32 bytes (requerida) |
| `JWT_KEYRING` | No | — | JSON `{"active_kid":"k1","keys":{...}}` para rotar claves sin downtime (ADR-0007). Al migrar desde `JWT_SECRET` solo, registrar el secreto viejo bajo el kid `legacy` |
| `JWT_ISSUER` | No | `granete-api` | Issuer de los tokens ver5 |
| `MFA_ENCRYPTION_KEYS` | Sí | — | Keyring dedicado (#460 SEC-7) que cifra secretos TOTP y verificadores de códigos de recuperación. Forma de rotación `{"active_kid":"k1","keys":{"k1":"<base64 32B>"}}`; también acepta `MFA_ENCRYPTION_KEY` (una sola clave base64). Quitar un kid obliga a re-enrolar a sus usuarios. Sin él el backend no arranca |
| `REFRESH_TOKEN_PEPPER` | Sí | — | Pepper independiente >= 32 bytes para HMAC-SHA-256 de refresh credentials; rotarlo revoca refresh y requiere re-login coordinado |
| `MEDIA_SIGNING_KEY` | Sí | — | Key independiente >= 32 bytes (#460 SEC-3) para firmar media grants `media_read` de 3 minutos por recurso exacto; rotarla sólo invalida grants en vuelo |
| `CORS_ALLOWED_ORIGINS` | Sí | — | Orígenes CORS permitidos, separados por coma; exactos, nunca `*` (el middleware refleja el origin y emite `Access-Control-Allow-Credentials: true` sólo para los exactos) |
| `GRANETE_ENV` | Fijado | `production` | `docker-compose.prod.yml` lo fija a `production` (no sobreescribible por `.env`): señal explícita de deployment que hace fail-closed la resolución del `Secure` de la cookie web |
| `WEB_REFRESH_COOKIE_SECURE` | No | `auto` | Atributo `Secure` de la cookie HttpOnly `granete_web_refresh` (#460 SEC-4A): `auto` (Secure salvo orígenes CORS loopback HTTP — forma local de dev/gates), `true` o `false`. Con `GRANETE_ENV=production`, cualquier resolución a `Secure=false` hace que el backend se niegue a arrancar |
| `RATE_LIMIT_RPS` | No | `0.2` | Requests/segundo para auth endpoints |
| `RATE_LIMIT_BURST` | No | `5` | Burst máximo para auth endpoints |
| `SMTP_HOST` | Recomendada | — | Servidor SMTP para enviar enlaces de restablecimiento e invitaciones (#1646). Vacío = sin email: el backend lo avisa al arrancar y las pantallas lo dicen |
| `SMTP_PORT` | No | `587` (`465` con `tls`) | Puerto SMTP |
| `SMTP_TLS` | No | `starttls` | `starttls` (exige STARTTLS) o `tls` (TLS implícito). `none` sólo para buzones de prueba locales; en producción el backend se niega a arrancar |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | Según proveedor | — | Credenciales SMTP (van juntas). Secreto: nunca en el repositorio |
| `SMTP_FROM` | Con `SMTP_HOST` | — | Remitente, p. ej. `Granete <no-reply@tu-dominio.com>` (el dominio debe estar verificado en el proveedor: SPF/DKIM) |
| `APP_PUBLIC_URL` | Con `SMTP_HOST` | — | Origen https de la web usado en los enlaces de los emails; nunca se deriva del Host de la request |
| `GRANETE_EMAIL_TIMEZONE` | No | `UTC` | Zona IANA para las fechas de vencimiento impresas en los emails |
| `ALERT_EMAILS` | Recomendada | — | Quién recibe las alertas del servidor (#461), separados por coma. Necesita `SMTP_HOST`; una dirección inválida impide el arranque |
| `BACKUP_ALERT_AFTER` | No | `36h` | Antigüedad del último respaldo a partir de la cual avisa (#461), desde `1h`. `0` si no usás `scripts/backup.sh` |
| `TRACE_SAMPLE_PERCENT` | No | `1` | De cada cien peticiones normales, cuántas dejan sus consultas en el log (#1918), de `0` a `100`. Las lentas y las que fallan las dejan siempre. Otro valor impide el arranque |
| `METRICS_ADDR` | Fijado | `:9091` (compose) | Dirección de `/metrics`, sin autenticación y sólo dentro de la red de compose. Vacío lo apaga. No puede ser el puerto de la API |
| `GRANETE_MIGRATION_TIMEOUT` | No | `5m` | Tiempo total del arranque para esperar el lock de migraciones y aplicar las pendientes, duración Go entre `10s` y `1h`; fuera de rango el backend no arranca |
| `GRANETE_EMAIL_OUTBOX_POLL_INTERVAL` | No | `10s` | Intervalo de sondeo del outbox de email, duración Go entre `1s` y `5m`; fuera de rango el backend no arranca |
| `GRANETE_TRUSTED_PROXIES` | No | `172.16.0.0/12` (compose) | CIDRs/IPs de proxies cuyo `X-Forwarded-For`/`X-Real-IP` se acepta (SEC-8, #1191). Vacío = no confía en nadie. Si Caddy queda fuera de este rango, todos los visitantes comparten un solo bucket de rate limit (bloqueo de login de todo el sitio) y la auditoría registra la IP de Caddy. Una entrada inválida impide el arranque |
| `HARDWARE_ASSET_MAX_SKP_BYTES` / `_GLB_BYTES` / `_THUMBNAIL_BYTES` | No | defaults del paquete | Topes de subida por representación de assets 3D de herrajes (#667). Valores inválidos o ≤ 0 se ignoran en silencio y rige el default |
| `MEDIA_DIR` | No | `/data/media` | Ruta del directorio de media dentro del contenedor |
| `PORT` | No | `8080` | Puerto del backend |

**Email (#1646):** los mensajes se escriben en la tabla `email_outbox` en la misma
transacción que el token que llevan y un worker del backend los envía con reintentos
(30 s, 2 min, 10 min, 30 min y luego cada hora, hasta 10 intentos o hasta que vence el
enlace). Un rechazo 5xx del destinatario es definitivo. El mensaje (destinatario, asunto
y cuerpo) se guarda **sellado con AES-GCM** con una clave derivada de `JWT_SECRET`: ni la
base, ni un backup ni una réplica tienen un enlace utilizable ni la dirección; rotar
`JWT_SECRET` hace que los mensajes pendientes fallen (se vuelven a pedir). El sellado se
borra en cuanto el mensaje se envía, falla, se reemplaza (un enlace nuevo invalida el
anterior; revocar una invitación cancela su email) o vence. El reset propio tiene un
enfriamiento de 2 minutos por cuenta (la respuesta es idéntica). Los logs sólo muestran el
destinatario enmascarado (`a***@dominio`), nunca el enlace ni el token. Para revisar
entregas: `SELECT kind, status, attempts, last_error, created_at, sent_at FROM email_outbox ORDER BY created_at DESC LIMIT 20;`
(con el rol de migración; el rol de runtime no lee la tabla). En desarrollo,
`GRANETE_DEV_EMAIL_TRANSPORT=log` imprime los mensajes en el log en vez de enviarlos
(rechazado en producción).

**Generar secretos seguros:**
```bash
JWT_SECRET=$(openssl rand -base64 48)
REFRESH_TOKEN_PEPPER=$(openssl rand -base64 48)
MEDIA_SIGNING_KEY=$(openssl rand -base64 48)
MFA_ENCRYPTION_KEYS="{\"active_kid\":\"k1\",\"keys\":{\"k1\":\"$(openssl rand -base64 32)\"}}"
POSTGRES_PASSWORD=$(openssl rand -base64 32)
APP_DATABASE_PASSWORD=$(openssl rand -base64 32)
```

Cada secreto es independiente: nunca reutilizar el mismo valor en dos variables.

**Nota sobre `sslmode`**: La conexión entre el backend y PostgreSQL dentro de Docker usa `sslmode=disable` porque ambos contenedores están en la misma red interna. Esto es seguro. Para conexiones externas a la base de datos (psql desde el host), usar `sslmode=require`.

---

## 9. Seguridad

- **Firewall**: Solo puertos 22, 80, 443 abiertos (UFW).
- **Secretos**: Nunca en el repositorio. `JWT_SECRET`, `REFRESH_TOKEN_PEPPER`, `MEDIA_SIGNING_KEY`, `MFA_ENCRYPTION_KEYS`, `POSTGRES_PASSWORD` y `APP_DATABASE_PASSWORD` generados independientemente con `openssl rand`.
- **Permisos**: `.env` con `chmod 600`, backups con `chmod 700` en directorio.
- **TLS**: Certificados automáticos via Caddy/ACME. HSTS habilitado (1 año).
- **CORS**: Allowlist explícita, nunca wildcard.
- **Límite de intentos**: en login y demás rutas de acceso (por IP) y en los códigos
  de dos pasos (por usuario). Los contadores viven en la memoria del backend:
  reiniciarlo los pone en cero, y **hay que correr un solo contenedor `backend`**.
  Con dos o más, cada uno contaría por separado (ADR-0007 §15).
- **Healthcheck**: `/api/health/live` y `/api/health/ready`, sin autenticación
  y sin detalles internos (ver abajo).

### Salud del servidor (#461)

- `GET /api/health/live` (y `/api/health`, su nombre anterior): el proceso
  responde. No consulta nada más, así que sigue en 200 con la base caída:
  reiniciar el backend no arregla la base. Lo usa Docker.
- `GET /api/health/ready`: el servidor puede hacer su trabajo. Es la dirección
  para un monitor externo: `https://TU-DOMINIO/api/health/ready`.

| Componente | Qué comprueba | Si falla |
| --- | --- | --- |
| `database` | PostgreSQL responde | 503 `unavailable` |
| `migrations` | La base tiene todas las migraciones de esta versión | 503 `unavailable` |
| `access` | El rol de la aplicación, las políticas que separan a los talleres y que no pueda leer ni cambiar lo que no debe | 503 `unavailable` |
| `media` | Se pueden guardar fotos y archivos | 200 `degraded` |
| `email` | Ningún correo espera más de 5 minutos (sólo si el correo está configurado) | 200 `degraded` |

Un monitor que sólo mira el código HTTP no ve `degraded`: configuralo para
buscar `"status":"ok"` en la respuesta. La respuesta se reutiliza 5 segundos y
no dice la causa. La causa queda una vez en el log, en `health component
failed`, y al volver aparece `health component recovered`:

```bash
docker compose -f docker-compose.prod.yml logs backend | grep "health component"
```

Que el proveedor de correo rechace un mensaje no es un atraso: ese correo se
reintenta y, si se agota, queda en el log como `email delivery failed
permanently`.

### Alertas por correo (#461)

Con `ALERT_EMAILS` y `SMTP_HOST`, el servidor se revisa cada minuto y escribe un
correo cuando algo necesita a una persona. Comprobá que llegan:

```bash
docker compose -f docker-compose.prod.yml exec backend /app/admin test-alert
```

Cada aviso trae uno de estos nombres:

| Nombre | Cuándo avisa | Qué hacer |
| --- | --- | --- |
| `salud-database`, `salud-migrations`, `salud-access`, `salud-media`, `salud-email` | El componente falla dos veces seguidas. Avisa otra vez cada 24 horas y cuando se resuelve | Ver «Salud del servidor». La causa está en el log, en `health component failed`. Para `salud-access`, ver también «Permisos de la base» |
| `salud-backup` | `scripts/backup.sh` no terminó un respaldo de la base en 36 horas (`BACKUP_ALERT_AFTER`). En un servidor sin respaldos, se cuenta desde el último arranque del backend | Corré `scripts/backup.sh` y mirá `/var/log/granete-backup.log` |
| `correo-perdido` | Un correo agotó sus intentos o fue rechazado | Buscá `email delivery failed permanently` en el log. Volvé a enviar la invitación, la cotización o el enlace |
| `auditoria-fallida` | No se pudo escribir un evento de auditoría | Los cambios que exigen auditoría no se hacen; un ingreso puede quedar sin registro. Revisá el espacio en disco y el log de `postgres` |
| `auditoria-sin-borrar` | No se pudo borrar la auditoría con más de dos años | No se perdió nada. Granete lo intenta otra vez cada día y al reiniciar. Buscá `security audit retention failed` en el log. Ver `docs/audit-retention.md` |
| `accesos-denegados` | La base rechazó 5 o más accesos en 10 minutos. Cuenta también a un administrador que insiste en restablecer la contraseña o el dispositivo de alguien fuera de su alcance | Buscá `postgres authorization denied`. Su `request_id` lleva a la petición y a la persona. Si empezó con una versión nueva, volvé a la anterior (§5.4) |
| `errores-del-servidor` | 10 o más respuestas 5xx en 10 minutos | Buscá `internal server error` en el log |
| `sesion-reutilizada` | Una credencial de sesión ya usada se presentó otra vez | Granete ya cerró esa sesión. Una vez suelta puede ser una página recargada en mal momento. Si se repite, confirmá con la persona; si no fue ella, cambiá su contraseña |
| `ingresos-rechazados` | 30 o más ingresos rechazados o frenados en 10 minutos | Revisá el Historial de seguridad. Si viene de una sola dirección, bloqueala en el firewall |
| `soporte-repetido` | 3 o más sesiones de soporte abiertas en 10 minutos | Revisá en el Historial de seguridad quién entró, a qué taller y con qué motivo. Si no lo reconocés, cerrá las sesiones de esa cuenta y cambiá su contraseña |
| `taller-sin-crear` | Un error del servidor (5xx) al crear, activar o cerrar un taller desde Plataforma. Un dato inválido o un nombre repetido no avisa: se ve en la pantalla | Abrí Plataforma, revisá en qué estado quedó y reintentá |

El mismo aviso no se repite antes de una hora. Al cumplirse, se cuenta todo lo que
pasó en esa hora: si llega otra vez al límite, avisa de nuevo y dice cuántas veces. Los contadores empiezan de cero al reiniciar el backend. Si
no se puede enviar el correo, espera y vuelve a intentar; el aviso queda siempre
en el log, en `"msg":"alert"`.

**Lo que no puede avisar:** que el servidor entero esté apagado o sin internet.
Para eso, configurá un monitor externo sobre `/api/health/ready`. Tampoco sabe
si el respaldo llegó a otro lugar ni si se puede restaurar: probalo.

### Métricas (#461)

`/metrics` publica, en el formato de Prometheus, peticiones y tiempos por ruta,
accesos rechazados por la base, consultas lentas, eventos de auditoría, correos,
conexiones, componentes, y cuántos talleres, membresías e invitaciones hay en cada
estado. No nombra a ningún taller ni persona, y sólo se ve desde
el servidor. La red de talleres y las altas (#1918) también son sólo totales y
tiempos:

| Métrica | Qué dice |
| --- | --- |
| `granete_relationships` | Vínculos entre talleres por estado; `expired` es uno activo cuya fecha de fin ya pasó |
| `granete_catalog_subscriptions` | Tiendas que usan el catálogo de su fábrica: al día (`up_to_date`), con una versión más nueva sin aplicar (`behind`), suspendidas o terminadas |
| `granete_store_quotes` | Cotizaciones de obras que un taller vende y otro fabrica, por estado |
| `granete_manufacturing_orders`, `granete_installation_orders` | Pedidos a la fábrica e instalaciones encargadas, por estado |
| `granete_oldest_order_wait_seconds` | Cuánto hace que cambió el pedido más viejo que espera respuesta de la fábrica, de la tienda o de quien instala |
| `granete_invitation_acceptance_seconds` | Tiempo entre el primer envío de una invitación y su aceptación |
| `granete_workshop_setup_duration_seconds`, `…_step_duration_seconds` | Cuánto tarda crear un taller, en total y por paso |
| `granete_workshop_setup_failures_total` | Talleres que no se crearon, por el paso que lo frenó. Incluye los rechazos, como un nombre repetido; los datos inválidos se rechazan antes y no cuentan |

Las de crear talleres (`granete_workshop_setup_…`) empiezan de cero al reiniciar el
backend y no incluyen los creados con el Admin CLI. Las demás se leen de la base al consultarlas. Si una lectura falla, la
métrica sale sin valor, nunca en cero.


```bash
docker compose -f docker-compose.prod.yml exec backend wget -qO- http://localhost:9091/metrics
```

Cada petición deja en el log una línea `http request` con `request_id`, ruta,
resultado, código de error, duración, persona y taller. Ese mismo `request_id`
está en la respuesta (`X-Request-ID`), en el Historial de seguridad, en los avisos
de la base y en cada intento de enviar el correo que la petición pidió. La
línea no trae la dirección completa, el cuerpo ni credenciales. Docker guarda hasta
200 MB de log por contenedor y descarta lo más viejo.

### Seguir una petición (#1918)

El `request_id` es también el identificador de la traza. La web lo crea en casi todas
sus llamadas y, si falta, lo crea el backend. En el navegador está en la pestaña Red,
en la cabecera `X-Request-ID` de la respuesta. Con él se ve todo lo que hizo esa petición:

```bash
docker compose -f docker-compose.prod.yml logs --no-log-prefix backend | grep 'EL_REQUEST_ID'
```

| Línea | Qué dice |
| --- | --- |
| `http request` | Resultado y duración, y con `db_queries` y `db_ms` cuántas consultas hizo y cuánto sumaron |
| `request trace` | Cada consulta: cuándo empezó (`start_ms`, desde el inicio de la petición), cuánto tardó, su texto y si falló |
| `slow query` | Una consulta de un segundo o más, también fuera de una petición |
| Envío de correo | Cada intento de enviar el correo que la petición dejó en la cola. Llega después, con el mismo `request_id` |

`db_ms` puede superar la duración de la petición si hizo consultas a la vez. Un lote
de sentencias cuenta como una consulta, con el texto de la primera.

**Qué se guarda (muestreo).** `http request` sale en todas las peticiones, salvo las
comprobaciones de salud que responden bien. `request trace` sale siempre que la petición
tarda un segundo o más (`reason: slow`) o termina en error del servidor (`error`), y en
una de cada cien de las demás (`sample`, `TRACE_SAMPLE_PERCENT`). Trae hasta 60 consultas;
los totales las cuentan todas. Para investigar un caso, subí el porcentaje, reiniciá el
backend y volvé a bajarlo después: con `100` el log crece mucho más rápido y descarta
antes lo viejo.

**Datos personales.** El texto de las consultas lleva marcadores (`$1`) en lugar de
los valores y se corta en 200 caracteres. Nunca se guardan los valores, las filas, el detalle
del error, el cuerpo, la dirección completa, credenciales ni destinatarios de correo.
`http request` sí trae los identificadores internos de la persona y del taller, sin nombre
ni correo; `request trace` no los repite, pero se llega a ellos con el `request_id`, así que el
log se trata como dato personal: sólo lo ve quien administra el servidor y no se comparte entero.
Quien agregue una consulta debe pasar los valores como argumentos, nunca escritos en su texto.

**Dónde queda.** En el log del backend, con el mismo límite de 200 MB, y no sale del servidor.
No hay un servicio de trazas ni OpenTelemetry: con un solo backend y una sola base,
el log alcanza. Si algún día hay más servicios, ahí conviene sumarlo.

- **Admin CLI**: Contraseña sin eco en terminal, no se imprime en logs.
