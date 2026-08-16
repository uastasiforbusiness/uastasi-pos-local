# Arquitectura local de UastasiProject POS

## Propósito

La primera versión se ejecutará en una computadora local designada como **servidor del restaurante**. Esa computadora conservará la información operativa y ofrecerá la aplicación a los equipos conectados a la misma red Wi-Fi o cableada. No se requieren servicios externos para iniciar sesión, registrar pedidos ni sincronizar las estaciones.

## Componentes de la operación local

| Componente | Responsabilidad | Dependencia de Internet |
|---|---|---|
| Servidor local Node.js | Sirve la interfaz, procesa reglas de negocio y conserva los datos del restaurante. | Ninguna durante la operación. |
| Base SQLite local | Mantiene empleados, productos, mesas, órdenes, turnos, inventario y auditoría. Cada cambio se confirma dentro de una transacción y utiliza registro WAL. | Ninguna. |
| Respaldos locales | Crea copias restaurables de la base desde Administración sin requerir servicios externos. | Ninguna. |
| Socket.io | Envía eventos y actualizaciones de estado entre las estaciones conectadas a la red local. | Ninguna. |
| Navegador de cada estación | Ejecuta la interfaz de caja, mesero, cocina, bar o reparto según su PIN. | Solo necesita alcanzar la dirección IP local del servidor. |

> La computadora que aloja el servidor debe permanecer encendida mientras el restaurante opera. Si se interrumpe la red local, las estaciones no podrán sincronizarse entre sí hasta que se restaure la conexión; los datos ya confirmados continúan en el servidor local.

## Flujo en tiempo real

Cada estación se conecta al servidor mediante Socket.io. Tras autenticar un PIN, recibe un estado filtrado por sus permisos. Las acciones relevantes —crear una comanda, enviar un producto a bar o cocina, mover una orden a preparación o listo, asignar un reparto y cerrar una caja— se validan en el servidor. Cuando una acción se confirma, el servidor persiste el cambio y emite una actualización a las estaciones correspondientes.

| Evento operativo | Emisor habitual | Receptores | Resultado esperado |
|---|---|---|---|
| `order:created` | Caja o mesero | Cocina, bar y administración | La orden aparece inmediatamente en la columna Pendiente de la estación asignada. |
| `order:statusChanged` | Cocina o bar | Mesero, caja, delivery y administración | El estado de producción se actualiza sin recargar la pantalla. |
| `delivery:updated` | Caja, mesero o repartidor | Delivery y administración | El pedido refleja asignación y avance de ruta. |
| `pos:state` | Servidor local | Estación conectada | Se entrega un estado coherente después de una acción o reconexión. |

## Seguridad y roles

Los PINes no se exponen al cliente como una lista de credenciales. La verificación se hace en el servidor, que crea una sesión local identificada por token. El servidor aplica los permisos en cada acción; ocultar una opción en la interfaz no sustituye la validación de permisos.

| Rol | Operación inicial autorizada |
|---|---|
| Administrador | Acceso completo, configuración, personal, inventario, reportes y auditoría. |
| Cajero | POS, cobros, delivery, caja, ventas y reportes operativos. |
| Mesero | POS, apertura de mesas y envío de comandas. |
| Cocinero | KDS de cocina o bar y avance de estado de comandas. |
| Repartidor | Consulta y actualización de pedidos asignados para entrega. |

## Evolución hacia la nube

La aplicación separa la lógica operativa de la persistencia y de la entrega de eventos. En una segunda etapa, el archivo de datos local puede sustituirse por una base de datos central y añadirse un proceso de sincronización por eventos con identificadores únicos, registro de cambios y resolución explícita de conflictos. La red local seguirá siendo el origen operativo mientras exista conectividad; la nube funcionará como respaldo, consulta remota y consolidación entre sucursales.

No se activará esa sincronización en la primera versión porque requerirá definir proveedor de nube, políticas de respaldo, cuentas administrativas, seguridad de acceso remoto y reglas para resolver cambios simultáneos.
