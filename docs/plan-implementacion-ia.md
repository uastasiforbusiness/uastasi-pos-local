# PLAN DE IMPLEMENTACIÓN ASISTIDA POR IA — F0 a F4

| | |
|---|---|
| **Proyecto** | UASTASI POS Local — La Recaída Bar |
| **Documento** | `docs/plan-implementacion-ia.md` |
| **Versión** | 1.0 |
| **Fecha** | 18 de diciembre de 2026 |
| **Fuentes normativas** | `docs/reglas.md` v1.3 · `docs/modulo-configuracion.md` v1.1 · `docs/modulo-impresion.md` · `docs/esquema-v2.md` |
| **Estado real de partida** | `docs/estado-actual-codigo.md` |

---

## 0. Cómo ejecutar un ticket (obligatorio para `freebuff`, `opencode` y `omp`)

1. Leer `AGENTS.md` y el ticket asignado.
2. Leer solo los archivos listados en "Leer" del ticket (más el doc normativo que referencie).
3. Verificar los archivos reales antes de editar (no confiar en memoria).
4. Implementar el cambio mínimo del ticket; no adelantar tickets futuros.
5. Ejecutar el comando de prueba del ticket (`pnpm test -- <ruta>`, `pnpm check`, `pnpm build` según aplique).
6. Si el ticket toca dinero, stock, permisos o impresión: añadir/actualizar test Vitest en el mismo ticket.
7. Marcar el ticket en `todo.md` (`[x]`) y anotar el resultado de la prueba.
8. Si el ticket cambia una regla o contrato: actualizar primero el doc normativo y registrar el cambio de versión.

**Regla de oro de alcance:** un ticket = un objetivo verificable. Si un ticket crece, se parte en dos y se registra en este documento.

---

## 1. Fase F0 — Higiene y fronteras

**Objetivo de salida:** repo sin lastre Manus, driver SQLite validado en Windows, esqueleto modular y `shared/` creados, middlewares transversales, estado filtrado por rol y broadcast calculado una vez. `pnpm check`, `pnpm test` y `pnpm build` en verde.

| ID | Ticket | Leer | Crear / modificar | Aceptación | Prueba |
|---|---|---|---|---|---|
| **F0-01** | **Limpiar lastre de plantilla y fijar línea base** (Ticket #1) | `package.json`, `server/_core/index.ts`, `server/routers.ts`, `server/_core/{trpc,systemRouter,context,cookies}.ts`, `vite.config.ts`, `drizzle.config.ts`, `shared/*`, `client/src/{main,const,App}.tsx`, `client/src/lib/trpc.ts`, `docs/estado-actual-codigo.md` §8 | Quitar `mysql2`, `vite-plugin-manus-runtime`, `@builder.io/vite-plugin-jsx-loc`, `jose`, `axios`, `cookie` si no se usan; borrar `server/_core/{oauth,storageProxy,sdk,llm,map,voiceTranscription,imageGeneration,dataApi,heartbeat,notification,cookies,env,context,types}`, `server/_core/systemRouter.ts`, `server/db.ts`, `server/storage.ts`, `server/auth.logout.test.ts`, `client/public/__manus__/`, `UastasiProject_POS_corregido (1).html`, `template.json`, `patches/` (y la entrada `pnpm.patchedDependencies` de `package.json`); reemplazar `server/routers.ts` por un router mínimo (`system.health`) con un `trpc.ts` mínimo sin OAuth; simplificar `client/src/main.tsx` (sin `startLogin`, sin `manus-cookie`, sin redirect OAuth) y eliminar `client/src/const.ts`; limpiar `shared/const.ts`/`shared/_core/errors.ts` (dejar `shared/types.ts` vacío hasta F0-03); limpiar `vite.config.ts` (quitar plugins Manus y `allowedHosts` Manus); dejar `server/_core/index.ts` con Express + Socket.io + estáticos + `/api/trpc` mínimo; `pnpm dev` compatible con Windows (`cross-env` como devDependency o `node --env-file`); `desktop/main.cjs` usa `uastasi-pos.local.db` | No quedan referencias a `manus`, `mysql2`, `oauth`, `storageProxy`; `pnpm check`, `pnpm test` (26 pruebas de POS), `pnpm build` verdes; `pnpm desktop:check` verde | `pnpm check && pnpm test && pnpm build && pnpm desktop:check` |
| **F0-02** | **Validar driver SQLite y empaquetado Windows (D-04)** | `scripts/check-sqlite.mjs`, `desktop/main.cjs`, `package.json`, `docs/reglas.md` §3.1/§13 | Ejecutar `node scripts/check-sqlite.mjs`; ejecutar `pnpm desktop:pack:win` en Windows; documentar resultado en `docs/estado-actual-codigo.md` §3.2 y en `docs/reglas.md` §13 (D-04); si `node:sqlite` falla en el paquete, cambiar a `better-sqlite3` en un ticket derivado | Decisión de driver registrada con evidencia (versión Node, resultado del instalador); `pnpm desktop:pack:win` genera NSIS sin error | `node scripts/check-sqlite.mjs` y `pnpm desktop:pack:win` (Windows) |
| **F0-03** | **Esqueleto `server/modules/` y `shared/`** | `docs/reglas.md` §4.1–§4.4, §0.1; `docs/modulo-configuracion.md` §5.3; `server/pos/store.ts` (solo cabecera de tipos) | Crear `server/modules/{configuracion,acceso,personal,catalogo,inventario,mesas,comandas,delivery,ventas,caja,auditoria,impresion,respaldos,reportes,tiempo-real}/{service.ts,repo.ts,events.ts,schema.ts}` con stubs tipados; crear `shared/{types,money,settings,feature-flags}.ts`; mover tipos canónicos a `shared/types.ts`; ampliar `vitest.config.ts` con `shared/**/*.test.ts` (hoy solo incluye `server/**`); crear test de arquitectura que prohíba importar `repo.ts` ajeno | `pnpm check` verde; test de fronteras pasa; `shared/money.ts` exporta `roundHalfUp`, `toCents`, `formatMoney` con tests | `pnpm test -- server/architecture.test.ts shared/money.test.ts && pnpm check` |
| **F0-04** | **Drizzle SQLite + cliente de base y transacciones** | `drizzle.config.ts`, `server/pos/store.ts` (`openDatabase`, `persist`), `docs/reglas.md` §5.1, `docs/esquema-v2.md` §0 | Cambiar `drizzle.config.ts` a `dialect: "sqlite"` con ruta local (`POS_DATA_FILE` o `data/uastasi-pos.local.db`); crear `server/db/client.ts` con `PRAGMA journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON` y helper `withTransaction(fn)` con `BEGIN IMMEDIATE`; adaptar `store.ts` a usar el cliente sin cambiar comportamiento | Tests existentes de `store` siguen verdes; test de transacción con rollback pasa; `pnpm db:push` ya no pide `DATABASE_URL` | `pnpm test -- server/pos/store.test.ts server/db/client.test.ts && pnpm check` |
| **F0-05** | **Middlewares transversales: guard, auditoría redactada e idempotencia** | `docs/reglas.md` §2, §5.1 (RN-DAT-04), §6.10 (RN-AUD-06), §5.5; `docs/modulo-configuracion.md` §9, §12 | Crear `server/middlewares/permissions.ts` (guard por rol), `audit.ts` (contexto actor/deviceId/ip + redacción de `pin`, `pin_hash`, `activation_code`, `token`), `idempotency.ts` (`processed_commands`); crear tabla `processed_commands` y `audit_log` v2; tests unitarios de redacción y replay | Test: replay mismo `commandId` devuelve resultado previo sin reejecutar; test: `pin`/`pin_hash`/token nunca aparecen en `audit_log`; test: rol sin permiso recibe `PERMISSION_DENIED` | `pnpm test -- server/middlewares && pnpm check` |
| **F0-06** | **Tiempo real: snapshot filtrado por rol y broadcast calculado una vez** | `server/pos/socketServer.ts`, `server/pos/store.ts` (`publicState`), `docs/reglas.md` §6.14, §8; `docs/esquema-v2.md` §4.3 | Crear `server/modules/tiempo-real/service.ts` con `buildSnapshot(role, employeeId)` y `broadcast(event, payload)`; filtrar `sales`/`shifts`/`cashMovements`/`audit`/`employees` para `kitchen`; añadir `state:request` → `state:snapshot`; mantener `pos:state` solo como compatibilidad temporal hasta F2; test de filtrado por rol | Test: socket `kitchen` autenticado no recibe `sales`, `shifts`, `cashMovements`, `audit`; snapshot se calcula una vez por broadcast (spy); estación sin PIN no recibe snapshot | `pnpm test -- server/pos/socketServer.test.ts server/modules/tiempo-real && pnpm check` |
| **F0-07** | **Configuración base: `settings`, `business_profile`, `feature_flags`** | `docs/modulo-configuracion.md` §6.1–§6.3, §8.1–§8.2; `docs/reglas.md` §6.11; `docs/esquema-v2.md` §1.1 | Crear tablas y repositorios de `settings`, `business_profile`, `feature_flags`; crear `shared/settings.ts` y `shared/feature-flags.ts` con Zod y defaults por perfil; migrar `business.name`, `tax.iva_rate`, `lanAddress`, `ticketDisclaimer` del blob a `settings`; seed de 4 perfiles y 7 flags × 4 perfiles | Test: defaults por perfil coinciden con `docs/reglas.md` §6.11; test: escritura inválida de `settings` revierte; `business.name` legible desde `settings` | `pnpm test -- server/modules/configuracion && pnpm check` |
| **F0-08** | **Shell de UI `Settings/` con 15 secciones (solo admin)** | `client/src/pages/Home.tsx` (navegación y permisos), `docs/modulo-configuracion.md` §7, §11; `client/src/components/ui/*` | Crear `client/src/pages/Settings/index.tsx` con navegación lateral de 4 bloques y 15 secciones (placeholders); ruta accesible solo para `admin`; quitar acceso admin de `Home.tsx` cuando exista la nueva página; teclado y foco visible | Test de render/navegación (o verificación manual documentada): admin ve 15 secciones; cajero/mesero/cocina no acceden; `pnpm build` verde | `pnpm check && pnpm build` |
| **F0-09** | **Cierre de F0** | `todo.md`, `docs/estado-actual-codigo.md`, `docs/plan-implementacion-ia.md` | Ejecutar suite completa; actualizar `todo.md`; registrar hallazgos y decisiones en `docs/estado-actual-codigo.md`; verificar que no quedan referencias a lastre | `pnpm check`, `pnpm test`, `pnpm build` verdes; `todo.md` sincronizado; cocina no recibe datos financieros | `pnpm check && pnpm test && pnpm build` |

---

## 2. Fase F1 — Impresión ESC/POS

**Objetivo de salida:** módulo `impresion` completo según `docs/modulo-impresion.md`: cola `print_jobs`, worker serializado por IP, plantillas, test print, `DLE EOT`, cajón, fallback. `P-06`, `P-18`, `P-25` verdes.

| ID | Ticket | Leer | Crear / modificar | Aceptación | Prueba |
|---|---|---|---|---|---|
| **F1-01** | **Esquema y repositorio de impresión** | `docs/modulo-impresion.md` §1–§2; `docs/modulo-configuracion.md` §6.3.3, §6.3.6; `docs/esquema-v2.md` §1.9 | Crear `server/modules/impresion/{schema,repo,service,events}.ts`; tablas `printers`, `printer_routes`, `print_jobs`; CRUD de impresoras/rutas en `configuracion/service.ts`; validaciones `MISSING_PRINTER`, `PRINTER_IN_USE`, único `is_default_fallback`; resolución de ruta por estación/categoría | Test: ruta primaria por estación; override por categoría; fallback en cascada; baja con rutas activas → `PRINTER_IN_USE`; llave compuesta de `print_jobs` | `pnpm test -- server/modules/impresion && pnpm check` |
| **F1-02** | **Encoder ESC/POS, codepages y comandos** | `docs/modulo-impresion.md` §4 | Crear `server/modules/impresion/escpos/{commands,codepage,encoder}.ts`; tests de bytes para init, `ESC t n`, alineación, negrita, doble alto/ancho, corte, pulso de cajón, `DLE EOT`; conversión Latin-1 con `ñ`/acentos/`¿¡` | Golden bytes exactos por comando; `PC858`→`19`, `CP850`→`2`, `WPC1252`→`16`; texto UTF-8 nunca se envía crudo | `pnpm test -- server/modules/impresion/escpos && pnpm check` |
| **F1-03** | **Worker serializado por IP con backoff y fallback** | `docs/modulo-impresion.md` §3; `docs/reglas.md` RN-IMP-02/05/08 | Crear `worker.ts` y `health.ts`; mutex por IP; recuperación de jobs `printing` huérfanos al arranque; backoff 5/15/60/300 s; `dead_letter` al 5.º fallo; fallback de un nivel con banner `⚠ FALLBACK`; caché de salud 30 s; eventos `print:jobUpdated`/`printer:statusChanged` | Test con socket TCP falso: dos jobs a la misma IP nunca abren dos sockets simultáneos; secuencia de backoff exacta; fallback crea job en impresora default; `DLE EOT` timeout no bloquea envío si TCP acepta | `pnpm test -- server/modules/impresion/worker.test.ts && pnpm check` |
| **F1-04** | **Plantillas de documentos (6)** | `docs/modulo-impresion.md` §6; `docs/reglas.md` RN-IMP-03/04/07/10/12/13 | Crear `templates/{orderDelta,voidTicket,expoTicket,saleTicket,deliveryTicket,testPrint}.ts` e `index.ts`; utilidades `center`, `leftRight`, `wrap`, `money`, `divider`; golden tests con 48 columnas, acentos y `ñ` | Golden strings de las 6 plantillas; comanda delta sin precios; ticket de venta con leyenda no fiscal; delivery con hora prometida y conteo de artículos; reimpresión marcada | `pnpm test -- server/modules/impresion/templates && pnpm check` |
| **F1-05** | **Integración transaccional en Comandas/Ventas/Caja** | `server/pos/store.ts` (`createOrder`, `updateOrderStatus`, `registerSale`, `checkoutTable`, `checkoutDelivery`), `docs/modulo-impresion.md` §2, §7 | Encolar `order_delta` por estación y `expo_ticket` (si `expo.enabled` y `settings.print.expo_always`) en la misma transacción de `createOrder`; `void_ticket` al cancelar; `sale_ticket`/`delivery_ticket` al cobrar; pulso de cajón si `payment_methods.opens_drawer=1` y pago en efectivo; idempotencia por `commandId` | Test: un `order:create` genera jobs de cocina/barra/expo en la misma transacción; replay no duplica; cobro en efectivo genera `sale_ticket` + pulso; cancelar genera `void_ticket` | `pnpm test -- server/modules/impresion/integration.test.ts && pnpm check` |
| **F1-06** | **tRPC de impresoras/rutas/cola + UI sección 7 + test print** | `docs/modulo-configuracion.md` §8.7, §9.5; `docs/modulo-impresion.md` §7; `client/src/pages/Settings/` | Implementar routers `printers` (list/create/update/deactivate/test/status, printerRoutes, printJobs.list/retry) con guard admin; UI de Configuración sección 7: CRUD impresoras, rutas, estado en vivo, cola, botón test print, reimpresión con confirmación; auditoría de reimpresión y apertura manual de cajón | Test tRPC: admin puede, cajero recibe `PERMISSION_DENIED`; test print offline devuelve `PRINTER_OFFLINE` sin colgar; reimpresión marca `REIMPRESIÓN / COPIA` y audita | `pnpm test -- server/trpc/routers/printers.test.ts && pnpm check` |
| **F1-07** | **Aceptación F1 y runbook de impresión** | `docs/modulo-impresion.md` §9; `docs/reglas.md` §10 | Tests de integración P-06, P-18, P-25; documentar operación (IP fija, 80 mm, codepage, fallback, dead letter) en `docs/modulo-impresion.md` §11 o `desktop/README.md` | P-06, P-18, P-25 verdes; `pnpm test` completo verde; `pnpm build` verde | `pnpm test && pnpm check && pnpm build` |

---

## 3. Fase F2 — Datos v2 y modularización

**Objetivo de salida:** esquema v2 completo, migración v1→v2 sin pérdida, dinero en centavos, idempotencia real, eventos incrementales, `store.ts` y `Home.tsx` partidos. `P-04`, `P-08`, `P-21`, `P-22`, `P-24` verdes.

| ID | Ticket | Leer | Crear / modificar | Aceptación | Prueba |
|---|---|---|---|---|---|
| **F2-01** | **DDL v2 completo, migraciones y vistas** | `docs/esquema-v2.md` §1–§2; `docs/reglas.md` §5.2 | Crear migración SQLite con todas las tablas, índices, checks y vistas `v_product_stock`/`v_table_status`; seed inicial canónico; runner de migraciones idempotente; Drizzle `schema.ts` por módulo | Base nueva arranca con seed completo; `PRAGMA foreign_keys=ON`; restricciones CHECK rechazan valores inválidos; vistas devuelven stock/estado derivados | `pnpm test -- server/db/migrations.test.ts && pnpm check` |
| **F2-02** | **Migración automática v1→v2 con respaldo y verificación** | `docs/esquema-v2.md` §3; `docs/modulo-configuracion.md` §6.5; `server/pos/store.ts` (`initialize`, `loadLegacyJson`, `createBackup`) | Implementar migrador `server/db/migrate-v1-v2.ts`; respaldo previo verificado; mapeos de perfiles/flags/tipos/centavos; verificación de totales; cuarentena del blob; `settings.migration.v2_completed_at`; rollback y `MIGRATION_FAILED`; test con blob real de prueba | Test: migración idempotente (segunda ejecución no hace nada); totales de ventas/stock/contadores coinciden; fallo de verificación hace rollback y conserva respaldo; estado corrupto va a cuarentena | `pnpm test -- server/db/migrate-v1-v2.test.ts && pnpm check` |
| **F2-03** | **Dinero en centavos y congelamiento por línea** | `shared/money.ts`, `docs/reglas.md` RN-DAT-01/02, D-03; `server/pos/store.ts` (`roundMoney`, `registerSale`, `createOrder`) | Usar `shared/money.ts` (half-up) en todo cálculo; convertir precios/costos a `*_cents`; congelar `unit_price_cents`, `unit_cost_cents`, `tax_rate_pct` en `order_items`; formatear solo en UI; quitar floats de dominio | Test: IVA 16 % sobre $270.00 = $43.20 exacto; cambio de IVA no altera venta histórica; redondeo half-up en casos .005; ningún `number` monetario en tablas v2 | `pnpm test -- shared/money.test.ts server/modules/ventas && pnpm check` |
| **F2-04** | **Módulos Catálogo, Inventario y Mesas** | `docs/reglas.md` §4, §6.1–§6.3; `docs/esquema-v2.md` §1.3–§1.4; `server/pos/store.ts` (`saveProduct`, `saveRecipe`, `adjustInventory`, `transferTable`) | Implementar `catalogo`, `inventario`, `mesas` con `service.ts`/`repo.ts`/`events.ts`; flags combinables `sellable`/`ingredient`; `track_stock`; `station_override`; precio 0 permitido; ledger `inventory_movements` con `resulting_stock`; stock derivado; estado de mesa derivado; transferencia solo a mesa libre | Test: producto combinado aparece en POS y descuenta insumos; `track_stock=0` no bloquea orden; cancelar devuelve stock exacto; transferencia a mesa ocupada falla; baja de mesa con comandas → `TABLE_HAS_OPEN_ORDERS` | `pnpm test -- server/modules/{catalogo,inventario,mesas} && pnpm check` |
| **F2-05** | **Módulos Comandas, Delivery, Ventas y Caja** | `docs/reglas.md` §6.4–§6.7; `docs/esquema-v2.md` §1.5–§1.7; `server/pos/store.ts` (`createOrder`, `updateOrderStatus`, `checkout*`, `registerSale`, `openShift`, `closeShift`) | Implementar `comandas`, `delivery`, `ventas`, `caja`; máquinas de estado; división por estación con `group_id`; `sale_id` en órdenes; `sale_payments`; corte por ventana de turno en centavos; `status_seq` en órdenes; `cancel_reason` obligatorio | Test: flujo mesa → cocina/barra → cobro mixto → corte; pago mixto que no suma → `INVALID_PAYMENT_SPLIT`; cancelar dos veces → `INVALID_ORDER_STATE`; venta fuera de turno no suma al esperado | `pnpm test -- server/modules/{comandas,delivery,ventas,caja} && pnpm check` |
| **F2-06** | **Módulos Personal, Configuración, Acceso, Auditoría, Respaldos y Reportes** | `docs/reglas.md` §4, §6.8–§6.12; `docs/modulo-configuracion.md` §6–§8; `server/pos/store.ts` | Implementar `personal` (empleados, PIN scrypt, asistencia con índice único abierto), `configuracion` (settings, perfiles, flags, impresoras, rutas), `acceso` (sesiones base), `auditoria` (append-only + redacción), `respaldos` (manual + restore invalida sesiones), `reportes` (solo lectura, utilidad aproximada) | Test: PIN nunca sale en listados; un solo fichaje abierto; restore invalida sesiones; auditoría redacta secretos; reportes no escriben; `buildReports` usa ventas/ledger | `pnpm test -- server/modules/{personal,configuracion,acceso,auditoria,respaldos,reportes} && pnpm check` |
| **F2-07** | **Idempotencia `commandId` en todos los comandos** | `docs/reglas.md` RT-05, RN-DAT-04; `server/middlewares/idempotency.ts`; `docs/esquema-v2.md` §1.8 | Aplicar `processed_commands` en todos los servicios de mutación (órdenes, cobros, caja, catálogo, configuración, impresión); devolver resultado serializado en replay; test de replay por cada flujo crítico | Test P-04: replay de `order:create`, `table:checkout`, `cash:close`, `product:save` no duplica venta, stock, movimiento ni job; resultado devuelto idéntico | `pnpm test -- server/modules/idempotency.test.ts && pnpm check` |
| **F2-08** | **Eventos incrementales por rol y snapshot** | `docs/reglas.md` §8; `docs/esquema-v2.md` §4; `server/pos/socketServer.ts` | Emitir eventos incrementales (`order:created`, `order:statusChanged`, `sale:completed`, `shift:closed`, `tables:updated`, `settings:updated`, etc.) desde `events.ts`/outbox; eliminar `pos:state` broadcast; `state:request` → `state:snapshot` filtrado; `seq` por pantalla | Test: cocina no recibe `sale:completed`/`shift:closed`/`audit:*`; cliente recibe `order:created` al crear orden; reconexión pide snapshot y no recibe estado completo por acciones ajenas | `pnpm test -- server/pos/socketServer.test.ts server/modules/tiempo-real && pnpm check` |
| **F2-09** | **Partir `Home.tsx` en vistas y quitar ticket HTML** | `client/src/pages/Home.tsx`, `client/src/lib/posSocket.ts`, `docs/reglas.md` RT-13/RT-15 | Crear `client/src/pages/{Pos,Tables,Kds,Delivery,Cash,Catalog,Inventory,Staff,Reports,Settings}/`; mover cálculos de dinero a presentación con `shared/money.ts` (sin lógica de negocio); eliminar `printOperationalTicket` y usar impresión del server; mover tipos a `shared/types.ts`; mantener navegación por rol | `Home.tsx` deja de contener vistas; no hay `window.print()`; `pnpm check` y `pnpm build` verdes; UI conserva flujos | `pnpm check && pnpm build` |
| **F2-10** | **Routers tRPC delgados + guard + auditoría** | `docs/modulo-configuracion.md` §9; `docs/esquema-v2.md` §5; `server/routers.ts` | Crear `server/trpc/routers/{settings,business,tables,employees,printers,delivery,payments,security,audit,reports,network,backups,catalog}.ts`; todos validan Zod, aplican guard y delegan a `service.ts`; `system.health`; eliminar `auth` OAuth; conectar `client/src/lib/trpc.ts` | Test: cada router delega (spy) y no importa `repo.ts` ajeno; guard por rol; mutaciones exigen `commandId`; `pnpm check` verde | `pnpm test -- server/trpc && pnpm check` |
| **F2-11** | **Aceptación F2** | `docs/reglas.md` §10; `docs/esquema-v2.md` §7 | Tests P-01, P-02, P-05, P-08, P-10, P-11, P-12, P-13, P-21, P-22, P-24; actualizar `todo.md` | Pruebas verdes; migración v1→v2 verificada; `pnpm test` completo verde | `pnpm test && pnpm check && pnpm build` |

---

## 4. Fase F3 — Endurecimiento

**Objetivo de salida:** sesiones persistidas con idle sin cerrar fichaje, KDS idempotente, fallback papel, respaldos automáticos, onboarding completo, auditoría retenida y exportable, Electron endurecido. `P-03`, `P-05`, `P-07`, `P-09`, `P-15..P-20`, `P-23`, `P-26..P-30` verdes.

| ID | Ticket | Leer | Crear / modificar | Aceptación | Prueba |
|---|---|---|---|---|---|
| **F3-01** | **Sesiones persistidas + idle timeout por rol** | `docs/reglas.md` RN-SES-02/03, RN-PER-02, D-02; `docs/modulo-configuracion.md` §6.4.3, §8.10; `server/pos/store.ts` (`authenticate`, `resume`, `logout`) | Persistir `sessions` (token hash, `last_seen_at`, `expires_at`, `idle_minutes`); defaults caja 10 (5–15), mesero 10, cocina 15, admin 10; job de expiración por inactividad; emitir `auth:expired` con `reason='idle'`; **no** cerrar `attendance` al expirar por idle; logout explícito/cierre de turno sí cierra fichaje | P-20: idle cierra sesión, fichaje sigue abierto, reauth no duplica fichaje; reinicio del server conserva sesiones; P-28 rate limit sigue activo | `pnpm test -- server/modules/acceso server/modules/personal && pnpm check` |
| **F3-02** | **KDS idempotente con `seq` watermark** | `docs/reglas.md` RN-KDS-06; `docs/esquema-v2.md` §4.2 (`kds:ack`) | Persistir el watermark por pantalla en `kds_acks(screen_id, last_seq)` (esquema-v2 §1.8); `orders.status_seq` marca el cambio de cada orden; `kds:ack` con `lastSeq`; reconexión pide snapshot + eventos desde `lastSeq`; no duplicar ni perder tickets | P-07: KDS reconecta y no duplica ni pierde tickets; ack repetido es idempotente | `pnpm test -- server/modules/comandas/kds.test.ts && pnpm check` |
| **F3-03** | **Fallback a papel cuando KDS cae** | `docs/reglas.md` RN-KDS-08; `docs/modulo-impresion.md` | Detectar estación KDS sin conexión (heartbeat/último ack > umbral configurable); al crear comanda, encolar `order_delta` en impresora de la estación si KDS no está conectado; evento/aviso a caja | Test: con KDS desconectado se encola comanda delta; con KDS conectado no se duplica impresión | `pnpm test -- server/modules/comandas/fallback.test.ts && pnpm check` |
| **F3-04** | **Respaldos automáticos y health check** | `docs/reglas.md` RN-BAK-01..04; `docs/modulo-configuracion.md` §8.14–§8.15 | Job cada 15 min (`wal_checkpoint(TRUNCATE)` + copia a `backups/`), respaldo al cierre de turno, copia diaria a `external_path` con advertencia/reintento; health check DB/cola/backups; `backup:completed`; restore atómico con rollback | P-27: archivo nuevo cada 15 min; P-19: restore invalida sesiones; health reporta backup >24 h como advertencia; restore fallido → `BACKUP_RESTORE_FAILED` sin perder datos | `pnpm test -- server/modules/respaldos && pnpm check` |
| **F3-05** | **Onboarding completo con bypass auditado "Solo KDS"** | `docs/modulo-configuracion.md` §8.3; `docs/reglas.md` RN-CFG-01/02/04 | Implementar checklist de 7 ítems con validaciones reales; bloquear POS/Caja/Inventario/Mesas hasta completar; `onboarding.enableNoPrinterMode` con motivo y auditoría; purga del PIN inicial; sección en modo consulta tras completar | P-15: instalación nueva bloqueada y liberada al completar test print o modo Solo KDS auditado; P-23: estación sin impresora bloquea guardar; P-29: desactivar estación con comandas → `STATION_IN_USE` | `pnpm test -- server/modules/configuracion/onboarding.test.ts && pnpm check` |
| **F3-06** | **Auditoría: retención ≥365, CSV y señales de fraude** | `docs/reglas.md` RN-AUD-01..06; `docs/modulo-configuracion.md` §8.12 | Retención configurable mínimo 365 días (`RETENTION_BELOW_MINIMUM`); exportación CSV filtrada sin secretos; consultas de señales de fraude (cancelaciones, diferencias de caja, ajustes); visor con filtros; archivo a `archive/` (puede quedar como job post-piloto) | P-26: retención <365 → error; P-30: CSV con actor/módulo/valores sin PIN/hash; auditoría append-only sin edición | `pnpm test -- server/modules/auditoria && pnpm check` |
| **F3-07** | **Endurecimiento Electron, HTTPS local y recuperación de energía** | `docs/reglas.md` RN-ELE-01..05, §11.2, §11.4; `desktop/main.cjs` | Single-instance lock, watchdog del server, `setWindowOpenHandler`, guardas de navegación, CSP `script-src 'self'`, sandbox, validación de `sender`; HTTPS local opcional con certificado autogenerado; pruebas de corte de energía (WAL/FULL) y reinicio | P-03: reinicio a mitad de turno conserva sesiones/cola/comandas; P-05: corte de energía sin corrupción; P-09: restore invalida sesiones; `pnpm desktop:check` verde | `pnpm test -- server/db/recovery.test.ts && pnpm desktop:check` |
| **F3-08** | **UI de perfil, feature flags y override La Recaída** | `docs/modulo-configuracion.md` §8.2; `docs/reglas.md` D-05, RN-CFG-03 | UI sección 2: selector de perfil, toggles heredados/override, indicador de coherencia, bloqueo por comandas; aplicar override `kitchen.enabled=true` + `bar.enabled=true` en perfil `bar`; eventos `profile:changed`/`featureFlags:updated` | P-16: bar con cocina activa imprime sin cambiar perfil; P-17: cambio de perfil con comandas → `PENDING_ORDERS_EXIST`; coherencia bloquea guardar sin impresora | `pnpm test -- server/modules/configuracion/profile.test.ts && pnpm check` |
| **F3-09** | **Aceptación F3** | `docs/reglas.md` §10; `docs/modulo-configuracion.md` §15 | Ejecutar P-03, P-05, P-07, P-09, P-15..P-20, P-23, P-26..P-30; actualizar `todo.md` | Todas las pruebas de F3 verdes; `pnpm test`, `pnpm check`, `pnpm build` verdes | `pnpm test && pnpm check && pnpm build` |

---

## 5. Fase F4 — Piloto La Recaída Bar

**Objetivo de salida:** operación real una semana en La Recaída Bar sin pérdida de comandas ni diferencias inexplicadas. CRUD de mesas simple (sin drag & drop), catálogo completo, delivery con zonas/fees, reportes CSV, Settings 15 secciones integrado, checklist de go-live.

| ID | Ticket | Leer | Crear / modificar | Aceptación | Prueba |
|---|---|---|---|---|---|
| **F4-01** | **CRUD simple de mesas y zonas** | `docs/modulo-configuracion.md` §8.4; `docs/esquema-v2.md` §1.4 | UI sección 4: CRUD de zonas y mesas (número, nombre, capacidad, posición X/Y simple), baja lógica con `TABLE_HAS_OPEN_ORDERS`, transferencia de mesa; sin drag & drop | P-24: baja con comanda abierta → error; alta/edición se refleja en ≤1 s vía `tables:updated`; sin editor visual | `pnpm test -- server/modules/mesas && pnpm check` |
| **F4-02** | **Catálogo completo en UI** | `docs/modulo-configuracion.md` §8.6; `docs/reglas.md` RN-CAT-01..04 | UI sección 6: categorías con estación, productos con flags combinables, `trackStock`, `stationOverride`, precio/costo en centavos, precio 0 con advertencia, recetas, ajuste de stock delegado a Inventario | P-22: producto combinado aparece en POS y descuenta insumos; P-23: estación sin impresora bloquea guardar; SKU duplicado → `CONFLICT` | `pnpm test -- server/modules/catalogo && pnpm check` |
| **F4-03** | **Delivery: zonas, fees, hora prometida y repartidores** | `docs/modulo-configuracion.md` §8.8; `docs/reglas.md` RN-DEL-01..06 | UI sección 8: CRUD de zonas con `fee_cents` y `promised_minutes` (solo admin); asignación de repartidor en operación; `deliveries.promised_at`; ticket delivery/pickup con hora prometida y conteo de artículos; fee antes de IVA | Fee de $50.00 antes de IVA en ticket; zona inactiva no aparece en POS; repartidor solo actualiza asignados; ticket delivery correcto | `pnpm test -- server/modules/delivery && pnpm check` |
| **F4-04** | **Reportes CSV y separación operativo/auditoría** | `docs/modulo-configuracion.md` §8.13; `docs/reglas.md` RN-REP-01..04 | UI sección 13: umbrales (25–35 %), exportación CSV; reportes operativos del turno para cajero; reportes de auditoría/fraude solo admin; etiqueta "utilidad aproximada" | Cajero ve reportes de su turno sin umbrales ni auditoría; admin exporta CSV; utilidad etiquetada como aproximada | `pnpm test -- server/modules/reportes && pnpm check` |
| **F4-05** | **Settings 15 secciones integradas + red/servidor + respaldos UI** | `docs/modulo-configuracion.md` §8.9–§8.15, §11 | Completar secciones 1, 3, 5, 7, 9, 10, 11, 12, 14, 15 con sus APIs tRPC; panel de red/estaciones/health; respaldos manuales/automáticos y restore con confirmación; accesibilidad teclado | Admin completa las 15 secciones; cajero solo lectura donde aplica; restore invalida sesiones; `pnpm build` verde | `pnpm test -- server/trpc && pnpm check && pnpm build` |
| **F4-06** | **Checklist de go-live y piloto La Recaída Bar** | `docs/reglas.md` §6.11, §10, §12; `docs/modulo-configuracion.md` §15; `docs/estado-actual-codigo.md` | Ejecutar checklist: perfil `bar` con override `kitchen.enabled=true` + `bar.enabled=true`, categorías→estaciones, IVA validado, test print por impresora, respaldos, personal entrenado; documentar runbook de operación y contingencia (Solo KDS, fallback papel, restore); medir una semana | P-16, P-17, P-29 verdes; una semana de operación sin pérdida de comandas ni diferencias inexplicables; acta de piloto | `pnpm test && pnpm check && pnpm build` + checklist manual firmado |

---

## 6. Matriz de cobertura de pruebas de aceptación

| Prueba | Ticket(s) |
|---|---|
| P-01 | F2-11 |
| P-02 | F2-11 |
| P-03 | F3-07, F3-09 |
| P-04 | F2-07, F2-11 |
| P-05 | F2-11, F3-07 |
| P-06 | F1-07 |
| P-07 | F3-02, F3-09 |
| P-08 | F2-04, F2-11 |
| P-09 | F3-04, F3-07 |
| P-10 | F2-11 |
| P-11 | F2-11 |
| P-12 | F2-05, F2-11 |
| P-13 | F2-11 |
| P-15 | F3-05, F3-09 |
| P-16 | F3-08, F4-06 |
| P-17 | F3-08, F4-06 |
| P-18 | F1-06, F1-07 |
| P-19 | F3-04, F3-09 |
| P-20 | F3-01, F3-09 |
| P-21 | F2-03, F2-11 |
| P-22 | F2-04, F2-11, F4-02 |
| P-23 | F3-05, F4-02 |
| P-24 | F2-04, F2-11, F4-01 |
| P-25 | F1-06, F1-07 |
| P-26 | F3-06, F3-09 |
| P-27 | F3-04, F3-09 |
| P-28 | F3-01, F3-09 |
| P-29 | F3-05, F4-06 |
| P-30 | F3-06, F3-09 |

---

## 7. Ticket #1 listo para ejecutar (siguiente sesión)

**F0-01 — Limpiar lastre de plantilla y fijar línea base.**

- **Leer:** `AGENTS.md`, `docs/estado-actual-codigo.md` §3 y §8, `package.json`, `server/_core/index.ts`, `server/routers.ts`, `vite.config.ts`, `drizzle.config.ts`, `shared/*`, `client/src/App.tsx`, `client/src/lib/trpc.ts`.
- **Hacer:**
  > La lista autoritativa de pasos es la fila **F0-01** de la tabla §1 (incluye limpieza de `client/src/main.tsx`, `client/src/const.ts`, `shared/const.ts`, `shared/_core/errors.ts` y `vite.config.ts`). Resumen:
  1. Quitar dependencias y archivos de plantilla listados en `docs/estado-actual-codigo.md` §8.
  2. Dejar `server/_core/index.ts` con Express + Socket.io + estáticos + `/api/trpc` mínimo (sin OAuth/storageProxy) y `server/routers.ts` con solo `system.health`.
  3. Limpiar `vite.config.ts` (sin plugins Manus ni `allowedHosts` Manus) y el cliente (`startLogin`, `manus-cookie`).
  4. Hacer `pnpm dev` compatible con Windows (`cross-env` o `node --env-file`).
  5. Cambiar `desktop/main.cjs` para usar `uastasi-pos.local.db` como `POS_DATA_FILE`.
  6. Mantener `server/pos/store.ts` y `socketServer.ts` funcionando sin cambios de dominio.
- **No hacer:** no crear aún `server/modules/`, no tocar el esquema SQLite, no migrar datos, no cambiar la UI funcional.
- **Aceptación:** `pnpm check`, `pnpm test` (las 26 pruebas de POS; se elimina la de `auth.logout`), `pnpm build` y `pnpm desktop:check` en verde; `grep` sin referencias a `manus`, `mysql2`, `oauth`, `storageProxy` en código productivo.
- **Prueba:** `pnpm check && pnpm test && pnpm build && pnpm desktop:check`.
