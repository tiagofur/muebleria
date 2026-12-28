# 461 — Historial de seguridad legible (primera entrega)

- **Issue:** #461 (`status:approved`, P0). Entrega parcial.
- **Hecho:** vocabulario de eventos con detalles permitidos (`internal/audit`),
  historial por taller y por plataforma con cursor, filtros y CSV auditado,
  pantallas en Usuarios y Plataforma, y prueba de que cada comando de equipo se
  revierte si su evidencia no se escribe.
- **Decidido:** la auditoría ya se escribe en la transacción del comando
  (`AuthMiddleware` abre una por solicitud); no hacía falta reescribir
  `orgteam.go`. El outbox espera un consumidor asíncrono real: hoy sólo existe
  el de correo (#1646).
- **Segunda entrega, salud del servidor:** `GET /api/health/live` y
  `/api/health/ready` (`internal/health`). Base, migraciones y RLS responden
  503; correo y archivos sólo degradan, porque el resto del sistema sigue
  sirviendo. El correo mide el atraso de la cola, no los rechazos del proveedor.
- **Permisos tras restaurar:** un backup no los guarda y los permisos por
  defecto daban a `granete_app` acceso a tokens y auditoría.
  `admin repair-permissions` los compara con los que dejan las migraciones;
  `restore.sh` lo corre siempre y `ready` detecta los casos más graves.
- **Métricas y alertas:** `/metrics` en un puerto interno, sin dependencias
  nuevas; un trazador en el pool cuenta los accesos que la base rechaza aunque
  la API responda 404. Las alertas van por correo (decisión de Tiago) y sin
  pasar por el outbox, porque la base caída es una de ellas.
- **De la petición al correo:** el `request_id` hace de `trace_id` y viaja en el
  mensaje sellado, sin migración. No se añadió OpenTelemetry: hay un solo
  servicio y nadie que reciba las trazas.
- **Seguridad en CI:** cada control bloquea sólo lo que llega a producción; por
  eso las librerías web se leen del paquete compilado y no del lockfile. Al
  crearlos aparecieron fallas reales: Go 1.25 y Alpine 3.20 ya no recibían
  parches, y React Router y fflate tenían avisos altos. Se actualizaron.
- **Respaldos:** corren fuera del servidor, así que lo que se vigila es que dejen
  de llegar. `backup.sh` toca `.last-backup` en el volumen de archivos.
- **Límite conocido:** las
  decisiones sobre una liberación sólo las escribe la organización dueña de la
  obra, así que el taller que la fabrica no las ve en su propio historial.
- **Evidencia:** `docs/verification.md` › «Historial de seguridad legible».
