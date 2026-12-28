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
- **Falta:** live/ready, métricas y alertas, denegaciones RLS observables,
  correlación hasta el outbox y gates de seguridad en CI. El evento de una obra
  delegada sigue guardado en la organización dueña de la obra, así que el
  fabricante no lo ve en su propio historial.
- **Evidencia:** `docs/verification.md` › «Historial de seguridad legible».
