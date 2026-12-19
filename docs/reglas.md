# UASTASI POS LOCAL — Documento Maestro de Reglas de Negocio, Arquitectura y Operación

| | |
|---|---|
| **Proyecto** | Uastasi POS Local — La Recaída Bar |
| **Propietario** | Gabriele Grasso |
| **Versión** | 1.14 — Final |
| **Fecha** | 18 de diciembre de 2026 |
| **Base de código** | `github.com/uastasiforbusiness/uastasi-pos-local` |
| **Alcance** | POS de restaurante-bar 100 % offline en LAN |
| **Estado** | Aprobado para implementación |
| **Documento complementario** | `docs/modulo-configuracion.md` v1.9 · `docs/modulo-impresion.md` · `docs/esquema-v2.md` · `docs/plan-implementacion-ia.md` |

---

## Tabla de contenido

1. Contexto y alcance
2. Principios rectores y reglas de no-mezcla
3. Stack y decisiones de arquitectura
4. Responsabilidades, propiedad de datos y fronteras entre módulos
5. Contrato de datos y persistencia
6. Reglas de negocio por módulo
7. Matriz de permisos
8. Contratos de eventos
9. Parámetros operativos
10. Fiabilidad y pruebas de aceptación
11. Seguridad
12. Hoja de ruta
13. Parámetros configurables y decisiones cerradas
14. Glosario
15. Fuentes
16. Control de cambios

---

## 0. Cómo usar este documento

Este documento es la **fuente de verdad normativa** del proyecto. Toda decisión de código que lo contradiga requiere un cambio explícito aquí primero.

- Lenguaje normativo: **DEBE** (obligatorio), **NO DEBE** (prohibido), **PUEDE** (opcional).
- Cada regla tiene un ID para referenciarla en commits, tests y revisiones:
  - `RT-NN` — regla transversal (principios y fronteras).
  - `ARQ-NN` — decisión de arquitectura.
  - `RN-<MÓDULO>-NN` — regla de negocio de un módulo.
  - `P-NN` — prueba de aceptación.
- Estado de cada módulo en el repo: ✅ Existe · 🟡 Parcial · ❌ Falta.
- Las referencias `[n]` remiten a §15 (Fuentes).

### 0.1 Convenciones canónicas (valores en código y base de datos)

Estos valores son los únicos válidos en `shared/`, SQLite, tRPC y Socket.io. Las etiquetas en español son solo de presentación.

| Concepto | Valores canónicos | Notas |
|---|---|---|
| Roles | `admin`, `cashier`, `waiter`, `kitchen`, `courier` | Igual que hoy |
| Estaciones de producción | `kitchen`, `bar` | UI: Cocina / Barra |
| Estaciones de impresora | `kitchen`, `bar`, `cashier`, `expo` | Ver `docs/modulo-impresion.md` |
| Orígenes de comanda | `direct`, `table`, `delivery`, `pickup` | Igual que hoy |
| Estados de comanda | `pending`, `preparing`, `ready`, `delivered`, `cancelled` | Igual que hoy |
| Estados de delivery | `received`, `preparing`, `ready`, `on_route`, `delivered`, `cancelled` | Igual que hoy |
| Métodos de pago | `cash`, `card`, `transfer`, `mixed` | Igual que hoy |
| Perfiles de negocio | `restaurante`, `bar`, `taqueria`, `cafeteria` | Migración: `restaurant` → `restaurante`, `cafe` → `cafeteria` |
| Feature flags | `kitchen.enabled`, `bar.enabled`, `delivery.enabled`, `pickup.enabled`, `tables.enabled`, `expo.enabled`, `kds.enabled` | Tabla `feature_flags` indexada por `(key, profile_id)` |
| Tipos de documento de impresión | `order_delta`, `void_ticket`, `expo_ticket`, `sale_ticket`, `delivery_ticket`, `test_print` | Ver `docs/modulo-impresion.md` |
| Estados de `print_jobs` | `queued`, `printing`, `done`, `failed`, `retry`, `dead_letter` | Igual que hoy en diseño |
| Tipos de movimiento de inventario | `in`, `out`, `sale`, `adjustment` | Con `reason` descriptivo y `order_id` opcional |
| Moneda | `MXN` | Importes en centavos enteros (`*_cents`) |
| Timestamps | ISO-8601 UTC (`TEXT`) | El reloj del server es la autoridad |

---

## 1. Contexto y alcance

### 1.1 Topología física

```text
Router LAN dedicado (sin internet en operación)
├── Laptop servidor + caja  ── Ethernet ── IP fija
│   ├── Node.js (server + SQLite + cola de impresión)
│   └── UI Caja (Electron kiosk)
├── Touch screen comandero  ── Wi-Fi 5 GHz ── navegador kiosk
├── Impresora 1: cocina     ── Ethernet ── IP fija ── TCP:9100
├── Impresora 2: barra      ── Ethernet ── IP fija ── TCP:9100
└── Impresora 3: ticket caja── Ethernet ── IP fija ── TCP:9100 + cajón RJ11
```

UPS obligatorio para laptop + router + switch. KDS de cocina/barra como vistas adicionales en cualquier pantalla de la LAN.

### 1.2 Fuera de alcance del núcleo (fases posteriores)

- **CFDI / facturación**: módulo separado, gestionado por el agente de desarrollo fiscal. El ticket operativo se marca "Comprobante no fiscal".
- **Terminal de pagos bancaria**: adaptador posterior (`PaymentAdapter`); hoy se registra el método, no se procesa tarjeta.
- **Nube / sucursales**: outbox opcional futuro; el núcleo LAN no cambia.

---

## 2. Principios rectores y reglas de no-mezcla

### 2.1 Principios rectores (reglas de oro)

| ID | Principio |
|---|---|
| RT-01 | El servidor local es la **única fuente de verdad**. Los clientes no persisten estado operativo propio (queda prohibido IndexedDB y almacenes locales equivalentes). |
| RT-02 | Toda mutación sigue el mismo camino: **validación en server → transacción SQLite → auditoría → evento**. Sin excepciones ni atajos desde la UI. |
| RT-03 | **Un módulo, una responsabilidad.** Tipos y esquemas compartidos viven en `shared/`; ni cliente ni servidor duplican definiciones. |
| RT-04 | El dinero se maneja en **centavos enteros**. Los floats solo existen en la capa de presentación. |
| RT-05 | Todo comando con efecto financiero, de stock o de configuración crítica es **idempotente** (`commandId`); un replay nunca duplica efectos. |
| RT-06 | **Nada se borra físicamente**: catálogo, zonas, mesas y empleados usan baja lógica (`active=false`); ventas, movimientos y auditoría son append-only. |
| RT-07 | La UI oculta opciones según rol, pero **el server valida permisos en cada acción** siempre. |
| RT-08 | **Offline es el modo normal**, no la excepción. Ninguna función operativa depende de internet. |
| RT-09 | Todo cambio de esquema requiere **migración probada + respaldo previo automático**. |
| RT-10 | Las rutas de dinero, stock y permisos requieren **tests automatizados** antes de merge. |

### 2.2 Reglas de no-mezcla (fronteras entre módulos)

| ID | Regla |
|---|---|
| RT-11 | Cada tabla tiene un **único módulo escritor**. Ningún módulo escribe tablas de otro; si necesita un efecto, llama al **servicio** del módulo dueño o emite un **evento**. |
| RT-12 | Prohibido importar el repositorio de otro módulo. Frontera pública = `service.ts` + `events.ts` del módulo. |
| RT-13 | La UI no contiene reglas de negocio ni cálculos con efecto (dinero, stock, permisos). Solo presenta estado y envía comandos. |
| RT-14 | KDS es **vista** de Comandas. No posee tablas, no toca dinero ni stock, no define transiciones de estado. |
| RT-15 | Impresión no decide negocio ni ruteo. El ruteo se resuelve en Comandas usando la definición de impresoras y rutas de Configuración; Impresión solo renderiza y entrega. |
| RT-16 | Reportes es **read-only**. Si un reporte "necesita" escribir, el dato falta en otro módulo. |
| RT-17 | Auditoría se escribe solo vía su servicio append-only. Ningún módulo la edita, borra o usa para decidir lógica. |
| RT-18 | Autorización es un guard transversal de Acceso. Ningún módulo implementa su propia lógica de permisos. |
| RT-19 | Electron/kiosk es shell. Cero cálculo, cero decisión, cero persistencia operativa. |
| RT-20 | Un cambio que toque dos módulos se diseña como evento o servicio explícito, jamás como acceso cruzado a tablas. |

---

## 3. Stack y decisiones de arquitectura

### 3.1 Stack vigente (verificado en el repo)

| Capa | Tecnología | Decisión |
|---|---|---|
| Server | Node.js + Express 4 + tRPC 11 + Socket.io 4.8 | Se conserva. tRPC atiende consultas y mutaciones administrativas; Socket.io atiende operación en tiempo real y KDS. Ambos invocan el mismo guard de Acceso y `service.ts`. |
| Persistencia | SQLite (WAL, `synchronous=FULL`) + Drizzle ORM | Se conserva SQLite. En F0 se valida empaquetado Windows (`desktop:pack:win`) para fijar driver: `Node 24 LTS (node:sqlite)` o `better-sqlite3` (`node:sqlite` es experimental en Node 22). Hoy el repo usa `node:sqlite` con `DatabaseSync`. |
| Cliente | React 19 + Vite 7 + Tailwind 4 + Radix/shadcn + wouter + TanStack Query + Zod 4 | Se conserva |
| Caja desktop | Electron 43 + electron-builder (NSIS Windows) | Se conserva, endurecer según §11.4 |
| Tiempo real | Socket.io con ack por acción | Se conserva el transporte; **cambiar difusión de estado completo por eventos incrementales** (§8) |
| Pruebas | Vitest | Se conserva y se amplía (§10) |

### 3.2 Decisiones de arquitectura

| ID | Decisión | Justificación |
|---|---|---|
| ARQ-01 | Monolito modular en un solo proceso | 1 laptop, 2–5 estaciones; la complejidad distribuida no aporta valor |
| ARQ-02 | SQLite relacional con tablas por entidad, no blob JSON | El blob actual reescribe todo el estado en cada mutación; no escala ni permite consultas |
| ARQ-03 | Log de eventos append-only + outbox + `processed_commands` | Base para idempotencia real, auditoría fuerte y sincronización futura sin rediseño |
| ARQ-04 | Cola de impresión duradera en SQLite | Ninguna comanda se pierde por impresora apagada, sin papel o reinicio |
| ARQ-05 | Estado filtrado por rol, calculado una vez por broadcast | El estado actual expone ventas/caja a cocina y se recalcula por estación |
| ARQ-06 | Impresión ESC/POS por TCP:9100 desde el server | Sin drivers, sin CUPS, sin diálogo de navegador; latencia mínima y control total [1][4] |

### 3.3 Deuda técnica a saldar antes del piloto

1. Eliminar lastre de plantilla: `mysql2`, esquema drizzle-MySQL, montajes `oauth`/`storageProxy` en el arranque, `client/public/__manus__/`, prototipo HTML de 246 KB, `vite-plugin-manus-runtime`, `template.json`, `patches/wouter`.
2. Migrar blob `pos_state` → tablas relacionales con migración automática sin pérdida (§5.3).
3. Dinero float → centavos enteros.
4. Partir `Home.tsx` (89 KB) por vista; mover tipos a `shared/`.
5. Filtrar `publicState()` por rol y calcularlo una vez por broadcast.
6. Sesiones en memoria → persistencia + expiración (§11.2).

El inventario real y el mapeo de cada archivo actual al módulo destino están en `docs/estado-actual-codigo.md`.

---

## 4. Responsabilidades, propiedad de datos y fronteras entre módulos

### 4.1 Tabla maestra de responsabilidades

Cada módulo tiene **una sola razón para existir**. La columna "NO hace / NO conoce" es tan obligatoria como la responsabilidad.

**Módulos de dominio**

| Módulo | Responsabilidad única | NO hace / NO conoce |
|---|---|---|
| **Catálogo** | Definir qué se vende: categorías, productos, precios, costos, estación por defecto/override, recetas (definición) | NO vende, NO cobra, NO escribe stock, NO decide promociones aplicadas |
| **Inventario** | Custodiar existencias: ledger de movimientos, stock derivado, ajustes, alertas | NO conoce precios de venta, NO decide qué se vende, NO calcula totales |
| **Mesas** | Layout y ciclo de vida de zonas y mesas: estado derivado, transferencia | NO cobra, NO calcula cuentas, NO toca dinero |
| **Comandas** | Ciclo de vida de la orden: ítems, división por estación, máquina de estados, orquestación del envío | NO cobra, NO imprime directamente, NO gestiona efectivo |
| **KDS** | **Vista** del módulo Comandas por estación + expo | NO posee datos propios, NO toca dinero ni stock, NO define estados |
| **Delivery** | Pedidos off-premises: zonas/fees, datos del cliente, asignación de repartidor, estado de ruta | NO calcula impuestos, NO cobra por su cuenta (delega a Ventas), NO cocina |
| **Ventas y Pagos** | Confirmar la transacción comercial: métodos activos, venta, folio, desglose de pagos, reembolsos | NO abre/cierra turnos, NO descuenta stock (lo pidió Comandas), NO guarda datos de tarjeta |
| **Caja** | Custodiar el efectivo del turno: fondo, movimientos, corte, diferencia | NO modifica comandas, NO define precios, NO procesa pagos de venta |
| **Personal** | Identidad y asistencia: empleados, PIN (hash), fichajes, tarifa/hora | NO decide permisos de negocio (eso es Acceso), NO calcula nómina fiscal |
| **Reportes** | Proyecciones de solo lectura sobre datos confirmados | **NO muta nada**, NO es fuente de verdad de ningún dato |
| **Configuración** | Parámetros del negocio (`settings`), perfiles y `feature_flags`, impuestos, impresoras y ruteo (definición), activación | NO opera ventas, NO escribe tablas de otros dominios (su UI administrativa delega al `service.ts` de cada módulo dueño) |

**Módulos transversales / infraestructura**

| Módulo | Responsabilidad única | NO hace / NO conoce |
|---|---|---|
| **Acceso y Sesiones** | Autenticar (PIN), autorizar (guard de permisos), gestionar sesiones | NO contiene lógica de ningún dominio; solo identidad y permiso |
| **Auditoría** | Registro append-only de quién hizo qué (con redacción de secretos) | NO se edita, NO se borra, NO decide nada |
| **Impresión** | Ejecutor tonto: cola `print_jobs`, worker serializado por IP (ESC/POS), salud de impresora, cajón | **NO decide negocio ni ruteo**; recibe jobs ya resueltos; NO calcula totales |
| **Tiempo Real** | Gateway Socket.io: eventos incrementales + proyección de estado filtrada por rol | NO persiste estado propio, NO valida negocio (delega al guard) |
| **Escritorio / Kiosk** | Shell Electron: arranque, ventana, ubicación de datos, autostart | **CERO lógica de negocio**; no calcula, no decide, no persiste datos operativos |
| **Respaldos** | Crear/restaurar/verificar copias; invalidar sesiones al restaurar | NO interpreta datos de negocio |

### 4.2 Propiedad de datos (quién escribe qué)

**Regla madre (RT-11): cada tabla tiene un único módulo que la escribe.** Los demás leen vía servicio o proyección, nunca escriben directo.

| Módulo | Escribe (posee) | Lee de |
|---|---|---|
| Catálogo | `categories`, `products` (definición), `recipes` | — |
| Inventario | `inventory_movements`, proyección de stock | Catálogo (recetas), Comandas (consumo) |
| Mesas | `zones`, `tables` | Comandas (estado derivado) |
| Comandas | `orders`, `order_items`, secuencia ORD | Catálogo, Mesas, Delivery |
| Delivery | `deliveries`, `delivery_zones` | Comandas (sync estado) |
| Ventas y Pagos | `sales`, `sale_payments`, `payment_methods`, secuencia VTA | Comandas, Mesas, Delivery |
| Caja | `shifts`, `cash_movements`, secuencia TUR | Ventas (efectivo del turno) |
| Personal | `employees`, `attendance` | — |
| Configuración | `settings`, `feature_flags`, `business_profile`, `printers`, `printer_routes` | Catálogo (categorías para ruteo) |
| Acceso | `sessions` | Personal (identidad) |
| Auditoría | `audit_log` (vía servicio append) | Todos (recibe, no consulta para decidir) |
| Impresión | `print_jobs`, estado de salud en memoria | Configuración (impresoras), eventos de dominio |
| Reportes | **nada** | Todo (solo lectura) |
| Tiempo Real | **nada** | Proyecciones por rol |
| Plataforma | `event_outbox`, `processed_commands` (escrita atómica por servicios), `sequences`, `kds_acks` (watermark de pantallas KDS) | — |

Nota de frontera fina: `products.stock` **sale de Catálogo** y pasa a ser proyección de Inventario. Catálogo define el producto; Inventario custodia cuántos hay. Asimismo, aunque la pantalla `Settings/` agrupe 15 secciones administrativas en la UI, cada sección muta únicamente a través del `service.ts` dueño de su tabla (`RT-11`, `RT-12`).

### 4.3 Grafo de dependencias permitido

```text
UI ──comandos/tRPC──→ [Acceso: guard] ──→ módulos de dominio
                                        │
   Comandas ──→ Catálogo (lee precio/estación)
   Comandas ──→ Inventario (descuenta vía servicio)
   Comandas ──→ Mesas / Delivery (valida/crea vía servicio)
   Mesas/Delivery ──→ Ventas (cobra vía servicio)
   Ventas ──→ Caja (reporta efectivo del turno)
   Todos ──evento──→ Auditoría · Tiempo Real · Impresión (vía outbox)
   Reportes ──lee──→ todos (nunca escribe)
```

**Aristas prohibidas (el linter debe rechazarlas):**
- KDS → `sales` / `cash_movements` ❌
- Impresión → escribir `orders` ❌
- Reportes → cualquier `INSERT/UPDATE` ❌
- UI → SQLite / repositorio ❌
- Configuración (router/servicio) → escribir directo `tables`, `employees`, `products`, `delivery_zones`, `sessions`, `audit_log` ❌
- Inventario → precios de venta ❌
- Mesas → calcular totales ❌
- Personal → decidir permisos de negocio ❌
- Electron → lógica de dominio ❌

### 4.4 Cómo se hace cumplir en código

1. **Estructura por módulo**: `server/modules/<modulo>/{service.ts, repo.ts, events.ts, schema.ts}`. Solo `service.ts` y `events.ts` son públicos; `repo.ts` es privado. Los routers tRPC (`server/trpc/routers/`) y handlers Socket.io son adaptadores delgados que validan Zod, aplican el guard de Acceso y delegan en `service.ts`.
2. **Linter de fronteras**: `dependency-cruiser` o `eslint-plugin-boundaries` con regla "ningún módulo importa `repo.ts` ajeno" + las aristas prohibidas de §4.3 como errores de build.
3. **Tests de arquitectura** en Vitest: verifican el grafo de imports y que Reportes/Impresión/KDS/Configuración no escriben tablas ajenas.
4. **Checklist de review**: ¿este cambio escribe una tabla de otro módulo? ¿mete lógica en la UI? ¿calcula dinero fuera de Ventas? Si sí → se rechaza.
5. `shared/` contiene **solo tipos y esquemas Zod** (y helpers puros sin estado de redondeo en centavos), nunca lógica de negocio con estado.

### 4.5 Violaciones actuales en el repo → módulo destino

| Violación real (verificada) | Mezcla que rompe | Destino |
|---|---|---|
| `server/pos/store.ts` (51 KB): órdenes + inventario + caja + pagos + empleados + auditoría + backups en una clase | Todas | Partir en los módulos de §4.1 |
| `client/src/pages/Home.tsx` (89 KB): todas las vistas + `printOperationalTicket` en el cliente | RT-13, RT-15 | Vistas separadas; impresión al módulo Impresión |
| `publicState()` idéntico para todos los roles | RT-18, §6.14 | Proyección filtrada por rol en Tiempo Real |
| `registerSale` llamado dentro de `createOrder`/`checkout` en la misma clase | Ventas ↔ Comandas ↔ Caja | Servicio de Ventas invocado explícitamente |
| Stock escrito desde Catálogo y ventas | Catálogo ↔ Inventario | Stock como proyección de Inventario |

Tabla completa de mapeo archivo por archivo en `docs/estado-actual-codigo.md`.

---

## 5. Contrato de datos y persistencia

### 5.1 Reglas de datos

| ID | Regla |
|---|---|
| RN-DAT-01 | Todo importe se almacena en **centavos enteros** (MXN). El IVA (16 % por defecto, configurable) se calcula en enteros con redondeo `half-up` definido una sola vez en `shared/money.ts`; el formateo a decimales ocurre solo al presentar. |
| RN-DAT-02 | Cada línea de venta congela **precio, costo e impuesto vigentes al momento de la venta** (versionado de precio). Cambios posteriores de catálogo nunca alteran ventas históricas. |
| RN-DAT-03 | El inventario es un **ledger aditivo**: cada movimiento (venta, receta, entrada, ajuste, cancelación) es una fila inmutable con `resultingStock`. El stock actual es derivable y reconciliable. |
| RN-DAT-04 | Toda acción con efecto financiero, de stock o de configuración crítica porta `commandId` (UUID), `deviceId`, `actor`, `timestamp`. El server persiste `commandId` en `processed_commands` (`UNIQUE(command_id)`) dentro de la misma transacción y devuelve el resultado previo ante replays sin duplicar efectos. El replay exige payload equivalente (hash canónico); reutilizar un `commandId` con payload distinto se rechaza con `CONFLICT`, se audita como `idempotency_conflict` y no re-ejecuta el handler. El cliente genera el `commandId` antes del primer intento y lo preserva en reintentos. |
| RN-DAT-05 | Cada transacción confirmada escribe su evento en el **outbox** en la misma transacción atómica. Un worker posterior lo entrega (impresión, eventos, nube futura). |
| RN-DAT-06 | Timestamps en ISO-8601 UTC. **El reloj del server es la autoridad**; los clientes no aportan hora de negocio. |
| RN-DAT-07 | SQLite en modo WAL + `synchronous=FULL`; cada acción de negocio es una transacción `BEGIN IMMEDIATE … COMMIT/ROLLBACK`. |
| RN-DAT-08 | Baja lógica en catálogo, zonas, mesas y empleados (`active=false`). Ventas, turnos, movimientos y auditoría **nunca se eliminan**. |

### 5.2 Esquema relacional objetivo (v2)

`employees`, `sessions`, `categories`, `products` (flags `sellable`/`ingredient`, `track_stock`, `station_override`), `recipes`, `zones`, `tables`, `orders`, `order_items`, `deliveries`, `delivery_zones`, `sales`, `sale_payments`, `payment_methods`, `shifts`, `cash_movements`, `inventory_movements`, `attendance`, `audit_log`, `event_outbox`, `processed_commands`, `print_jobs`, `printers`, `printer_routes`, `feature_flags`, `business_profile`, `settings`, `sequences`, `kds_acks`.

El DDL completo y los contratos de eventos/tRPC están en `docs/esquema-v2.md`.

### 5.3 Migración v1 → v2

- Migración automática al arranque si se detecta `pos_state(id=1)`: crear respaldo verificado previo (RN-BAK-04), parsear blob, insertar en tablas, verificar totales (ventas, stock, contadores) y **respaldar/cuarentenar el blob original** antes de marcar la migración como completada (idempotente).
- Estado corrupto → cuarentena en `recovered/` (ya existe ✅) y arranque limpio con aviso.
- Re-migración manual (`scripts/remigrate-v2.mjs`): no-op si la base ya migró con el mismo hash; divergencia o `not_ready` exigen `--force` explícito; antes de limpiar tablas crea y verifica `backups/remigrate-<timestamp>.bak`; registra hash antes/después y filas limpiadas por tabla. La reconciliación de stock es aditiva y deduplicada por producto (`product_id`, `type='adjustment'`, `reason='Conciliación de migración v1→v2'`, id determinista).
- Mapeos obligatorios: perfil `restaurant` → `restaurante`, `cafe` → `cafeteria`; producto `type` → flags `sellable`/`ingredient` (un `ingredient` actual queda con `sellable=0, ingredient=1`; un `sellable` actual queda con `sellable=1, ingredient=0`); `price`/`cost` decimales actuales × 100 → `price_cents`/`cost_cents` (los datos semilla actuales se tratan como MXN para el piloto); `stock` actual se convierte en movimiento inicial `in` del ledger.

### 5.4 Respaldos y recuperación

| ID | Regla |
|---|---|
| RN-BAK-01 | Respaldo automático al cierre de turno y cada 15 min durante operación (`wal_checkpoint(TRUNCATE)` + copia a `backups/auto-<timestamp>.db`), más respaldo manual desde Administración ✅. El intervalo es `settings.backups.interval_minutes` (default 15) y no es desactivable; al cerrar turno se crean `pre-close-<shift_id>.db` y `post-close-<shift_id>.db` si `backups.close_of_shift` está activo. El job arranca con el servidor, ejecuta pendientes al inicio y reintenta con backoff; emite `backup:completed` y audita en `audit_log`. |
| RN-BAK-02 | Copia diaria a medio externo (USB/segundo disco) en `settings.backups.external_path`; el respaldo local vive fuera de la DB activa (`backups/` junto a la base) y la copia externa se hace de forma atómica y verificada. Si el destino falla o la última copia supera 24 h, health reporta advertencia (`BACKUP_EXTERNAL_FAILED` / `BACKUP_EXTERNAL_STALE`) y el job reintenta. |
| RN-BAK-03 | Restaurar un respaldo es atómico: preserva la base actual como `<db>.bak` antes del swap, **invalida todas las sesiones y sockets activos**, emite `auth:expired reason='backup_restore'` y `restore:completed`, y fuerza reautenticación ✅. Ante fallo revierte desde `.bak` y responde `BACKUP_RESTORE_FAILED` sin perder datos. |
| RN-BAK-04 | Antes de toda migración de esquema se crea respaldo automático verificado. |

### 5.5 Códigos de error canónicos

Toda respuesta de error de negocio usa `{ code, message, field? }`. El `message` puede ser texto en español para la UI; el `code` es estable.

| Código | Uso |
|---|---|
| `INVALID_INPUT` | Fallo de validación Zod |
| `PERMISSION_DENIED` | Rol sin permiso |
| `NOT_FOUND` | Entidad inexistente |
| `CONFLICT` | Conflicto de unicidad (SKU, número de mesa), cobro sin turno de caja abierto o `commandId` reutilizado con payload distinto (auditado) |
| `PENDING_ORDERS_EXIST` | Cambio bloqueado por comandas pendientes |
| `STATION_IN_USE` | Desactivar estación con comandas activas |
| `MISSING_PRINTER` | Categoría/estación sin impresora o cocina sin impresora |
| `PRINTER_IN_USE` | Baja de impresora con rutas activas |
| `CATEGORY_HAS_ACTIVE_PRODUCTS` | Baja de categoría con productos activos |
| `ONBOARDING_INCOMPLETE` | Operación bloqueada por onboarding |
| `TABLE_HAS_OPEN_ORDERS` | Baja de mesa con comandas |
| `ATTENDANCE_ALREADY_OPEN` | Fichaje ya abierto |
| `RETENTION_BELOW_MINIMUM` | Retención configurada < 365 días |
| `PRINTER_OFFLINE` | Test print contra impresora offline |
| `PRINTER_UNREACHABLE` | Fallo de conexión TCP:9100 |
| `PRINT_FAILED` | Error ESC/POS al renderizar o enviar |
| `BACKUP_RESTORE_FAILED` | Restore fallido, rollback aplicado |
| `IDLE_TOO_LONG` | Idle timeout > 15 min |
| `RATE_LIMIT_DISABLED` | Intento de desactivar rate limit |
| `SESSION_EXPIRED` | Sesión expirada o revocada |
| `AUTH_FAILED` | PIN inválido o empleado inactivo |
| `PIN_RATE_LIMITED` | Demasiados intentos de PIN |
| `OUT_OF_STOCK` | Stock insuficiente con `track_stock=true` |
| `INVALID_ORDER_STATE` | Transición de comanda/delivery no permitida |
| `INVALID_PAYMENT_SPLIT` | Desglose mixto no suma el total o contiene aportaciones inválidas |
| `INSUFFICIENT_CASH_TENDERED` | Efectivo entregado menor a la parte en efectivo asignada a la venta |
| `SHIFT_NOT_OWNER` | Cierre de turno por alguien que no es su titular ni Admin |
| `MIGRATION_FAILED` | Migración v1→v2 falló; rollback aplicado |

---

## 6. Reglas de negocio por módulo

### 6.1 Catálogo y productos ✅

- **RN-CAT-01**: SKU único por instalación (case-insensitive). Los productos usan flags combinables `sellable` (vendible) e `ingredient` (insumo), más `trackStock` (`track_stock`) para control de existencias; solo los productos con `sellable=true` aparecen en el POS.
- **RN-CAT-02**: Toda categoría define una estación de preparación por defecto (`kitchen`/`bar`) y mapea a una impresora primaria en `printer_routes` [4]. Un producto **PUEDE** hacer override de estación (`station_override`) cuando un ítem de la categoría corresponda a otra estación, pero siempre mapea a exactamente una estación.
- **RN-CAT-03**: Precio ≥ 0 (permite modificadores o cortesías sin costo de $0), costo ≥ 0, stock ≥ 0 (cuando `trackStock=true`; entero para productos vendibles y **puede ser fraccionario para insumos** vendidos por peso, p. ej. 0.5 kg), `minStock` para alertas. El precio $0 se permite con advertencia preventiva en UI. La edición de stock genera movimiento de kardex con motivo "Edición de producto".
- **RN-CAT-04**: Baja lógica (`active=false`); un producto inactivo no se vende pero conserva historial.
- **Relaciones**: Catálogo → Comandas (ruteo por estación) → Recetas → Inventario → Impresión (printer routes).

### 6.2 Recetas e inventario ✅

- **RN-INV-01**: Vender un producto compuesto descuenta automáticamente sus insumos según receta; cada descuento es fila de ledger con `reason="Consumo por receta"`.
- **RN-INV-02**: Stock insuficiente (vendible o insumo con `trackStock=true`) **bloquea la orden completa** antes de confirmar nada. El bloqueo por inventario aplica solo cuando `trackStock=true` (D-07).
- **RN-INV-03**: Cancelar una comanda devuelve **exactamente** el stock consumido (vendibles + insumos), con movimientos y auditoría (ya existe ✅; falta test de socket).
- **RN-INV-04**: Todo ajuste manual requiere motivo y rol admin; nunca deja stock negativo.
- **RN-INV-05**: Alertas de stock bajo/agotado visibles en POS e inventario; el POS oculta agotados cuando `trackStock=true`.

### 6.3 Mesas 🟡

- **RN-MES-01**: Estado `free`/`occupied` **derivado** de comandas no pagadas y no canceladas; nunca se almacena como verdad independiente.
- **RN-MES-02**: Zonas por perfil (Salón/Terraza/Barra/Bar). El perfil define layout inicial; cambiar de perfil con comandas pendientes está bloqueado (ya existe ✅).
- **RN-MES-03**: Transferencia de comandas entre mesas con auditoría. **Regla vigente en v1/piloto**: el destino debe estar libre. La fusión de cuentas queda desactivada para v1 (decisión D-01, §13).
- **RN-MES-04**: Cobrar una mesa cierra todas sus comandas impagas en una sola venta con trazabilidad por orden.

### 6.4 Comandas y KDS 🟡

**Máquina de estados (obligatoria, ya implementada ✅):**

```text
pending ──→ preparing ──→ ready ──→ delivered
   └──────→ cancelled  (devuelve stock, RN-INV-03)
```

- **RN-KDS-01**: Una orden se divide por estación con `groupId` común; cada estación recibe **solo sus ítems** [5].
- **RN-KDS-02**: Una pantalla por estación + una pantalla expo consolidada. El expo ve el pedido completo aunque los ítems vayan a estaciones distintas [2][5].
- **RN-KDS-03**: **Compleción en dos niveles**: "listo en cocina" ≠ "entregado al cliente"; el expo confirma la entrega [2].
- **RN-KDS-04**: Modificadores, notas y alergias con prominencia visual; código de color por estado (nuevo/preparando/listo/retrasado) [5].
- **RN-KDS-05**: Temporizador por comanda y métricas de tiempo por estación (cuellos de botella) [5].
- **RN-KDS-06**: Los ack del KDS son idempotentes con marca de agua de secuencia persistida por pantalla en `kds_acks(screen_id, last_seq, updated_at)`; un ack repetido o menor es no-op. Al reconectar, el cliente envía `state:request { lastSeq, screenId }` y el server responde snapshot actual + eventos de `event_outbox` con `seq > lastSeq` (nunca `seq ≤ ack`); así **no duplica ni pierde tickets** ✅.
- **RN-KDS-07**: Course firing configurable antes del go-live; nunca todos los tiempos de una mesa disparados a la vez por defecto [5].
- **RN-KDS-08**: Si una pantalla KDS cae, **fallback a impresión en papel** de esa estación ✅. La presencia se detecta por conexión Socket.io de la estación y por el último heartbeat/ack en `kds_acks.updated_at` (filas `kds:station:<station>` y pantallas de la estación; `last_seq` no se altera). El umbral configurable es `settings` `kds.offline_threshold_seconds` (default seguro 90 s; rango 0–3600); sin heartbeat/ack reciente la estación está offline. La pantalla KDS envía `kds:heartbeat` cada 30 s y al conectar; caja recibe `kds:fallback_activated` con `station_id` y se audita. Al crear comanda se encola `order_delta` con la llave idempotente `(command_id, printer_id, document_type)` de Impresión (no duplica el ticket normal F1-05). Sin impresora configurada la comanda **no se bloquea**: se emite/audita el aviso con `fallbackStatus='missing_printer'` y error `MISSING_PRINTER`.

### 6.5 Delivery / retiro / repartidor 🟡

**Máquina de estados (ya implementada ✅):**

```text
received → preparing → ready → on_route → delivered
received/preparing/ready → cancelled
```

- **RN-DEL-01**: Todo canal entra a la **misma cola de comandas**; prohibido operar delivery en tablets separadas del KDS [5].
- **RN-DEL-02**: El repartidor solo actualiza pedidos **asignados a él**; la asignación la hace caja/admin (ya existe ✅).
- **RN-DEL-03**: El estado de delivery se sincroniza desde sus comandas (todas ready → delivery ready) (ya existe ✅).
- **RN-DEL-04**: El ticket off-premises lleva: encabezado de canal grande (DELIVERY/PICKUP), **hora prometida** (no la de entrada), nombre/número que coincida con la bolsa, **conteo de artículos** y notas de empaque [8].
- **RN-DEL-05**: Copia maestra completa en la estación de empaque; las estaciones imprimen solo sus ítems [8].
- **RN-DEL-06**: Fee de envío configurable por zona (administrado solo por Admin), sumado al subtotal antes de impuesto; cobro con la misma trazabilidad que mesa.
- **Falta**: hora prometida y formato de ticket (se construyen con el módulo de impresión, F1).

### 6.6 Caja y turnos ✅

- **RN-CAJ-01**: Una sola caja abierta a la vez. Apertura con fondo inicial ≥ 0.
- **RN-CAJ-02**: Todo movimiento (entrada/salida) requiere importe > 0 y motivo; queda ligado al turno y al actor.
- **RN-CAJ-03**: Corte = `fondo + ventas efectivo del turno + entradas − salidas`. **Solo cuentan ventas dentro de la ventana del turno**; las de fuera se revelan como diferencia explicable (ya existe ✅).
- **RN-CAJ-04**: El corte registra efectivo contado y diferencia (sobrante/faltante); historial de cortes visible.
- **RN-CAJ-05**: El corte **no** es el cierre fiscal; CFDI vive en su propio módulo separado.
- **RN-CAJ-06**: Efectivo esperado y contado se manejan en centavos (RT-04).
- **RN-CAJ-07**: **Titularidad del turno.** El turno pertenece al empleado que lo abrió (`shifts.opened_by`). Solo el titular puede cerrarlo; otro cajero recibe `SHIFT_NOT_OWNER`. **Excepción de Admin:** Admin puede cerrar el turno de otro (o un turno legacy sin titular) y la excepción se audita en `audit_log` (`close_foreign` con `owner_id`, `closed_by`, `actor_role` y motivo). Un turno legacy sin titular (`opened_by` vacío) solo puede cerrarlo Admin.

### 6.7 Ventas y pagos 🟡

- **RN-PAG-01**: Métodos: efectivo, tarjeta, transferencia, mixto. El desglose mixto **debe sumar exactamente el total** antes de confirmar (ya existe ✅).
- **RN-PAG-02**: Cada aportación (`PaymentAllocation`) queda ligada a la venta con método, importe y etiqueta; pagos divididos por persona conservan trazabilidad por orden.
- **RN-PAG-03**: **Reembolso siempre al método de pago original**. Si la tarjeta original no está disponible, transferencia con identificación verificada; nunca a otra tarjeta [11]. *(Módulo de reembolsos aún no existe.)*
- **RN-PAG-04**: Voids, descuentos y reembolsos requieren **override de manager** y quedan auditados con actor y motivo [16][6].
- **RN-PAG-05**: Máquina de estados de pago objetivo (F3): `pending → authorized → captured`, con `queued`/`unknown` para operación offline de terminal futura.
- **RN-PAG-06**: Ningún dato de tarjeta entra a la base, logs ni respaldos (scope PCI minimizado, §11.3).
- **RN-PAG-07**: `cash_assigned_cents` es lo que cubre la venta y `cash_tendered_cents` es lo que el cliente entrega físicamente; el vuelto es `cash_tendered_cents − cash_assigned_cents` (≥ 0) y se persiste en `sales`. Si no se captura el entregado, se asume pago exacto (`tendered = assigned`).
- **RN-PAG-08**: El cobro se valida **antes** de mutar orden, delivery, venta, stock o caja: desglose que suma exacto en centavos, métodos de pago activos, importes positivos y efectivo entregado ≥ efectivo asignado. Si falla, el estado queda intacto y el cliente puede reintentar con otro desglose sin recargar el estado.
- **RN-PAG-09**: **Cobrar exige un turno de caja abierto.** Sin turno, la venta se rechaza con `CONFLICT` antes de mutar órdenes, venta, pagos, stock o caja. Toda venta queda ligada a su `shift_id`.

### 6.8 Personal y asistencia 🟡

- **RN-PER-01**: Acceso por PIN de 4 dígitos; hash scrypt con **sal aleatoria por empleado** y comparación en tiempo constante (ya existe ✅).
- **RN-PER-02**: El fichaje es automático: entrada al autenticar, salida al cerrar sesión o al cierre de turno. **Un solo fichaje abierto por empleado**; abrir uno ya abierto devuelve conflicto (`ATTENDANCE_ALREADY_OPEN`), no duplica [10]. El **idle timeout de sesión NO cierra fichajes abiertos**.
- **RN-PER-03**: La verificación del PIN ocurre **solo en el server**; el cliente nunca recibe hashes ni lista de credenciales [10].
- **RN-PER-04**: Registro flexible: alta básica (nombre, rol, PIN) o completa (tarifa/hora en centavos, fecha de ingreso) según necesidad operativa.
- **RN-PER-05**: Costo laboral = horas × tarifa. Reportes lo etiqueta como **aproximado** porque no incluye impuestos patronales ni prestaciones; el cálculo completo (sueldos + impuestos + prestaciones + extra + comida) es la fórmula de industria para el % laboral real [9].
- **RN-PER-06**: Cierre de turno **DEBE** cerrar fichajes abiertos (pendiente). Descansos y correcciones manuales de asistencia requieren rol admin, motivo y auditoría (pendiente).
- **Parámetro**: % laboral objetivo 25–35 % de ventas; casual 25–30 %, QSR 20–25 % [9].

### 6.9 Reportes 🟡

- **RN-REP-01**: KPIs definidos: ingresos, costo de producto, costo laboral, **utilidad aproximada = ingresos − costo producto − costo laboral**, ticket promedio, órdenes, stock bajo.
- **RN-REP-02**: Todo KPI se calcula desde el ledger y ventas confirmadas; nunca desde estado editable.
- **RN-REP-03**: Reportes operativos diarios (Caja/Admin) vs reportes de auditoría/antifraude (solo Admin) para detectar fraude en minutos: voids/descuentos por empleado, cancelaciones post-orden grande, diferencias de caja recurrentes [13][6].
- **RN-REP-04**: Separar ventas brutas de comisiones de procesador cuando exista terminal (fase pagos).

### 6.10 Auditoría y antifraude 🟡

- **RN-AUD-01**: **Toda transacción, devolución, ajuste o acción sensible** genera entrada con actor, módulo, evento, detalle (incluyendo `previous_value` y `new_value` en mutaciones de configuración), `commandId` y timestamp (ya existe ✅).
- **RN-AUD-02**: Retención objetivo ≥ 1 año (365 días) con 3 meses de acceso inmediato (referencia PCI req. 10 [14]). La retención es configurable en `security.audit_retention_days` (default 365); un valor menor a 365 se rechaza con `RETENTION_BELOW_MINIMUM` (`P-26`). La tabla es append-only; el archivo histórico se define como `archive/audit-YYYYMM.jsonl` (job de archivado post-piloto F3-06b, nunca endpoint de edición).
- **RN-AUD-03**: Señales monitoreadas con alertas automáticas: voids/reembolsos/descuentos frecuentes del mismo empleado; orden grande + cancelación inmediata; faltantes de inventario sin ventas que los expliquen [6]. Implementación F3-06: consulta `audit.fraudSignals` sobre `audit_log` con umbrales por defecto (cancelación con motivo atípico o ≥3 del mismo actor; diferencia de caja >100 MXN o >5 % del esperado; ajuste negativo de inventario ≥10 unidades o ≥3 del mismo actor; descuento >50 MXN o >20 % del total o ≥3 del mismo actor). Cada señal referencia `entryIds` de `audit_log`.
- **RN-AUD-04**: Cada irregularidad debe rastrearse hasta la persona responsable [16].
- **RN-AUD-05**: El log de auditoría es inmutable; ni el admin lo edita. Correcciones se hacen con asientos compensatorios.
- **RN-AUD-06**: El servicio de auditoría **NO DEBE** registrar secretos ni credenciales (`pin`, `pin_hash`, códigos de activación, tokens de sesión); dichos campos se redactan antes de escribir en `audit_log`.

### 6.11 Configuración, perfiles y activación 🟡

- **RN-CFG-01**: Instalación nueva **bloqueada hasta activación**: PIN de admin definido + al menos un usuario de Caja y uno de estación productiva activa (rol `kitchen`, que cubre Cocina y Barra; no existe rol `bar`); los PIN iniciales deben ser distintos entre sí y del PIN de admin; sin PINes predeterminados en producción (ya existe ✅).
- **RN-CFG-02**: El PIN de activación inicial es desechable y se purga de disco al completar el onboarding o al cambiar/restablecer el PIN de un empleado; la purga deja un marcador sin secretos y audita `initial_pin_purged`.
- **RN-CFG-03**: Perfiles por giro (`restaurante`/`bar`/`taqueria`/`cafeteria`) definen zonas, defaults y navegación, junto con `feature_flags` que admiten overrides independientes por perfil (ej. activar `kitchen.enabled=true` dentro del perfil `bar` sin cambiar de perfil, D-05). Implementación F3-08: una instalación nueva siembra el perfil `bar` con `kitchen.enabled=true` (`is_override=1`) y `bar.enabled=true` (`is_override=0`, default del perfil); al crear comandas una estación desactivada redirige su producción a la otra y `expo.enabled` + `print.expo_always=true` controla la impresión de `expo_ticket`.
- **RN-CFG-04**: Checklist de go-live de 7 ítems: perfil configurado, admin con PIN, impresora (o modo "Solo KDS"), categoría y producto, zona/mesa o delivery, método de pago activo y **test print exitoso** (o bypass "Solo KDS" con motivo obligatorio y auditoría `onboarding_bypass` con motivo, actor y timestamp). El bypass libera la operación sin impresora y mantiene el fallback papel de KDS.
- **RN-CFG-05**: IP LAN del server fija (reserva DHCP); la dirección de estaciones se muestra en el panel de servidor (ya existe ✅).

**Defaults de `feature_flags` por perfil (canónico):**

| Flag | `restaurante` | `bar` | `taqueria` | `cafeteria` |
|---|---|---|---|---|
| `kitchen.enabled` | ✅ | ❌ (override `true` para La Recaída, D-05) | ✅ | ✅ |
| `bar.enabled` | ✅ | ✅ | ❌ | ✅ |
| `delivery.enabled` | ✅ | ❌ | ✅ | ✅ |
| `pickup.enabled` | ✅ | ❌ | ✅ | ✅ |
| `tables.enabled` | ✅ | ✅ | ❌ | ✅ |
| `expo.enabled` | ✅ | ❌ | ❌ | ✅ |
| `kds.enabled` | ✅ | ✅ | ✅ | ✅ |

### 6.12 Acceso y sesiones 🟡

- **RN-SES-01**: Rate limit de PIN: 5 intentos/5 min por socket + capa por IP (20) (ya existe ✅).
- **RN-SES-02**: **Timeout por inactividad ≤ 15 min** con reautenticación (referencia PCI 8.2.8 [14]): por defecto **Caja 10 min** (configurable 5–15 min, §13), Mesero 10 min, Cocina 15 min, Admin 10 min, Repartidor 10 min. El timeout bloquea/cierra la sesión pero **NO cierra el fichaje** de asistencia. Implementado en F3-01: `resume` y el job de expiración revocan con `revoked_reason='idle'` y emiten `auth:expired { reason:'idle' }`.
- **RN-SES-03**: Sesiones persisten en SQLite y sobreviven reinicio del server; expiración/rotación por jornada. Implementado en F3-01: `sessions.token_hash` (SHA-256), `idle_minutes` por rol, job periódico y `expires_at` de jornada; el cierre de turno revoca sesiones y cierra fichaje.
- **RN-SES-04**: Reconexión de socket reautentica automáticamente con token vigente (ya existe ✅); restauración de respaldo fuerza relogin global (ya existe ✅).
- **RN-SES-05**: Offline, la estación reconoce PINes previamente autenticados; nunca credenciales nuevas sin server [7].
- **RN-SES-06**: Revisión de cuentas y privilegios cada 6 meses [15].

### 6.13 Impresión ❌ — MÓDULO A CONSTRUIR (F1)

**Estado actual**: solo ticket HTML vía `window.print()` desde Caja/Reportes/Delivery. No hay ESC/POS, ni cola, ni cajón, ni comandas de producción.

#### 6.13.1 Arquitectura

```text
Acción confirmada ──(misma transacción)──→ print_jobs (SQLite)
                                              │
                                         Worker serializado por IP
                                              │  TCP:9100, bytes ESC/POS crudos
                    ┌─────────────────────────┼─────────────────────────┐
              Impresora cocina          Impresora barra          Impresora caja
              (comanda delta)           (comanda delta)          (ticket + cajón)
```

#### 6.13.2 Reglas

| ID | Regla |
|---|---|
| RN-IMP-01 | El **ruteo vive en el POS**: reglas estación/categoría ↔ impresora con prioridad; cada ítem mapea a una sola estación [8][4]. |
| RN-IMP-02 | Todo trabajo de impresión se encola en `print_jobs` **dentro de la misma transacción** que confirma la acción (outbox). Dado que un comando puede generar múltiples tickets (estaciones + expo), su idempotencia usa llave compuesta `(command_id, printer_id, document_type)`. Estados: `queued → printing → done / failed → retry → dead_letter`. |
| RN-IMP-03 | La comanda de producción imprime **solo los ítems nuevos** de cada envío (delta), en tipo grande, con modificadores, notas, alergias y nombre de estación arriba. **Sin precios** [4][8]. |
| RN-IMP-04 | Ticket de venta: importes, desglose de pago, folio consecutivo, leyenda "Comprobante operativo no fiscal". |
| RN-IMP-05 | **Fallback sin pérdida**: si la impresora destino no responde, el trabajo se reintenta con backoff; agotados los reintentos, se imprime en la impresora por defecto marcado con ⚠ y se avisa al mesero/caja [4]. |
| RN-IMP-06 | **Reimpresión explícita** y marcada ("REIMPRESIÓN / COPIA"), con auditoría de quién la pidió; nunca duplica cobros ni producción [4][6]. |
| RN-IMP-07 | Cancelar una comanda ya enviada a producción genera **ticket de anulación** a la estación correspondiente. |
| RN-IMP-08 | **Monitoreo de salud** con `DLE EOT` en tiempo real: online/offline, tapa abierta, fin de papel, error de cutter, papel near-end/end. Usar timeout corto (1.5–2 s) y máx. 4 comandos consecutivos esperando respuesta [1]; en clones térmicos que no soporten `DLE EOT`, degradar con elegancia sin bloquear envío si TCP:9100 acepta conexión. Estado cacheado en memoria (no persistido) y visible en caja. |
| RN-IMP-09 | Cajón de dinero: pulso ESC/POS por RJ11 de la impresora de caja, ligado al cobro en efectivo; apertura manual auditada. |
| RN-IMP-10 | **Expeditor**: ticket consolidado completo configurable ("imprimir siempre tickets expo") [2]. |
| RN-IMP-11 | Hardware por ubicación: térmica 80 mm en barra/pass/caja; si vive sobre plancha/freidora, usar impact o reubicar (el papel térmico se oscurece con calor) [8]. Ethernet con IP fija; evitar USB [8]. |
| RN-IMP-12 | Delivery/pickup: encabezado de canal, hora prometida, conteo de artículos, copia maestra de empaque (RN-DEL-04/05) [8]. |
| RN-IMP-13 | Folio consecutivo por tipo de documento (ORD/VTA/TUR/DEL ya existen como contadores); ningún ticket sale sin folio. |

#### 6.13.3 Parámetros

Puerto TCP 9100 · 80 mm (48 columnas por defecto) · IP fija por impresora · **cola serializada por impresora (un solo socket activo por IP para no intercalar bytes)** · `codepage` configurable (`PC858`/`CP850`, `WPC1252`) para acentos y `ñ` · `supports_dle_eot` por impresora · reintento con backoff exponencial · `dead_letter` visible y reimprimible por admin · test print por estación en el go-live [4].

La especificación implementable (DDL, worker, comandos ESC/POS, backoff, plantillas de texto) está en `docs/modulo-impresion.md`.

### 6.14 Estaciones y tiempo real 🟡

- **RN-RT-01**: Socket.io con ack `{ok, data|error}` por acción (ya existe ✅).
- **RN-RT-02**: **Eventos incrementales** (`order:created`, `order:statusChanged`, `print:jobUpdated`, `settings:updated`…) + snapshot bajo demanda al reconectar; prohibido difundir el estado completo en cada acción (deuda actual).
- **RN-RT-03**: El estado se **filtra por rol**: cocina no recibe ventas, caja ni auditoría; cada estación recibe solo lo que su rol necesita (deuda actual: `publicState()` idéntico para todos).
- **RN-RT-04**: El estado se calcula **una vez por broadcast**, no por estación (hoy se recalcula N veces, con lectura de disco de backups incluida).
- **RN-RT-05**: Estaciones no autenticadas no reciben datos operativos (ya existe ✅).

### 6.15 Escritorio Electron / kiosk 🟡

- **RN-ELE-01**: Cumplir checklist oficial Electron: `contextIsolation:true`, sandbox, `nodeIntegration:false`, CSP `script-src 'self'`, limitar navegación y creación de ventanas, validar `sender` de todo IPC, no exponer `ipcRenderer` crudo, fuses `runAsNode`/`nodeCliInspect` off, versión actual [3]. **Implementado F3-07:** `sandbox:true` + `contextIsolation:true` + `nodeIntegration:false`, preload mínimo con `contextBridge` (sin `ipcRenderer` crudo), CSP HTTP `script-src 'self'` sin `'unsafe-eval'` en producción, `setWindowOpenHandler` y guardas `will-navigate`/`will-redirect` que solo permiten localhost con log de bloqueos, validación de `senderFrame.url` en IPC, y fuses de empaquetado (`runAsNode`, `enableNodeOptionsEnvironmentVariable`, `enableNodeCliInspectArguments` off). Verificación visual del escritorio queda en el checklist manual de Windows (`docs/architecture-local.md` §2.1).
- **RN-ELE-02**: Single-instance lock; watchdog que reinicia el server si crashea; autostart en Windows (ya existe ✅). **Implementado F3-07:** el servidor corre en un `utilityProcess` hijo; el watchdog lo reinicia ante salida inesperada y muestra error fatal tras 3 reinicios consecutivos sin estabilidad.
- **RN-ELE-03**: Datos fuera de la carpeta de instalación (userData) (ya existe ✅); instalación dañada muestra diálogo claro (ya existe ✅).
- **RN-ELE-04**: El popup de ticket HTML actual debe desaparecer cuando exista impresión ESC/POS; mientras tanto, controlar `setWindowOpenHandler`.
- **RN-ELE-05**: Estaciones navegador en kiosk; si se usa impresión de navegador transitoria, Chrome `--kiosk-printing` con márgenes None, escala 100 %, encabezados/pies off [4].

---

## 7. Matriz de permisos

| Módulo | Admin | Cajero | Mesero | Cocina/Bar | Repartidor |
|---|---|---|---|---|---|
| POS / catálogo venta | ✅ | ✅ | ✅ | — | — |
| Mesas | ✅ | ✅ | ✅ | — | — |
| KDS | ✅ | — | — | ✅ | — |
| Delivery (operación) | ✅ | ✅ | — | — | ✅ (solo asignados) |
| Caja / turnos (operación) | ✅ | ✅ | — | — | — |
| Productos / recetas / inventario | ✅ | — | — | — | — |
| Personal | ✅ | — | — | — | — |
| Reportes | ✅ | ✅ (operativos del turno) | — | — | — |
| Reportes antifraude / auditoría | ✅ | — | — | — | — |
| Administración / setup / configuración (negocio, tarifas delivery, reglas caja, impresoras, respaldos) | ✅ | — | — | — | — |
| **Voids / descuentos / reembolsos** | ✅ | **override manager** | — | — | — |

**Titularidad del turno (`RN-CAJ-07`):** Admin puede cerrar cualquier turno (excepción auditada `close_foreign`); Cajero solo puede cerrar el turno que abrió (`shift.opened_by === actor.id`); si no, `SHIFT_NOT_OWNER` (mapeado a `FORBIDDEN`).

---

## 8. Contratos de eventos (objetivo)

Todo evento lleva `eventId`, `commandId`, `deviceId`, `actor`, `timestamp` y número de secuencia (`seq`) para idempotencia del KDS.

| Evento | Emisor | Receptores | Payload mínimo |
|---|---|---|---|
| `order:created` | Caja/mesero | KDS estación, expo, caja | `orderId`, `groupId`, `station`, `items`, `table`/`delivery`, `commandId` |
| `order:statusChanged` | Cocina/bar/expo | Mesero, caja, delivery | `orderId`, `status`, `seq`, `actor` |
| `delivery:updated` | Caja/repartidor | Delivery, admin | `deliveryId`, `status`, `courierId` |
| `sale:completed` | Caja | Admin, reportes | `saleId`, `folio`, `totalCents`, `payments` |
| `shift:closed` | Caja | Admin | `shiftId`, `expectedCents`, `countedCents`, `differenceCents` |
| `kds:fallback_activated` | Comandas | Caja, Admin | `orderId`, `groupId`, `station`, `station_id`, `thresholdSeconds`, `fallbackStatus`, `printerId?`, `jobId?`, `error?` |
| `print:jobUpdated` | Worker impresión | Caja, Admin | `jobId`, `printerId`, `status`, `error` |
| `printer:statusChanged` | Worker impresión | Caja, Admin | `printerId`, `status`, `error` |
| `printers:updated` | Server | Caja, Admin | `printerId`, `action` |
| `inventory:lowStock` | Server | Admin, POS | `productId`, `stock`, `minStock` |
| `settings:updated` | Server | Estaciones conectadas | `key`, `category`, `commandId` |
| `featureFlags:updated` | Server | Estaciones conectadas | `flags`, `flags_diff { flag: { from, to } }`, `actor_id`, `commandId` |
| `profile:changed` | Server | Estaciones conectadas | `from`, `to`, `newProfileId`, `actor_id`, `commandId` |
| `tables:updated` | Server | Mesero, Caja, Admin | `zoneId`, `tableId`, `action` |
| `employees:updated` | Server | Caja, Admin | `employeeId`, `action` |
| `onboarding:statusChanged` | Server | Admin | `checklist`, `commandId` |
| `onboarding:completed` | Server | Admin | `completedAt`, `noPrinterMode`, `commandId` |
| `backup:completed` | Server | Admin | `fileId`, `size`, `durationMs` |
| `restore:completed` | Server | Admin | `fileId`, `invalidatedSessions`, `size` |
| `audit:fraudAlert` | Server | Admin | `alertId`, `type`, `severity` |
| `auth:expired` | Server | Estación afectada / todas | `reason` (`idle` / `logout` / `backup_restore`) |
| `state:snapshot` | Server (bajo demanda) | Estación reconectada | estado filtrado por rol |

Todo socket **DEBE** presentar un token de sesión válido en el handshake (`auth.token` o `Authorization: Bearer`); sin token o con token inválido se rechaza la conexión con `AUTH_FAILED` y se audita. El login por PIN se realiza por `POST /api/auth/login` (JSON `{ pin }`) y devuelve `{ token, employee }`; el evento Socket.io `auth:pin` se retira. Tras conectar, el cliente puede solicitar el snapshot con `state:request` (payload opcional `{ lastSeq?, screenId? }`); el server responde `state:snapshot` solo a ese socket y, si envía `lastSeq` o `screenId` con watermark, reenvía los eventos persistidos con `seq > lastSeq`/ack. Cada evento de Socket.io valida el rol mínimo de §7 en el servidor y audita los intentos denegados (`permission_denied`).

**Asignación de `seq`:** `event_outbox.seq` es un entero monotónico global que se toma de `sequences(name='event')` dentro de la misma transacción del evento. Para KDS, `kds:ack { screenId, lastSeq }` persiste el watermark en `kds_acks(screen_id, last_seq)`; reconectar entrega snapshot + eventos con `seq > last_seq`. El cliente nunca guarda el watermark (`RT-01`).

**Filtrado de payloads por rol (RN-RT-03):**
- Cocina/Bar (`kitchen`): solo `order:created` de su estación, `order:statusChanged` de su estación, `featureFlags:updated`, `profile:changed`, `auth:expired`, `state:snapshot`. **Nunca** `sale:completed`, `shift:closed`, `audit:*`, `cash_*`, `employees:updated`.
- Mesero (`waiter`): `order:created`, `order:statusChanged`, `tables:updated`, `featureFlags:updated`, `profile:changed`, `auth:expired`, `state:snapshot`.
- Cajero (`cashier`): operación, `sale:completed`, `shift:closed`, `kds:fallback_activated`, `print:jobUpdated`, `printer:statusChanged`, `printers:updated`, `inventory:lowStock`, `settings:updated`, `featureFlags:updated`, `profile:changed`, `tables:updated`, `employees:updated`, `auth:expired`, `state:snapshot`.
- Repartidor (`courier`): `delivery:updated` de pedidos asignados, `order:statusChanged` de sus pedidos, `auth:expired`, `state:snapshot` filtrado.
- Admin: todos.

Los contratos exactos de payload y los procedimientos tRPC están en `docs/esquema-v2.md` §Contratos.

---

## 9. Parámetros operativos de industria

| Parámetro | Valor | Fuente |
|---|---|---|
| Detección de offline | 30 s | [7] |
| Idle de sesión → reauth | ≤ 15 min (PCI 8.2.8); caja 10 min (5–15 min) | [14] |
| Costo laboral / ventas | 25–35 % (casual 25–30 %) | [9] |
| Retención de auditoría | ≥ 1 año, 3 meses inmediato | [14] |
| Comandos de status impresora | ≤ 4 consecutivos, timeout corto, esperar respuesta | [1] |
| Pantallas KDS | 1 por estación + 1 expo | [5] |
| Revisión de cuentas | cada 6 meses | [15] |
| Impresión | TCP 9100, 80 mm, Ethernet IP fija, cola serializada | [4][8] |
| Respaldo | cada 15 min + al cierre de turno + diario externo | §5.4 |

---

## 10. Fiabilidad y pruebas de aceptación

Escenarios obligatorios antes del piloto (batería estilo Toast/Square):

| # | Escenario | Criterio de aceptación |
|---|---|---|
| P-01 | Corte de WAN durante venta | La venta se confirma y el ticket sale; nada depende de internet |
| P-02 | Muerte del router/switch | Datos confirmados intactos en server; estaciones reautentican al volver |
| P-03 | Reinicio del server a mitad de turno | Sesiones persisten; cola de impresión sobrevive; cero comandas perdidas |
| P-04 | Replay del mismo `commandId` | No duplica efectos financieros ni de stock |
| P-05 | Corte de energía durante escritura | WAL + FULL recovery sin corrupción; cuarentena si el estado es ilegible |
| P-06 | Impresora sin papel / apagada | Job en cola, fallback ⚠, aviso al mesero; se imprime al recuperar |
| P-07 | KDS reconecta | No duplica ni pierde tickets (seq watermark) |
| P-08 | Cancelación de comanda | Devuelve exactamente el stock consumido |
| P-09 | Restauración de respaldo | Todas las sesiones invalidadas; relogin global forzado |
| P-10 | Deriva de reloj entre estaciones | El reloj del server manda; timestamps de negocio coherentes |
| P-11 | Instalación nueva sin activar | Órdenes, cobros, caja e inventario bloqueados |
| P-12 | Pago mixto | El desglose suma exactamente el total; si no, se rechaza |
| P-13 | Dos meseros, último artículo | Una orden se confirma; la otra se rechaza limpiamente por stock |

> `P-14` se retiró por duplicidad en la revisión v1.1; la numeración continúa en `P-15`.

Las pruebas `P-15..P-30` del Módulo de Configuración se detallan en `docs/modulo-configuracion.md` §15. La asignación de cada prueba a tickets está en `docs/plan-implementacion-ia.md`.

---

## 11. Seguridad

### 11.1 Identidad y acceso

PIN scrypt + sal por empleado, rate limit de login por dispositivo/IP, permisos server-side, activación sin PINes predeterminados, override manager para operaciones sensibles.

### 11.2 Sesiones

Persistencia en SQLite + expiración por jornada + idle timeout (§6.12). HTTPS local opcional con certificado autogenerado (F3). **Implementado F3-07:** `settings.https.enabled` (default `false`) y `settings.https.port` (default `3443`); certificado autofirmado con SAN `localhost`, `127.0.0.1`, `::1` y las IPv4 LAN detectadas, guardado en `certs/` junto a la base; si el certificado o el puerto fallan, el servidor arranca en HTTP con advertencia sin bloquear. Es un certificado autofirmado, no de una CA pública: el navegador debe aceptar la excepción o confiar en él; Electron acepta solo errores de certificado de localhost/127.0.0.1.

### 11.3 Minimización de scope PCI

El núcleo **no procesa ni almacena datos de tarjeta**; solo registra el método. Cuando llegue la terminal: integración P2PE/certificada, ningún PAN a la base/logs/respaldos, y entonces sí aplican MFA, idle ≤ 15 min y retención de logs como requisitos formales [14][15].

### 11.4 Endurecimiento Electron y red

Checklist §6.15; router dedicado sin internet; IPs fijas por reserva DHCP; firewall del server permite el puerto solo en red privada; UPS; assets 100 % locales (cero CDNs).

- **Socket.io:** CORS con lista blanca (`POS_ALLOWED_ORIGINS`; por defecto `http://localhost:*` y `http://127.0.0.1:*`, más las IPs locales y el host configurado del servidor). El origen comodín es error de arranque en producción. Token de sesión obligatorio en el handshake.
- **HTTP:** cuerpo JSON y urlencoded limitado a 1 MB (`413` si se excede). Los headers `x-actor-*` / `x-pos-actor` se ignoran en tRPC, Express y Socket.io.
- **Identidad tRPC:** en producción `ctx.actor` solo se resuelve desde el Bearer token de sesión; cualquier actor inyectado en el contexto o en headers se ignora.
- **CSP y cabeceras (F3-07):** todas las respuestas HTTP llevan `Content-Security-Policy` (`default-src 'self'; script-src 'self'` sin `'unsafe-eval'` en producción), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` y `Referrer-Policy: no-referrer`. En desarrollo Vite puede usar estilos/scripts inline de HMR, pero nunca `'unsafe-eval'`.
- **HTTPS local (F3-07):** opcional y apagado por defecto; si está activo y falla el certificado o el puerto, hay fallback a HTTP con warning. Socket.io agrega orígenes `https://localhost:*`, `https://127.0.0.1:*` y `https://<IP LAN>:*` cuando HTTPS está activo.
- **Recuperación de energía (F3-07):** `server/db/recovery.test.ts` mata con `SIGKILL` un escritor con transacción abierta (P-05), un servidor real en mitad de turno (P-03) y verifica que `restoreBackup` invalida sesiones persistidas (P-09).

---

## 12. Hoja de ruta

| Fase | Contenido | Criterio de salida |
|---|---|---|
| **F0 — Higiene y fronteras** | Limpiar lastre Manus; validar build Windows con Node 24 / better-sqlite3 (D-04); esqueleto `server/modules/` y `shared/{settings,feature-flags,money}.ts`; `processed_commands` y middlewares; filtrar estado por rol; calcular broadcast una vez | Build + tests verdes; cocina no recibe datos financieros |
| **F1 — Impresión** | Módulo completo §6.13 (`printers`, `printer_routes`, `print_jobs`, worker serializado por IP, codepage, ESC/POS, cajón, expo, plantillas) | P-06/P-18/P-25 verdes; comanda delta en cocina/barra; ticket + cajón en caja; expo consolidado |
| **F2 — Datos v2 y modularización** | Tablas relacionales (`docs/esquema-v2.md`), centavos, `processed_commands`, eventos incrementales, tipos en `shared/`, partir `Home.tsx` y `store.ts`, migración v1→v2 | Migración v1→v2 sin pérdida; P-04 verde; P-21/P-22/P-24 verdes |
| **F3 — Endurecimiento** | Sesiones persistidas + idle sin cerrar fichaje, KDS idempotente, fallback papel, recuperación energía, backups automáticos, onboarding completo, auditoría retención ≥365 + CSV, Electron hardening | P-03/P-05/P-07/P-09/P-15..P-20/P-23/P-26..P-30 verdes |
| **F4 — Piloto La Recaída Bar** | CRUD mesas simple (sin drag & drop), catálogo completo, delivery zonas/fees + hora prometida, reportes CSV, Settings 15 secciones integrado, checklist go-live | Una semana de operación sin pérdida de comandas ni diferencias inexplicadas |
| **F5+ — Post-piloto** | Editor visual drag & drop de mesas, fusión de cuentas (D-01), combos (D-08), exportación PDF, archivo automático `archive/`, alertas antifraude en background, adaptador de pagos, módulo fiscal CFDI, outbox a nube | Fuera del núcleo; no bloquea el piloto |

El desglose atómico de F0..F4 en tickets está en `docs/plan-implementacion-ia.md` y sincronizado en `todo.md`.

---

## 13. Parámetros configurables y decisiones cerradas

| ID | Parámetro / decisión | Valor aprobado | Estado |
|---|---|---|---|
| D-01 | Fusión de cuentas en mesas | Desactivada en v1/piloto (transferencia solo a mesa libre) | Cerrado para v1; evaluar en F5+ |
| D-02 | Idle de sesión en caja | 10 min por defecto (rango configurable 5–15 min); no cierra fichaje | Cerrado (configurable) |
| D-03 | IVA por defecto | 16 % (MXN), redondeo `half-up` en centavos | Cerrado (configurable) |
| D-04 | Runtime / driver SQLite | Node 24 LTS (`node:sqlite`) o `better-sqlite3` | Decidido; validar build Windows en F0 |
| D-05 | Overrides de features por perfil | Activar `kitchen.enabled=true` + `bar.enabled=true` en perfil `bar` | Cerrado; necesario para La Recaída |
| D-06 | Flags `sellable` e `ingredient` | Combinables por producto; `precio >= 0` permitido | Cerrado |
| D-07 | Control de stock por producto | Campo `trackStock` (bloquea orden solo si `trackStock=true`) | Cerrado |
| D-08 | Combos multi-estación | Descomponer en `order_items` por estación en v2 (F5+) | Cerrado; fuera de v1/piloto |

---

## 14. Glosario

**Comanda**: orden de producción enviada a una estación. **KDS**: pantalla de cocina/barra. **Expo/expeditor**: estación que consolida y verifica el pedido completo antes de salir. **Ledger**: registro aditivo e inmutable de movimientos. **Outbox**: tabla de eventos pendientes de entrega, escrita atómicamente con la transacción. **Delta printing**: imprimir solo los ítems nuevos de un envío. **Folio**: número consecutivo de documento. **Override manager**: autorización de un rol superior para una operación sensible. **Guard**: middleware transversal que valida identidad y permiso antes de ejecutar una acción. **Idle timeout**: tiempo de inactividad que cierra la sesión sin cerrar el fichaje. **Dead letter**: job de impresión que agotó reintentos y requiere acción manual.

---

## 15. Fuentes

1. Epson — ESC/POS Command Reference, DLE EOT (oficial): `download4.epson.biz/sec_pubs/pos/reference_en/escpos/dle_eot.html`
2. Toast Support — Configurar un Expedidor (30 sep 2026): `support.toasttab.com/es-US/article/Setting-Up-an-Expediter`
3. Electron — Security Checklist (oficial): `github.com/electron/electron/blob/master/docs/tutorial/security.md`
4. Kitchfly Help — Print receipts and kitchen tickets: `help.kitchfly.com/daily-operations/printing`
5. Chowbus — KDS for Restaurant Operations: The Complete Setup Guide: `chowbus.com/blog/kitchen-display-system-for-restaurant-operations`
6. Chowbus — Restaurant Loss Prevention: `chowbus.com/blog/restaurant-loss-prevention`
7. Chowbus — New Feature: POS Offline Mode: `chowbus.com/blog/restaurant-pos-update-offline-mode`
8. Metrobi — What Is a Restaurant Kitchen Printer (jun 2024): `metrobi.com/blog/what-is-a-restaurant-kitchen-printer`
9. Cuboh — Restaurant Labor Cost Percentage: `cuboh.com/blog/restaurant-labor-cost-percentage`
10. Curio Time API — Clock in/out (30 sep 2026): `docs.curiotime.com/reference/punches`
11. Innovorder — Fraud involving POS terminals (4 abr 2026): `innovorder.com/en/blog/tpe-fraud-how-to-secure-your-cash-receipts`
12. Lavu — How to Track Employee Hours at Your Restaurant: `lavu.com/how-to-track-employee-hours-at-your-restaurant-2`
13. LinkedIn — Kinzel CPA, POS Fraud: Four important pieces of data to monitor: `linkedin.com/pulse/pos-fraud-four-important-pieces-data-monitor-kinzel-cpa-mba-mba`
14. PCI Security Standards Council — Document Library (req. 8.2.8, 10): `pcisecuritystandards.org/document_library`
15. Drummond Group — PCI DSS 4.0 What You Need To Know: `drummondgroup.com/blog/pci-dss-4-0-what-you-should-know`
16. Eats365 — How Internal POS Security Features Reduce Fraud (sep 2024): `eats365pos.com/blog/post/how-internal-pos-security-features-could-save-you-from-thousands-in-losses-234`
17. Código verificado: `github.com/uastasiforbusiness/uastasi-pos-local` (`server/pos/store.ts`, `server/pos/socketServer.ts`, `client/src/pages/Home.tsx`, `desktop/main.cjs`, `drizzle/schema.ts`; dic 2026).

---

## 16. Control de cambios

| Versión | Fecha | Cambio |
|---|---|---|
| 1.0 | 18 dic 2026 | Documento inicial: principios, stack, datos, 15 módulos, permisos, eventos, parámetros, pruebas, seguridad, roadmap |
| 1.1 | 18 dic 2026 | Incorporada §4 (responsabilidades, propiedad de datos, fronteras, enforcement, violaciones del repo); reglas RT-11..RT-20; corregida duplicación en pruebas de aceptación; añadidas P-12/P-13, §13 de decisiones abiertas y control de cambios |
| 1.2 | 18 dic 2026 | Alineación oficial con `docs/modulo-configuracion.md` v1.1: fronteras tRPC/Socket.io y delegación de Configuración vía `service.ts`; `processed_commands` e idempotencia compuesta en `print_jobs`; cola serializada por IP y codepage ESC/POS; flags combinables + `trackStock`; `RN-AUD-06` (redacción de secretos); cierre de decisiones D-01..D-08; permisos estrictos en Delivery/Caja; añadidas §0.1 convenciones canónicas y §5.5 códigos de error; defaults de features normalizados; `pickup.enabled` añadido |
| 1.3 | 17 dic 2026 | Endurecimiento de red (F2-15): Socket.io exige token de sesión en el handshake y valida rol mínimo por evento con auditoría de denegados; login por PIN pasa a `POST /api/auth/login` y se retira `auth:pin` de Socket.io; CORS en lista blanca con error de arranque ante origen comodín en producción; límite de cuerpo HTTP de 1 MB; headers de actor ignorados en todos los transportes |
| 1.4 | 18 dic 2026 | Idempotencia endurecida: replay con payload distinto se rechaza con `CONFLICT` y auditoría `idempotency_conflict`; el cliente genera y preserva `commandId` desde el primer intento; en producción la identidad tRPC solo proviene del Bearer token de sesión (se ignora `ctx.actor` inyectado); re-migración v1→v2 con no-op por hash, guardas `--force`, respaldo `.bak` verificado y reconciliación de stock deduplicada |
| 1.5 | 18 dic 2026 | F2-17: `RN-PAG-07/08` distinguen efectivo asignado (`cash_assigned_cents`) y efectivo entregado (`cash_tendered_cents`) con vuelto en centavos; el cobro se valida antes de mutar estado y el reintento no requiere recargar; código `INSUFFICIENT_CASH_TENDERED`; columnas aditivas en `sales` |
| 1.6 | 18 dic 2026 | F2-18: `RN-CAJ-07` define la titularidad del turno (`shifts.opened_by`): solo el titular cierra su turno, Admin puede cerrar otro con excepción auditada `close_foreign`, y un turno legacy sin titular solo lo cierra Admin; nuevo código `SHIFT_NOT_OWNER` mapeado a `FORBIDDEN`; guard `canCloseShift` en `middlewares/permissions.ts` |
| 1.7 | 18 dic 2026 | F3-01: `RN-SES-02/03` implementadas (idle por rol, job de expiración, `auth:expired reason='idle'` sin cerrar fichaje, persistencia en `sessions`); columna aditiva `sessions.revoked_reason` (`idle`/`logout`/`backup_restore`/`expired`); cierre de turno revoca sesiones del titular y cierra su fichaje; defaults incluyen Repartidor 10 min |
| 1.8 | 18 dic 2026 | F3-02: `RN-KDS-06` implementada: `kds_acks` persiste watermark por pantalla, `kds:ack { screenId, lastSeq }` idempotente/no-op si retrocede, `event_outbox` almacena eventos con `seq` global y `state:request { lastSeq?, screenId? }` entrega snapshot + replay `seq > lastSeq` (nunca `seq ≤ ack`, filtrado por rol/estación); `orders.status_seq` marca cambios de estado; cliente deduplica por `seq` |
| 1.9 | 18 dic 2026 | F3-03: `RN-KDS-08` implementada: presencia KDS por heartbeat/ack en `kds_acks.updated_at` y sockets activos, `kds:heartbeat`, umbral `kds.offline_threshold_seconds` (default 90 s), fallback `order_delta` idempotente con aviso `kds:fallback_activated` a Caja/Admin, auditoría `kds:fallback_activated` con `station_id` y comportamiento `missing_printer` documentado |
| 1.10 | 18 dic 2026 | F3-04: `RN-BAK-01/02/03` completadas: job automático cada `backups.interval_minutes` (default 15 min) con `wal_checkpoint(TRUNCATE)` + copia verificada `auto-<timestamp>.db`, reintentos con backoff y ejecución de pendiente al arrancar; respaldos `pre-close`/`post-close` al cierre de turno; copia diaria atómica a `external_path` con advertencia/reintento; health reporta DB, cola de impresión, última migración v2, respaldos local/auto/externo >24 h como advertencia; `restore:completed` y preservación `.bak` antes del swap |
| 1.11 | 18 dic 2026 | F3-05: onboarding de 7 ítems con validaciones reales, bloqueo `ONBOARDING_INCOMPLETE` en POS/Caja/Inventario/Mesas, bypass "Solo KDS" auditado (`onboarding_bypass`), purga del PIN inicial, modo consulta tras completar, evento `onboarding:completed`, P-23 (estación activa sin impresora) y P-29 (estación con comandas abiertas `STATION_IN_USE`); `RN-CFG-02/04` actualizadas |
| 1.14 | 18 dic 2026 | F3-07: Electron endurecido (watchdog en utilityProcess con reinicio/fatal tras 3 fallos, `setWindowOpenHandler`, guardas de navegación, CSP estricta, sandbox/preload seguro, validación IPC, fuses), HTTPS local opcional (`settings.https.enabled=false`, puerto 3443, certificado autofirmado con SAN y fallback HTTP con warning) y pruebas P-03/P-05/P-09 de reinicio y corte abrupto; `RN-ELE-01/02` y §11.2/§11.4 actualizadas |
| 1.13 | 18 dic 2026 | F3-08: perfil y feature flags con coherencia antes de guardar (impresoras, comandas pendientes y estaciones en uso), override La Recaída `bar` con cocina y barra activas, `PENDING_ORDERS_EXIST` al cambiar de perfil con comandas (`P-17`), redirección runtime de estaciones y `expo.enabled`/`expo_ticket`, payloads de eventos `profile:changed { from, to, actor_id }` y `featureFlags:updated { flags_diff, actor_id }` por Socket.io a Admin/Caja/Mesero/Cocina; `RN-CFG-03` actualizada |
| 1.12 | 18 dic 2026 | F3-06: retención de auditoría ≥365 (`RETENTION_BELOW_MINIMUM`, P-26), exportación CSV filtrada sin secretos (P-30), visor paginado, señales de fraude con umbrales y referencias a `audit_log`, estructura `archive/audit-YYYYMM.jsonl` (job F3-06b post-piloto); `RN-AUD-02/03` actualizadas |
| 1.15 | 19 dic 2026 | `RN-PAG-09`: el cobro exige un turno de caja abierto (`CONFLICT` sin turno) y toda venta queda ligada a su `shift_id`; se elimina el caso de venta sin turno |

---

*Fin del documento v1.15. Toda modificación se versiona aquí antes de tocarse el código.*
