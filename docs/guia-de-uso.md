# Guía de uso — Granete

> Manual para el usuario final del taller: vendedores, ingeniería, producción
> y administración. Paso a paso, sin jerga de código. Para setup técnico ver
> `README.md`; para reglas de producto ver `docs/prd-v2.md`.

---

## 1. ¿Qué es Granete?

Granete es el sistema del taller para **cotizar, diseñar y producir** mobiliario
a medida: catálogos de materiales y herrajes, muebles reutilizables,
cotizaciones con grupos de opciones, diseño del ambiente en 3D (Proyectar) y
export al optimizador de corte.

La app viene con datos de demostración (**Cocina López**, una cocina en L
completa) para explorar todo antes de cargar tus propios datos.

## 2. Primer arranque y sesión

- **Invitado (sin conexión):** en la pantalla de inicio, "Acceder sin
  conexión" abre un workspace local con el catálogo demo. Ideal para probar.
- **Con cuenta:** pedí registro a quien administra el sistema. Las cuentas
  nuevas quedan **pendientes de aprobación** — un admin las aprueba en
  Usuarios.
- **Salir:** botón "Salir" arriba a la derecha.
- **La sesión dura 18 horas** desde que la iniciás y no se alarga sola. Media
  hora antes aparece arriba un aviso con la hora exacta en que termina, y otro
  en los últimos cinco minutos. Guardá lo que estés haciendo; si querés seguir
  sin cortes, usá "Salir" y volvé a iniciar sesión: empiezan otras 18 horas.
  "Ocultar aviso" sólo lo quita de la pantalla.
- **¿Olvidaste tu contraseña?** En la pantalla de inicio, tocá el enlace,
  poné tu email y "Pedir enlace". Si el servidor tiene email configurado te
  llega un correo con un enlace que **vence en una hora y sirve una sola
  vez** (revisá spam). Si la pantalla dice que el servidor todavía no envía
  correos, pedile el enlace a tu admin del taller (Usuarios → Restablecer
  contraseña). El admin **no** puede crear ese enlace si sos administrador
  del taller, admin de plataforma o tenés acceso a otro taller: tu
  contraseña sirve en todos esos lugares, así que la recuperás sólo por
  email.

Roles y qué ven (los 8 roles canónicos de `contracts/roles.json`):

| Rol | Para quién | Qué hace |
|-----|-----------|---------|
| Admin | dueño / sistemas | todo + usuarios + ajustes |
| Sin puesto | cuenta aprobada sin área asignada | inicio y estado de planta; un admin le asigna roles |
| Vendedor | comercial | cotizaciones, clientes, vitrina (costos según config) |
| Gerente de ventas | comercial | cotizaciones + dashboard |
| Gerente de producción | planta | producción, órdenes, embarques + dashboard de producción |
| Ingeniero | técnica | catálogos, muebles, estructuras, acabados |
| Producción | fábrica | cola y órdenes de producción |
| Almacén | depósito | embarques, compras/almacén + dashboard de almacén |

## 3. El mapa de la app

Barra lateral izquierda, tres zonas:

- **TRABAJO:** Inicio (dashboard), Cotizaciones, Clientes, Vitrina, Producción.
- **INGENIERÍA:** Muebles, Estructuras, Componentes, Materiales, Cantos,
  Herrajes, Grupos, Acabados.
- **CONFIG:** Ajustes, Usuarios (solo admin).

Tip: `Cmd/Ctrl + K` abre el buscador rápido (navegación y cotizaciones
recientes).

## 4. Preparar el taller (una sola vez)

En **Ajustes**: margen de venta por defecto, mano de obra fija y moneda.
Estos defaults aplican a cotizaciones nuevas; no modifican las existentes.

## 5. Armar tu catálogo (ingeniería)

El orden recomendado — cada paso usa los anteriores:

1. **Materiales** (tableros): costo por m², espesor, veta, color de vista y
   canto por defecto.
2. **Cantos**: espesor y costo por metro lineal.
3. **Herrajes**: bisagras, correderas, jaladeras, patas, perfiles de zócalo…
   con unidad y costo. Los herrajes con forma de vista (jaladera, pata) se
   ven en el 3D. Para pares, juegos, sistemas de cajón e insertos ver la
   **§8c**.
4. **Grupos**: qué se puede elegir al cotizar (p. ej. FRENTE = melaminas de
   frentes) y qué miembros ofrece cada grupo. Un grupo puede ser obligatorio
   o opcional.
5. **Acabados**: materiales de presentación 3D (pisos, muros, mesadas) con
   categorías y fotos.
6. **Componentes**: piezas paramétricas reutilizables (costado, puerta,
   zócalo…) con fórmulas (`W`, `H`, `D`, `T`, `B`).
7. **Estructuras**: cuerpos compuestos de componentes.
8. **Muebles**: el producto vendible — estructura + componentes propios +
   medidas comerciales (presets) + foto de vitrina.

En cada lista: buscar, filtro de activos, y el patrón es siempre el mismo —
click para **ver**, botón **Editar** para editar, **Desactivar** para sacar
sin perder historia.

**Desactivar o eliminar un herraje.** **Desactivar** lo saca de uso pero se
puede reactivar (filtro «Inactivos»). **Eliminar** (ícono de papelera, al
final de la fila) lo borra del catálogo para siempre — sirve para limpiar
herrajes viejos que ya no se usan, incluso desactivados:
- Sólo se elimina si **no está en uso**: muebles plantilla, obras/cotizaciones,
  diseños, ubicaciones en componentes, agregados, perfiles de herraje, perfiles
  de apertura (gola), estilos de agarre o el agarre ya aplicado a una obra. Si
  lo está, el sistema lo rechaza y dice dónde. Lo mismo vale para Desactivar.
- Si pertenece a **grupos de opciones**, se lo quita de ellos automáticamente.
- Si es un **juego** con partes de diseño vinculadas, el diálogo ofrece
  «Eliminar también sus partes»; si alguna parte está en uso, no se borra nada.
- Si un grupo de insertos lo usa como juego, hay que cambiar o eliminar ese
  grupo antes.
- Las versiones ya publicadas de la biblioteca no se rompen: guardan su copia.

**Actualizar precios** (Materiales, Cantos y Herrajes; ingeniería y
administración) cambia muchos precios de una vez:

- **Ajustar por porcentaje:** por ejemplo `12,5` o `-5`. Se puede limitar a
  una categoría (sólo esa, sin sus subcategorías) y a un fabricante (materiales)
  o marca (herrajes).
- **Importar lista del proveedor:** un `.xlsx` o `.csv` con una fila de
  encabezados. Elegís la columna de código y la de precio; los precios aceptan
  coma decimal (`1.234,56`). Se empareja **sólo por código exacto**: un código
  que no existe en tu catálogo se informa y **no se crea**, y las filas sin
  código, con precio inválido o con el código repetido se descartan.
- Antes de aplicar ves la **vista previa** (precio actual, nuevo y variación).
  Al aplicar se cambian **todos o ninguno**: si alguien modificó un precio
  mientras tanto, no se aplica nada y te pide volver a previsualizar.
- En materiales el precio es el del **tablero**; el costo por m² se recalcula.
- Las **cotizaciones ya aceptadas no cambian** (sus precios están congelados);
  las nuevas usan los precios nuevos.
- Cada cambio queda en el **Historial de precio** del material (al abrir su
  fila): fecha, precio anterior y nuevo, origen y nota.

### 5.1 El zócalo desde la librería

Al crear o editar un mueble, en la pestaña General está **"Zócalo: ¿cómo
apoya en el piso?"**:

- **Automático según tipo de mueble (recomendado):** al cotizar, bajos y
  despensas salen con zócalo de melamina heredando el frente; alacenas sin
  zócalo. No tenés que hacer nada más.
- **Zócalo de melamina:** ese mueble siempre cotiza con zócalo de corte.
- **Perfil comprado / Patas:** siempre con perfil o patas.
- **Altura B:** solo si el mueble se aparta del default (100 mm). Entra en las
  fórmulas de pieza como `B`.

### 5.2 Duplicar para crear a partir de otro

**Para qué sirve.** Crear un componente, agregado, mueble, material, canto,
herraje, acabado, perfil o cotización nuevo partiendo de uno existente, con el
código y todas sus propiedades editables **antes** de guardarlo.

**Cuándo usarla.** Cuando necesitás una variante de una pieza o mueble que ya
armaste (por ejemplo, duplicar `MBOX-RES-M` para ajustar el código a
`MBOX-RES-E` y cambiar medidas, fórmulas o cantos) sin crear una copia `-COPY`
previa en el catálogo ni volver a cargar todo desde cero.

**Pasos.**

1. Abrí el ítem que querés tomar como base:
   - En **Componentes**, **Agregados**, **Muebles** o **Cotizaciones**, entrá
     al detalle del ítem y tocá **Más → Duplicar**.
   - En **Materiales**, **Cantos**, **Herrajes**, **Acabados**, **Perfiles de
     herraje** o **Perfiles de apertura**, tocá **Duplicar** en la fila de la
     tabla.
2. Se abre el formulario de creación **prellenado** con todo lo del ítem
   original:
   - En catálogos, el campo **Código** aparece desbloqueado y sugerido con
     `<CÓDIGO>-COPY`, y el **Nombre** con `<Nombre> (copia)`.
   - En **Cotizaciones**, se abre la ventana **Duplicar cotización** prellenada
     con `<Nombre> (copia)`, cliente, margen, mano de obra y notas editables
     (los muebles y el plano 3D se copian automáticamente al guardar).
3. Editá el **Código**, el **Nombre** y cualquier otra propiedad que cambie, y
   tocá **Guardar**. Si tocás **Cancelar** (o salís sin guardar), no se crea
   ningún duplicado; si el servidor rechaza el guardado, la ventana queda
   abierta con lo que editaste para corregir y reintentar.

**Cómo saber que quedó bien.** Aparece el aviso de confirmación con el código
(o nombre) que elegiste y el nuevo ítem queda listado independiente del
original; si el código ya existía (incluso inactivo), el formulario te avisa y
se mantiene abierto para corregirlo sin perder tus cambios.

## 6. Cotizar

1. **Cotizaciones → Nueva cotización.** Nombre, cliente (o crearlo al vuelo),
   margen y MO propios si cambian. Si trabajás en una tienda, acá ves qué
   **Fábrica** va a fabricar la obra: con una sola vinculada ya viene puesta y
   con varias la elegís vos. No hace falta ser parte del equipo de la fábrica.
   Si el vínculo se suspende o termina, las obras ya creadas siguen igual y no
   se pueden crear nuevas para esa fábrica.
2. **Agregar mueble:** buscá en el catálogo (con filtro por categoría),
   elegí el preset de medida y las opciones obligatorias. El mueble entra a
   la lista con su precio estimado.
3. **Choices por línea o del proyecto:** cada línea puede sobreescribir las
   opciones; el default del proyecto (botón de opciones de proyecto) baja a
   todas las líneas que no lo pisen.
4. **Plantillas:** guardá una cotización como plantilla o empezá una nueva
   "Desde plantilla". Si tu rol no ve costos (vendedor sin el permiso de
   Ajustes), la plantilla no te muestra margen ni MO, y la cotización nueva
   toma los de la plantilla (o, sin plantilla, los defaults del taller): los
   pone el servidor, no lo que mande la pantalla. Al guardar, el margen y la
   MO de la cotización quedan como estaban; si la enviás o aceptás, el precio
   lo congela el servidor con esos costos.
5. Estados: **Borrador → Enviar (cotizado) → Aceptar**. Al aceptar se congela
   el diseño para producción.
   - **Si dos personas editan la misma cotización** (u otra pestaña, o
     SketchUp agrega muebles): el primero que guarda gana. Al segundo le
     aparece "La cotización cambió en el servidor…", se carga la versión
     actual y repite su último cambio sobre ella; nada se pisa en silencio.
   - La **fecha de instalación** y el **responsable técnico** los fijan
     ingeniería, producción o gerencia; para el resto se ven en sólo lectura.
6. **Anticipo y estado comercial** (Herramientas → Ciclo de vida): **Registrar
   anticipo** pide monto (mayor a cero) y, si querés, referencia y nota; el
   **Estado comercial** se elige en su selector. Los dos los registra el
   servidor con tu usuario y la fecha, y quedan en el historial de la obra
   aunque recargues la página. Si no se pudo registrar (sin conexión, sin
   permiso o monto inválido) aparece un aviso y el formulario conserva lo que
   escribiste para reintentar: nada se da por registrado hasta que el servidor
   lo confirma. Reintentar no duplica el anticipo.
7. **Cobros** (Herramientas → Cobros; sólo ventas y administración): muestra el
   **total de la cotización aceptada** (la revisión exacta, p. ej. Q2), lo
   **cobrado** y el **saldo**, todo calculado por el servidor. El anticipo del
   paso 6 aparece acá como un cobro más.
   - **Registrar pago:** monto, medio (efectivo, transferencia, tarjeta,
     cheque u otro), fecha real del pago, referencia y nota.
   - **Anular:** pide un motivo. El cobro no se borra: queda tachado en el
     historial y deja de sumar. Anular el anticipo también lo saca del gate de
     liberación a producción.
   - **Recibo:** descarga un PDF no fiscal del cobro, con el saldo vigente.
   - Si se cobró de más, el saldo aparece como **a favor del cliente**. Los
     cobros en otra moneda se listan pero no se suman (no se convierten).
   - Una obra con cobros registrados **no se puede eliminar**.
8. **Por cobrar** (Dashboard de Ventas) lista las obras con saldo pendiente,
   ordenadas por días desde la aceptación, con el total por moneda. El vendedor
   ve sólo sus obras. En **Clientes**, cada ficha muestra su **cuenta
   corriente**: todas sus obras aceptadas con total, cobrado y saldo.
   **Cancelar una cotización:** en la lista del Dashboard de Ventas tocá
   **Cancelar** y confirmá. Queda guardada como cancelada para todo el equipo y
   sale de las obras abiertas. Si te equivocaste, abrí la obra y volvé a ponerla
   en **Borrador** o **Cotizado** en su estado comercial. El botón no aparece en una obra ya
   liberada a producción. Si no tenés permiso o el cambio no corresponde, la
   pantalla te dice el motivo y no cambia nada.
9. **Entrega comprometida** (Herramientas → Resumen de obra): al aceptar el
   pedido, tocá **Comprometer fecha** y elegí el día acordado con el cliente.
   Para moverla después usá **Cambiar fecha**: pide un **motivo**, que queda en
   el historial con tu usuario y la fecha anterior. Pueden hacerlo ventas,
   gerencia de producción y administración; una obra perdida o cancelada no
   admite fecha.
   - El estado se calcula solo: **En fecha**, **Vence esta semana** (7 días o
     menos), **Atrasado** (la fecha pasó y no hay entrega registrada) o
     **Entregado** (cuando se registra la instalación terminada, la
     conformidad del cliente o el cierre de la obra; esa es la fecha real).
   - En **Cotizaciones** cada tarjeta muestra la entrega, podés ordenar por
     **Entrega comprometida** y filtrar **Entregas en riesgo** (atrasadas o que
     vencen esta semana). En **Producción** y en **Estado de Planta** las
     órdenes con entrega más próxima van primero, con su chip de estado, y el
     mismo botón **Entregas en riesgo** deja sólo las atrasadas o que vencen
     esta semana.
   - En el **Dashboard**, la tarjeta **Pedidos atrasados** muestra cuántos hay,
     cuántos vencen esta semana y cuántos pedidos tienen fecha; al tocarla abre
     Cotizaciones ya filtradas. «Necesita atención» detalla cada entrega
     atrasada y las que vencen en los próximos días.
10. **Vigencia de la cotización** (reconciliación de la obra → Ciclo comercial):
   al **publicar** una revisión queda **«Vigente hasta»** hoy más los días de
   vigencia del taller (15 por defecto; se cambia en **Ajustes → General y
   Comercial**, junto con la **zona horaria del taller**, que define qué día es
   «hoy»). La fecha también sale en el PDF y el XLSX de la cotización.
   - Si la cotización **vence** antes de que el cliente la acepte, la pantalla
     lo avisa. Podés crear una **nueva cotización con precios actuales** (ver
     abajo), una nueva con los cambios del diseño si los hay, o **aceptarla
     igual**: el sistema pide marcar «Entiendo que está vencida y la acepto
     igual» y deja esa confirmación registrada con tu usuario.
   - **Actualizar precios (nueva revisión):** desde la última cotización
     publicada o aceptada, el botón calcula primero —sin guardar nada— el total
     actual y el total con los precios de hoy, con la diferencia. Al confirmar
     se crea la revisión siguiente en **borrador**, con los mismos muebles y
     configuración y los precios del catálogo vigente; la cotización anterior
     no se modifica. Si los precios no cambiaron el total, no deja crear una
     revisión vacía. Si cambió la configuración de aperturas/agarres de la
     obra, pide re-cotizar desde el diseño.
   - Las cotizaciones publicadas antes de esta función figuran «Sin vigencia
     registrada» y se aceptan como siempre.
   - Si cambiás la zona horaria del taller, las cotizaciones ya publicadas
     pueden vencer un día antes o después (la fecha «válida hasta» no cambia;
     cambia qué día es «hoy»).
11. **Enviar la cotización al cliente** (Herramientas → Enviar cotización;
   ventas y administración): elegí la revisión **publicada o aceptada** y:
   - **Enviar por email:** sale al email guardado del cliente con el PDF de esa
     revisión adjunto. Granete lo genera en tu navegador desde la revisión
     congelada: es **el mismo archivo** que «Más → PDF listado/resumen», y el
     historial guarda su huella SHA-256 como constancia de lo que se envió.
     Podés sumar un mensaje. Para que el correo del taller no se use como envío
     masivo hay un tope de 30 emails de cotización por hora por taller, y la
     misma revisión al mismo email no se reenvía antes de 2 minutos.
     Figura «En cola» hasta que el servidor de correo lo acepta; recién ahí
     queda **«Enviada»** con fecha y hora reales y la obra pasa a «enviada» si
     todavía estaba en borrador (nunca vuelve atrás una obra ganada).
   - **Preparar WhatsApp:** abre WhatsApp con un mensaje listo (revisión y
     total) para el teléfono del cliente; adjuntá el PDF y envialo vos. Hasta
     que tocás **«Ya lo envié»** no cuenta como enviada (queda registrado quién
     lo confirmó).
   - Si el cliente no tiene email o teléfono (con código de país, por ejemplo
     +52…), o el servidor no envía correos, el botón queda deshabilitado con el
     motivo: completalo en **Clientes**.
12. **Avisar al cliente de los hitos de su pedido** (Herramientas → Avisos al
   cliente; ventas y administración). Primero, una sola vez, en **Ajustes →
   General y Comercial → Avisos al cliente**: encendé «Avisar a los clientes de
   los hitos de su pedido» y, si querés, cambiá el asunto y el mensaje de cada
   aviso. Las variables `{cliente}`, `{obra}`, `{fecha}` (sólo en la
   instalación) y `{taller}` se completan solas; la vista previa muestra cómo
   queda con datos de ejemplo y «Restaurar el texto por defecto» vuelve al
   texto original.
   - **Pedido listo para entregar:** cuando **todas** las unidades del pedido
     quedan embaladas (o más adelante), la obra muestra un aviso pendiente.
   - **Instalación agendada:** cuando se agenda la fecha de instalación. Si la
     reagendás, el aviso pendiente de la fecha anterior queda «Reemplazado» y
     se prepara uno nuevo con la nueva fecha.
   - **Nada se envía solo.** La pestaña muestra cuántos avisos esperan; en cada
     uno podés **«Ver el mensaje»**, **«Enviar por email»**, **«Preparar
     WhatsApp»** o **«Descartar»** (pide confirmación).
   - **Por email:** figura «En cola de envío» hasta que el servidor de correo
     lo acepta; recién ahí queda **«Enviado»**. Si falla, se ve el motivo y
     **«Reintentar envío»**.
   - **Por WhatsApp:** Granete arma el mensaje con el texto de la plantilla y
     **«Abrir WhatsApp»** lo abre listo para el teléfono del cliente; envialo
     vos y después tocá **«Ya lo envié»**. Hasta entonces no cuenta como
     enviado (queda registrado quién lo confirmó). Mientras tanto también
     podés enviarlo por email o descartarlo.
   - **«Avisar a este cliente»** apaga los avisos sólo para esa obra (descarta
     los pendientes). Encender los avisos del taller no genera avisos de hitos
     que ya pasaron.
   - Si el cliente no tiene email, el servidor no envía correos o el teléfono
     no tiene código de país (por ejemplo +52…), el botón de ese canal queda
     deshabilitado con el motivo: completalo en **Clientes**.

## 7. Proyectar — el ambiente en 3D

Botón **Proyectar** dentro de una cotización. Tres zonas: lista de muebles a
la izquierda, vista 3D/planta al centro, inspector a la derecha.

- **Ambiente:** dibujá o importá los muros (hay importación de plano), y
  definí el zócalo por defecto del plano (altura), mesada visual, piso,
  muros y techo con materiales de Acabados (se pintan arrastrando desde la
  pestaña Materiales).
- **Muebles:** arrastrá cada unidad a un muro o al plano libre (islas). Se
  pueden arrastrar a lo largo del muro; los rellenos avisan colisiones.
- **Sin muebles encimados:** duplicar y pegar buscan el próximo lugar libre;
  si no hay, avisan y no cambian nada. Pegar al lado, alinear, distribuir,
  centrar y mover con el teclado se rechazan si el mueble quedaría sobre otro
  del mismo muro, del muro vecino en la esquina o sobre una isla. Un colgado
  sí puede ir encima de un mueble de piso. Si dos muebles ya estaban
  encimados, podés separarlos de a pasos.
- **Inspector (pestaña Mueble):** presets de medida, acabados y herrajes, y
  la **tarjeta Zócalo** (ver §8).
- **Inspector (pestaña Posición):** muro, corrimiento, piso/muro (colgado) y
  **altura del zócalo** de esa unidad con chips rápidos (default del plano,
  80/100/120/150).
- Click en cualquier parte del mueble — **incluido el zócalo en el 3D** — lo
  selecciona y abre el inspector.

## 8. Zócalos — la guía completa

La filosofía: **el zócalo es una sola decisión por mueble** ("¿cómo apoya en
el piso?"), con default automático. El sistema arma el resto.

### 8.1 Automático al cotizar (sin tocar nada)

Cuando agregás un **bajo o una despensa** a una cotización, el ítem ya nace
con zócalo de melamina a 100 mm heredando el acabado del frente. Las
**alacenas** nacen sin zócalo. El BOM y el 3D salen completos: pieza de corte
con canto frontal, o herraje en metro lineal, sin armar nada a mano.

### 8.2 Cambiar el tipo o el acabado (tarjeta Zócalo)

Seleccioná el mueble (en la lista o tocándolo en el 3D) → inspector → pestaña
**Mueble** → **"Zócalo (base del mueble)"**:

- **¿Cómo apoya en el piso?** — melamina / perfil comprado / patas / sin
  zócalo.
- Debajo aparece **solo el selector que corresponde**:
  - Melamina → material de tablero, default **"Igual que el frente"**.
  - Perfil → **los perfiles de TU catálogo** (ver 8.3).
  - Patas → las patas registradas en tu catálogo.
- La **altura** se ajusta en la pestaña **Posición** (chips o valor propio).

El 3D refleja el cambio al instante: melamina con su material, perfil como
fleja metálica del color del herraje elegido, patas visibles, "sin zócalo"
no dibuja nada.

### 8.3 Tus propios acabados de perfil (aluminio, bronce, negro, …)

La lista de perfiles **no es fija**: son herrajes de tu catálogo. Para sumar
uno nuevo:

1. **Herrajes → Nuevo**: código (p. ej. `HER-ZOC-ORO`), nombre, unidad
   **metro**, costo por unidad, tamaño de paquete (p. ej. barras de 4 m) y —
   opcional — color de vista (`previewColor`) para distinguirlo en el 3D.
2. **Grupos → ZOCLO_PERFIL → Editar** y agregá el nuevo herraje como miembro.
3. Listo: aparece en la tarjeta Zócalo de cada cotización para elegirlo.

El sistema trae tres de ejemplo (aluminio natural, bronce y negro) para que
veas el patrón; desactalos o editá sus precios como con cualquier herraje.

### 8.4 Qué pasa detrás (para los curiosos)

- **Melamina:** el motor genera la pieza sola (largo = ancho del mueble,
  alto = B, canto frontal). Si tu mueble ya tiene su propio componente de
  zócalo, se usa ese — no se duplica.
- **Vueltas laterales (automáticas):** el plano sabe qué hay a cada lado del
  mueble. Si un extremo queda a cielo abierto (no pega con otro mueble ni
  con el final del muro), el zócalo suma la vuelta lateral de ese lado —
  pieza de corte en melamina, o metros lineales extra si es perfil. Las
  islas llevan también la trasera. En el 3D las vueltas se ven como paneles
  reales, delgados al espesor del material y con la veta corrida a lo ancho
  del mueble.
- **Perfil:** se factura por metro lineal según el ancho (más las vueltas);
  la lista de compra redondea a barras completas.
- **Patas:** cantidad sugerida según el ancho (4 hasta 800 mm, +1 cada
  400 mm).
- La altura del **plano** (Posición) manda sobre la del módulo: lo que ves
  en 3D es lo que se cotiza.

## 8b. Config de fábrica — Construcción y uniones

**Quién:** administración o ingeniería de la fábrica. **Dónde:** Ajustes →
pestaña Diseño e Ingeniería → Construcción y uniones; y en Componentes →
Editar → pestaña Construcción para excepciones por pieza.

La política de construcción define cómo tu taller ensambla y perfora:
sistema por familia de unión (piso, techo, entrepaño, respaldo), cantidad de
fijaciones y márgenes. Se aplica a todos los muebles compatibles **sin editar
cada definición**.

### El ciclo: borrador → activar

1. **Editá** los valores que quieras (por ejemplo, entrepaños: 5 fijaciones,
   márgenes 35 mm).
2. **«Guardar borrador»** guarda esos valores **sin cambiar nada** de lo que
   la fábrica calcula hoy. Si algo está mal escrito (una banda descendente,
   una cantidad fuera de rango), la pantalla te lo marca en el lugar y no
   deja guardar hasta que lo corrijas — el servidor revalida todo de nuevo
   al activar.
3. **«Activar política»** hace efectivo el borrador: el servidor lo valida
   con el mismo motor que perfora, y si algo no cuadra te lo dice con el
   detalle. Si valida, pasa a ser la política activa **en un solo paso** —
   nunca queda publicada por la mitad.

Mientras haya un borrador, el banner lo dice: *«Borrador guardado — no
gobierna la producción»*. Los cálculos y la producción siguen usando la
política activa hasta que actives.

### Bisagras por altura de puerta (política de fábrica)

La tarjeta **«Bisagras por altura de puerta»** define cuántas bisagras lleva
**cualquier puerta del taller** según su alto, sin editar cada mueble ni cada
herraje: filas «puertas de hasta (mm) → bisagras» y el **recargo por ancho**
(+1 bisagra si la puerta es más ancha que el umbral; vacío usa 650 mm, «0» lo
desactiva).

**Cuándo usarla:** cuando la regla general del taller difiere de la escalera
de librería (por ejemplo, puertas de hasta 2200 mm con 3 bisagras). La
cantidad por banda va **de 2 a 5**, igual que la tabla que cada bisagra puede
declarar en su ficha.

**Quién gana:** la excepción del componente (se edita en la ficha del
componente, no acá) → la tabla de la bisagra elegida → **esta política** → la
escalera de librería. Una puerta más alta que la última banda toma el máximo
y la cotización lo avisa.

**Pasos:** editá las filas (o «Usar la tabla sugerida», que carga la escalera
del fabricante) → «Guardar borrador» → «Activar política». **Cómo saber que
quedó bien:** el badge de la tarjeta pasa a *Fábrica*, y al abrir el preview
de costo de un mueble con puerta (cuya bisagra no declare tabla) la cantidad
de bisagras refleja la política activada — la cotización del servidor cotiza
lo mismo.

**Qué piezas cuentan como puerta:** las que están colocadas como **Puerta**, en
el componente o en el mueble. El grupo de material no influye: un frente de
cajón no suma bisagras aunque comparta el acabado de las puertas. Si el mueble
lleva una puerta, la web pide elegir la bisagra antes de mostrar el precio.

### Herrajes que ya vienen en la puerta o el cajón

**Para qué sirve:** que el precio, la lista de compra y la fabricación cuenten
todo lo que trae cada agregado (puerta, par de puertas, frente de cajón).

- En un agregado de **dos puertas** se cuentan las bisagras de las dos, cada una
  según su propia altura y ancho.
- Cada jaladera o bisagra **ubicada** en la receta se compra una vez. Si la
  receta además la declara como línea de herraje, no se cobra dos veces.
- Si ubicaste bisagras fijas, se compran esas, sin sumar las de la tabla por
  altura.
- Un cajón que tiene un juego comercial (por ejemplo, las correderas) compra **un
  juego por cajón**, con su inserto si lleva. Si el juego ya está en la receta
  del cajón o en la lista de herrajes del mueble, no se cobra dos veces: vale la
  cantidad que escribiste ahí. En los sistemas por altura manda el juego de cada
  altura. **Cómo saber que quedó bien:** la ficha del agregado, en Herrajes, dice
  «la cotización cobra un juego por cada uno». Si dice que no lo suma, el
  agregado no tiene ninguna parte de cajón: marcá las guías móviles como «Viaja
  con el cajón al abrir».
- Los juegos de bisagra y de elevador no se suman solos: agregalos como línea de
  herraje o ubicalos en la receta.
- Si falta elegir el herraje de un grupo obligatorio, el mueble no se calcula y
  el mensaje nombra el grupo y el agregado: «falta elegir el herraje del grupo
  "JALADERA" que lleva el agregado…». Elegilo en las opciones y volvé a calcular.

**Cotizaciones anteriores:** las ya emitidas conservan su precio. Al recalcular
una obra que tenía herrajes sin contar, el total puede subir.

### Bisagras que esquivan entrepaños y cajones internos

**Para qué sirve:** que una bisagra intermedia no caiga encima de un
entrepaño o de un cajón interno (los que van detrás de la puerta) y choque al
abrir. Granete mira lo que hay detrás de cada puerta y corre esas bisagras al
hueco libre más cercano. No hace falta cargar nada: lo toma de la geometría
del mueble.

**Qué cambia y qué no:**

- Sólo se mueven las bisagras **intermedias** de las puertas con patrón de
  bisagras por altura. La primera y la última quedan siempre a su distancia
  del borde.
- La **cantidad comprada no cambia**: sigue saliendo de la tabla por alto.
- Lo ven igual el preview 3D, SketchUp y las perforaciones.

**La holgura:** en esta misma pantalla, el campo **«Holgura de bisagras frente
a entrepaños y cajones internos (mm)»** fija cuánto lugar se deja a cada lado
del entrepaño o del cajón. Vacío usa el estándar de **40 mm**; acepta de 0 a
300. Se guarda y activa con la política («Guardar borrador» → «Activar
política»), y «Restaurar todo» la devuelve al estándar.

**Cuando no hay hueco:** si una bisagra no encuentra lugar libre (o es la
primera o la última y cae sobre un obstáculo), se queda donde estaba y aparece
un aviso: en el preview 3D del proyecto, «Bisagras que no encontraron hueco
libre…» con el mueble y la puerta; en SketchUp, como advertencia de la
revisión (no bloquea). En ese caso mové el entrepaño o el cajón, o ajustá la
holgura.

Los entrepaños con muesca para el brazo de la bisagra no se modelan.

### Excepciones por componente

En el editor de componente, la pestaña Construcción permite fijar valores
**específicos para esa pieza** (por ejemplo, este entrepaño usa 3 fijaciones
cuando la fábrica define 4). La etiqueta de procedencia te dice siempre de
dónde sale cada valor: **Biblioteca** (estándar Granete), **Fábrica**
(política general) o **Componente (Excepción)**. «Restaurar herencia» borra
la excepción y la pieza vuelve a heredar.

### Historial intacto

Activar una política nueva **no** cambia cotizaciones, diseños aprobados ni
releases de producción ya congelados: esos siguen con la política con la que
fueron creados. La política activada rige los cálculos nuevos.

### Dos fábricas, dos políticas (caso A/B)

Cada fábrica tiene su propia política sobre la misma biblioteca Standard:
la fábrica A puede definir 4 fijaciones por unión y la B 2, sin que Standard
cambie y sin copiar muebles. Este caso está documentado paso a paso en
`docs/manufacturing/factory-construction-ab-runbook.md` para soporte.

## 8c. Herrajes: pares, juegos, sistemas de cajón e insertos

Todo el alta de herrajes sale de un solo lugar: **Herrajes → «Nuevo»**. La
app pregunta **qué querés dar de alta** — **Pieza**, **Par
izquierda/derecha** o **Juego** (sistema por alturas / juego simple) — y
muestra sólo lo que ese tipo necesita, nada de secciones que no
corresponden. Los insertos no se dan de alta solos: nacen dentro de su
juego (§8c.3).

### 8c.1 Pieza simple

**Para qué sirve:** una bisagra, una corredera, un tirador, una pata — un
herraje que compra por unidad y se ve en el 3D.

**Pasos:** Herrajes → **Nuevo → Pieza**. Código, nombre, unidad (pieza,
juego o metro), costo, y opcionalmente su modelo 3D (pestaña de modelo:
subir un .skp o elegir uno existente). Guardar.

**Cómo saber que quedó bien:** aparece en la lista y se puede elegir desde
donde corresponda (zócalos, recetas, plantillas).

### 8c.2 Par izquierda/derecha

**Para qué sirve:** dos piezas que vienen espejadas — la galería, el
BOXCOVER y el BOXCAP de un cajón Merivobox. Se da de alta UNA vez y el
sistema dibuja cada lado con su pieza.

**Pasos:** Herrajes → **Nuevo → Par izquierda/derecha**.

1. Código y nombre; **precio del par** (el registro se vende completo).
2. **Diseño — un SKP por lado:** para cada lado, *Subir diseño* (archivo
   nuevo) o *Elegir existente*. Un lado sin diseño queda marcado como
   «pendiente» y se ve con la representación genérica hasta que lo subas.
3. **Offsets X/Y/Z:** dibujá la pieza en 0,0,0 en SketchUp y posicioná acá
   con los offsets, medidos desde el borde de cada lado. **Lo que ves es lo
   que se guarda.**
4. **Al abrir:** fija al mueble, viaja con el cajón o viaja con la puerta —
   es la declaración que el motor ya lee, no un efecto del nombre.
5. **Copiar al otro lado** copia los offsets del lado lleno al vacío —
   sólo al pulsarlo; nunca hay espejo automático.

**Si la parte va montada en una puerta** (por ejemplo, la base o el brazo de
una bisagra en juego):

- Cada puerta usa **sólo el lado de su bisagra**: la puerta derecha toma el
  modelo y los offsets del lado derecho; la izquierda, los del izquierdo.
- **Parte fija al mueble:** el Offset X se mide desde la cara interior de ese
  costado, hacia adentro. 0 = al ras. Positivo es hacia adentro también al
  elegir el Lado «Derecha» (en un cajón, «Derecha» lleva el offset negativo).
- **Parte que se mueve con la puerta:** los tres offsets se miden desde su
  punto de montaje en la puerta. 0 / 0 / 0 = no se corre.
- Offset Y negativo = hacia el fondo del mueble.
- Si cargaste offsets por lado **y también** «Apertura y posición de esta
  parte», mandan los offsets por lado.

**Cómo saber que quedó bien:** la fila muestra la marca «N piezas D/I/C» y,
al insertar el mueble, cada lado dibuja su pieza en su lado.

#### Cómo dibujar los SKP de un par (convención de autoría)

Dibujá **cada pieza como se ve montada en SU lado, mirando el mueble de
frente** (igual que la vista 3D de la web, donde el ancho del mueble
arranca a la izquierda de la pantalla):

1. **El origen del SKP es el punto de apoyo**: donde la pieza toca la
   pared o el lugar de montaje. Lo que dibujes alrededor del origen no se
   mueve; los offsets X/Y/Z del alta posicionan ese origen.
2. **Pieza izquierda:** la pared queda hacia la izquierda del origen y la
   pieza se extiende hacia la derecha (hacia adentro del mueble).
   **Pieza derecha:** la pared queda hacia la derecha del origen y la
   pieza se extiende hacia la izquierda.
3. **Altura** hacia arriba (eje azul, +Z). **Profundidad:** el frente del
   mueble hacia el eje verde positivo (+Y).
4. Dibujá con la plantilla en **milímetros** para que las medidas sean las
   reales.

Con esa convención, Granete dibuja cada pieza en su lado y con su
orientación correcta tanto en la web como en SketchUp — incluyendo el
espejado automático de piezas con mano cuando el mueble se refleja
(#1605). Si una pieza es **simétrica** (se ve igual espejada), podés ligar
el mismo SKP a ambos lados.

**Si tu par ya estaba subido y se ve invertido en SketchUp:** no hace
falta re-dibujar. Revisá contra esta convención qué archivo corresponde a
cada lado y, si están cruzados, re-ligalos en la ficha del juego o del
par (Editar → cada lado → *Cambiar*). Guardá y volvé a insertar.

### 8c.3 Insertos de un juego y su selector

**Para qué sirve:** los accesorios que se eligen por cajón dentro de un
juego ya creado — por ejemplo, el lateral superior del cajón E (galería,
BOXCOVER o BOXCAP). Cada uno es un par D/I que entra al **selector** del
juego; al cotizar se elige uno.

**Pasos (desde el juego; el alta general ya no ofrece inserto, #1641):**

- Desde el juego: abrir el juego → sección **Insertos del juego** →
  **Añadir inserto**. Se crea ahí mismo y queda en el selector.
- Al crear una familia de cajón (asistente, paso **Insertos**) o al añadir
  una altura a una familia existente.

En la sección **Insertos del juego** también está **Añadir existente**
(un herraje que ya está en el catálogo) y el **estado de cada opción**:
qué lados tienen diseño y cuáles están pendientes, con acceso directo para
corregirlos.

**Inserto por defecto:** cada selector define qué lleva el cajón cuando el
mueble no elige, en **Si el mueble no elige**:

- **Primera opción activa** (lo normal): el cajón lleva la opción marcada
  **Por defecto**, que se dibuja y se cotiza igual que una elegida. Para
  cambiar cuál es, usá las **flechas** de cada opción: el orden se guarda
  y los muebles sin elección pasan a llevar la nueva primera.
- **Sin inserto**: el cajón no lleva inserto salvo que el mueble elija uno.
  Si además el selector es **obligatorio**, la app avisa que cada mueble
  tiene que elegir, y el precio queda bloqueado hasta que lo haga.

**Sin inserto en un mueble:** si el selector no es obligatorio, en las
opciones del mueble (web) y en SketchUp aparece **Sin inserto** para que
ese mueble vaya sin inserto aunque el selector tenga un default. En la web,
la opción de heredar dice qué lleva el cajón («Por defecto del juego
(Galería…)» o «(Sin inserto)»).

**Cotizaciones congeladas:** al congelar una cotización se guarda qué
inserto lleva cada cajón en ese momento (el elegido o el del default). Si
después cambiás el orden o el default del selector, esa cotización se libera
igual con el inserto que se cotizó. Las cotizaciones congeladas antes de este
cambio se liberan **sin inserto** en los cajones donde no se había elegido
uno (los insertos elegidos explícitamente se respetan).

**Cómo saber que quedó bien:** al agregar el mueble a una cotización
aparece el selector con las opciones; el precio del inserto — el elegido
o, sin elección, el primero — sale en la cotización por cajón.

### 8c.4 Juego simple y sus partes

**Para qué sirve:** un herraje que se monta como conjunto — bisagras con su
placa y brazo, correderas con su guía fija y móvil. Compra un juego, el
despiece dibuja cada parte.

**Pasos:** Herrajes → **Nuevo → Juego → Juego simple**.

1. **Plantilla:** la app trae plantillas de ejemplo (bisagra, corredera,
   cajón con manos) y podés guardar las tuyas con **Plantillas**.
2. Código, nombre y costo del juego. La vista previa nombra las partes que
   se van a crear.
3. Crear: quedan el juego y sus **partes** vinculadas (cada parte es un
   herraje del catálogo que no se compra por separado).

**Las partes después:** abrir el juego → sección **Partes de este juego**.
Cada parte tiene su propio «Al abrir» (fija al mueble, sale con el cajón,
abre con la puerta), su **lado** y sus **offsets** — editable desde la
misma tarjeta, sin salir del juego. **Crear parte nueva** y **Vincular
herraje existente** suman partes; **Quitar** las desvincula sin borrarlas.

**Cambiar el modelo de una parte:** en la tarjeta de la parte, **Cambiar
modelo** → elegí otro herraje del catálogo → **Usar este modelo**. Primero
aparecen los de tus grupos de opciones (por ejemplo, Bisagras). La parte toma
el diseño 3D, las medidas, los acabados y la perforación del herraje elegido, y
conserva su código, su posición y su lugar en el juego. El herraje elegido se
sigue pudiendo comprar suelto. Se guarda en el momento y vale para todos los
muebles que usan el juego; lo ya liberado no cambia. La compra sigue siendo el
juego entero: si el modelo nuevo cuesta distinto, corregí también el precio y
el código del juego. Si después editás el herraje elegido, la parte no se
actualiza sola: volvé a elegirlo.

**Elegir el modelo mueble por mueble:** cuando un mismo cajón o puerta se puede
armar con más de un juego (por ejemplo, corredera estándar o con cierre suave),
ofrecelos desde la ficha del agregado y elegí en cada mueble.

1. Creá en Herrajes el juego de cada modelo, con su precio y sus partes.
2. **Agregados** → abrí el cajón o la puerta → tarjeta **Receta** → **Ofrecer
   otros modelos**.
3. Marcá los juegos. La ventana dice qué muebles van a poder elegir.
4. Un **cajón** ya cobra un juego por cada uno, y cada modelo cobra el suyo. Si
   un mueble tiene el juego original en su propia lista de herrajes, la ventana
   lo avisa: quitalo de ahí, o al elegir otro modelo pagás los dos.
   En los **demás agregados** (por ejemplo, una puerta) aparece **Cobrar el juego
   en la cotización**, marcada: suma un juego por cada uno, también en los
   muebles que sigan con el original. Si la desmarcás, el precio no cambia al
   elegir otro modelo. Viene sin marcar cuando algún mueble ya tiene ese juego en
   su propia lista de herrajes, para no cobrarlo dos veces.
5. En la cotización, cada mueble muestra **Modelo de…** con las opciones. El que
   no elige usa el modelo de la obra y, si la obra tampoco eligió, el original.

Cada modelo queda como un agregado propio: si necesita otras medidas de piezas,
abrilo y editalo sin tocar el original. La elección vale para todos los cajones
iguales de ese mueble. Si después creás otro mueble con el cajón original, volvé
a **Ofrecer otros modelos** para sumarlo. Los sistemas de cajón por altura no
usan esta ventana: eligen el juego solos según la medida.

**Cómo saber que quedó bien:** al cambiar el modelo de un mueble, el 3D muestra
las partes del otro juego y la cotización cobra ese juego sólo en ese mueble.

**Lado de una parte de bisagra (piezas en puerta):** además de Izquierda,
Derecha y Centro, el **Lado (Eje X)** ofrece **Lado de la bisagra
(puerta)**. Esa opción pone la pieza fija (la base o copa) en el costado
donde está la bisagra de cada puerta: el derecho en una puerta derecha y el
izquierdo en una puerta izquierda. Así el mismo juego sirve para las dos
manos, sin dar de alta una pieza por lado. El Offset X se mide desde ese
costado, y los Offsets Y/Z mueven la pieza en profundidad y altura (por
ejemplo, Offset Y = −37 la lleva 37 mm hacia el fondo). Si todo queda en 0,
no se mueve nada. En ensambles que no son puerta (cajones) esta opción no
aplica y la parte se coloca como si no declarara lado.

**Cómo saber que quedó bien:** la lista agrupa las partes bajo el juego con
la marca «N partes de diseño», y el mueble dibuja cada parte en su lugar.

### 8c.5 Familia de cajón (alturas, insertos y vista de familia)

**Para qué sirve:** dar de alta un modelo de cajón de **cualquier marca**
(Blum Merivobox/Legrabox, Hettich, Häfele…) con **sus** alturas, sus
insertos y sus precios, en una sola pasada, y ver después en una pantalla
qué tiene la familia y qué le falta para cotizar y fabricar.

**Pasos:** Herrajes → **Nuevo → Juego → Sistema por alturas** abre el
asistente **Nueva familia de cajón**, en pasos:

1. **Identidad:** código, nombre, marca y línea (opcionales), ancho y fondo
   de la guía.
2. **Alturas:** una fila por altura con **etiqueta libre** («M», «C»,
   «Alta 186»), **altura interior mínima** (el hueco libre que necesita la
   bahía, de tablero a tablero: con ella el mueble elige la altura sola),
   **precio del juego** y, si querés, la **altura de la trasera** (sólo
   informativa). Un dibujo arriba de la tabla muestra qué se mide.
   **Precargar plantilla Blum Merivobox (N · M · K · E)** llena las cuatro
   alturas Blum para editarlas; «Aplicar el precio de la primera altura a
   todas» copia el precio. Las filas se ordenan con las flechas.
3. **Insertos** (opcional): galería, boxcap, boxcover… Cada uno marca en
   qué alturas se ofrece («Aplica en») y su precio; cada altura tiene su
   propia pieza y su selector «Insertos <altura>». El primero de cada altura
   es el que se usa por defecto (Subir/Bajar para cambiarlo); para cada
   altura con insertos se elige **Si el mueble no elige un inserto**: el
   primero de la lista o **Sin inserto**. Un inserto que no se marca en
   ninguna altura queda avisado y **no se crea**. Los desfases se escriben
   como Ancho / Fondo / Alto.
4. **Diseños 3D** (opcional): un SKP por pieza y por lado. Los costados
   nacen sin desfase (0 mm): si el diseño no está dibujado en su posición
   final, se ajusta después en la ficha de cada pieza.
5. **Resumen:** **Disponible en** (el grupo donde los muebles eligen la
   familia; sin grupo, la app avisa que ningún mueble podrá usarla) y la
   lista de lo que se va a crear. **Crear familia** lo guarda todo de una
   vez: si algo falla, no queda nada a medias.

Si un paso tiene algo pendiente, **Siguiente** dice qué falta y no avanza.
Cerrar el asistente con cambios (Escape o Cancelar) pide confirmación; el
borrador se conserva si lo volvés a abrir.

**En la lista de Herrajes** los juegos e insertos de una familia no aparecen
sueltos: arriba de la tabla, una card por familia dice cuántos juegos e
insertos agrupa, sus alturas y su estado, y abre la familia. Para encontrar
un juego o un inserto concreto, buscalo: la búsqueda los lista uno por uno
con la familia a la que pertenecen.

**Ver la familia:** Herrajes → pestaña **Familias de cajón**. Cada familia
muestra sus alturas, sus insertos y su estado: **Completa** o **Le falta:**
(diseños, precios o juegos inexistentes/inactivos). Al abrirla, una tabla
cruza alturas e insertos: cada celda dice si el inserto está disponible en
esa altura, cuál es **Por defecto**, y si le falta precio o diseño. Un
precio en 0 cuenta como **Falta precio** (si un inserto es realmente
gratis, la familia seguirá marcándolo). Si la altura declara su trasera,
se ve debajo de la medida («Trasera 167 mm»). Cada juego o inserto abre su
ficha.

**Etiquetas deducidas:** las alturas guardadas antes de que la etiqueta
fuera un dato muestran **Etiqueta deducida** (la letra sale de la medida
Blum). **Confirmar etiquetas** las guarda como dato, sin tocar medidas,
precios ni traseras; desde ese momento la etiqueta ya no depende de la
medida. Una altura cuya medida no es Blum aparece **Sin etiqueta**: se
nombra con **Editar familia**.

**Editar la familia:** desde la familia, **Editar familia** (el botón
principal). En un solo guardado cambiás el nombre, la marca y la línea, y de
cada altura la etiqueta, la altura interior mínima, la trasera y el precio
de su juego; con las flechas cambiás el orden de las alturas. Cada campo
avisa al lado si algo no va (etiqueta o mínimo repetidos, precio negativo).
Si cambiás un mínimo, la app pide confirmación: la selección automática de
altura de los muebles **nuevos** puede cambiar; las cotizaciones y diseños
ya congelados no cambian. Para sumar alturas se usa **Añadir altura**;
para quitarlas, **Quitar altura** (más abajo).

- **«La familia cambió mientras editabas»:** otra persona guardó la familia
  mientras la tenías abierta. Tocá **Recargar**: lo que escribiste se
  conserva, se suman las alturas que el otro añadió, y volvés a guardar.
- **Botón deshabilitado:** debajo dice por qué (por ejemplo, una altura
  apunta a un juego que ya no está en el catálogo). Hay que arreglar eso
  antes de editar la familia.

**Quitar una altura:** desde la familia, **Quitar altura** (botón discreto,
junto a **Añadir altura**). Se elige la altura y la app comprueba antes si
se puede: si algo la usa (otro ensamble, cotizaciones, diseños, perfiles…),
el botón **Quitar la altura …** queda deshabilitado y debajo dice qué la
usa; en ese caso conviene desactivarla en vez de borrarla. La única altura
que queda tampoco se quita. Si se puede, en un solo paso se borran la
altura, su juego con sus partes de diseño y su selector de insertos; los
insertos sueltos se conservan. Si otra persona cambió la familia mientras
tanto, aparece **La familia cambió mientras editabas** con **Recargar**.

**Añadir una altura después:** desde la familia (**Añadir altura**) o desde
la ficha de cualquier juego de la familia (**Añadir altura a la familia**).
Se escribe la etiqueta y la altura interior mínima (o se usa el atajo con
las alturas Blum que le faltan), la altura de la trasera si la querés
declarar (informativa; si se escribe, mayor que 0), el precio y, si
querés, sus insertos —en
**cualquier** altura—. La app avisa antes de subir nada si la etiqueta o la
medida ya existen, o si un código generado choca o supera 50 caracteres.

**Cómo saber que quedó bien:** en la cotización, cada bahía resuelve su
altura automáticamente (una bahía baja de 209 mm sale con el juego E; una
de 108 mm, con el M) y la cotización trae un juego por bahía.

### 8c.5b Posición de los herrajes en la receta del ensamble

**Para qué sirve:** saber dónde se cambia la posición de cada herraje de un
ensamble (cajón, puerta) sin perder lo que escribís.

**Cuándo la manda el herraje:** si el herraje tiene un diseño por lado
(par izquierda/derecha) y el miembro de la receta dice de qué lado es, o si
el herraje tiene una etiqueta de posición en **Partes del diseño**, la
posición X/Y/Z sale del herraje cada vez que se usa el ensamble. En la
receta esos campos aparecen **en solo lectura**, con un aviso que dice de
qué herraje y lado salen. Las piezas de los juegos por altura (M, E…) se
muestran como **incluidas en el juego**, igual que las del juego principal.

**Pasos para cambiarla:** abrí la ficha del herraje que nombra el aviso →
sección **Diseño — un SKP por lado** (o **Partes del diseño** si es una
etiqueta) → ajustá el desfase del lado. La **rotación** sí se edita en la
receta.

**Cómo saber que quedó bien:** al volver a la receta, los campos en solo
lectura muestran el valor nuevo y el 3D del cajón lo refleja.

### 8c.5b2 Herraje distinto en cada copia de una pieza repetida

**Para qué sirve:** cuando una fila de la receta tiene cantidad 2 o más
(por ejemplo **costados × 2**), poner un herraje sólo en una de las copias:
el izquierdo lleva el suyo y el derecho otro, en vez de perforar los dos.

**Pasos:**

1. En la receta (módulo, estructura o agregado), abrí la pieza repetida y su
   sección **Herrajes**.
2. En el herraje, el campo **Aplica a** dice **Todas las copias** (lo de
   siempre). Elegí **Copia 1**, **Copia 2**…: la copia 1 es la primera que
   arma la receta, la misma «i» de las fórmulas.
3. Para el otro lado, tocá **Duplicar espejada**: crea un herraje nuevo en la
   cara opuesta del tablero y en la otra copia, con las mismas X e Y.
   Es un herraje aparte: cambiar o quitar uno no toca el otro.
4. Guardá la receta.

Las perforaciones, el 3D y la compra siguen la copia elegida: un herraje
dirigido a una copia se compra una vez, no una por copia. Si después bajás
la cantidad de la pieza y el herraje apunta a una copia que ya no existe, el
editor lo marca en rojo y el mueble no se resuelve hasta que lo corrijas.

**Cómo saber que quedó bien:** en el 3D sólo la copia elegida muestra el
herraje, y la cotización compra una unidad por cada herraje dirigido.

### 8c.5c Bisagras por altura de puerta

**Para qué sirve:** que cada modelo de bisagra declare cuántas bisagras
lleva una puerta según su alto. Una puerta de 2100 mm no lleva las mismas
que una de 720.

**Cuándo se usa:** el taller declara la tabla una vez por bisagra, con los
valores del fabricante como punto de partida. Se aplica a cada puerta que
elige ese herraje.

**Pasos:**

1. **Herrajes** → abrí la ficha de la bisagra (o **Nuevo → Pieza** para darla
   de alta).
2. Sección **Bisagras por altura de puerta**: cada fila es una banda — puertas
   de hasta N mm llevan X bisagras (de 2 a 5). Al crear una bisagra la tabla
   sugerida (900 → 2, 1600 → 3, 2000 → 4, 2400 → 5) se carga sola; ajustala a
   lo que indique el fabricante. Si el herraje no es una bisagra común (por
   ejemplo un juego de bisagras), la sección aparece cerrada al pie: abrila y
   tocá **Usar la tabla sugerida**.
3. **Recargo por ancho desde (mm)**: si la puerta es más ancha que ese valor
   se suma una bisagra. Vacío usa 650 mm; `0` lo desactiva.
4. Guardá.

**Qué manda sobre qué:** si el componente de la puerta tiene una excepción en
la config de fábrica (§8b), manda la excepción; si no, la tabla de la bisagra
elegida; si la bisagra no tiene tabla, la política de fábrica; y si tampoco
hay política, la escalera de librería. Quitar todas las filas deja la bisagra
sin tabla (vuelve a heredar).

**Cómo saber que quedó bien:** con la tabla declarada, la ficha deja de
mostrar el rótulo de procedencia; sin tabla, la ficha muestra
**«Hereda de la política de fábrica»** (§8b): la cantidad la decide la
política general del taller y, si ésta no declara bandas, la escalera de
librería. En el editor del mueble, el **Preview de costo** suma la cantidad
de bisagras que corresponde al alto de la puerta. Si la puerta es más alta
que la última banda, se usan las bisagras de esa banda y el preview muestra
el aviso con el alto de la puerta y el de la banda: informa, no bloquea la
cotización.

### 8c.6 Agarres: estilos del taller y del proyecto

**Para qué sirve:** definir cómo se agarran las puertas y frentes — el
estilo (perfil, gola, jaladera, puerta rebasada) se define una vez y se
aplica al proyecto. El **agarre inferior** (muebles bajos y altos) y el
**agarre superior** (alacenas) se eligen por separado.

**Pasos:**

- **Estilos del taller:** Ajustes → pestaña **Agarres**. La lista tiene dos
  grupos, cada uno con su predeterminado. Al crear un estilo elegís a qué
  grupo pertenece (después no se cambia). Los de alacenas son **Jaladera** o
  **Puerta rebasada**: la gola de los muebles bajos no se ofrece ahí. Cada
  taller empieza con «Puerta rebasada» (20 mm) como predeterminado superior.
- **En el proyecto:** una obra nueva toma los dos predeterminados. En
  SketchUp, la tarjeta de agarre del proyecto tiene un selector para
  **Inferiores y muebles altos** y otro para **Alacenas**; cambiar uno no
  toca el otro. Cada mueble puede tener su excepción sin tocar el resto, y
  solo se le ofrecen los estilos de su tipo.
- **La tarjeta «Agarre» del mueble (#1682):** el nombre del estilo aparece una
  vez y un único rótulo dice de dónde sale: **Del proyecto** o **Propio de
  este mueble**. Con «Cambiar sólo este mueble» se abre la lista; el estilo
  en uso lleva **En uso** y el del proyecto dice «estilo del proyecto».
  Elegir el estilo del proyecto equivale a **Volver al del proyecto**: nunca
  queda una excepción igual al proyecto. Si el taller ofrece un solo estilo
  para esa zona, la tarjeta lo dice y no muestra la lista; para tener más
  opciones (por ejemplo gola) se crean estilos en Ajustes → **Agarres**.
- **Obras anteriores:** conservan el agarre que tenían congelado. Si una
  alacena quedó con gola, elegí un agarre superior para esa obra. La ficha del
  mueble muestra el **agarre efectivo y de dónde sale** (heredado del
  proyecto, excepción del mueble o valores congelados de la receta).

**Rebase propio de un mueble (#1585):** en SketchUp, con un mueble seleccionado
cuyo agarre es «puerta rebasada», la tarjeta **Agarre** muestra **«Rebase de este
mueble»** con los milímetros vigentes. Escribe otro número entero (por ejemplo
25 en vez de 20) y pulsa **Aplicar**: sólo ese mueble cambia, el proyecto y los
demás siguen con el valor del estilo. La tarjeta lo marca como «Valor propio de
este mueble», y **Volver al del proyecto** lo quita. Si el mueble no usa rebase
(jaladera o gola) el campo no aparece. «Actualizar a los valores actuales del
taller» conserva el valor propio. No hay edición en lote: un mueble a la vez.

**Holgura de las puertas (#1806):** la puerta queda **centrada** en el frente
del mueble: la holgura es la misma en los cuatro lados. Con la fórmula del
catálogo `PW - 3` / `PH - 3` salen 1.5 mm por lado (puerta de 397 × 717 en un
mueble de 400 × 720); con `PW - 4`, 2 mm. Si ves 2 mm de un lado y 4 del otro,
revisá que el agregado de la puerta no tenga medidas propias que ya descuenten
la holgura (déjalas en 0 para que tome las del mueble): la fórmula de la puerta
ya descuenta una vez. Los frentes de cajón no cambian.

**Reparto de las golas (#1706):** el sistema no pone una gola C en cada
junta — una C abre los **dos** frentes que toca. Contando los frentes
desde abajo, las C van de a pares (entre el 1º y el 2º, entre el 3º y el
4º…) y la L va arriba siempre con 1, 2 o 3 frentes; con 4 o más, sólo si
el frente superior queda sin C. Ejemplos: 3 cajones → L arriba + una C
entre el del medio y el de abajo; 4 cajones → dos C (1º–2º y 3º–4º), sin
L. La cantidad de perfil y soportes de la cotización sale de ese reparto:
se compra menos perfil que antes y las juntas sin gola quedan con su
hueco normal.

**Muebles sin frentes (#1723):** un nicho o un panel suelto no lleva agarre
aunque la obra use gola: no se dibuja, no se recorta y no se cotiza. Lo que
cuenta es que el mueble tenga un componente de tipo **Puerta** o **Frente de
cajón** (o con rol de material **FRENTE**), sin importar su código ni su
nombre. Un nicho entre dos bajos con gola **corta la corrida**. Al
seleccionarlo en SketchUp no aparecen las tarjetas **Agarre** ni **Cortar la
gola** (si lo elegís junto a otros muebles, queda fuera del cambio en lote), y
en la web su ficha dice **«No aplica: sin puertas ni cajones»**.

**Acortar el techo (#1688):** en el editor del perfil, el efecto
**«Acortar el techo o mover el manguete frontal»** sólo tiene sentido con el
perfil **Superior**: entre frentes no hay techo que acortar. Si el perfil
está marcado sólo **Entre frentes**, el editor no deja guardar la reducción
y te pide marcar «Superior» o quitarla.

**Cómo saber que quedó bien:** la ficha del mueble nombra el estilo y su
procedencia; el despiece y la cotización traen el agarre elegido; en el
modelo 3D cada gola abre el par de frentes que le corresponde y ninguna
queda flotando en una junta que ya abre otra.

**La gola en el precio (#1968):** el precio en pantalla, la cotización hecha
desde la web, la hecha desde el diseño y la compra cuentan lo mismo: el
perfil con sus soportes y tapas, o las tiras de tablero de la gola italiana.
El mueble que abre con gola **no cobra ni compra la jaladera** que tenga
elegida; las alacenas con jaladera la conservan. Desde la web cada mueble
lleva su propio perfil: la corrida entre muebles se calcula en el diseño. Si
cambiás el agarre **después** de cotizar, la comparación con el diseño lo
muestra como **Gola del mueble** y pide recotizar antes de liberar. Las
cotizaciones ya emitidas no cambian: si una obra se cotizó desde la web sin
cobrar su gola, también va a pedir recotizar.

**Gola en corrida y esquinas (#1584):** los muebles contiguos con la misma
gola arriba, alineados y a la misma altura, forman una **corrida**: la
cotización compra el perfil una sola vez en barras enteras (cargá el
**Largo de barra** del perfil, 4100 mm para la 8006), con sus soportes y
tapas sólo en las puntas. Donde dos tramos se encuentran en L se cotiza una
**Esquina interna** o **Esquina externa** (cargalas en el editor del perfil)
y esas puntas no llevan tapa.

**Cortar la gola en SketchUp:** si la corrida no debe seguir (una heladera
en medio, un hueco), seleccioná el mueble y en la tarjeta **Corrida de gola**
del Inspector marcá **Cortar la gola a la izquierda** o **a la derecha**. No
cambia el mueble; el diseño se sincroniza solo y la próxima cotización
separa la corrida en ese lado. Desmarcá la casilla para volver a unirla.

## 8d. SketchUp: llevar el diseño al modelo y publicar la biblioteca

**Para qué sirve:** ver el mueble real en SketchUp, con herrajes, y
entregar el diseño al taller desde ahí.

### 8d.1 Insertar el diseño en SketchUp

1. Instalá la extensión Granete (**Extensions → Abrir Granete**) y vinculá
   el equipo: la extensión muestra un código de 6 caracteres que aprobás en
   la web (**CONFIG → Dispositivos**, te pide confirmar tu identidad). SketchUp
   no inicia sesión con tu contraseña.
   - Un equipo que no usa Granete durante **90 días** vence y hay que
     vincularlo de nuevo. Revocarlo en **Dispositivos** lo desvincula al
     instante.
2. Abrí **Biblioteca** en el panel: trae los muebles de tu taller.
3. Insertá el mueble: el motor dibuja tableros, herrajes y aperturas.
   Cada clic en el modelo coloca **un** mueble y el panel vuelve a la lista
   de la Biblioteca. El aviso ofrece **Insertar otro igual** y **Ajustar**
   (selecciona el mueble y abre el Inspector). **Esc** cancela la vista previa.

**Cómo saber que quedó bien:** el footer del panel muestra la versión de la
extensión (`Granete para SketchUp · v…`) y la fila de sesión muestra la
versión **publicada** de la biblioteca (vN) a la que está anclado el panel.

### 8d.2 Aperturas (cajones y puertas que se abren)

Los cajones y las puertas con bisagras traen su cinemática: la tarjeta
**Apertura** del panel permite **Abrir** y **Cerrar** cada mueble (cajones
que salen, puertas que giran con sus bisagras). Es la misma receta que
cotiza — si el cajón abre en SketchUp, el despiece coincide.

**El lado de la bisagra sale de las bisagras:** cada puerta gira por el
borde donde están montadas sus bisagras, y la tarjeta lo dice en el
rótulo (por ejemplo **Puerta 1 · Derecha**), también cuando el mueble
tiene una sola puerta. Si la puerta no tiene bisagras montadas, manda el
lado de apertura que fije el diseño (`doorSwing`), si lo tiene; sin ninguno de los
dos, la tarjeta muestra sólo **Puerta 1**, sin inventar un lado.

**El estado se guarda con el modelo:** cada mueble recuerda por su cuenta
qué dejó abierto. Si guardás el SKP con puertas o cajones abiertos y volvés
a abrirlo, la tarjeta sigue mostrando **Cerrar** en lo que quedó abierto y
**Abrir** en lo que está cerrado; no hace falta volver a abrir nada, y
**Cerrar** devuelve cada puerta o cajón a su lugar exacto. **Cerrar todas**
cierra los abiertos de todos los muebles del modelo, aunque no los haya
tocado en esa sesión. Deshacer revierte una apertura o un cierre en un solo
paso. Abrir o cerrar no cambia el diseño: **Aplicar** reconstruye el mueble
con todo cerrado. Lo que hayas dejado abierto y guardado con una versión
anterior a la 0.1.128 no trae ese registro: reconstruí ese mueble con
**Aplicar** (nace cerrado) antes de volver a abrirlo.

**Cómo saber que quedó bien:** al abrir y cerrar, el cajón sale entero (con
su frente y su jaladera) y la puerta gira por sus bisagras — sin piezas
sueltas ni restos. Y después de guardar con una puerta abierta y reabrir el
archivo, esa puerta sigue abierta y su botón dice **Cerrar**.

### 8d.3 Publicar una release y actualizar la biblioteca

**Para qué sirve:** los cambios de catálogo (herrajes nuevos, recetas,
grupos) no llegan solos a SketchUp: hay que **publicar** la versión, y el
panel se actualiza solo a esa versión publicada.

**Pasos:**

1. En la web, en la sección de catálogos, publicá la nueva versión del
   borrador de biblioteca (el botón dice «Publicar vX.Y.Z»).
2. En SketchUp, reiniciá SketchUp (cerrá y abrí de nuevo la aplicación): al
   arrancar de nuevo, el panel se actualiza **solo** a la última versión
   publicada. Sin conexión, el panel sigue con la versión anterior
   que tenía anclada — los diseños que insertes salen congelados con lo que
   esa versión contiene.

**Cómo saber que quedó bien:** la fila de sesión muestra la versión
publicada nueva (vN) y los herrajes nuevos aparecen al insertar.

**Si la publicación se rechaza por «referencias a recursos que no viajan en
él»:** un módulo, una estructura, una receta o un grupo de recetas usa algo
que la versión no puede llevar. Puede ser una receta con un id de formato
viejo (`agr-…`, no UUID) o algo que ya no existe en el catálogo. El mensaje
nombra cada caso, por ejemplo «el módulo MOD-ALA-2P referencia la receta
AGR-PUE-ALA-DER (agr-…), que quedó fuera del release por tener un id que no
es UUID». La publicación no se hace a medias: la versión anterior sigue
vigente. Para resolverlo, recreá esa receta (sale con un id nuevo), volvé a
vincularla en los módulos que la usaban y publicá de nuevo. **Probar
borrador** muestra el mismo rechazo antes de publicar, junto con la lista de
recursos que quedan fuera del release por tener un id viejo. Si nadie usa
esos recursos, sólo se informan y no bloquean la publicación.

### 8d.4 Cambiar cajones e insertos desde el Inspector

**Para qué sirve:** elegir o cambiar el sistema de cajón (por ejemplo
MERIVOBOX) y su **inserto** (galería, BOXCOVER o BOXCAP) sobre un mueble ya
colocado en SketchUp, sin eliminarlo ni volver a insertarlo.

**Pasos:**

1. Seleccioná el mueble en SketchUp y abrí la pestaña **Inspector**.
2. En la tarjeta **Herrajes del mueble**, si el sistema de cajón elegido
   lleva accesorios, aparece la fila **Inserto** justo debajo del cajón.
   Si nadie eligió uno, la fila muestra lo que el cajón lleva por defecto:
   la primera opción del selector, o **Sin inserto** si el selector no
   tiene default. Si el selector no es obligatorio, el botón **Sin
   inserto** deja ese mueble sin inserto.
3. Hacé clic en **Inserto**, elegí la opción deseada (galería, BOXCOVER o
   BOXCAP) y pulsá **Aplicar**.

**Cómo saber que quedó bien:** el mueble se reconstruye en el lugar con el
inserto elegido; si cambiás el cajón a otro sistema sin insertos, la fila
desaparece sola al instante.

### 8d.4b Un inserto distinto en un solo cajón

**Para qué sirve:** que el mueble conserve su inserto (por ejemplo, galería)
y que un cajón concreto lleve otro (por ejemplo, BOXCOVER), o ninguno.

**Pasos desde el mueble (lo normal):**

1. En SketchUp, seleccioná el mueble.
2. En el Inspector, debajo de **Herrajes del Mueble**, está la tarjeta
   **Inserto por cajón**: una fila por cajón que admite inserto, ordenadas
   como en el mueble (el de arriba primero). Con **Abrir** ves cuál es cada uno.
3. Elegí el inserto del cajón y pulsá **Aplicar**, junto con el resto de los
   cambios. **Igual que el mueble** vuelve al inserto del mueble; **Sin
   inserto** deja ese cajón sin inserto (sólo si no es obligatorio).

La tarjeta aparece cuando el mueble tiene dos o más cajones que admiten
inserto (con uno solo alcanza con el inserto del mueble), o cuando un cajón ya
tiene el suyo.

**También desde una pieza:** entrando al mueble (doble clic) y seleccionando
la caja, una corredera o el inserto, aparece **Inserto de este cajón**; ese
cambio se aplica al instante.

Sólo cambia el cajón elegido, y la cotización cobra el inserto de cada cajón.
Si cambiás el inserto del mueble, los cajones con inserto propio lo conservan.
Si cambiás el **sistema de cajón**, los insertos propios se quitan. Si un
cajón cambió de altura y su inserto propio ya no corresponde, la tarjeta lo
avisa y ofrece **Quitar**; quitalo antes de liberar a producción.

**Cómo saber que quedó bien:** al volver a seleccionar el mueble, la fila del
cajón muestra su inserto con la marca **Propio**.

### 8d.5 Sistema de cajón e inserto por defecto del diseño

**Para qué sirve:** decir una vez, para todo el diseño, qué sistema de cajón
usan los muebles (por ejemplo MERIVOBOX) y con qué inserto (galería, BOXCOVER
o BOXCAP), en vez de elegirlo mueble por mueble.

**Pasos:**

1. En SketchUp, con el modelo conectado, hacé clic en un lugar vacío (sin
   nada seleccionado): el panel muestra el **Diseño**.
2. En la tarjeta **Herrajes del diseño** aparecen tres bloques:
   **Herrajes** (bisagras, correderas…), **Sistemas** (sistema de cajón,
   puertas) e **Insertos**. Los insertos aparecen sólo para el sistema de
   cajón elegido en el bloque **Sistemas**: si cambiás el sistema, cambian
   los insertos que se ofrecen.
3. Elegí el sistema y el inserto y pulsá **Aplicar**.
4. Insertá un mueble desde **Biblioteca** sin tocar sus selectores: nace con
   ese sistema y ese inserto, y figura como **Diseño**, no como
   «Personalizado». La fila del inserto dice **Default del diseño**.

Si en la Biblioteca elegís otro inserto a mano, ese mueble queda con tu
elección. Si elegís otro sistema de cajón, el inserto del diseño se aplica
sólo si pertenece a ese sistema; si no, el cajón lleva el inserto que trae
por defecto. Los muebles que ya estaban en el modelo no cambian solos.

**Cómo saber que quedó bien:** el mueble insertado muestra en el Inspector el
sistema y el inserto del diseño. Si después cambiás el default del diseño,
los muebles ya insertados no cambian solos: para pasarles el valor nuevo usá
**Aplicar a muebles existentes…** en esa fila, que muestra antes a cuántos
muebles afecta.

Si un grupo no tiene miembros activos en el catálogo, su fila dice **Sin
miembros activos en el catálogo** y no se puede asignar: primero hay que
activar al menos un herraje del grupo en la Web y publicar la librería.
En la Biblioteca, **Usar el default del juego** vuelve al inserto del diseño
cuando el diseño tiene uno; si no, al que trae el cajón.

> Cada cambio de catálogo exige publicar una versión nueva: SketchUp no ve
> la base de datos viva, ve la versión publicada (excepto el modo
> desarrollo de biblioteca, que es de ingeniería — ver su propia entrada
> cuando esté disponible).

### 8d.6 Volver al valor del diseño los muebles «Personalizados»

**Para qué sirve:** que los muebles que quedaron con un valor propio vuelvan a
seguir el default del diseño de una sola vez, rol por rol. Pasa, por ejemplo,
con los muebles insertados antes de la corrección de #1577: nacieron
«Personalizados» con el primer herraje del grupo aunque nadie lo eligió.

**Pasos:**

1. En SketchUp, con el modelo conectado y nada seleccionado, el panel muestra
   el **Diseño**.
2. En la fila del rol (una bisagra en **Herrajes del diseño**, o un acabado en
   **Acabados del diseño**), si hay muebles personalizados aparece **Volver N
   muebles al valor del diseño…** con el conteo del servidor.
3. Se abre la revisión de impacto con **Reemplazar también personalizados**
   ya marcado: muestra cuántos muebles cambian y cuántos no admiten el rol.
   Podés volver a **Conservar personalizados** si sólo querías actualizar los
   que ya siguen al diseño.
4. Pulsá **Aplicar a N**. Antes de escribir, Granete vuelve a leer el diseño:
   si entre tanto cambió algún mueble o el valor del diseño (otra sesión, la
   web, el Inspector), no aplica nada, muestra el conteo y el valor nuevos y
   te pide confirmar de nuevo.

Todos los muebles cambian en una sola operación y se deshacen juntos con
**Deshacer** de SketchUp. La acción no distingue un valor elegido a propósito
de uno que quedó por error: por eso es por rol, con conteo y con
confirmación. Si hay cambios del diseño sin aplicar, el botón queda
deshabilitado hasta que los apliques o descartes.

**Cómo saber que quedó bien:** el botón desaparece de la fila y, al
seleccionar uno de esos muebles, el Inspector muestra el rol como **Diseño**.

## 9. Producción y Taller

Con la obra **liberada a producción** (aceptar la cotización sola no la manda al
taller):

1. **Órdenes** (o "Abrir en Producción" desde la cotización): la cola de
   órdenes de trabajo para planta.
2. **Abrir orden**: sala de control con pestañas especializadas:
   - **Resumen:** checklist técnico "listo para cortar" y totales de fábrica.
   - **Piso:** modo paperless para taller; escaneo continuo de piezas y módulos con lector USB, cámara o teclado para avanzar de estado (`cortado` → `encintado` → `armado` → `embalado`).
   - **Etiquetas:** selector dual para generar e imprimir tanto **Etiquetas de Piezas de Tablero** como **Etiquetas de Muebles / Bultos**, con preview en vivo, descarga ZPL térmico (Zebra) y PDF A4. Tanto el rol `ingeniero` como `produccion` pueden imprimirlas.
   - **Herrajes:** lista de compras de la obra, tal como quedó al liberarla.
   - **Documentos:** pack ZIP maestro de producción (incluye Optimizer, herrajes, elevaciones, hojas de armado, cut-list CSV configurable y etiquetas de piezas y bultos).
   - Las vistas técnicas (Módulos, Despiece, Vistas/Elevaciones, Optimización) viven en **Ingeniería**; el **Control de Carga** (checklist de bultos para el flete con escaneo y % de carga — bloquea la salida hasta que el 100% esté a bordo) vive en **Embarques**, con el botón "Ver control de carga" desde la obra.
3. El banner de la orden avisa si el diseño cambió después del último pack.

**Los herrajes de una obra liberada (#1990).** La pestaña **Herrajes** de
Producción e Ingeniería, el archivo exportado, las hojas de armado y el pack
muestran lo mismo que se pidió a Almacén: la gola con sus soportes y tapas, y no
la jaladera que la gola reemplaza. Un cambio posterior en la obra o en el
catálogo no altera esa lista. Antes de liberar no hay lista ni archivo: la
pantalla te pide liberar la obra. Si no se puede leer, dice el motivo; el pack
sale sin esos documentos y avisa cuáles faltan.

**Dónde está cada obra (#1966).** Al liberarla, la obra aparece sola en
**Órdenes** y en **Estado de Planta** con la marca **Liberada**, y la orden dice
si todavía la tiene Ingeniería o Almacén. Entra en **Producción** cuando Almacén
autoriza el material, en **Embarques** cuando hay al menos un mueble embalado y
en **Instalaciones** cuando hay al menos uno cargado. Las canceladas no aparecen.

En Embarques e Instalaciones se avanza **mueble por mueble**: escanea el QR del
bulto o usa **Marcar Cargado** / **Marcar Instalado**. Si el mueble todavía no
está embalado, la pantalla lo dice y no lo carga. Estos avances no se deshacen.
La salida a entrega se habilita cuando están todos arriba del transporte.

**Los materiales se calculan al terminar Ingeniería.** Al tocar **Completar
Ingeniería**, Granete calcula los herrajes, tableros y cintillas de esa
liberación y la obra aparece en **Almacén** lista para reservar. Si el cálculo
no se pudo hacer, la obra igual aparece en Almacén con **Falta calcular
materiales**: tocá **Calcular materiales** (o **Reintentar**, si ya falló; la
tarjeta dice por qué). Repetirlo no duplica nada.

**Despachar material desde Almacén.** En Almacén, **Marcar despachado** entrega
la lista completa de la obra (herrajes, tableros o cintillas): descuenta el
stock, consume lo reservado para esa obra y marca la lista, todo junto. Si falta
stock de un solo material no sale nada: la lista sigue **Pendiente** y se muestra
cuánto falta. Los materiales «sin registro» se entregan sin descontar saldo.
**Desmarcar** devuelve al stock exactamente lo que salió; lo reservado queda
como consumido, y la lista se puede volver a reservar. Si otra persona ya despachó la lista, la pantalla te avisa y se
actualiza.

**Liberar no es despachar.** Al liberar el material de una obra autorizas su uso;
el tablero sigue en el almacén, reservado para esa obra, hasta que se despacha
su lista. Mientras tanto ninguna otra obra puede reservarlo.

Las obras con liberación de producción muestran en **Herrajes**, **Tableros** y
**Cintillas** las cantidades exactas de esa liberación, aunque después cambie el
catálogo o la cotización. Sólo aparecen las listas que la obra lleva:

- **Liberada · falta despachar:** el material está autorizado y sigue en el
  almacén. La obra no sale de la cola hasta despachar todas sus listas.
- **Despacho completo:** sección plegada al final de cada pestaña con las obras
  ya entregadas. Ahí podés **Desmarcar** si hubo un error.
- **Liberada sin despacho registrado:** obra liberada antes de este cambio. Su
  salida nunca se descontó y no se descuenta sola. Al marcarla despachada baja
  el saldo; si ya lo habías corregido a mano, compensalo con un ajuste en
  **Compras › Stock**.
- **Esta lista salió con una planificación anterior:** desmarcala para devolver
  el material antes de calcular el de la liberación actual.

**Suspender, reanudar o cancelar el trabajo.** En la orden, abrí **Control del
trabajo**:

- **Suspender trabajo:** pide un motivo y frena la obra en todos lados: piso,
  Almacén, Ingeniería y calidad no pueden avanzar. Lo ya hecho se conserva y
  todo se puede seguir consultando y descargando.
- **Reanudar trabajo:** está en el aviso de la orden suspendida. Si algo cambió
  mientras tanto (la obra se canceló, hay una liberación más nueva, falta
  Ingeniería o materiales), Granete no reanuda y te dice qué falta.
- **Cancelar trabajo:** es definitivo. Antes de confirmar ves lo que queda
  pendiente, como listas despachadas, compras o actividades en curso.
  Nada de eso se resuelve solo: hacelo desde Almacén, Compras o el taller. Lo
  único que cambia es el material reservado, que queda libre para otras obras.
  Si ya hay piezas avanzadas o materiales reservados o autorizados, una
  liberación nueva de la obra puede no poder fabricarse: si pensás seguir,
  suspendé en lugar de cancelar.

Si alguien tenía una actividad en curso cuando se detuvo el trabajo, la cierra
con **Cerrar actividad** en el taller: queda registrada sin avanzar nada.

Cancelar el trabajo no cancela la venta. Suspender y reanudar lo hacen
administración, gerencia de producción e ingeniería; cancelar, sólo
administración y gerencia de producción. El motivo, la persona y la fecha quedan
a la vista en la orden.

**Etiquetas de la liberación.** La pestaña **Etiquetas** de la orden (y la de
Ingeniería) imprime una etiqueta por cada pieza y por cada mueble físico de una
liberación exacta. Dicen lo que se congeló al liberar, con la línea
«Lib. #1 · Diseño R3»: si después cambia la obra o el catálogo, reimprimirlas
da lo mismo.

- **Liberación:** el selector abre la vigente. Podés elegir una reemplazada
  para volver a identificar piezas ya cortadas; Granete avisa que no está
  vigente.
- **Historial de impresiones:** cada PDF, archivo .zpl, impresión térmica o
  pack queda registrado con fecha, persona y cuántas etiquetas eran
  reimpresas. Si no se puede registrar, no se imprime nada: revisá la conexión
  y volvé a intentar.
- **Al escanear:** el QR dice qué pieza es y de qué liberación, pero no
  autoriza a producir. Si la etiqueta es de una liberación reemplazada, de otra
  obra o de un trabajo suspendido o cancelado, la pantalla lo explica y no
  avanza nada. En la app del celular pasa igual con los escaneos guardados sin
  conexión: al volver la red, los que ya no valen aparecen con su aviso y
  los que el servidor no pudo atender siguen en la cola.
- **Obra que fabrica otro taller:** las etiquetas las imprime y las escanea el
  taller que fabrica. Quien solo vende la obra no las ve.
- **Sin liberación:** una obra que todavía no se liberó no tiene etiquetas.
  Las obras anteriores a las liberaciones conservan las suyas, con un aviso de
  que salen de los datos actuales. Las etiquetas viejas se siguen leyendo.

### 9.1 Medir en obra los muros de SketchUp

Cuando el diseño publicado trae muros dibujados en SketchUp, podés anotar
cuánto mide cada muro en la obra y Granete te avisa si no coincide con el
diseño.

1. En la obra, abrí **Relevamiento** y buscá el espacio. Primero tienen que
   estar levantadas las medidas del ambiente (**Levantar en obra**).
2. En **Largo de muros (SketchUp)**, tocá **Medir muro**. Elegí el muro (el
   menú muestra cuánto mide en el diseño), escribí el largo medido en mm y
   tocá **Guardar medida**. Con el lápiz o la papelera corregís o quitás una
   medida.
3. Guardar o cambiar una medida vuelve el ambiente a **Levantada en obra**.
   Ingeniería lo tiene que **Aprobar** de nuevo.
4. Con el ambiente **Aprobado** o **Para fabricación**, el plano (Ingeniería,
   Producción, Instalación) muestra un aviso cuando el diseño y la obra
   difieren más de **5 mm**. El aviso indica las dos medidas, la diferencia y
   la tolerancia.

El plano sigue dibujando el muro del diseño: el aviso no cambia nada por sí
solo ni frena la liberación. Corregí el diseño en SketchUp y publicalo de
nuevo, o volvé a medir.

### 9.2 Programa para la seccionadora (PTX)

Si en **Configuración → Producción** elegiste una salida de corte para la
seccionadora, el plan de corte se genera y se descarga para esa máquina.

1. En **Ingeniería → Optimización**, el recuadro **Programa de corte para
   seccionadora (PTX)** muestra la máquina y la salida elegidas.
2. Algunas salidas (por ejemplo **PTX · CADmatic 4**) exigen que cada tablero
   empiece con un **corte longitudinal**. El recuadro lo avisa y
   **Generar Plan de Corte 2D** arma el plan así, sin que tengas que tocar
   nada.
3. Si la salida exige un **disco (kerf)** o unos **refilados** exactos, esos
   campos aparecen bloqueados y dicen quién los fija (por ejemplo, *fijado por
   HOLZMA (HOMAG) HPP 250 · PTX · CADmatic 4*). El plan ya sale con esos
   valores. Los que la máquina no fija se pueden cambiar en cada obra.
4. Si guardaste un plan antes de elegir la máquina, o cambiaste la salida
   después, aparece **Plan desactualizado para esta máquina** y las descargas
   del plan quedan bloqueadas. Tocá **Regenerar con la configuración de la
   máquina**: el plan se rehace y ya podés descargarlo. Revisalo y tocá
   **Guardar Plan** para conservarlo; Granete nunca lo rehace por su cuenta.
5. Si una pieza ocupa **todo el ancho útil** del tablero, ese plan no se
   puede cortar con corte longitudinal primero. Granete lo dice con el nombre
   de la pieza: reducí su ancho o el refilado, o usá un tablero más ancho.
6. Mientras la salida no esté probada en tu máquina, el recuadro dice
   **Candidato — no validado en máquina**. La descarga del PTX y la del pack de
   producción lo repiten. Probá el archivo en la máquina antes de cortar.

El disco montado y los refilados del taller se configuran una sola vez en
**Ajustes → Producción y Máquinas**. Los planes nuevos arrancan con esos
valores; un plan ya guardado conserva los suyos hasta que los cambies y lo
regeneres. Si la salida elegida los fija, Ajustes los muestra bloqueados.

### 9.3 Fotos de obra, garantías y comunicación interna — quién puede qué

Todo se ve sólo si podés abrir la obra: los vendedores, en las de su cartera;
almacén no entra a estas herramientas.

- **Fotos de obra:** las ve quien abre la obra; las suben, editan y borran
  ventas y administración. Las fotos propias se suben como archivo; un enlace
  sólo se acepta si es una imagen externa `https://`. Borrar una foto borra
  únicamente su propio archivo, nunca el de otra pantalla (catálogo, otra
  obra).
- **Galería de obras instaladas:** un vendedor ve el nombre del cliente sólo
  en las obras de su cartera; en las demás, la foto sin cliente.
- **Garantías:** abren un ticket administración, gerencias y vendedores; el
  número, el estado inicial ("abierto") y el cliente los pone el servidor
  desde la obra. Lo editan además los técnicos de producción. Borrar un
  ticket es de gerencia y queda registrado en la auditoría.
- **Comunicación interna:** escribe cualquiera que abra la obra; el remitente
  es siempre tu usuario.
- **Estado técnico** (responsable técnico y transiciones): lo mueven
  administración, gerencias, ingeniería y producción, sólo hacia los pasos que
  ofrece la pantalla. Vendedores lo ven en sólo lectura. **Liberar sin la
  carga completa** es de supervisión de planta. La fecha de relevamiento la
  pone el servidor al marcarlo.

## 10. Vitrina y clientes

- **Vitrina:** catálogo comercial por fotos, sin costos, para mostrar al
   cliente. Desde el detalle: "Usar en cotización".
- **Clientes:** lista con búsqueda; los vendedores ven su cartera según
   titularidad.

## 11. Administración

- **Usuarios** (solo admin): aprobar registros, asignar roles, desactivar.
- **Dispositivos de un miembro** (Usuarios → **Dispositivos**): ves los
  equipos de SketchUp que vinculó, su última actividad y cuándo vencen por
  inactividad. **Revocar** pide confirmar tu identidad y un motivo; SketchUp
  deja de funcionar en ese equipo hasta que la persona lo vincule de nuevo.
  No podés revocar el equipo de alguien que también trabaja en otra
  organización ni el de un administrador de la plataforma: lo desvincula la
  persona desde su perfil. **Revocar sesiones** y **Finalizar acceso** (si
  era su única organización) también desvinculan sus equipos.
- **Invitar miembro:** con email configurado en el servidor, Granete le manda
  la invitación por correo al colaborador y te lo confirma en pantalla; el
  enlace para copiar por WhatsApp queda igual como respaldo. Sin email
  configurado, copiás y mandás el enlace vos.
- **Historial de seguridad** (Usuarios → **Historial de seguridad**, solo
  admin): quién hizo qué en el taller, del más nuevo al más viejo: ingresos,
  invitaciones, roles, bajas, licencia, sesiones de soporte, precios, pagos,
  cotizaciones, diseños y liberaciones. Filtrás por área, persona y fechas;
  En «Ver solo», debajo de un evento, tocás **Esta obra**, **Esta persona**,
  **Este dispositivo**, **Este diseño** u otro para quedarte con todo lo que
  pasó con eso, y **Esta sesión de soporte** para ver qué hizo Granete de
  principio a fin. Se combina con los demás filtros y se quita con la ✕. Lo que
  soporte hizo antes de esta versión no está unido a su sesión: sólo figuran
  cuándo la abrió y cuándo la cerró.
  **Exportar CSV** (planilla) o **Exportar JSON** (para otro programa) bajan lo
  mismo que estás viendo (hasta 10.000 eventos; si hay más, elegí un período más
  corto) y la exportación también queda anotada.
  «Para revisar» marca rechazos y acciones delicadas. Si reportás un problema,
  mandá el **código de seguimiento** del evento. Nadie puede editar el
  historial ni borrar un evento. Se guarda dos años: lo más viejo se borra solo,
  por mes completo, y queda anotado cuántos eventos fueron. Si necesitás
  conservar algo más tiempo, exportalo antes. Quien entra desde Granete aparece como «Soporte de Granete».
  La renovación automática de sesiones sólo se lista al filtrar por «Ingresos y
  cuentas». Si otro taller fabrica tu obra, acá quedan tus decisiones sobre
  ella; las que toma el otro taller no aparecen.
- **Auditoría en Plataforma** (solo administradores de la plataforma): el mismo
  historial por taller, o «Cuentas y plataforma» para ingresos y dispositivos
  sin taller. De las ventas, el catálogo y la producción de un taller sólo
  dice que hubo actividad: para ver el detalle hace falta una sesión de soporte.
- **Email del servidor (quien instala):** variables `SMTP_*` y
  `APP_PUBLIC_URL`, ver `docs/deployment.md`. Sin ellas el backend avisa al
  arrancar que no envía correos.
- **Ajustes:** margen/MO/moneda defaults, y si el vendedor ve costos.

### 11.1 Vínculos con otros talleres

**Dónde:** Ajustes → **Red de Ventas** (fábricas) o **Talleres vinculados**
(tiendas y distribuidores). Administración los maneja; gerencia de ventas los
consulta. Cada cambio pide el código de tu app de autenticación.

- **Proponer:** elegí qué hace el otro taller (vende lo que fabricás, fabrica
  para vos o instala para vos) y escribí su **identificador**. Su administrador
  lo ve en esta misma sección. El vínculo empieza cuando el otro acepta.
- **Tiendas creadas desde tu fábrica:** ya nacen vinculadas.
- **Cambiar permisos:** quitar un permiso o acortar el plazo vale al instante.
  Sumar un permiso o alargar el plazo queda como propuesta hasta que el otro
  taller acepta. La pantalla te dice cuál de los dos casos es antes de enviar.
- **Suspender:** nadie empieza nada nuevo con ese vínculo. Sólo lo reactiva el
  taller que lo suspendió.
- **Terminar:** pide un motivo y muestra cuántas obras abiertas hay. No se
  deshace; para volver a trabajar juntos se propone otro vínculo.

- **Ver historial** (sólo administración): todo lo que pasó en ese vínculo, del más
  nuevo al más viejo: permisos, catálogo, precios de compra y pedidos. Lo leen los dos
  talleres, cada uno desde su pantalla, también después de terminado. A quien
  nunca fue de tu equipo lo nombra «Una persona de otro taller». Filtrás por fechas y lo
  exportás, igual que el historial de seguridad.

Las obras que ya existen no cambian con ninguno de estos pasos. Hoy el permiso
que ya cambia lo que se puede hacer es **Encargar obras a la fábrica**; los demás
quedan acordados para cuando esa parte esté disponible.

### 11.1b Puesta en marcha de una tienda

**Quién:** administración actúa y gerencia de ventas consulta, de los dos lados.
**Dónde:** Ajustes → **Red de Ventas** (fábricas) o **Talleres vinculados**
(tiendas) → «Puesta en marcha».

**Para qué sirve.** Dice qué le falta a cada tienda para cotizar con tu catálogo y
tus precios, y te lleva al lugar donde se hace. Después de crear una tienda, tocá
**Ver qué le falta para cotizar**. Los pasos son siete:

1. El vínculo entre los dos talleres, activo.
2. El equipo de la tienda: que haya entrado alguien que no sea de la fábrica. Es
   recomendado, no frena las cotizaciones.
3. El catálogo publicado (11.2). Lo hace la fábrica.
4. La tienda usa el catálogo (11.3).
5. La tienda confirma qué muebles suyos son los de la fábrica (11.3, «Comparar con
   los míos»).
6. Los precios de compra (11.2b). Los asigna la fábrica.
7. Los precios al público (11.3b). Los define la tienda.

Cada paso dice si está listo, en espera o si falta, y quién lo hace. **Ir** te lleva
a esa parte de la pantalla. Si también sos parte de la tienda, **Entrar a la tienda**
te cambia de taller. No hay nada que guardar: podés cerrar y seguir otro día.

Con «Lista para cotizar» la pantalla dice cuántos de los muebles publicados puede
cotizar. La fábrica no ve los precios al público ni quiénes son el equipo de la
tienda. A la tienda la guía le desaparece cuando termina.

### 11.1c Resumen de la red

**Quién:** administración y gerencia de ventas de una fábrica. **Dónde:** Ajustes →
**Red de Ventas** → «Resumen de la red». Aparece cuando tenés al menos una tienda.

**Ahora** cuenta los pedidos que esperan tu respuesta (y hace cuánto llegó el más
viejo), los aceptados a los que falta ponerles fecha, los atrasados, los que esperan
a la tienda y los que están en marcha. «Atrasado» es un pedido con fecha o en
producción cuyo día comprometido ya pasó; uno listo para entregar no cuenta. **Ver
los pedidos** abre la lista.

**Recibidos en los últimos 90 días** dice cuántos pedidos llegaron y cómo están hoy.

- **Aceptados:** de los que ya decidiste, cuántos aceptaste. No cuenta los cancelados
  ni los que siguen sin resolver.
- **Valor de los aceptados:** lo que te pagan las tiendas, no lo que ellas cobran. Cada
  moneda va aparte, y los pedidos sin total se cuentan, no se suman.
- **Tu respuesta tarda en promedio:** desde que la tienda manda el pedido, o contesta
  tu pregunta, hasta que aceptás, rechazás o pedís una aclaración. Si no respondiste
  ninguno dice «Sin datos».

**Ver por tienda** muestra lo mismo de cada una, el estado del vínculo, qué versión del
catálogo usa y su último movimiento. Una tienda con el vínculo terminado sigue en la
lista mientras tenga pedidos que contar.

### 11.2 Catálogo para tus tiendas

**Quién:** en una fábrica, administración e ingeniería lo preparan; sólo
administración publica y retira. **Dónde:** Ajustes → **Red de Ventas** →
«Catálogo para tus tiendas».

**Para qué sirve.** Elegís qué muebles ofrecés y los publicás como una versión
numerada. La versión lleva nombre, medidas y opciones; no lleva costos ni
recetas. Lo que cambies después en tu catálogo no la toca: para ofrecer los
cambios se publica otra.

1. **Preparar una versión:** marcá los muebles. Podés buscar por nombre, código
   o categoría y elegir de una vez todos los que se ven. Las notas sólo las ve
   tu fábrica.
2. **Guardar y revisar:** queda un borrador que las tiendas no ven. La pantalla
   dice qué falta resolver (por ejemplo, un mueble sin composición) y qué cambia
   contra la última versión publicada. «No es compatible con la anterior»
   señala lo que puede dejar de valer en una cotización nueva, como un mueble
   que ya no se ofrece.
3. **Publicar versión:** la deja en oferta. Si alguien cambió el catálogo desde
   tu revisión, no se publica: te muestra la revisión nueva para que la leas.

**Retirar** pide un motivo y no se deshace. Ninguna tienda podrá empezar a usar
esa versión; las que ya la usan siguen con ella hasta cambiarla. Las
cotizaciones hechas no cambian. Cada versión dice qué tiendas la usan.

Las tiendas que crees desde ahora arrancan con una copia de tus muebles **sin tus
costos**: ni el precio de tableros, cantos y herrajes, ni la mano de obra. Por eso
no pueden cotizar hasta completar estos pasos, que la pantalla te va marcando
(11.1b):

1. Publicá el catálogo (esta pantalla) y que la tienda empiece a usarlo (11.3).
2. Asignale una lista de precios (11.2b).
3. La tienda define lo que cobra (11.3b).

Las tiendas que ya existían conservan la copia que recibieron, con costos, hasta
que tu fábrica se los quite (11.2b).

Tampoco ven **tus recetas**. En la web, la tienda elige tus muebles, sus medidas y
sus opciones, los cotiza y los ve en 3D, pero no recibe las fórmulas, las uniones,
las perforaciones, las listas de herrajes ni el despiece, y no puede cambiar cómo
se arma un mueble. En SketchUp la tienda recibe las piezas y los herrajes que se
dibujan, porque el modelo se arma con ellos: ahí puede medir cada pieza. No recibe
las uniones, las perforaciones ni los herrajes que no se dibujan. Las tiendas que ya
existían siguen viendo la copia que recibieron, hasta que tu fábrica se las oculte
(11.2b).

### 11.2b Precios para tus tiendas

**Quién:** en una fábrica, administración y gerencia de ventas preparan listas y
ven cuánto pagaría cada tienda; sólo administración activa, retira y guarda los
precios de una tienda. **Dónde:** Ajustes → **Red de Ventas** → «Precios para
tus tiendas».

**Para qué sirve.** Decidís cuánto le cobrás a cada tienda sin mostrarle tus
costos. Hace falta haber publicado una versión del catálogo (11.2).

1. **Preparar una lista:** poné un nombre, elegí la versión del catálogo y un
   factor general. Con 1.3 cobrás el material con 30 % más; la mano de obra del
   mueble se suma tal cual. Cada mueble puede llevar su propio factor o un precio
   fijo, que vale sólo para las medidas publicadas. Una lista nueva arranca con
   los precios de la última.
2. **Guardar y revisar:** muestra lo que te cuesta y lo que cobrás por cada
   mueble, qué falta resolver y cuáles quedan bajo el costo. Eso último es un
   aviso: no impide activarla.
3. **Activar lista:** deja fijos sus precios y los costos de hoy. Si un costo
   cambió desde tu revisión, no se activa y te muestra la revisión nueva.
4. **Elegir precios**, en la fila de cada tienda: la lista, un descuento, la
   ganancia mínima que nunca se baja, las condiciones de pago, si los precios ya
   llevan impuestos, si los vendedores de la tienda los ven y desde cuándo rige.
   **Ver cuánto paga** calcula cada mueble antes de guardar.

La tienda recibe el precio de los muebles que comparte con la versión del
catálogo que usa. No ve tu costo, el descuento, el mínimo ni el nombre de la
lista. Los consulta en Ajustes → **Talleres vinculados** (11.3b).

**Retirar** una lista pide un motivo y no se deshace: las tiendas que la tienen
quedan sin precios hasta que les asignes otra. **Quitar los precios** a una sola
tienda está en «Cambiar precios». Las cotizaciones hechas nunca cambian.

**¿Tiene tus costos?**, en la fila de cada tienda, dice si esa tienda todavía
guarda lo que te cuesta cada cosa. Pasa sólo con las que tu fábrica creó antes de
que las tiendas nuevas dejaran de recibirlos. La pantalla explica qué falta para
poder quitarlos: el vínculo activo, precios de compra vigentes, que la tienda haya
confirmado qué muebles son los tuyos y que haya definido sus precios al público.

**Quitar los costos** lo hace sólo administración y no se deshace:

- La tienda queda sin el precio de los tableros, cantos y herrajes, ni la mano de
  obra que vinieron de tu fábrica. Lo que cargó con códigos propios no se toca.
- Desde ese momento cotiza sólo con sus precios al público. Si algún mueble no
  tiene precio de compra, la pantalla dice cuántos son: no los va a poder cotizar.
- Las cotizaciones hechas y su historial de precios no cambian, así que conservan
  los costos de entonces.

Queda anotado en el historial de seguridad de los dos talleres.

**¿Ve tus recetas?**, en la misma fila, dice si esa tienda todavía puede ver cómo se
arma cada mueble. **Ocultar las recetas** lo hace sólo administración y no se
deshace. Antes hacen falta tres cosas:

- el vínculo activo;
- haber quitado los costos, porque una tienda con costos calcula sus precios con la
  receta;
- que la tienda no tenga muebles, estructuras, componentes ni agregados creados por
  ella. Al ocultar las recetas también dejaría de ver las suyas, así que tiene que
  borrarlos antes.

Desde ese momento la tienda queda como una nueva (11.2): elige, cotiza y ve en 3D tus
muebles, y ya no puede cambiar cómo se arman. Si había cambiado alguno, conserva el
cambio pero no lo puede seguir editando. Lo que ya haya copiado o descargado no se
puede recuperar. Queda anotado en el historial de seguridad de los dos talleres.

### 11.3 Usar el catálogo de tu fábrica (tiendas)

**Quién:** administración decide qué versión se usa; gerencia de ventas la
consulta y edita los muebles. **Dónde:** Ajustes → **Talleres vinculados** → «Catálogo de la fábrica».

- **Empezar a usarlo:** aparece cuando la fábrica publica una versión y el
  vínculo incluye «Vender con el catálogo de la fábrica». Desde ese momento cada
  cotización nueva guarda con qué versión se hizo.
- **Ver muebles:** la lista de la versión que usás, con medidas. Los que tu
  tienda oculta aparecen marcados.
- **Editar un mueble** (administración y gerencia de ventas): desde esa lista
  ponés tu nombre, categoría, descripción, precio de referencia, orden y notas,
  o lo marcás como oculto o no disponible. Un campo vacío usa el dato de la
  fábrica. La fábrica no ve nada de esto y se conserva al cambiar de versión.
  Si tu tienda definió lo que cobra (11.3b), el precio que pongas acá manda
  sobre el calculado.
- **Comparar con los míos:** muestra los muebles que tu tienda ya tenía junto a
  los publicados y dice si se fabrican igual. Administración marca cuáles son los
  de la fábrica y cuáles son propios; hay un botón para marcar juntos todos los
  que se fabrican igual. Uno que se fabrica distinto no se puede marcar como de
  la fábrica. Así cada cotización nueva guarda qué mueble publicado se vendió.
- **Ver qué cambia:** cuando hay una versión nueva, muestra los muebles nuevos,
  los que cambian y los que ya no se ofrecen. Con **Usar la versión N** pasás a
  ella; no se puede volver a la anterior. Hace falta el permiso «Recibir
  actualizaciones del catálogo» en el vínculo.
- **Dejar de usarlo:** las cotizaciones nuevas ya no guardan versión. Podés
  volver a empezar cuando quieras.

Nada de esto cambia tus muebles, tus precios ni las cotizaciones hechas. Para
cotizar todavía se usan los muebles de tu propio catálogo. Si la fábrica creó tu
tienda sin sus costos, los catálogos no muestran la columna de costo.

Si la fábrica creó tu tienda sin sus recetas, o te las ocultó después, los muebles se cotizan y se ven en 3D
como siempre. Las pantallas para armar muebles, estructuras, componentes y agregados
no aparecen, y el despiece y las listas de corte los hace la fábrica. Si necesitás
que un mueble cambie, pedíselo a ella. En SketchUp, si un mueble tiene algo por
revisar en cómo se arma, el aviso te pide consultarlo con tu fábrica.

### 11.3b Lo que pagás y lo que cobrás (tiendas)

**Quién:** administración decide; gerencia de ventas ve todo y puede probar sin
guardar. **Dónde:** Ajustes → **Talleres vinculados** → «Precios de compra y de
venta». Aparece cuando tu tienda usa el catálogo de una fábrica.

- **Pagás:** los precios que te dio la fábrica, desde cuándo valen, si llevan
  impuestos y las condiciones de pago. **Ver precios** los muestra mueble por
  mueble.
- **Definir lo que cobrás:** un aumento sobre lo que pagás, con uno propio para
  los muebles que quieras; el redondeo, siempre hacia arriba; el impuesto,
  incluido o aparte; y el descuento que ventas y gerencia pueden dar sin pedir
  permiso. Administración no tiene límite.
- **Promociones:** una rebaja entre dos fechas, para todos los muebles o para
  algunos. El último día vale entero. No se suman: vale la mejor para el cliente.
- **Calcular precios:** muestra lo que pagás, lo que cobrás y lo que ganás con
  cada mueble antes de guardar. Podés hacer que rijan desde otro día.

El precio que le pusiste a un mueble en «Ver muebles» manda sobre el calculado.
No se convierten monedas: un mueble con precio en otra queda sin precio y lo dice.
La fábrica no ve tus precios, tus promociones ni tu ganancia.

Las cotizaciones nuevas usan estos precios cuando todos sus muebles tienen uno;
si a alguno le falta, toda la cotización se calcula como antes. Una tienda creada
sin los costos de la fábrica no tiene cómo calcularla: no se crea la cotización y
la pantalla dice a qué mueble le falta el precio. El total de una
obra que todavía no cotizaste sale de la misma cuenta, en la obra, en Inicio y en
la presentación al cliente, y se actualiza cuando cambiás tus precios. Al cerrar
la obra queda guardado ese precio. Lo ya cotizado o cerrado no cambia.

#### Consultar los precios al público

**Quién:** ventas, gerencia de ventas y administración. **Dónde:** **Vitrina** →
**Precios**. Muestra lo que cobra tu tienda por cada mueble del catálogo que usa,
con la promoción del momento, si lleva impuesto y cuánto descuento podés dar sin
pedir permiso. Se busca por nombre o código. No muestra lo que la tienda paga ni
lo que gana, ni los muebles que tu tienda ocultó.

Son los precios de las medidas publicadas. Con otras medidas u opciones, el precio
lo da la cotización.

#### Dar un descuento

**Quién:** ventas, gerencia de ventas y administración. **Dónde:** en la obra,
**Gestionar Q1** (el número de la cotización) → «Descuento», al lado de donde se publica. Aparece en la
última cotización de la obra cuando se hizo con tus precios al público. No hace
falta que la obra tenga un diseño.

1. **Dar descuento**, escribí el porcentaje y tocá **Calcular**: ves el total de
   ahora y cómo quedaría. La mano de obra fija no lleva descuento.
2. Si está dentro de tu límite, **Aplicar descuento** crea otra cotización en
   borrador. La anterior no cambia. Publicala para enviarla.
3. Si pasa tu límite, escribí el motivo y tocá **Pedir aprobación**. La cotización
   queda igual hasta que alguien decida, y podés **Retirar pedido**.

Un descuento nuevo reemplaza al anterior, no se suma. **Quitar descuento** vuelve
al precio completo. Si actualizás los precios o volvés a cotizar desde el diseño,
la cotización nueva sale sin descuento.

**Aprobar o rechazar:** administración y gerencia de ventas ven en su **Inicio**
«Descuentos por aprobar», con la cantidad; también se decide desde la cotización.
Gerencia aprueba hasta su límite y administración cualquiera. Nadie decide lo que
pidió. Para rechazar hay que decir por qué. Quien pidió ve la respuesta en su
Inicio durante una semana. Si la obra ya tiene una cotización más nueva, el pedido
vence y hay que pedirlo sobre esa. La fábrica no ve nada de esto.

**Comparar escenario B** no funciona en estas obras: compara costos de tu propio
catálogo, que no son los que cobrás.

#### Mandar el pedido a la fábrica

**Quién:** ventas, gerencia de ventas y administración de la tienda. **Dónde:** en
la obra, **Gestionar Q1** → «Pedido a la fábrica», al lado de la cotización.

1. Cuando la cotización está aceptada, tocá **Enviar a la fábrica**. Podés decir
   para cuándo lo querés y dejar una nota. Si algún mueble no está en el catálogo
   de la fábrica o no tiene precio de compra, el pedido no sale y te dice cuál.
2. La fábrica lo revisa. Si pregunta algo, lo ves en tu **Inicio**: tocá
   **Responder**. La respuesta manda la cotización que esté aceptada en ese momento.
3. Cuando lo acepta y le pone fecha, ves la fecha comprometida y cómo avanza. Para
   eso el vínculo tiene que incluir «Ver el avance de sus obras».

La fábrica ve los muebles y lo que le comprás, nunca lo que le cobrás al cliente.

La obra la **libera a producción la fábrica**, no la tienda: vos aprobás el diseño y
mandás el pedido, y ella la libera cuando lo acepta. Vale para toda obra que fabrica
otro taller. Lo que ya habías liberado queda como está.

Una obra tiene un solo pedido a la vez. Podés **Cancelar pedido** hasta que la
fábrica lo acepta. Después sólo lo cancela la fábrica, y antes de empezar a
producir. Si se rechaza o se cancela, podés mandar otro. Lo que contestó la fábrica
queda una semana en tu Inicio.

#### Atender los pedidos de tus tiendas

**Quién:** administración, gerencia de ventas y gerencia de producción de la
fábrica; ingeniería sólo los lee. **Dónde:** **Ventas → Pedidos de tiendas**, que
aparece en el menú cuando una tienda vende su primera obra. El **Inicio** muestra los que esperan
algo tuyo. Los precios los ven administración y gerencia de ventas.

1. Abrí el pedido y tocá **Empezar a revisar**. Ves los muebles, para cuándo lo
   piden y la nota de la tienda.
2. **Aceptar**, **Pedir aclaración** o **Rechazar**. Para preguntar o rechazar hay
   que escribir algo. Si la tienda aceptó otra cotización después de enviarlo, no se
   puede aceptar: pedile una aclaración y te manda la nueva.
3. **Poner fecha** compromete el día. Si cambia, **Cambiar fecha** pide el motivo y
   la anterior queda en el historial.
4. **Liberar a producción**, en el mismo pedido, cuando la tienda aprobó el diseño.
   Lo hacen administración, gerencia de producción o ingeniería. Queda fija la foto
   de lo que se fabrica, con tus recetas y materiales de hoy, y **Ver en Ingeniería**
   abre la obra liberada. Si algo la frena, dice qué mueble y por qué: por ejemplo,
   materiales distintos a los del pedido, el interior cambiado, o frentes con gola o
   rebasada, que todavía no se liberan desde un pedido.
5. **Marcar en producción**, **Marcar listo** y **Completar** le cuentan a la tienda
   cómo va, si el vínculo incluye «Ver el avance de sus obras».

La tienda lee todas las notas que escribas acá. Aceptar o marcar el avance no libera
la obra ni mueve nada en el taller: es lo que le informás a la tienda. La tienda ve
que la obra se liberó, no cómo se fabrica. Podés **Cancelar pedido**, con motivo,
hasta que lo marcás en producción; si ya la habías liberado, cancelá también el
trabajo en su orden, en **Control del trabajo**.

La pestaña **Obras sin pedido** muestra lo que las tiendas vendieron o liberaron
sin mandarte un pedido, también lo de antes de que existieran los pedidos. Dice qué
hay registrado de cada una y qué le falta a la tienda para mandártelo: a veces sólo
enviarlo, a veces cotizar de nuevo con tu catálogo publicado. Sólo informa: no crea
pedidos ni frena la obra.

#### Quién instala cada obra

**Quién:** ventas, gerencias y administración del taller que vendió la obra; para
elegir a otro taller, gerencia de ventas o de la fábrica, o administración.
**Dónde:** en la obra, **Gestionar Q1** → «Quién instala». La tarjeta aparece si la
obra la fabrica otro taller o si tenés talleres con el vínculo «Instala para
nosotros» (Ajustes, vínculos con otros talleres).

1. Con la cotización aceptada, tocá **Elegir quién instala**: nosotros, la fábrica o
   un taller vinculado. Podés poner las fechas y qué incluye. Si la fabrica otro
   taller, primero tiene que haber aceptado tu pedido.
2. Si instala otro taller, tiene que aceptarlo. En la tarjeta ves si falta, y el
   historial.
3. **Fecha y alcance**, **Cambiar quién instala** y **Cancelar instalación** se
   pueden usar después. Cambiar o cancelar pide el motivo y no se puede con visitas
   agendadas o en curso.

Si el taller la devuelve, te lo avisa el **Inicio**. Si no elegís a nadie, instala el taller que fabrica la obra. Cerrar la obra es del
taller que encargó la instalación.

#### Instalar para otro taller

**Quién:** administración y gerencia de producción aceptan o devuelven; producción
carga el trabajo. **Dónde:** **Instalaciones** → «Encargadas por otros talleres»,
que aparece cuando te encargan la primera.

1. Abrila y tocá **Aceptar**, o **Devolver instalación** diciendo por qué.
2. Al aceptar ves los muebles y el nombre, el teléfono y la dirección del cliente.
   Nunca ves precios, costos ni cómo se fabrica, ni otras obras de ese taller.
3. Cargá visitas, incidencias y pendientes como en tus obras. **Marcar instalado**
   aparece en los muebles que ya salieron de la fábrica.
4. **Completar instalación** y **Registrar conformidad** cuando está todo puesto. La
   obra la cierra el taller que te la encargó.

El **Inicio** te avisa cuando te encargan una instalación, y le avisa al taller que
vendió la obra cuando se la devuelven.

## 11b. Modo dev de biblioteca en SketchUp (sólo ingeniería)

**Quién:** administración e ingeniería. **Dónde:** SketchUp → menú
Extensiones → «Granete: alternar modo dev de biblioteca (borrador)» (en
SketchUp 2026 puede quedar dentro del submenú Granete).

**Para qué sirve.** Normalmente SketchUp trabaja con la **biblioteca
publicada**: lo último que se publicó como versión (release). Cada cambio de
catálogo — un herraje, una receta, un grupo — recién llega a SketchUp cuando
se publica una versión nueva y se sincroniza. El modo dev saltea ese paso:
con el modo encendido, SketchUp usa el **catálogo tal como está ahora**, con
los cambios sin publicar. Es para probar mientras armás el catálogo, sin
publicar una versión por cada ajuste.

**Cómo se usa.**

1. Elegí el ítem del menú. Un cartel confirma «Modo dev de biblioteca: ON».
2. Hacé tus cambios en el catálogo web y volvé a insertar el mueble en
   SketchUp: sale con lo que acabás de cambiar.
3. Cuando el catálogo quedó bien, **publicá una versión** y apagá el modo
   con el mismo ítem del menú («Modo dev de biblioteca: OFF»).

**Proyectos hechos en modo dev.** Si con el modo encendido creás un proyecto
desde SketchUp o sincronizás uno (diseño o muebles), la web lo marca para
siempre: en Cotizaciones la tarjeta muestra «Modo desarrollador · sólo
pruebas» y el detalle dice «Creado en modo desarrollador: se recomienda sólo
para pruebas · desde <fecha>». Es sólo una recomendación: se puede cotizar y
producir igual. La marca no se quita (apagar el modo después no la borra) y
en SketchUp no se muestra nada.

**Cómo saber si está encendido.** En el panel de Granete, en la tarjeta de tu
sesión, la fila Biblioteca dice **«Modo desarrollo»** en lugar del número de
versión.

**Quién puede.** Sólo usuarios con rol de administración o ingeniería. Si no
tenés ese rol, el menú responde «El modo dev de biblioteca es sólo para
administración e ingeniería. No se cambió nada.», y — mientras el taller
tenga una versión publicada — el servidor también rechaza resolver contra
el catálogo sin publicar.

**Qué tener en cuenta.**

- El modo queda guardado **en la computadora**, no en la cuenta. Si lo dejás
  encendido y después entra alguien sin permiso, Granete lo apaga solo, avisa
  y vuelve a la biblioteca publicada.
- Lo que insertás con el modo encendido sale de un catálogo que **todavía
  puede cambiar**. Usalo para pruebas, no para trabajos que van a producción.
- Mientras está encendido no se sincroniza la biblioteca publicada. Al
  apagarlo, SketchUp vuelve a la última versión que tenía sincronizada y se
  pone al día la próxima vez que lo abrís.
- La web no cambia: las vistas previas de la web siempre usan el catálogo
  actual.

## 12. Tips rápidos

- Duplicá cotizaciones y muebles en vez de arrancar de cero.
- El buscador `Cmd/Ctrl + K` llega a todo.
- En Proyectar, "Sacar del plano" no borra el mueble de la cotización.
- Todo lo que desactivás se puede reactivar: no hay que borrar para ordenar. Eliminar (herrajes) es definitivo.
