# UastasiProject POS Local

UastasiProject POS Local es una aplicación de punto de venta y gestión de restaurante para operar en una **red local**, sin requerir Internet durante la jornada. Un equipo actúa como servidor del restaurante y las estaciones de caja, meseros, cocina, bar y reparto se conectan desde el navegador mediante la misma red Wi-Fi o cableada.

## Funcionalidades incluidas

| Área | Capacidades iniciales |
|---|---|
| Acceso y personal | Acceso por PIN de cuatro dígitos, roles diferenciados, asistencia automática y administración de empleados y PINes. |
| Operación | Catálogo vendible, búsqueda, categorías, carrito, impuestos, múltiples métodos de pago, mesas, delivery y retiro. |
| Producción | KDS separado por Cocina y Bar, con estados Pendiente, En preparación y Listo, además de temporizador por comanda. |
| Control | Apertura, movimientos y corte de caja; productos vendibles e insumos, alertas de stock, kardex, ventas y utilidad aproximada. |
| Sincronización | Eventos Socket.io emitidos por el servidor local para mantener las estaciones actualizadas en tiempo real. |

## Ejecutar dentro de la red local

La primera instalación de paquetes necesita conexión a Internet. Después de instalar y compilar la aplicación, su operación diaria no depende de Internet.

| Paso | Acción |
|---|---|
| 1 | Instala Node.js 22 LTS o compatible y habilita `corepack` en la computadora que será el servidor. |
| 2 | Copia este proyecto al servidor local y abre una terminal en esa carpeta. |
| 3 | Ejecuta `corepack enable` y luego `pnpm install --frozen-lockfile`. |
| 4 | Ejecuta `pnpm build` para crear la versión de producción. |
| 5 | Ejecuta `pnpm start`. El servidor usará el puerto indicado por `PORT` o el puerto 3000 por defecto. |
| 6 | Identifica la IP local del servidor con `hostname -I` en Linux o `ipconfig` en Windows. Desde cada estación abre `http://IP_DEL_SERVIDOR:3000`. |

> No uses `localhost` en las tabletas o equipos de las estaciones: `localhost` siempre se refiere al propio dispositivo. Cada estación debe usar la IP local de la computadora que ejecuta el servidor.

En Windows o Linux, autoriza el puerto elegido en el cortafuegos **solo para la red privada del restaurante**. La computadora servidor debe mantenerse encendida mientras se trabaja. Si se pierde el Wi-Fi local, las estaciones no podrán enviarse cambios entre sí hasta recuperar la conexión; los cambios confirmados ya están guardados en el servidor.
Requiere Node.js 24 LTS (recomendado) y `pnpm` (`corepack enable`). Node 22 solo es compatible si se arranca con `--experimental-sqlite` (`node:sqlite` sigue experimental allí).

## Aplicación de escritorio para caja (Windows)

La distribución comercial utilizará **Uastasi POS Local** como aplicación de escritorio en la computadora de caja. Al abrirla, la aplicación inicia el servidor local, abre la pantalla de caja y conserva los datos fuera de la carpeta de instalación. Desde **Negocio y servidor** se escribe la IP fija de esa computadora; el sistema muestra entonces la dirección que deberán abrir las estaciones, por ejemplo `http://192.168.1.50:3000`.

| Estación | Forma de uso |
|---|---|
| Computadora de caja | Abre la aplicación de escritorio y utiliza el POS en su ventana principal. |
| Meseros | En el navegador de teléfono o tableta conectado al Wi-Fi local, abre la dirección LAN mostrada en caja. |
| Cocina y bar | Abre la misma dirección en una tableta, pantalla o PC y usa su PIN de cocina. |
| Reparto | Usa el navegador de su teléfono conectado a la red local y entra con PIN de repartidor. |

El código incluye `pnpm desktop:dev` para desarrollo y `pnpm desktop:pack:win` para crear el instalador de Windows. El instalador debe probarse en una computadora Windows real y con una segunda estación conectada a la misma red antes de distribuirlo a un restaurante.

## Datos y respaldos

La información de trabajo se guarda en una base SQLite local, normalmente `data/uastasi-pos.local.db` en la computadora servidor. La aplicación de escritorio la conserva en su directorio de datos de Windows, separado de la carpeta de instalación. Ese directorio no se incluye en el repositorio para impedir que se suban datos reales, PINes derivados o movimientos del negocio.

El administrador puede crear y restaurar respaldos desde **Negocio y servidor**. Como medida adicional, al terminar la jornada copia una de esas bases a una memoria protegida o ubicación interna segura. Para restaurar un respaldo se cierran las sesiones locales.

En una instalación comercial nueva no hay PINes predeterminados. La aplicación de escritorio genera y muestra un código de activación único; con él, el administrador debe crear su PIN definitivo y los usuarios iniciales de **Caja** y **Cocina**. La operación queda bloqueada hasta completar ese paso. Si se ejecuta el servidor fuera de la aplicación de escritorio en modo producción, se debe proporcionar `UASTASI_INITIAL_ADMIN_PIN` como variable de entorno de cuatro dígitos antes del primer inicio.

## Futura sincronización en nube

La primera versión trata el servidor local como fuente de verdad. La siguiente etapa puede incorporar una base de datos central y un registro de eventos para respaldar, consultar a distancia y consolidar sucursales. Esa evolución debe definir explícitamente el proveedor, control de accesos, cifrado, cadencia de respaldo y reglas de resolución de conflictos; no debe sustituir la operación LAN actual sin una migración planificada.

Consulta [`docs/architecture-local.md`](docs/architecture-local.md) para ver la estructura de eventos y la estrategia de evolución técnica.
