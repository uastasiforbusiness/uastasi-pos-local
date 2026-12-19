# ESQUEMA DE DATOS v2 Y CONTRATOS — Especificación para F2

| | |
|---|---|
| **Proyecto** | UASTASI POS Local — La Recaída Bar |
| **Documento** | `docs/esquema-v2.md` |
| **Versión** | 1.8 — Aprobado para F2/F3 |
| **Fecha** | 18 de diciembre de 2026 |
| **Documento padre** | `docs/reglas.md` v1.14 (§5, §8, §0.1) |
| **Documentos relacionados** | `docs/modulo-configuracion.md` v1.9 · `docs/modulo-impresion.md` |

---

## 0. Convenciones del esquema

- Motor: **SQLite** con `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;`.
- Toda transacción de negocio: `BEGIN IMMEDIATE … COMMIT/ROLLBACK` (`RN-DAT-07`).
- IDs: `TEXT` (UUID v4; los datos semilla pueden usar IDs deterministas como `prd-pla-001`).
- Timestamps: `TEXT` ISO-8601 UTC (`RN-DAT-06`).
- Booleanos: `INTEGER` `0`/`1` con `CHECK`.
- Dinero: `INTEGER` en centavos MXN (`*_cents`, `RT-04`).
- Cantidades de inventario: `REAL` cuando el insumo se mide por peso/volumen (p. ej. 0.5 kg); el stock de productos vendibles se maneja entero. No son dinero y nunca se redondean a centavos.
- Enums: valores canónicos de `docs/reglas.md` §0.1.
- Baja lógica: `active = 0`; nunca `DELETE` en tablas de negocio (`RT-06`, `RN-DAT-08`).
- Tablas append-only: `sales`, `sale_payments`, `inventory_movements`, `audit_log`, `event_outbox`, `processed_commands`, `cash_movements`, `attendance` (solo se cierra `check_out`).
- Propiedad de cada tabla: `docs/reglas.md` §4.2 (`RT-11`).

---

## 1. DDL completo

> Orden de creación respeta dependencias de llaves foráneas. `inventory_movements` referencia `orders(id)` aunque `orders` se crea después; SQLite permite crear la FK y el runner aplica todo el DDL antes de insertar datos. El archivo Drizzle correspondiente vive en `server/modules/<modulo>/schema.ts` y el runner de migraciones en `server/db/migrations/`.

### 1.1 Configuración y perfiles

```sql
CREATE TABLE business_profile (
  id            TEXT PRIMARY KEY CHECK (id IN ('restaurante', 'bar', 'taqueria', 'cafeteria')),
  name          TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  activated_at  TEXT,
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_business_profile_active ON business_profile(active) WHERE active = 1;

CREATE TABLE settings (
  key          TEXT PRIMARY KEY,
  value        TEXT NOT NULL,          -- JSON serializado
  category     TEXT NOT NULL CHECK (category IN ('business','tax','session','security','cash','reports','backups','network','onboarding','migration','print','kds','https')),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_settings_category ON settings(category);

CREATE TABLE feature_flags (
  key          TEXT NOT NULL CHECK (key IN ('kitchen.enabled','bar.enabled','delivery.enabled','pickup.enabled','tables.enabled','expo.enabled','kds.enabled')),
  profile_id   TEXT NOT NULL REFERENCES business_profile(id),
  enabled      INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  is_override  INTEGER NOT NULL DEFAULT 0 CHECK (is_override IN (0, 1)),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (key, profile_id)
);
CREATE INDEX idx_feature_flags_profile ON feature_flags(profile_id);
```

### 1.2 Personal, acceso y asistencia

```sql
CREATE TABLE employees (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  role                  TEXT NOT NULL CHECK (role IN ('admin', 'cashier', 'waiter', 'kitchen', 'courier')),
  pin_hash              TEXT NOT NULL,          -- scrypt2:<salt>:<hash>
  active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  rate_cents_per_hour   INTEGER NOT NULL DEFAULT 0 CHECK (rate_cents_per_hour >= 0),
  hire_date             TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash      TEXT PRIMARY KEY,             -- SHA-256 del token entregado al cliente
  employee_id     TEXT NOT NULL REFERENCES employees(id),
  device_id       TEXT,
  idle_minutes    INTEGER NOT NULL CHECK (idle_minutes BETWEEN 5 AND 15),
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  expires_at      TEXT NOT NULL,                -- fin de jornada
  revoked_at      TEXT,
  revoked_reason  TEXT                          -- idle | logout | backup_restore | expired
);
CREATE INDEX idx_sessions_employee ON sessions(employee_id);

CREATE TABLE attendance (
  id             TEXT PRIMARY KEY,
  employee_id    TEXT NOT NULL REFERENCES employees(id),
  employee_name  TEXT NOT NULL,
  check_in       TEXT NOT NULL,
  check_out      TEXT,
  note           TEXT,
  closed_by      TEXT
);
CREATE UNIQUE INDEX uq_attendance_open ON attendance(employee_id) WHERE check_out IS NULL;
```

### 1.3 Catálogo e inventario

```sql
CREATE TABLE categories (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  station     TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (name)
);

CREATE TABLE products (
  id                TEXT PRIMARY KEY,
  sku               TEXT NOT NULL,
  name              TEXT NOT NULL,
  category_id       TEXT NOT NULL REFERENCES categories(id),
  sellable          INTEGER NOT NULL DEFAULT 1 CHECK (sellable IN (0, 1)),
  ingredient        INTEGER NOT NULL DEFAULT 0 CHECK (ingredient IN (0, 1)),
  track_stock       INTEGER NOT NULL DEFAULT 1 CHECK (track_stock IN (0, 1)),
  station_override  TEXT CHECK (station_override IN ('kitchen', 'bar') OR station_override IS NULL),
  price_cents       INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  cost_cents        INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  min_stock         INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  emoji             TEXT NOT NULL DEFAULT '🍽️',
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK (sellable = 1 OR ingredient = 1)
);
CREATE UNIQUE INDEX uq_products_sku ON products(sku COLLATE NOCASE);
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE recipes (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products(id),
  ingredient_id  TEXT NOT NULL REFERENCES products(id),
  qty            REAL NOT NULL CHECK (qty > 0),   -- puede ser fraccionario (kg, litros)
  UNIQUE (product_id, ingredient_id)
);

CREATE TABLE inventory_movements (
  id               TEXT PRIMARY KEY,
  product_id       TEXT NOT NULL REFERENCES products(id),
  product_name     TEXT NOT NULL,               -- snapshot
  type             TEXT NOT NULL CHECK (type IN ('in', 'out', 'sale', 'adjustment')),
  qty              REAL NOT NULL CHECK (qty <> 0),    -- firmado: negativo = salida; fraccionario permitido
  reason           TEXT NOT NULL,
  resulting_stock  REAL NOT NULL,
  order_id         TEXT REFERENCES orders(id),
  employee_id      TEXT NOT NULL,               -- employee id o 'system'
  created_at       TEXT NOT NULL
);
CREATE INDEX idx_inventory_product ON inventory_movements(product_id, created_at);
CREATE INDEX idx_inventory_order ON inventory_movements(order_id);
```

### 1.4 Mesas

```sql
CREATE TABLE zones (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  profile_id   TEXT NOT NULL REFERENCES business_profile(id),
  layout_json  TEXT,
  sort_order   INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE tables (
  id          TEXT PRIMARY KEY,
  zone_id     TEXT NOT NULL REFERENCES zones(id),
  number      TEXT NOT NULL,
  name        TEXT,
  capacity    INTEGER NOT NULL CHECK (capacity > 0),
  position_x  INTEGER NOT NULL DEFAULT 0,
  position_y  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (zone_id, number)
);
```

### 1.5 Delivery y ventas

```sql
CREATE TABLE delivery_zones (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  fee_cents         INTEGER NOT NULL CHECK (fee_cents >= 0),
  promised_minutes  INTEGER NOT NULL DEFAULT 30 CHECK (promised_minutes > 0),
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE deliveries (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,
  type            TEXT NOT NULL CHECK (type IN ('delivery', 'pickup')),
  customer_name   TEXT NOT NULL,
  phone           TEXT NOT NULL DEFAULT 'Sin teléfono',
  address         TEXT NOT NULL DEFAULT 'Retiro en local',
  zone_id         TEXT REFERENCES delivery_zones(id),
  status          TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'preparing', 'ready', 'on_route', 'delivered', 'cancelled')),
  courier_id      TEXT REFERENCES employees(id),
  fee_cents       INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  promised_at     TEXT,
  payment_status  TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid')),
  payment_method  TEXT CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed') OR payment_method IS NULL),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_deliveries_status ON deliveries(status);
CREATE INDEX idx_deliveries_courier ON deliveries(courier_id);

CREATE TABLE payment_methods (
  id               TEXT PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE CHECK (code IN ('cash', 'card', 'transfer', 'mixed')),
  name             TEXT NOT NULL,
  requires_change  INTEGER NOT NULL DEFAULT 0 CHECK (requires_change IN (0, 1)),
  opens_drawer     INTEGER NOT NULL DEFAULT 0 CHECK (opens_drawer IN (0, 1)),
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE shifts (
  id                    TEXT PRIMARY KEY,
  code                  TEXT NOT NULL UNIQUE,
  opened_by             TEXT NOT NULL REFERENCES employees(id),
  opened_at             TEXT NOT NULL,
  opening_float_cents   INTEGER NOT NULL DEFAULT 0 CHECK (opening_float_cents >= 0),
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at             TEXT,
  counted_cash_cents    INTEGER,
  expected_cash_cents   INTEGER,
  difference_cents      INTEGER
);
CREATE UNIQUE INDEX uq_shifts_open ON shifts(status) WHERE status = 'open';

CREATE TABLE sales (
  id                TEXT PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  shift_id          TEXT REFERENCES shifts(id),
  subtotal_cents    INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents         INTEGER NOT NULL CHECK (tax_cents >= 0),
  total_cents       INTEGER NOT NULL CHECK (total_cents >= 0),
  cost_cents        INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  service_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (service_fee_cents >= 0),
  payment_method    TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed')),
  cash_assigned_cents INTEGER CHECK (cash_assigned_cents IS NULL OR cash_assigned_cents >= 0),
  cash_tendered_cents INTEGER CHECK (cash_tendered_cents IS NULL OR cash_tendered_cents >= 0),
  employee_id       TEXT NOT NULL REFERENCES employees(id),
  created_at        TEXT NOT NULL,
  CHECK (cash_assigned_cents IS NULL OR cash_tendered_cents IS NULL OR cash_tendered_cents >= cash_assigned_cents)
);
CREATE INDEX idx_sales_created ON sales(created_at);
CREATE INDEX idx_sales_shift ON sales(shift_id);
-- shift_id queda nullable solo por ventas históricas; toda venta nueva exige
-- un turno de caja abierto y se registra con su shift_id (RN-PAG-09).

CREATE TABLE sale_payments (
  id            TEXT PRIMARY KEY,
  sale_id       TEXT NOT NULL REFERENCES sales(id),
  method        TEXT NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  label         TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);
```

### 1.6 Comandas

```sql
CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,
  group_id        TEXT NOT NULL,
  origin          TEXT NOT NULL CHECK (origin IN ('direct', 'table', 'delivery', 'pickup')),
  station         TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'preparing', 'ready', 'delivered', 'cancelled')),
  status_seq      INTEGER NOT NULL DEFAULT 0,   -- marca de agua KDS (RN-KDS-06)
  table_id        TEXT REFERENCES tables(id),
  table_name      TEXT,
  delivery_id     TEXT REFERENCES deliveries(id),
  customer_name   TEXT NOT NULL DEFAULT 'Mostrador',
  note            TEXT NOT NULL DEFAULT '',
  cancel_reason   TEXT,
  payment_status  TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid')),
  payment_method  TEXT CHECK (payment_method IN ('cash', 'card', 'transfer', 'mixed') OR payment_method IS NULL),
  sale_id         TEXT REFERENCES sales(id),
  paid_at         TEXT,
  created_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL REFERENCES employees(id),
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_orders_table ON orders(table_id, payment_status, status);
CREATE INDEX idx_orders_delivery ON orders(delivery_id);
CREATE INDEX idx_orders_group ON orders(group_id);
CREATE INDEX idx_orders_station_status ON orders(station, status);

CREATE TABLE order_items (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL REFERENCES orders(id),
  product_id        TEXT NOT NULL REFERENCES products(id),
  category_id       TEXT NOT NULL REFERENCES categories(id),
  name              TEXT NOT NULL,              -- snapshot
  qty               INTEGER NOT NULL CHECK (qty > 0),
  unit_price_cents  INTEGER NOT NULL CHECK (unit_price_cents >= 0), -- congelado (RN-DAT-02)
  unit_cost_cents   INTEGER NOT NULL CHECK (unit_cost_cents >= 0),  -- congelado
  tax_rate_pct      INTEGER NOT NULL CHECK (tax_rate_pct BETWEEN 0 AND 100), -- congelado
  station           TEXT NOT NULL CHECK (station IN ('kitchen', 'bar')),
  note              TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
```

### 1.7 Caja

```sql
CREATE TABLE cash_movements (
  id            TEXT PRIMARY KEY,
  shift_id      TEXT NOT NULL REFERENCES shifts(id),
  type          TEXT NOT NULL CHECK (type IN ('in', 'out')),
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  reason        TEXT NOT NULL,
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_cash_movements_shift ON cash_movements(shift_id);
```

### 1.8 Auditoría, outbox, idempotencia y secuencias

```sql
CREATE TABLE audit_log (
  id              TEXT PRIMARY KEY,
  created_at      TEXT NOT NULL,
  actor_id        TEXT NOT NULL,
  actor_name      TEXT NOT NULL,
  module          TEXT NOT NULL,
  entity          TEXT NOT NULL,
  entity_id       TEXT,
  action          TEXT NOT NULL,
  detail          TEXT,
  previous_value  TEXT,       -- JSON redactado (RN-AUD-06)
  new_value       TEXT,       -- JSON redactado (RN-AUD-06)
  reason          TEXT,
  command_id      TEXT,
  device_id       TEXT,
  ip              TEXT
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_module ON audit_log(module, created_at);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at);

CREATE TABLE event_outbox (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL UNIQUE,
  seq           INTEGER NOT NULL UNIQUE,   -- secuencia global (sequences.name='event')
  event_type    TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  command_id    TEXT,
  created_at    TEXT NOT NULL,
  delivered_at  TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT
);
CREATE INDEX idx_outbox_pending ON event_outbox(delivered_at, created_at);

-- Watermark de KDS por pantalla (RN-KDS-06) y heartbeat de estación (RN-KDS-08):
-- las filas sintéticas `kds:station:<kitchen|bar>` usan updated_at como último
-- heartbeat/ack y mantienen last_seq=0; no vive en el cliente (RT-01).
CREATE TABLE kds_acks (
  screen_id   TEXT PRIMARY KEY,
  last_seq    INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);

CREATE TABLE processed_commands (
  command_id   TEXT PRIMARY KEY,
  module       TEXT NOT NULL,
  result_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE sequences (
  name   TEXT PRIMARY KEY CHECK (name IN ('order', 'delivery', 'sale', 'shift', 'event')),
  value  INTEGER NOT NULL DEFAULT 0
);
```

### 1.9 Impresión

```sql
CREATE TABLE printers (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  ip                    TEXT NOT NULL,
  port                  INTEGER NOT NULL DEFAULT 9100,
  station               TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'cashier', 'expo')),
  paper_width_mm        INTEGER NOT NULL DEFAULT 80,
  codepage              TEXT NOT NULL DEFAULT 'PC858' CHECK (codepage IN ('PC858', 'CP850', 'WPC1252')),
  supports_dle_eot      INTEGER NOT NULL DEFAULT 1 CHECK (supports_dle_eot IN (0, 1)),
  is_default_fallback   INTEGER NOT NULL DEFAULT 0 CHECK (is_default_fallback IN (0, 1)),
  active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_seen_at          TEXT,
  updated_by            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_printers_default_fallback ON printers(is_default_fallback) WHERE is_default_fallback = 1;

CREATE TABLE printer_routes (
  id            TEXT PRIMARY KEY,
  station       TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'cashier', 'expo')),
  category_id   TEXT REFERENCES categories(id),
  printer_id    TEXT NOT NULL REFERENCES printers(id),
  priority      INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0),
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_printer_routes ON printer_routes(station, IFNULL(category_id, '*'), priority);

CREATE TABLE print_jobs (
  id              TEXT PRIMARY KEY,
  printer_id      TEXT NOT NULL REFERENCES printers(id),
  document_type   TEXT NOT NULL CHECK (document_type IN ('order_delta', 'void_ticket', 'expo_ticket', 'sale_ticket', 'delivery_ticket', 'test_print')),
  document_id     TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'done', 'failed', 'retry', 'dead_letter')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error      TEXT,
  command_id      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (command_id, printer_id, document_type)
);
CREATE INDEX idx_print_jobs_status ON print_jobs(status);
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, status);
```

### 1.10 Vistas derivadas

```sql
-- Stock actual derivado del ledger (RN-DAT-03)
CREATE VIEW v_product_stock AS
SELECT p.id AS product_id,
       COALESCE((
         SELECT im.resulting_stock
         FROM inventory_movements im
         WHERE im.product_id = p.id
         ORDER BY im.created_at DESC, im.rowid DESC
         LIMIT 1
       ), 0) AS stock
FROM products p;

-- Estado de mesa derivado (RN-MES-01, ESP-CFG-12)
CREATE VIEW v_table_status AS
SELECT t.id AS table_id,
       CASE WHEN EXISTS (
         SELECT 1 FROM orders o
         WHERE o.table_id = t.id
           AND o.payment_status = 'unpaid'
           AND o.status <> 'cancelled'
       ) THEN 'occupied' ELSE 'free' END AS status
FROM tables t;
```

---

## 2. Semilla inicial

- `business_profile`: 4 filas (`restaurante`, `bar`, `taqueria`, `cafeteria`); `restaurante` activo por defecto hasta completar onboarding.
- `feature_flags`: 7 flags × 4 perfiles con los defaults de `docs/reglas.md` §6.11 (`is_override=0`).
- `settings`: `business.name='Uastasi POS Local'`, `business.currency='MXN'`, `business.ticket_legend='Comprobante operativo no fiscal'`, `tax.iva_rate=16`, `tax.rounding='half-up'`, `session.idle_min_cashier=10`, `session.idle_min_waiter=10`, `session.idle_min_kitchen=15`, `session.idle_min_admin=10`, `security.pin_rate_socket=5`, `security.pin_rate_ip=20`, `security.audit_retention_days=365`, `backups.interval_minutes=15`, `backups.close_of_shift=true`, `onboarding.no_printer_mode=false`, `print.expo_always=false`, `print.cut_mode='partial'`, `print.packing_notes='bolsa sellada · cubiertos'`, `print.beep=false`.
- `payment_methods`: `cash` (requires_change=1, opens_drawer=1), `card`, `transfer`, `mixed`.
- `categories`: Entradas, Platos fuertes, Bebidas, Postres, Insumos (estación `kitchen`/`bar` según catálogo semilla actual).
- `products`: catálogo semilla actual convertido a centavos y flags (`sellable`/`ingredient`), con `track_stock=1`.
- `recipes`: recetas semilla actuales (hamburguesa → pan + carne; café helado → café).
- `zones`/`tables`: layout del perfil activo.
- `sequences`: `order=0`, `delivery=0`, `sale=0`, `shift=0`, `event=0`.
- `employees`: solo admin inicial con PIN de activación (hash scrypt2), `active=1`.

---

## 3. Migración v1 (`pos_state` blob) → v2

Protocolo obligatorio (F2, `RN-BAK-04`, `ESP-CFG-24`):

1. `PRAGMA wal_checkpoint(TRUNCATE)` y copia a `backups/pre-migration-<timestamp>.db`; verificar que el archivo copiado abre y contiene `pos_state`.
2. Si `settings.migration.v2_completed_at` existe → comparar `sha256(pos_state.payload)` con `settings.migration.v2_payload_sha256`. Si coincide → saltar (`already_completed`, idempotente). Si difiere → estado `diverged`: **no** borrar ni re-migrar, `console.warn` claro, auditoría `action='migration_diverged'` y `system.health` reporta `migration.diverged=true`; el cutover se hace con `scripts/remigrate-v2.mjs` (ver protocolo abajo).
3. Leer `pos_state.payload` (JSON) y validar con Zod (`LegacyStateSchema`). Si `settings.setupCompleted === false` (instalación fresca/demo sin activar) → estado `not_ready`: sin respaldo, sin marcador y sin poblar v2 (no se congela el seed demo).
4. Insertar en una sola transacción `BEGIN IMMEDIATE`:
   - `settings` desde `settings` (mapear `businessName`→`business.name`, `taxRate`→`tax.iva_rate` en puntos porcentuales, `lanAddress`→`network.host_ip`, `ticketDisclaimer`→`business.ticket_legend`, `setupCompleted`→`onboarding.completed_at`); `deliveryFee` global se migra como una fila de `delivery_zones` llamada `General` con `fee_cents = round(deliveryFee × 100)`. En arranque fresco `initializeConfiguration` siembra primero los defaults de `settings`/`feature_flags`/`business_profile`.
   - `business_profile` activo: `restaurant`→`restaurante`, `cafe`→`cafeteria`, `bar`→`bar`, `taqueria`→`taqueria`.
   - `feature_flags` desde `settings.features`: `tables`→`tables.enabled`, `delivery`→`delivery.enabled`, `pickup`→`pickup.enabled`, `kitchenStation`→`kitchen.enabled`, `barStation`→`bar.enabled`; `kds.enabled=true`; `expo.enabled` según perfil.
   - `employees` (pinHash→pin_hash, `active=false`→`active=0`; `rate_cents_per_hour` queda en `0` por decisión del piloto y la tarifa original se guarda en el `detail` de auditoría).
   - `categories` desde `products[].category` (estación = estación del primer producto de la categoría; `station_override` del producto si difiere).
   - `products` (type→flags, price×100→price_cents, cost×100→cost_cents).
   - `recipes` desde `products[].recipe`.
   - `zones`/`tables` desde `tables[]` (agrupar por `zone`; `number` derivado del índice; `openedAt` no se migra: el estado se deriva de órdenes).
   - `orders`/`order_items` desde `orders[]` (snapshot de precio/costo/IVA; `tax_rate_pct` = IVA vigente del blob porque v1 no guarda tasa por comanda; `station` de la orden; `status_seq=0`; `created_by` resuelto por nombre normalizado con desempate determinista: activo primero, luego id lexicográfico; los actores no resueltos/ambiguos se cuentan en el `detail` de auditoría).
   - `deliveries` desde `deliveries[]` (fee×100→fee_cents; `zone_id='dz-general'` porque v1 no guarda zonas).
   - `sales`/`sale_payments` desde `sales[]` (payments→sale_payments; `shift_id` se resuelve por ventana de turno si existe; `service_fee_cents=0` porque v1 incluye el fee dentro del subtotal).
   - `shifts`/`cash_movements` (amounts×100).
   - `inventory_movements` desde `inventoryMovements[]` (qty, resultingStock, reason, createdAt). Reconciliación aditiva: si para un producto con movimientos `|Σ qty − blob.stock| > 1e-6`, se inserta un movimiento `type='adjustment'`, `qty = stock − Σ qty`, `reason='Conciliación de migración v1→v2'`, `employee_id='system'`, `resulting_stock = stock − Σ qty` y `created_at` = 1 ms antes del movimiento más antiguo (ordena antes de todo el histórico). La inserción es idempotente/deduplicada por producto usando la llave `(product_id, type='adjustment', reason='Conciliación de migración v1→v2')` y el id determinista `migration-adjustment-<productId>`; reintentar o re-migrar no duplica el ajuste. Sin movimientos y `stock > 0` → movimiento inicial `in` con `reason='Stock inicial'`.
   - `attendance` desde `attendance[]`.
   - `audit_log` desde `audit[]` (event→action, detail→detail, actor→actor_name; `actor_id='legacy'`).
   - `sequences` desde `counters` (`order`, `delivery`, `sale`, `shift`).
5. Verificación de totales antes de `COMMIT`:
   - `SUM(sales.total_cents)` = `SUM(blob.sales.total × 100)` (tolerancia 0).
   - `COUNT(orders)` = `COUNT(blob.orders)`.
   - Stock derivado por producto (`v_product_stock` = último `resulting_stock`) = `blob.products.stock` (tolerancia `1e-6`).
   - Stock **aditivo** por producto: `|SUM(inventory_movements.qty) − blob.products.stock| <= 1e-6`.
   - Pagos por venta: `SUM(sale_payments.amount_cents) = sales.total_cents` exacto.
   - `sequences` (`order`/`delivery`/`sale`/`shift`) = `blob.counters`; `event` queda en `0` hasta el primer evento.
6. Si falla cualquier verificación → `ROLLBACK`, restaurar respaldo, devolver `MIGRATION_FAILED` y detener el arranque.
7. Si pasa → escribir `settings.migration.v2_completed_at` y `settings.migration.v2_payload_sha256` (SHA-256 hex del payload exacto migrado), copiar el blob original a `backups/pos_state-v1-<timestamp>.json` y conservar la fila `pos_state` (el store legado la sigue escribiendo hasta F2 completo; su hash se vigila para detectar divergencia).
8. Registrar auditoría `module='migration'`, `action='migrate_v1_v2'` con notas de tarifa IVA histórica, `service_fee_cents=0`, tarifas horarias originales y actores no resueltos/ambiguos.

### 3.1 Protocolo de transición (divergencia v1/v2)

Mientras el store legado siga escribiendo `pos_state`, las tablas v2 pueden quedar congeladas y divergir del blob. Nunca se borra ni se re-migra automáticamente en el arranque:

1. Al arrancar, `migrateV1ToV2` detecta la divergencia por SHA-256 → `status='diverged'`, `console.warn`, auditoría `migration_diverged` y `system.health.migration.diverged=true`.
2. **Detener el servidor** (nada debe escribir `pos_state` durante el cutover).
3. Ejecutar `node scripts/remigrate-v2.mjs [--force] [ruta-a-la-base.db]` con el servidor detenido:
   - **Precheck de solo lectura:** si la base ya está completada con el mismo hash del blob → no-op (`status='noop'`), no toca tablas ni crea respaldo. Si el estado es `diverged` o `not_ready` y no se pasó `--force`, el script sale con código distinto de cero, mensaje claro y sin modificar nada.
   - **Respaldo previo:** cuando corresponde migrar (base `ready`, o `diverged`/`not_ready` con `--force`), crea y verifica `backups/remigrate-<timestamp>.bak` junto a la base (contiene el `pos_state(id=1)` original), registra el hash antes y después.
   - **Limpieza y re-ejecución:** limpia las tablas de dominio v2 en orden seguro por FKs, borra marcadores de migración y registra filas afectadas por tabla; vuelve a ejecutar `migrateV1ToV2` (con `forceNotReady=true` solo para `not_ready --force`) y su propio respaldo `backups/pre-migration-*.db` verificado. El arranque automático sigue sin migrar `not_ready`.
4. Arrancar el servidor y confirmar `system.health.migration.status` distinto de `diverged` y `v2_completed_at`/`v2_payload_sha256` actualizados.
5. Si la re-migración falla, restaurar el respaldo `.bak`/`pre-migration-*.db` y reportar `MIGRATION_FAILED`.

**Nota de moneda / frontera legado (F2-16):** el blob v1 histórico guarda importes como pesos decimales; el migrador los interpreta como MXN y los convierte a centavos con `toCents`/`roundHalfUp` (`shared/money.ts`). El store actual persiste su propio blob con `moneyVersion: 2` y todos los campos monetarios en centavos enteros (`*Cents`), sin floats; al leer un blob histórico hace la conversión de frontera una sola vez. El migrador reconoce ambos formatos: v1 decimal (conversión `half-up`) y el blob actual en centavos (reconstrucción exacta, preservando `taxRatePct` congelado por línea). La UI consume centavos y solo formatea con `formatMoney`. Cierra **F2-16** y con ello **F2-03**.

---

## 4. Contratos Socket.io

### 4.1 Reglas generales

- Transporte: Socket.io 4.8; ack `{ ok: true, data }` o `{ ok: false, error: { code, message, field? } }`.
- Toda acción de mutación incluye `commandId` (UUID) en el payload; el server aplica idempotencia (`processed_commands`) y devuelve el resultado previo en replays (`RT-05`). El cliente genera el `commandId` antes del primer intento y lo preserva en reintentos. Un `commandId` reutilizado con payload equivalente (mismo hash canónico) devuelve el resultado previo; con payload distinto se rechaza con `CONFLICT`, se audita `idempotency_conflict` y no se re-ejecuta el handler (el hash se guarda en el sobre de `processed_commands.result_json`, sin cambiar el esquema).
- El server valida sesión y rol con el guard de Acceso (`RT-18`); nunca confía en el rol del cliente.
- Los eventos server→client llevan `eventId`, `commandId`, `deviceId`, `actor`, `timestamp`, `seq`.
- Estaciones no autenticadas no reciben eventos operativos ni `state:snapshot` (`RN-RT-05`).
- El estado se calcula una vez por broadcast y se filtra por rol (`RN-RT-03`, `RN-RT-04`).

### 4.2 Cliente → Server (operación en tiempo real)

| Evento | Payload | Rol permitido | Respuesta `data` |
|---|---|---|---|
| `auth:pin` | `{ pin: string }` | público | `{ token, employee: { id, name, role, active, rateCentsPerHour } }` |
| `auth:resume` | `{ token: string }` | público | igual que `auth:pin` |
| `auth:logout` | `{ commandId?: string }` | autenticado | `{ ok: true }` |
| `order:create` | `{ commandId, origin, tableId?, customerName?, phone?, address?, zoneId?, note?, items: [{ productId, qty, note? }], paymentMethod? }` | `admin`, `cashier`, `waiter` | `{ orderIds: string[], deliveryId: string \| null, groupId: string }` |
| `order:status` | `{ commandId, orderId, status, reason? }` | `admin`, `kitchen` | `{ ok: true, seq: number }` |
| `kds:ack` | `{ commandId?, screenId, lastSeq, station? }` | `admin`, `kitchen` | `{ ackedSeq: number }` (idempotente; persiste `kds_acks`) |
| `kds:heartbeat` | `{ commandId?, screenId?, station? }` | `admin`, `kitchen` | `{ stations, at, thresholdSeconds }` (refresca `kds_acks.updated_at` sin tocar `last_seq`) |
| `delivery:update` | `{ commandId, deliveryId, update: { status?, courierId? } }` | `admin`, `cashier`, `courier` (solo asignados) | `{ ok: true }` |
| `table:checkout` | `{ commandId, tableId, paymentMethod, payments?: [{ method, amountCents, label? }] }` | `admin`, `cashier` | `Sale` |
| `table:transfer` | `{ commandId, fromTableId, toTableId }` | `admin`, `cashier`, `waiter` | `{ ok: true, orderIds: string[] }` |
| `delivery:checkout` | `{ commandId, deliveryId, paymentMethod, payments? }` | `admin`, `cashier` | `Sale` |
| `cash:open` | `{ commandId, openingFloatCents }` | `admin`, `cashier` | `Shift` |
| `cash:move` | `{ commandId, type: 'in' \| 'out', amountCents, reason }` | `admin`, `cashier` | `{ ok: true }` |
| `cash:close` | `{ commandId, countedCashCents }` | `admin`, `cashier` | `{ shift: Shift, expectedCents: number }` |

**Eventos administrativos legados (solo hasta F2; después se eliminan y toda administración va por tRPC):** `product:save`, `recipe:save`, `inventory:adjust`, `employee:save`, `business:configure`, `setup:complete`, `backup:create`, `backup:restore`. En F2 sus handlers delegan al `service.ts` dueño y aplican el guard; en F4 ya no existen.

### 4.3 Server → Cliente (eventos incrementales)

| Evento | Payload | Receptores |
|---|---|---|
| `order:created` | `{ eventId, commandId, deviceId, actor, timestamp, seq, orderId, groupId, station, origin, tableId?, tableName?, deliveryId?, customerName, items: [{ productId, name, qty, note?, station }], note }` | KDS de la estación, expo, caja, mesero |
| `order:statusChanged` | `{ eventId, commandId, deviceId, actor, timestamp, seq, orderId, station, status, previousStatus, statusSeq? }` | Mesero, caja, delivery, KDS de la estación |
| `kds:fallback_activated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, orderId, groupId, station, stationId, station_id, thresholdSeconds, fallbackStatus, printerId?, jobId?, error? }` | Caja, admin |
| `delivery:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, deliveryId, status, courierId, paymentStatus }` | Delivery, caja, admin, courier asignado |
| `sale:completed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, saleId, folio, totalCents, subtotalCents, taxCents, paymentMethod, payments: [{ method, amountCents, label? }], orderIds }` | Admin, cajero, reportes |
| `shift:closed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, shiftId, expectedCents, countedCents, differenceCents }` | Admin, cajero |
| `print:jobUpdated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, jobId, printerId, documentType, status, error? }` | Caja, admin |
| `printer:statusChanged` | `{ eventId, commandId, deviceId, actor, timestamp, seq, printerId, status, error? }` | Caja, admin |
| `printers:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, printerId, action }` | Caja, admin |
| `inventory:lowStock` | `{ eventId, commandId, deviceId, actor, timestamp, seq, productId, stock, minStock }` | Admin, POS |
| `settings:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, key, category }` | Estaciones conectadas (filtrado por rol) |
| `featureFlags:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, profileId, flags: Record<string, boolean>, flags_diff: Record<string, { from: boolean, to: boolean }>, actor_id }` | Estaciones conectadas (Admin, Caja, Mesero, Cocina) |
| `profile:changed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, newProfileId, from, to, actor_id }` | Estaciones conectadas (Admin, Caja, Mesero, Cocina) |
| `tables:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, zoneId?, tableId, action: 'create' \| 'update' \| 'deactivate' \| 'move' }` | Mesero, caja, admin |
| `employees:updated` | `{ eventId, commandId, deviceId, actor, timestamp, seq, employeeId, action }` | Caja, admin |
| `onboarding:statusChanged` | `{ eventId, commandId, deviceId, actor, timestamp, seq, checklist }` | Admin |
| `onboarding:completed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, completedAt, noPrinterMode }` | Admin |
| `backup:completed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, fileId, size, durationMs }` | Admin |
| `restore:completed` | `{ eventId, commandId, deviceId, actor, timestamp, seq, fileId, invalidatedSessions, size }` | Admin |
| `audit:fraudAlert` | `{ eventId, commandId, deviceId, actor, timestamp, seq, alertId, type, severity }` | Admin |
| `auth:expired` | `{ reason: 'idle' \| 'logout' \| 'backup_restore', message? }` | Estación afectada / todas |
| `state:snapshot` | `{ generatedAt, seq, ...estadoFiltradoPorRol }` | Estación autenticada que lo solicita (reconexión) |

**Solicitud de snapshot:** el cliente emite `state:request { lastSeq?, screenId? }` tras `auth:pin`/`auth:resume` o reconexión; el server responde `state:snapshot` solo a ese socket, con el estado filtrado por su rol, y luego reenvía en orden los eventos de `event_outbox` con `seq > max(lastSeq, kds_acks.last_seq)` filtrados por rol/estación. El server no re-emite `seq ≤ ack`; el cliente usa `seq` para deduplicar. No se difunde estado completo en cada acción (`RN-RT-02`).

**Filtrado por rol del snapshot:**
- `kitchen`: `settings` mínimos (features, negocio), `orders` de su estación, `products` vendibles (sin costos), `tables` (si aplica), `permissions`, `server` mínimo. **Sin** `sales`, `shifts`, `cashMovements`, `audit`, `employees` (solo nombre del actor en órdenes), `reports`.
- `waiter`: `settings` (features, negocio), `products` vendibles (sin costos), `tables` con estado derivado, `orders` de mesa/direct, `deliveries` mínimos, `permissions`.
- `cashier`: todo lo operativo (`products`, `tables`, `orders`, `deliveries`, `sales`, `shifts`, `cashMovements`, `inventoryMovements` recientes, `attendance` propia, `reports` operativos, `printers`/`printJobs` recientes, `settings` no sensibles). **Sin** `audit` completo ni configuración admin.
- `courier`: `deliveries` asignadas a él, `orders` de esas entregas, `settings` mínimos.
- `admin`: todo, incluido `audit` reciente, `employees` sin `pin_hash`, `reports`, `backups`, `printers`, `printJobs`.

---

## 5. Contratos tRPC

Todos los procedimientos son adaptadores delgados: validan Zod, aplican el guard de Acceso (`middlewares/permissions.ts`), registran contexto de auditoría (`middlewares/audit.ts`) y delegan en el `service.ts` dueño. Las mutaciones reciben `commandId` y usan `processed_commands`; un replay con el mismo payload devuelve el resultado previo y reutilizar el `commandId` con payload distinto responde `CONFLICT` y audita el intento. La lista completa de procedimientos está en `docs/modulo-configuracion.md` §9; se replica aquí como contrato de implementación:

| Router | Procedimientos |
|---|---|
| `settings` | `get`, `set`, `list` |
| `business` | `get`, `update`, `profile.list`, `profile.set`, `featureFlags.list`, `featureFlags.set`, `featureFlags.validate`, `onboarding.status`, `onboarding.completeStep`, `onboarding.enableNoPrinterMode` |
| `tables` | `zones.list/create/update/deactivate`, `tables.list/create/update/deactivate/move` |
| `employees` | `list`, `create`, `update`, `deactivate`, `pin.reset`, `attendance.list`, `attendance.correct` |
| `printers` | `list`, `create`, `update`, `deactivate`, `test`, `status`, `printerRoutes.list/set/delete`, `printJobs.list/retry` |
| `delivery` | `deliveryZones.list/create/update/deactivate` |
| `payments` | `paymentMethods.list`, `paymentMethods.update` |
| `security` | `idleTimeouts.get/set`, `rateLimit.get/set` |
| `audit` | `list`, `export`, `exportCsv`, `retention.get/set`, `fraudSignals`, `fraudAlerts.list` |
| `reports` | `thresholds.get/set`, `operational.list/csv`, `audit.list/csv`, `sales.list/csv`, `shift.list/summary`, `admin.thresholds.get/set`, `admin.fraudSignals.list/entries/csv`, `admin.audit.list/csv` |
| `network` | `status`, `stations`, `health` |
| `backups` | `list`, `create`, `restore`, `schedule.get/set` |
| `catalog` | `categories.list/create/update/deactivate`, `products.list/create/update/deactivate/adjustStock`, `recipes.get/set` |

**Guard por rol:** todos los procedimientos de administración son `admin` salvo:
- `reports.operational.list/csv`, `reports.sales.list/csv`, `reports.shift.list/summary`: `admin`, `cashier` (el cajero queda limitado a su turno abierto actual).
- `reports.admin.*` y `reports.audit.*`: solo `admin`.
- `tables.zones.list` / `tables.tables.list`: `admin`, `cashier`, `waiter` (lectura).
- `network.status` / `network.health`: `admin`, `cashier` (lectura).
- `printers.printJobs.list`: `admin`, `cashier` (lectura).

**Formato de error tRPC:** `TRPCError` con `code` estándar y `cause: { code, message, field? }` usando los códigos de `docs/reglas.md` §5.5.

---

## 6. Consultas de verificación post-migración

```sql
-- Totales de ventas
SELECT COUNT(*) AS sales_count, SUM(total_cents) AS total_cents FROM sales;

-- Stock derivado por producto
SELECT p.sku, p.name, s.stock
FROM products p JOIN v_product_stock s ON s.product_id = p.id
ORDER BY p.sku;

-- Mesas ocupadas derivadas
SELECT t.id, t.name, v.status FROM tables t JOIN v_table_status v ON v.table_id = t.id;

-- Comandas impagas por mesa
SELECT table_id, COUNT(*) FROM orders
WHERE payment_status = 'unpaid' AND status <> 'cancelled'
GROUP BY table_id;

-- Secuencias
SELECT name, value FROM sequences;

-- Jobs pendientes de impresión
SELECT status, COUNT(*) FROM print_jobs GROUP BY status;
```

---

## 7. Criterios de aceptación de F2

- Migración v1→v2 idempotente con respaldo previo y verificación de totales (`MIGRATION_FAILED` en fallo).
- `P-04`: replay del mismo `commandId` no duplica venta, stock ni job de impresión.
- `P-08`: cancelar comanda devuelve exactamente el stock consumido (vendibles + insumos).
- `P-21`: cambio de IVA no altera ventas históricas (`order_items.tax_rate_pct` congelado).
- `P-22`: producto `sellable+ingredient` aparece en POS y descuenta insumos.
- `P-24`: baja de mesa con comandas abiertas → `TABLE_HAS_OPEN_ORDERS`.
- `pnpm test` y `pnpm check` en verde.

---

## 8. Control de cambios

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 18 dic 2026 | DDL v2 inicial, contratos Socket.io/tRPC, protocolo de migración y sincronización de stock (`docs/reglas.md` v1.3) |
| 1.1 | 18 dic 2026 | Protocolo de re-migración endurecido: no-op por hash, `--force` en `diverged`/`not_ready`, respaldo `.bak` verificado, logs de tablas/hash, dedupe del ajuste de stock; conflicto de `commandId` por payload y frontera de dinero legado (`F2-16`) documentados |
| 1.2 | 18 dic 2026 | F3-02: contrato `kds:ack` con roles `admin`/`kitchen` y watermark persistido; `state:request` acepta `{ lastSeq?, screenId? }` y entrega snapshot + replay `seq > lastSeq` desde `event_outbox` sin re-emitir `seq ≤ ack`; `order:statusChanged` incluye `statusSeq?` |
| 1.3 | 18 dic 2026 | F3-03: `settings.category` admite `kds` (umbral `kds.offline_threshold_seconds`, default 90 s); `kds_acks` documenta filas de heartbeat `kds:station:<station>`; contratos `kds:heartbeat` (cliente→server) y `kds:fallback_activated` (server→Caja/Admin) |
| 1.5 | 18 dic 2026 | F3-05: contrato `onboarding:completed` (Admin) y `business.onboarding.status` con checklist de 7 ítems, `readOnly` y `noPrinterMode`; `business.onboarding.complete` añadido |
| 1.6 | 18 dic 2026 | F3-06: contratos `audit.exportCsv`, `audit.fraudSignals`, filtros/paginación de `audit.list` y error `RETENTION_BELOW_MINIMUM`; sin cambios de DDL (audit_log append-only se conserva) |
| 1.8 | 18 dic 2026 | F3-07: categoría `settings` `https` (`https.enabled` default `false`, `https.port` default `3443`); sin tablas ni columnas nuevas; migración aditiva del CHECK de `settings` para agregar `https` |
| 1.7 | 18 dic 2026 | F3-08: payloads `featureFlags:updated` con `flags_diff`/`actor_id` y `profile:changed` con `from`/`to`/`actor_id`; contratos tRPC `business.profile.state/validate/configure`; sin cambios de DDL |
