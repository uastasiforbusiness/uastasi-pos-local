# Eventos de dominio y contratos Socket.io

**Versión:** 1.4 · **Fecha:** 18 dic 2026

**Fuentes normativas:** `docs/reglas.md` §8 (contratos de eventos), §6.14 (tiempo real), §7 (permisos); `docs/esquema-v2.md` §4 (contratos Socket.io); `docs/contratos-modulos.md` (dependencias entre módulos).

Este documento fija **nombres, emisores, payloads, consumidores y roles** de los eventos que los módulos de F2-04/05/06 van a publicar. Un evento nuevo o renombrado exige actualizar `docs/reglas.md` §8 y `docs/esquema-v2.md` §4 en el mismo cambio; no se admiten alias ni nombres locales.

## 1. Reglas generales

- **Sobre obligatorio (`EventEnvelope`):** todo evento server→client lleva `eventId`, `commandId`, `deviceId`, `actor`, `timestamp` y `seq` (`shared/types.ts`). `commandId` es obligatorio en mutaciones y `null` solo en eventos generados por el servidor sin comando.
- **Idempotencia:** cada comando se registra en `processed_commands` dentro de la misma transacción (`RT-05`, RN-DAT-04). Un replay devuelve el resultado previo; no reemite efectos.
- **Outbox:** el evento se escribe en `event_outbox` en la misma transacción que confirma la acción (RN-DAT-05). `seq` se toma de `sequences(name='event')` dentro de esa transacción.
- **Entrega:** solo el gateway de Tiempo Real habla Socket.io. Los módulos emiten por `events.ts`; nunca importan `repo.ts` ajeno (`RT-11`, `RT-12`).
- **Filtrado por rol:** el servidor valida el rol mínimo de §7 y filtra el payload (`RN-RT-03`). Cocina/Barra nunca recibe ventas, turnos, auditoría, movimientos de caja ni empleados.
- **Reconexión:** el cliente pide `state:request`; el servidor responde `state:snapshot` solo a ese socket. El watermark `kds:ack { screenId, lastSeq }` se persiste en `kds_acks`; el cliente nunca lo guarda (`RT-01`).
- **Comandos cliente→server** (`order:create`, `order:status`, `kds:ack`, `kds:heartbeat`, `cash:*`, `table:*`, `delivery:*`, `auth:*`) se documentan en `docs/esquema-v2.md` §4.2 y no son eventos de este catálogo.

## 2. Catálogo de eventos

| Evento | Emisor | Payload | Consumidores | Roles |
|---|---|---|---|---|
| `order:created` | Comandas | `EventEnvelope & { orderId, groupId, station, origin, tableId?, tableName?, deliveryId?, customerName, items[{ productId, name, qty, note?, station }], note }` | KDS/Expo (Comandas), Caja, Mesero | `kitchen` (su estación), `cashier`, `waiter`, `admin` |
| `order:statusChanged` | Comandas | `EventEnvelope & { orderId, station, status, previousStatus }` | Mesero, Caja, Delivery, KDS/Expo | `kitchen`, `cashier`, `waiter`, `courier` (sus pedidos), `admin` |
| `kds:fallback_activated` | Comandas | `EventEnvelope & { orderId, groupId, station, stationId, station_id, thresholdSeconds, fallbackStatus: queued \| missing_printer, printerId?, jobId?, error? }` | Caja, Admin | `cashier`, `admin` |
| `delivery:updated` | Delivery | `EventEnvelope & { deliveryId, status, courierId, paymentStatus }` | Delivery, Caja, Repartidor, Admin | `courier` (asignados), `cashier`, `admin` |
| `sale:completed` | Ventas | `EventEnvelope & { saleId, folio, totalCents, subtotalCents, taxCents, paymentMethod, payments[{ method, amountCents, label? }], orderIds }` | Caja, Reportes, Admin | `cashier`, `admin` |
| `shift:closed` | Caja | `EventEnvelope & { shiftId, expectedCents, countedCents, differenceCents }` | Caja, Admin | `cashier`, `admin` |
| `print:jobUpdated` | Impresión | `EventEnvelope & { jobId, printerId, documentType, status, error? }` | Impresión, Caja, Admin | `cashier`, `admin` |
| `printer:statusChanged` | Impresión | `EventEnvelope & { printerId, status, error? }` | Impresión, Caja, Admin | `cashier`, `admin` |
| `printers:updated` | Configuración | `EventEnvelope & { printerId, action: create \| update \| deactivate }` | Configuración, Impresión, Caja, Admin | `cashier`, `admin` |
| `inventory:lowStock` | Inventario | `EventEnvelope & { productId, stock, minStock }` | Inventario, POS (Catálogo), Admin | `cashier`, `admin` |
| `settings:updated` | Configuración | `EventEnvelope & { key, category }` | Configuración, estaciones conectadas | `cashier`, `admin` |
| `featureFlags:updated` | Configuración | `EventEnvelope & { profileId, flags, flags_diff: Record<string, { from, to }>, actor_id }` | Configuración, estaciones conectadas | `kitchen`, `waiter`, `cashier`, `admin` |
| `profile:changed` | Configuración | `EventEnvelope & { newProfileId, from, to, actor_id }` | Configuración, estaciones conectadas | `kitchen`, `waiter`, `cashier`, `admin` |
| `tables:updated` | Mesas | `EventEnvelope & { zoneId?, tableId, action: create \| update \| deactivate \| move }` | Mesas, Comandas, Caja, Admin | `waiter`, `cashier`, `admin` |
| `employees:updated` | Personal | `EventEnvelope & { employeeId, action: create \| update \| deactivate }` | Personal, Caja, Admin | `cashier`, `admin` |
| `onboarding:statusChanged` | Configuración | `EventEnvelope & { checklist }` | Configuración, Admin | `admin` |
| `onboarding:completed` | Configuración | `EventEnvelope & { completedAt, noPrinterMode }` | Configuración, Admin | `admin` |
| `backup:completed` | Respaldos | `EventEnvelope & { fileId, size, durationMs }` | Respaldos, Admin | `admin` |
| `restore:completed` | Respaldos | `EventEnvelope & { fileId, invalidatedSessions, size }` | Respaldos, Admin | `admin` |
| `audit:fraudAlert` | Auditoría | `EventEnvelope & { alertId, type, severity: low \| medium \| high \| critical }` | Auditoría, Admin | `admin` |
| `auth:expired` | Acceso | `{ reason: idle \| logout \| backup_restore, message? }` (sin sobre) | Acceso, estación afectada | Todas (restore = todas las estaciones) |
| `state:snapshot` | Tiempo Real | `{ generatedAt, seq, ...estadoFiltradoPorRol }` | Tiempo Real, estación que lo solicita | Rol de la estación que lo pide |

### 2.1 Detalle de payloads

- `order:created` no lleva precios ni costos: KDS e impresión de producción no los necesitan (`RN-IMP-03`). `items` ya viene dividido por estación con `groupId` común (`RN-KDS-01`).
- `order:statusChanged` es la transición ya validada por la máquina de estados (`pending → preparing → ready → delivered`, o `cancelled` con motivo). `seq` es la marca de agua que consume KDS.
- `kds:fallback_activated` avisa a Caja/Admin que la estación KDS está offline (umbral `kds.offline_threshold_seconds`, default 90 s) y la comanda se encoló en papel; `station_id` identifica la estación auditada. Con `fallbackStatus='missing_printer'` la comanda no se bloquea y el error `MISSING_PRINTER` queda en payload y auditoría.
- `delivery:updated` solo publica pedidos asignados al repartidor cuando el rol es `courier` (`RN-DEL-02`).
- `sale:completed` usa `folio` = `sales.code` (secuencia VTA) y el desglose de `sale_payments`; `mixed` se desglosa en aportaciones (`RN-PAG-01/02`).
- `shift:closed` reporta el corte en centavos: `differenceCents = countedCents − expectedCents` (`RN-CAJ-03/04`).
- `inventory:lowStock` se dispara cuando `stock <= minStock` con `trackStock=true`; `stock` es la proyección del ledger y puede ser fraccionario en insumos (`RN-DAT-03`).
- `settings:updated` publica la clave completa (`categoria.campo`) y su categoría; el valor se consulta por servicio para no filtrar datos sensibles.
- `featureFlags:updated` y `profile:changed` son globales de estación: no llevan datos de ventas ni de empleados. `flags_diff` incluye solo los flags cuyo valor efectivo cambió (`from` → `to`); `profile:changed` incluye perfil anterior (`from`), nuevo (`to`) y `actor_id` del administrador.
- `tables:updated` publica la acción ya confirmada; el estado `free`/`occupied` sigue siendo derivado de Comandas (`RN-MES-01`).
- `employees:updated` nunca incluye `pin_hash` ni PIN (`RN-PER-03`, RN-AUD-06).
- `backup:completed.fileId` es el nombre del archivo `.db`; `size` en bytes y `durationMs` de la creación. El job automático usa `auto-<timestamp>.db` y audita `kind='auto'`; el cierre de turno usa `pre-close-<shift_id>.db` / `post-close-<shift_id>.db`.
- `restore:completed` confirma la restauración atómica: `fileId` restaurado, `invalidatedSessions` revocadas (`RN-BAK-03`) y `size` de la base restaurada. La base anterior queda preservada como `<db>.bak`.
- `audit:fraudAlert` es una señal agregada para Admin; no reemplaza la entrada append-only de `audit_log`.
- `auth:expired` no lleva sobre porque invalida la sesión: `idle` (timeout), `logout` o `backup_restore` (restauración invalida todas).

## 3. Eventos internos (no se publican al cliente)

| Evento | Emisor | Payload | Consumidores | Roles |
|---|---|---|---|---|
| `audit:entry-recorded` | Auditoría | `{ id, module, entity, entityId, action, actorId, commandId, createdAt }` | Auditoría y observadores internos del servidor | No se publica |

`audit:entry-recorded` confirma una fila ya escrita en `audit_log`; no es un evento operativo ni se difunde a estaciones.

## 4. Módulos sin eventos canónicos

- **Catálogo:** no publica eventos en §8. Comandas e Impresión leen precios, estaciones y ruteo por `service.ts`; los cambios de catálogo llegan a la UI por snapshot. `server/modules/catalogo/events.ts` queda tipado como vacío a propósito.
- **Reportes:** es solo lectura (`RT-16`); no muta datos ni publica eventos. `server/modules/reportes/events.ts` queda tipado como vacío a propósito.
- **Impresión y Tiempo Real:** no son parte de los 13 módulos de F2-04/05/06; sus contratos viven en `server/modules/impresion/events.ts` y en §8/§4.

## 5. Correspondencia con `events.ts`

Cada módulo expone en `server/modules/<modulo>/events.ts`:

1. Una constante `<Modulo>Events` con los nombres exactos de este catálogo.
2. Un tipo de payload por evento (extendiendo `EventEnvelope` cuando aplica).
3. Una unión discriminada `<Modulo>Event` con `{ type, payload }`.

Los `events.ts` no contienen lógica: no abren sockets, no escriben en la base y no calculan dinero. El gateway de Tiempo Real conecta los listeners y el worker del outbox entrega.
