# UastasiProject POS Local

POS local para restaurante-bar (**La Recaída Bar**) que opera **100 % offline en LAN**. Un equipo Windows actúa como servidor (Node + SQLite + cola de impresión ESC/POS); caja usa Electron y las estaciones de meseros, cocina/barra y reparto se conectan desde el navegador a la misma red Wi-Fi o cableada. No requiere Internet durante la jornada.

> **Estado del repositorio:** el dominio actual vive en `server/pos/store.ts` (blob JSON `pos_state` en SQLite) y la UI en `client/src/pages/Home.tsx`. La migración a módulos, esquema relacional v2, centavos e impresión ESC/POS está planificada en F0–F4. Radiografía real: [`docs/estado-actual-codigo.md`](docs/estado-actual-codigo.md).

## Documentación oficial

| Documento | Contenido |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Guía maestra para agentes de IA (`freebuff`, `opencode`, `omp`): reglas inviolables, comandos y mapa de lectura |
| [`docs/reglas.md`](docs/reglas.md) | **Documento Maestro v1.2**: principios RT-01..RT-20, fronteras, datos, reglas por módulo, permisos, eventos, pruebas P-01..P-30, roadmap y decisiones D-01..D-08 |
| [`docs/modulo-configuracion.md`](docs/modulo-configuracion.md) | **Especificación v1.1** del panel de administración (15 secciones), modelo de datos, permisos, tRPC y auditoría |
| [`docs/modulo-impresion.md`](docs/modulo-impresion.md) | **Spec F1** de impresión ESC/POS: cola `print_jobs`, worker serializado por IP, `DLE EOT`, cajón y plantillas exactas |
| [`docs/esquema-v2.md`](docs/esquema-v2.md) | **DDL SQLite v2** completo, migración v1→v2 y contratos Socket.io/tRPC |
| [`docs/plan-implementacion-ia.md`](docs/plan-implementacion-ia.md) | Tickets atómicos F0–F4 con archivos, criterios de aceptación y comandos de prueba |
| [`docs/estado-actual-codigo.md`](docs/estado-actual-codigo.md) | Auditoría honesta del código actual, lastre de plantilla y mapeo a módulos destino |
| [`docs/architecture-local.md`](docs/architecture-local.md) | Puente operativo: topología LAN, Windows/Electron, datos y respaldos |
| [`todo.md`](todo.md) | Checklist vivo sincronizado con el plan de tickets |

## Funcionalidades

| Área | Capacidades |
|---|---|
| Acceso y personal | PIN de 4 dígitos con scrypt + sal, roles, asistencia automática, administración de empleados |
| Operación | Catálogo vendible, categorías, carrito, impuestos, pagos mixtos/divididos, mesas, delivery y retiro |
| Producción | KDS de Cocina y Barra con estados Pendiente / En preparación / Listo y temporizador |
| Control | Caja (apertura, movimientos, corte), inventario con kardex, recetas, alertas de stock, ventas y utilidad aproximada |
| Respaldos | Copia manual SQLite, restauración con invalidación de sesiones, cuarentena de estado corrupto |
| Tiempo real | Socket.io local (hoy difunde estado completo; objetivo: eventos incrementales filtrados por rol) |
| Impresión | Hoy ticket HTML no fiscal; objetivo F1: ESC/POS TCP:9100 con cola y plantillas |

## Comandos

Requiere Node.js 24 LTS (recomendado) y `pnpm` (`corepack enable`). Node 22 solo es compatible si se arranca con `--experimental-sqlite` (`node:sqlite` sigue experimental allí).

| Objetivo | Comando |
|---|---|
| Instalar dependencias | `pnpm install --frozen-lockfile` |
| Desarrollo | `pnpm dev` |
| Typecheck | `pnpm check` |
| Pruebas | `pnpm test` |
| Build de producción | `pnpm build` |
| Ejecutar producción | `pnpm start` |
| Formato | `pnpm format` |
| Healthcheck SQLite | `node scripts/check-sqlite.mjs` |
| Electron (sintaxis) | `pnpm desktop:check` |
| Electron desarrollo | `pnpm desktop:dev` |
| Instalador Windows (NSIS) | `pnpm desktop:pack:win` |
| Empaquetado Windows sin instalador | `pnpm desktop:package:dir` |

> `pnpm db:push` corresponde al lastre Drizzle-MySQL de la plantilla; se reemplaza en F0-04. No lo uses todavía.

## Ejecutar en la red local

La primera instalación necesita Internet; la operación diaria no.

1. Instala Node.js 24 LTS y habilita `corepack` en el equipo servidor.
2. Copia el proyecto y ejecuta `pnpm install --frozen-lockfile`.
3. Ejecuta `pnpm build` y luego `pnpm start` (puerto `PORT` o `3000`).
4. Obtén la IP local (`ipconfig` en Windows, `hostname -I` en Linux).
5. Desde cada estación abre `http://IP_DEL_SERVIDOR:3000` (nunca `localhost`).

Autoriza el puerto en el firewall **solo para la red privada**. Reserva la IP del servidor por DHCP. La laptop servidor debe permanecer encendida; usa UPS para laptop + router + switch. Si se pierde el Wi-Fi, los cambios ya confirmados siguen guardados en el servidor.

## Aplicación de escritorio (Windows)

`pnpm desktop:dev` compila y abre la ventana de caja; `pnpm desktop:pack:win` genera el instalador NSIS en `release/`. La app inicia el servidor embebido y guarda los datos en el directorio de datos del usuario (`%APPDATA%`), fuera de la carpeta de instalación. El menú **Uastasi POS** muestra las direcciones LAN, la ubicación de datos y el autostart de Windows. Detalle en [`desktop/README.md`](desktop/README.md) y [`docs/architecture-local.md`](docs/architecture-local.md).

## Datos, activación y respaldos

- Base SQLite local: `data/uastasi-pos.local.db` (o `POS_DATA_FILE`). En Electron vive en `userData/data/`.
- `data/`, `*.db`, `dist/` y `release/` están en `.gitignore` para no subir datos reales.
- Instalación nueva sin PINes predeterminados: Electron genera un código de activación único; fuera de Electron en producción se exige `UASTASI_INITIAL_ADMIN_PIN`. La operación queda bloqueada hasta completar la activación inicial.
- Respaldos manuales en `backups/`; restaurar invalida todas las sesiones y sockets activos. El objetivo F3 añade respaldo automático cada 15 min, al cierre de turno y copia externa diaria.

## Alcance futuro

Fuera del núcleo LAN y en fases posteriores (`F5+`): adaptador de terminal de pagos, módulo fiscal CFDI, outbox a nube/sucursales, fusión de cuentas, combos y editor visual de mesas. Ver [`docs/reglas.md`](docs/reglas.md) §12.
