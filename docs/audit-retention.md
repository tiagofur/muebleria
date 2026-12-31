# Política de guardado y exportación de la auditoría

Qué guarda Granete en el historial de seguridad, por cuánto tiempo y quién lo
puede bajar (#1919). Decidida por Tiago David el 2026-12-31. Si cambia el
código, cambia este documento en el mismo PR.

## Qué se guarda

Una fila por cada hecho delicado: ingresos y sesiones, invitaciones, roles y
bajas, dispositivos, sesiones de soporte, precios, cotizaciones, pagos, diseños,
liberaciones y decisiones entre talleres. Cada fila tiene la fecha, quién lo
hizo, sobre quién, el taller, la dirección IP, el código de seguimiento y los
datos declarados para ese evento en `backend-go/internal/audit/definitions.go`.
Un dato que no está declarado no se guarda.

Al borrar una cuenta la fila queda, sin el nombre. Al borrar un taller de la
base se va también su historial.

## Cuánto tiempo

**Dos años.** Los eventos se borran por mes completo: cuando un mes entero pasó
los dos años, se va junto. Cada evento queda entre 24 y 25 meses.

- **Es automático.** El backend lo revisa al arrancar y una vez por día. No hay
  un botón ni una variable para adelantarlo o apagarlo.
- **Queda anotado.** Cada taller ve en su historial «Se borraron del historial
  los eventos con más de dos años», con la cantidad y la fecha límite. Lo que no
  es de ningún taller se anota en «Cuentas y plataforma». Esa anotación también
  dura dos años.
- **No se pueden borrar eventos sueltos.** El usuario de la base con el que corre
  Granete no tiene permiso de borrar ni de modificar la auditoría. Sólo puede
  pedir que se borre lo vencido, y la base decide qué es: el pedido no acepta
  fechas, talleres ni eventos. El plazo está fijo en la migración 000240;
  cambiarlo es otra migración.
- **Si falla,** no se borra nada, se vuelve a intentar al día siguiente y llega
  la alerta `auditoria-sin-borrar` (`docs/deployment.md`, «Alertas por correo»).

Quien administra el servidor y tiene la contraseña de la base puede modificar
cualquier tabla: esta política no lo impide.

**Respaldos.** Un respaldo tiene los eventos que había ese día. Los locales duran
14 días (`RETENTION_DAYS` de `scripts/backup.sh`); los que copies a otro lugar
duran lo que decidas ahí. Al restaurar uno viejo, lo vencido se borra solo al
arrancar.

## Quién lo ve y lo exporta

| Quién | Qué | Dónde |
| --- | --- | --- |
| Administración del taller | El historial de su taller | Usuarios → **Historial de seguridad** |
| Administración de la plataforma | El de cada taller, sin el detalle de ventas, catálogo ni producción, y el de cuentas sin taller | Plataforma → **Auditoría** |
| Los demás puestos | Nada | |

Los dos pueden exportar lo que ven, en CSV o JSON, hasta 10.000 eventos por
archivo; si hay más, se baja por períodos. Cada exportación queda en el
historial, con los filtros usados. El archivo bajado queda fuera de esta
política: lo cuida quien lo bajó.

Para conservar algo más de dos años, por ejemplo por un reclamo, exportalo antes
de que venza.
