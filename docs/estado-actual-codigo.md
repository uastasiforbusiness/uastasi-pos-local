# Estado actual del código — Auditoría del 18 de diciembre de 2026

Este documento describe el código del repositorio. Las reglas objetivo están en [reglas.md](reglas.md) y [esquema-v2.md](esquema-v2.md). Los tickets abiertos están en [`todo.md`](../todo.md).

## 1. Resumen

El servidor local comparte una base SQLite entre la operación, la configuración y la cola de impresión. El esquema relacional v2 es la fuente de operación: POS, Inventario, Catálogo, Mesas y KDS leen de v2. El blob `pos_state` se conserva como espejo legacy para la migración v1→v2, el rollback y el transporte de snapshots incrementales; no se usa como fuente de catálogo, stock ni settings en las pantallas.

## 2. Módulos y puntos de entrada

| Área | Código activo | Qué falta |
|---|---|---|
| POS, comandas, mesas y reparto | `server/trpc/posOperational.ts` + `server/trpc/routers/pos.ts` (proyección del POS), `server/modules/{comandas,catalogo,inventario,mesas}/`, `server/pos/socketServer.ts`, `client/src/pages/{Pos,Tables,Kds,Delivery,Cash,Catalog,Inventory,Staff,Reports}/` y `client/src/pages/Home.tsx` (shell) | Lectura operativa de catálogo/stock/settings en v2 (F2-11 follow-up, §3.4). Pendiente: eliminar las escrituras legacy del store y el snapshot como transporte operativo, y cerrar F2-07 (idempotencia fuera de tRPC). |
| Catálogo, inventario, ventas, caja y personal | `LocalPosStore`. `shared/money.ts` aporta conversión y redondeo. | Los módulos `catalogo`, `inventario`, `ventas`, `caja` y `personal` aún no tienen servicios operativos propios. |
| Configuración | `server/modules/configuracion/` administra settings, perfiles, flags, impresoras y rutas. `client/src/pages/Settings/` organiza 15 secciones. Desde F3-08 la sección 2 (`perfil`) está conectada a `business.profile.state/validate/configure`, con overrides La Recaída y coherencia en servidor. Desde F4-02 la sección 6 (`catálogo`) está conectada por `useTrpcCatalogAdapter` con precios/costos en pesos y stock de solo lectura. Desde F4-01 la sección 4 (`mesas y zonas`) está conectada por `useTrpcTablesAdapter` con orden/activa de zonas, X/Y numéricos, bloqueo de zona con mesas activas y detalle de comandas al bloquear una baja. Desde F4-05 las 15 secciones tienen adaptadores tRPC reales: negocio, personal, delivery, pagos/cajón, seguridad/sesiones, caja, auditoría, reportes, red/health/estaciones y respaldos/restore. | Pendiente verificación manual en Windows/navegador (`docs/architecture-local.md` §2.1); F4-03 permanece abierto como ticket aunque sus endpoints ya alimentan Settings. |
| Acceso y auditoría | `server/modules/acceso/service.ts` define la matriz de roles. `server/middlewares/permissions.ts` aplica esa matriz. `server/modules/auditoria/` escribe `audit_log`. | El store conserva controles propios por rol y un historial de auditoría en el blob; desde F3-01 las sesiones se persisten en `sessions` (hash SHA-256, idle por rol) y el job emite `auth:expired`. |
| Reportes y respaldos | `server/modules/reportes/service.ts` calcula reportes read-only (turno, filtros, pagos, categorías, top productos, utilidad aproximada y CSV RFC 4180/BOM); `reports.sales/shift/admin` exponen reportes y umbrales que alimentan las señales de F3-06. `server/modules/respaldos/service.ts` crea/verifica/restaura respaldos atómicos, ejecuta el job automático cada 15 min (`auto-<timestamp>.db`), respaldos pre/post cierre de turno, copia diaria a `external_path` con reintentos y health de respaldos; `server/_core/index.ts` arranca el scheduler y emite `backup:completed`. | UI de respaldos integrada en F4-05 con motivo+RESTORE y revocación de sesiones; UI Reportes integrada en F4-04 con panel admin de fraude/auditoría; validar en navegador/Windows y copia a USB físico en el piloto. El respaldo periódico no es desactivable (RN-BAK-01). |
| Tiempo real | `server/pos/socketServer.ts` emite eventos incrementales por rol y `state:snapshot` bajo demanda; el cliente pide `state:request { lastSeq, screenId }` y aplica eventos desde el último `seq`. Desde F3-02 los eventos se persisten en `event_outbox`, `kds:ack` guarda el watermark por pantalla en `kds_acks` (idempotente) y la reconexión entrega snapshot + replay `seq > lastSeq` sin duplicar ni perder tickets. `pos:state` eliminado. Desde F3-03 la presencia KDS se registra con heartbeat/ack en `kds_acks` (`kds:heartbeat`, conexión de estación), el umbral `kds.offline_threshold_seconds` (default 90 s) dispara el fallback `order_delta` idempotente y el evento `kds:fallback_activated` con auditoría `station_id`; sin impresora se avisa `missing_printer` sin bloquear la comanda. | Validar reconexión y eventos incrementales en navegador/LAN real (checklist manual §2.1). |
| Impresión | `server/modules/impresion/` implementa la cola, el worker, el encoder, las plantillas y el estado de impresoras. | El ticket HTML y `window.print()` fueron eliminados de `Home.tsx`; las vistas delegan la impresión al servidor. Validar impresión física en el piloto Windows. |

## 3. Persistencia y migración

### 3.1 Esquema y runtime (F0-04, F2-01)

`drizzle.config.ts` usa el dialecto SQLite. `drizzle/schema.ts` define `pos_state`. El DDL relacional v2 se aplica desde `server/db/schema.ts`, no desde ese archivo de Drizzle.

`server/db/client.ts` comparte una conexión `node:sqlite`, usa el adaptador SQLite de Drizzle y configura WAL, `synchronous=FULL` y claves foráneas. El helper de escrituras abre las transacciones con `BEGIN IMMEDIATE`. El store guarda el estado legado y encola sus trabajos de impresión en la misma transacción.

### 3.2 Validación del driver (F0-02)

`node scripts/check-sqlite.mjs` pasó en Linux con Node 24.23.0. Esto no valida el driver dentro del instalador Windows. El empaquetado y la prueba de instalación limpia siguen pendientes (**F0-02 pendiente de entorno Windows**).

### 3.3 Migración v1→v2 y remigración (F2-02, F2-12)

- `server/db/migrations/v2Migration.ts` migra el blob elegible con respaldo previo y verificación de ventas, pagos, stock y contadores. Persiste el hash del payload migrado. La semilla de demostración no se migra por defecto.
- `system.health` expone el estado de migración. Si cambia el hash del blob después de migrar, el estado es `diverged`. El arranque no sobrescribe las tablas v2 para resolverlo.
- El ajuste aditivo compensa la diferencia entre el stock del blob y la suma del historial. Se deduplica por producto, tipo `adjustment` y motivo de conciliación, con ID determinista.
- `scripts/remigrate-v2.mjs` no escribe si coincide el hash ya migrado. Exige `--force` para `diverged` y `not_ready`. Antes de limpiar tablas, crea y verifica una copia `.bak`. La prueba automatizada verifica que repetir la operación no duplica stock ni pagos. Consulta el procedimiento en [esquema-v2.md §3.1](esquema-v2.md#31-protocolo-de-transición-divergencia-v1v2).

### 3.4 Fuente operativa v2 y siembra en activación (F2-11 follow-up, 19 dic 2026)

- `server/trpc/posOperational.ts` + `server/trpc/routers/pos.ts` (`pos.operational`) construyen la proyección del POS: productos vendibles con stock del ledger, categorías, flags del perfil, `tax.iva_rate` y el fee de la zona `dz-general`. Lee solo v2. `client/src/pages/Pos` consume ese procedimiento y ya no toma productos ni settings del snapshot legacy.
- `server/db/migrations/legacyBaseline.ts` siembra en v2, sólo si el blob es la instalación sin activar (`setupCompleted: false`) y las colecciones objetivo están vacías: categorías, productos (con recetas y movimientos de stock inicial), zonas y mesas. Es idempotente y corre en la misma transacción que la finalización del onboarding (`business.onboarding.complete` → `completeOnboardingWithLegacyBaseline`), antes de validar los pasos 4 y 5. No toca settings, personal ni pagos ya configurados.
- Pruebas: `server/trpc/posOperational.test.ts` (producto nuevo de Catálogo visible con su stock y ausente del blob) y `server/modules/acceptance-f2-legacy-baseline.test.ts` (fresco → completar onboarding → primera comanda en el mismo arranque).
- Límite: el blob sigue siendo el espejo legacy para migración/rollback y para el transporte de snapshots incrementales. Las escrituras del store legacy y F2-07 quedan como deuda. Las pantallas no deben leer `pos_state` para catálogo, stock ni settings.

## 4. Impresión (F1, F2-13)

Los routers `printers`, `printerRoutes` y `printJobs` dan acceso a la configuración y a la cola. El worker ESC/POS serializa los envíos por IP y reintenta los trabajos fallidos. El encoder contiene tablas de bytes para CP850, PC858 y WPC1252. Las pruebas comprueban acentos, `ñ` y el euro donde corresponde. `health.ts` valida los bits fijos de las respuestas DLE EOT antes de interpretar el estado. Las pruebas usan respuestas simuladas, no impresoras físicas en el piloto.

## 5. Transporte y escritorio (F2-14, F2-15)

- `server/routers.ts` monta `system.health` y los tres routers de impresión. En producción, los procedimientos protegidos resuelven el actor desde el token de sesión Bearer. Ignoran el actor inyectado y los headers de actor. El guard traduce `PERMISSION_DENIED` a `FORBIDDEN`.
- El navegador inicia sesión por PIN en HTTP y se conecta a Socket.io con el token. El servidor filtra las vistas por rol. Desde F3-01 la composición raíz (`authHttp`, `socketServer` y `LocalPosStore`) resuelve identidad contra `sessions` en SQLite: las sesiones sobreviven el reinicio, el idle por rol revoca con `revoked_reason='idle'` sin cerrar fichaje y el job emite `auth:expired { reason:'idle' }`.
- `desktop/main.cjs` inicia el servidor embebido en un `utilityProcess` hijo y abre la ventana de caja. Usa el bloqueo de instancia única y enfoca la primera ventana cuando recibe el evento de una segunda instancia. Desde F3-07 el watchdog reinicia el hijo si muere y muestra error fatal tras 3 reinicios fallidos; la ventana usa `sandbox:true`, `contextIsolation:true`, `nodeIntegration:false`, preload seguro, `setWindowOpenHandler`/guardas de navegación, validación de `senderFrame.url` en IPC y fuses de Electron. El servidor embebido falla si el puerto configurado está ocupado. Electron muestra un diálogo y sale.
- El cliente Socket.io genera `commandId` antes de enviar el comando. El middleware de idempotencia rechaza la reutilización con payload diferente cuando hay un hash registrado. Los routers de impresión lo usan. No todos los comandos operativos pasan por ese middleware.

## 6. Verificación

Línea base real medida el 18 dic 2026 en Linux (Node 24.23) al cerrar F3-09; F4-02 actualizó la línea base a 58 archivos / 562 pruebas, F4-01 a 59 archivos / 573 pruebas, F4-05 a 60 archivos / 591 pruebas, F4-04 a 61 archivos / 605 pruebas y F4-06 parte A a 62 archivos / 614 pruebas el 18 dic 2026; F2-11 follow-up sube la línea a 64 archivos / 622 pruebas el 19 dic 2026:

| Comando | Resultado en Linux |
|---|---|
| `pnpm check` (`tsc --noEmit`) | Verde |
| `pnpm test` (`vitest run`) | **64 archivos y 622 pruebas verdes**, duración **114.36 s** (19 dic 2026, F2-11 follow-up; incluye `server/trpc/posOperational.test.ts` y `server/modules/acceptance-f2-legacy-baseline.test.ts`). Línea base previa F4-06: 62 archivos / 614 pruebas, 50.83 s. |
| `./node_modules/.bin/vitest run server/modules/acceptance-f2.test.ts` | 11/11 verdes (1.74 s): P-01, P-02, P-05, P-08, P-10, P-11, P-12, P-13, P-21, P-22, P-24. |
| `pnpm build` (`vite build && esbuild`) | Verde (1927 módulos; Vite 4.24 s; `dist/index.js` 682.7 kB; aviso de chunk >500 kB, no bloqueante). |
| `pnpm exec vitest run --coverage` | Verde (F3-11, medido con 56 archivos / 545 pruebas): **88.39 % líneas** y **76.2 % ramas** en el conjunto crítico configurado en `vitest.config.ts` (`@vitest/coverage-v8@2.1.9`). |
| `pnpm exec vitest run server/modules/acceptance-f3.test.ts` | 2/2 verdes (2.51 s): P-07 KDS reconecta con watermark y P-28 rate limit de PIN. |
| `pnpm desktop:check` | Verde (`node --check desktop/main.cjs`, 18 dic 2026). |

### 6.1 Cobertura de módulos críticos (F3-11, 18 dic 2026)

**Decisión: opción A.** Se agregó `@vitest/coverage-v8@2.1.9` como devDependency (misma versión que Vitest 2.1.9; no entra a runtime ni al instalador) y se configuró el reporte `v8` en `vitest.config.ts` con `all: true`, reporter `text` + `json-summary` y `include` acotado a los módulos críticos. Motivo: permite medir cobertura real y repetible en CI sin instrumentación manual; las demás opciones no daban un porcentaje verificable o exigían parsear `NODE_V8_COVERAGE`. Consecuencia: `pnpm exec vitest run --coverage` deja el reporte en `coverage/` (ignorado por git).

| Módulo crítico | Cobertura de líneas | Cobertura de ramas | Archivos incluidos |
|---|---:|---:|---|
| **Pagos** | **92.75 %** (755/814) | 79.69 % | `server/modules/ventas/**`, `server/modules/caja/**` |
| **Stock** | **90.52 %** (363/401) | 73.56 % | `server/modules/inventario/**` |
| **Permisos** | **81.21 %** (268/330) | 85.57 % | `server/middlewares/permissions.ts`, `server/trpc/trpc.ts` |
| **Auth/socket** | **87.24 %** (1532/1756) | 73.36 % | `server/modules/acceso/**`, `server/pos/socketServer.ts`, `server/pos/socketSecurity.ts`, `server/pos/authHttp.ts` |

Ningún módulo crítico queda por debajo del 70 % de líneas; no se abrió ticket F3-12. Los archivos con menor cobertura son `server/trpc/trpc.ts` (78.39 % líneas) y `server/pos/socketServer.ts` (81.75 % líneas), ambos por encima del umbral.

## 7. Tabla de riesgos originales (F2)

| Riesgo | Estado | Evidencia | Ticket | Commit |
|---|---|---|---|---|
| Socket.io auth / CORS / payload 1 MB / headers actor | CERRADO | `grep -rn "origin: true"` → 0; middleware auth en handshake (`server/pos/socketServer.ts:146`); pruebas de `socketSecurity.test.ts` (handshake sin token), `bodyLimits.test.ts` (payload >1 MB → 413), `socketServer.test.ts` (rol por evento) | F2-14, F2-15 | 9e50fab, 9e50fab |
| Dinero flotante / centavos | CERRADO | `shared/money.ts` con `toCents`/`fromCents`/`roundHalfUp`/`formatMoney`; `server/pos/store.ts` persiste el blob `moneyVersion: 2` solo con campos `*Cents` enteros (ventas, pagos, productos, comandas, delivery, turnos, caja, tarifas y reportes); `order_items` congela `unit_price_cents`, `unit_cost_cents` y `tax_rate_pct`; el migrador v1→v2 convierte decimales históricos con `toCents` half-up y soporta el blob actual en centavos; la UI usa `formatMoney` y sin campos monetarios flotantes. Evidencia: `shared/money.test.ts`, `server/pos/store.test.ts`, `server/db/v2Migration.test.ts`, `server/modules/ventas/ventas.test.ts`, `pnpm test` 44 archivos / 406 pruebas verdes; grep de campos `total/subtotal/tax/cost: number` sin campos monetarios | F2-03, F2-16 | 95899b3, F2-16 |
| Lastre de plantilla Manus | CERRADO | `grep __manus__` / `template.json` sin imports en código; eliminado del lockfile | F0-01 | b56dea6 |
| Autorización por evento en socket | CERRADO | `SOCKET_EVENT_POLICY` en `server/pos/socketServer.ts:26` con roles por evento; `authorizeSocketEvent` valida rol, niega evento sin política y audita; pruebas `socketServer.test.ts` (kitchen denegado cash:open/product:save, cashier permitido order:create, headers forjados ignorados) | F2-15 | 9e50fab |
| Idempotencia `commandId` | PARCIAL | Middleware con hash de payload (`CONFLICT` auditado), `runMutation` en routers tRPC, router `printers` y replay de `createOrder` probado (P-01/P-11); los servicios modulares no se envuelven solos y los comandos Socket `order:create`/`table:checkout`/`cash:close`/`product:save` no pasan por `processed_commands` | F2-07 | pendiente |
| Cobertura de módulos críticos (pagos/stock/permisos) | CERRADO | F3-11 opción A: `@vitest/coverage-v8@2.1.9` en `vitest.config.ts`; Pagos 92.75 %, Stock 90.52 %, Permisos 81.21 %, Auth/socket 87.24 % de líneas (todas ≥70 %); `pnpm exec vitest run --coverage` verde con 56 archivos / 545 pruebas | F3-11 | ver `git log` F3-11 |

### 7.2 Riesgos cerrados en F3 (18 dic 2026)

| Riesgo de fase | Estado | Evidencia y prueba |
|---|---|---|
| Sesiones perdidas tras reinicio, idle que cerraba fichaje y PIN sin rate limit | CERRADO | Sesiones persistidas en SQLite, job de idle por rol sin cerrar fichaje, `PIN_RATE_LIMITED` por dispositivo/IP; `server/pos/store.test.ts` P-20, `server/modules/acceso/acceso.test.ts` P-20, `server/modules/acceptance-f3.test.ts` P-28; `server/db/recovery.test.ts` P-03 |
| KDS duplicaba o perdía tickets al reconectar | CERRADO | `event_outbox` con `seq`, `kds_acks` por pantalla y replay `seq > lastSeq`; `server/modules/comandas/kds.test.ts` y `server/modules/acceptance-f3.test.ts` P-07 |
| KDS/impresión sin fallback ante estación o impresora offline | CERRADO | Heartbeat KDS, fallback `order_delta` idempotente, cola con reintentos/backoff y fallback marcado; `server/modules/comandas/fallback.test.ts`, `server/modules/impresion/acceptance.test.ts` P-06/P-18 |
| Respaldos manuales, restore sin invalidar sesiones y corte de energía | CERRADO | Job automático cada 15 min, copia externa con reintentos, restore atómico que invalida sesiones y emite `auth:expired backup_restore`; `server/modules/respaldos/automatic.test.ts` P-19/P-27, `server/db/recovery.test.ts` P-05/P-09 |
| Onboarding incompleto y estaciones sin impresora | CERRADO | Checklist de 7 puntos, bloqueo `ONBOARDING_INCOMPLETE`, bypass Solo KDS auditado, purga de PIN inicial, `STATION_IN_USE` al desactivar con comandas; `server/modules/configuracion/onboarding.test.ts` P-15/P-23/P-29 |
| Auditoría con retención corta y CSV con secretos | CERRADO | Retención mínima 365 días (`RETENTION_BELOW_MINIMUM`), CSV con actor/módulo/valores y redacción de PIN/hash/token; `server/modules/auditoria/f3-06.test.ts` P-26/P-30 |
| Electron shell sin hardening y recuperación tras caída | CERRADO | Single-instance lock, watchdog, CSP, sandbox/preload, validación IPC, fuses, HTTPS local opcional y pruebas de reinicio/corte; `server/desktopHardening.test.ts`, `server/_core/httpsLocal.test.ts`, `server/_core/securityHeaders.test.ts`, `server/db/recovery.test.ts` P-03/P-05/P-09 (manual Windows pendiente en §2.1 de `architecture-local.md`) |
| Perfil `bar` con cocina y cambio de perfil con comandas | CERRADO | Override `kitchen.enabled=true` con impresión en cocina/barra, `PENDING_ORDERS_EXIST` con comandas abiertas, eventos de perfil/flags; `server/modules/configuracion/profile.test.ts` P-16/P-17 |
| Automatización de escritorio/navegador y cobertura medible | CERRADO | F3-10 opción B (`server/e2e/desktopRuntime.test.ts`: doble proceso, puerto estricto y reconexión Socket.io) y F3-11 opción A (`@vitest/coverage-v8@2.1.9`, todos los módulos críticos ≥70 % de líneas) |

## 7.1 Riesgos abiertos (deuda)

- **Datos:** los cambios del store aún pueden dejar v2 desactualizado. El dinero del blob y la UI ya se persiste y consume en centavos enteros (`moneyVersion: 2`, F2-16). La idempotencia no cubre todos los comandos críticos (F2-07 parcial; ver §9).
- **Sesiones tras reinicio:** `LocalPosStore`/`authHttp`/`socketServer` usan `sessions` en SQLite desde F3-01; los tokens activos sobreviven reapertura del servidor (F3-01, P-20/P-28 verdes).
- **Cobros:** CERRADO en F2-17. El cobro valida desglose exacto, métodos activos, importes positivos y efectivo entregado ≥ asignado antes de mutar orden, delivery, venta, stock o caja; persiste `cash_assigned_cents` y `cash_tendered_cents` en `sales` y expone el vuelto en centavos. El checkout legado ya no marca la orden como pagada antes de validar. Pendiente menor: la UI de cobro aún no captura el efectivo entregado (el ingreso tRPC quedó congelado en F2-17; el dominio acepta `cashTenderedCents`).
- **Permisos de caja:** CERRADO en F2-18. `RN-CAJ-07`: solo el titular del turno (`shifts.opened_by`) puede cerrarlo; otro cajero recibe `SHIFT_NOT_OWNER` (`FORBIDDEN`); Admin puede cerrar uno ajeno con auditoría `close_foreign`; un turno legacy sin titular solo lo cierra Admin. Aplicado en `caja/service.ts`, `LocalPosStore.closeShift` y el guard `canCloseShift` de `middlewares/permissions.ts`.
- **Windows:** queda por confirmar el instalador, el foco de la ventana, el diálogo nativo de puerto ocupado y la reconexión desde un navegador real. Consulta [el checklist operativo](architecture-local.md#21-checklist-manual-f2-14f2-15-electron-puerto-y-red).

## 8. Higiene de plantilla (F0-01)

No hay plugins ni archivos de plantilla Manus en el código productivo. El manifiesto y el lockfile excluyen el driver MySQL opcional de Drizzle de la resolución. El grep aún encuentra la exclusión, los metadatos del peer opcional en el lockfile y menciones históricas en el plan y las reglas. No son imports ni dependencias instaladas.

## 9. F2 cerrada (18 dic 2026)

F2 — Datos v2 y modularización queda cerrada con la aceptación de F2-11 y deuda documentada. No se cambió lógica de negocio en el cierre: solo se añadió `server/modules/acceptance-f2.test.ts` (11 escenarios) y documentación.

Seguimiento F2-11 (19 dic 2026): se cerró la lectura operativa del POS en v2 y la siembra del baseline en la activación (§3.4), con dos pruebas nuevas. Queda como deuda la eliminación de las escrituras legacy del store y del snapshot como transporte operativo, y F2-07.

**Evidencia:** `pnpm check` verde; `pnpm test` 45 archivos / 438 pruebas verdes (28.22 s); `pnpm build` verde; `./node_modules/.bin/vitest run server/modules/acceptance-f2.test.ts` 11/11 verdes (1.74 s). `todo.md` y `docs/plan-implementacion-ia.md` sincronizados: F2-11 `[x]`; F2-01..F2-06, F2-08..F2-18 `[x]`; F2-07 queda `[ ]` parcial con nota justificada.

| Prueba F2-11 (etiqueta del ticket) | Cubre | Resultado |
|---|---|---|
| P-01 | Dos terminales crean la misma orden con `commandId` distinto → sin duplicación | Verde |
| P-02 | Reapertura del `.db` conserva sesión (`sessions`), turno, comanda y cola de impresión | Verde (módulos/SQLite) |
| P-05 | Corte de energía durante escritura: WAL + `synchronous=FULL`, `integrity_check=ok` en copia en caliente | Verde |
| P-08 | Catálogo con flags combinables, `trackStock` y precio 0 (`PRICE_ZERO`) | Verde |
| P-10 | Migración v1→v2 conserva totales exactos, pagos, stock, ítems y contadores | Verde |
| P-11 | Replay del mismo `commandId` no duplica comanda ni stock | Verde |
| P-12 | Mesa → cocina/barra → cobro mixto → corte con diferencia 0 | Verde |
| P-13 | Sin broadcast `pos:state`; eventos incrementales y snapshot filtrados por rol | Verde |
| P-21 | IVA 16 % sobre 270.00 = 43.20 exacto; cambio de IVA no altera venta histórica | Verde |
| P-22 | Producto combinado `sellable+ingredient` descuenta insumos de su receta | Verde |
| P-24 | Transferencia a mesa ocupada y baja de mesa con comanda abierta fallan (`TABLE_HAS_OPEN_ORDERS`) | Verde |

> Nota de mapeo: las etiquetas de este listado son las del ticket F2-11 y difieren de la numeración canónica de `docs/reglas.md` §10 (p. ej. el reinicio del server es P-03 canónico y el replay es P-04). Las pruebas ejecutan el criterio descrito en el ticket.

**Deuda abierta que no bloquea F2:**

- **F2-07 parcial:** la idempotencia cubre middleware, routers tRPC (`runMutation`) y `printers`, y hay replay de `createOrder`; falta envolver servicios modulares y comandos Socket `order:create`/`table:checkout`/`cash:close`/`product:save`. No se marcó `[x]` sin evidencia.
- **F3-01 (P-02/P-03 canónico):** cerrado; `LocalPosStore`/`authHttp`/`socketServer` usan `sessions` persistidas, idle por rol y job `auth:expired` (ver `todo.md`). La ruta tRPC `cash.close` (módulo Caja) aún no llama al cierre de sesiones/fichaje del store; el flujo de UI por Socket.io `cash:close` sí lo hace. Verificación manual pendiente en `docs/architecture-local.md` §2.1.
- **F3-02 (P-07):** cerrado; `kds_acks` persiste watermark por pantalla, `kds:ack` es idempotente (repetido/menor no-op), `orders.status_seq` marca cambios de estado, `event_outbox` guarda eventos con `seq` global y `state:request` entrega snapshot + replay `seq > lastSeq` filtrado por rol/estación; 11 pruebas en `server/modules/comandas/kds.test.ts` verdes.
- **F3-03 (RN-KDS-08):** cerrado; presencia KDS por sockets activos + heartbeat/ack en `kds_acks.updated_at`, umbral configurable `kds.offline_threshold_seconds` (default 90 s), fallback `order_delta` idempotente vía `impresion/service.ts` en rutas v2 y legacy, evento `kds:fallback_activated` solo Caja/Admin, auditoría con `station_id` y comportamiento `missing_printer` sin bloquear la comanda; 7 pruebas en `server/modules/comandas/fallback.test.ts` verdes. Verificación visual del toast de Caja pendiente en navegador.
- **F3-04 (RN-BAK-01/02/03):** cerrado; job automático cada `backups.interval_minutes` (default 15 min) con `wal_checkpoint(TRUNCATE)` + copia verificada `backups/auto-<timestamp>.db`, reintentos con backoff y ejecución de pendiente al arrancar; respaldos `pre-close-<shift_id>.db`/`post-close-<shift_id>.db` al cerrar turno (ruta tRPC y legacy); copia diaria atómica a `external_path` con advertencia/reintento; health reporta DB/cola/migración v2/respaldos y advertencias >24 h; restore preserva `<db>.bak`, revierte ante fallo y emite `restore:completed`; 14 pruebas en `server/modules/respaldos/automatic.test.ts` verdes.
- **F3-05 (onboarding, P-15/P-23/P-29):** cerrado; checklist de 7 ítems con validaciones reales, bloqueo `ONBOARDING_INCOMPLETE` en POS/Caja/Inventario/Mesas, bypass "Solo KDS" con motivo y auditoría `onboarding_bypass`, purga del PIN inicial al completar o cambiar PIN, modo consulta tras completar, evento `onboarding:completed`, y validaciones P-23/P-29 en `configuracion/service.ts`; adaptador UI `useTrpcOnboardingAdapter` conectado a `business.onboarding.*`; 14 pruebas en `server/modules/configuracion/onboarding.test.ts` verdes.
- **F3-06 (auditoría, P-26/P-30):** cerrado; retención `security.audit_retention_days` ≥365 con `RETENTION_BELOW_MINIMUM`, exportación CSV `audit.exportCsv` redactada sin secretos, visor `audit.list` filtrado/paginado, señales de fraude `audit.fraudSignals` sobre `audit_log` con `entryIds` y estructura `archive/audit-YYYYMM.jsonl` (job F3-06b post-piloto); 13 pruebas en `server/modules/auditoria/f3-06.test.ts` verdes.
- **F3-07 (Electron, HTTPS local y recuperación de energía, P-03/P-05/P-09):** cerrado en Linux headless; `desktop/main.cjs` con watchdog en `utilityProcess`, CSP estricta, sandbox/preload seguro, guardas de ventana/navegación, validación de sender IPC y fuses; `settings.https.enabled` (default `false`) con certificado autofirmado SAN y fallback HTTP con warning; 3 pruebas en `server/db/recovery.test.ts` (SIGKILL con transacción abierta, reinicio real de servidor y restore invalida sesiones), 6 en `httpsLocal.test.ts`, 3 en `securityHeaders.test.ts` y 7 en `desktopHardening.test.ts`. Verificación manual en Windows pendiente según `docs/architecture-local.md` §2.1.
- **F3-08 (perfil y feature flags, P-16/P-17):** cerrado; UI sección 2 conectada a `business.profile.state/validate/configure`, override La Recaída `bar` (`kitchen.enabled=true` override + `bar.enabled=true` heredado), coherencia bloquea sin impresora y con comandas pendientes `PENDING_ORDERS_EXIST`, runtime redirige estaciones y controla `expo_ticket`, eventos `profile:changed`/`featureFlags:updated` con `from/to/actor_id` y `flags_diff/actor_id` por Socket.io a Admin/Caja/Mesero/Cocina; 11 pruebas en `server/modules/configuracion/profile.test.ts` verdes. Verificación visual de la UI pendiente en navegador.
- **F2-17 (menor):** la UI de cobro aún no captura el efectivo entregado; el dominio sí acepta `cashTenderedCents`.
- **F3-11:** cerrado con `@vitest/coverage-v8@2.1.9` (devDependency) y reporte `v8` en `vitest.config.ts`; cobertura de líneas por módulo crítico en §6.1, todos ≥70 %.
- **F0-02:** driver/empaquetado pendiente de entorno Windows; `node scripts/check-sqlite.mjs` verde en Linux.


## 10. F3 cerrada (18 dic 2026)

F3 — Endurecimiento queda cerrada con la aceptación F3-09. No se cambió lógica de negocio en el cierre: se añadió `server/modules/acceptance-f3.test.ts` (2 pruebas que etiquetan P-07 y P-28) y se actualizó la documentación. F3-01..F3-08 ya estaban cerrados; F3-10 cerró con la opción B (automatización Node/Socket.io sin Electron real) y F3-11 con la opción A (cobertura `v8` con `@vitest/coverage-v8@2.1.9`).

**Línea base final de F3 (Linux, Node 24.23, 18 dic 2026):** `pnpm check` verde; `pnpm test` **57 archivos / 547 pruebas verdes** en **42.96 s**; `pnpm build` verde (1922 módulos, Vite 3.69 s, `dist/index.js` 622.8 kB); `pnpm desktop:check` verde; `pnpm exec vitest run --coverage` verde en F3-11 con 88.39 % de líneas en el conjunto crítico.

| Prueba | Resultado | Evidencia principal |
|---|---|---|
| P-03 | Verde | `server/db/recovery.test.ts`: reinicio con `SIGKILL` conserva sesiones, turno, comanda y cola |
| P-05 | Verde | `server/db/recovery.test.ts` y `server/modules/acceptance-f2.test.ts`: WAL + `synchronous=FULL` sin corrupción |
| P-07 | Verde | `server/modules/acceptance-f3.test.ts` y `server/modules/comandas/kds.test.ts`: reconexión con watermark, sin duplicar ni perder tickets |
| P-09 | Verde | `server/db/recovery.test.ts`: restore invalida sesiones persistidas y exige relogin |
| P-15 | Verde | `server/modules/configuracion/onboarding.test.ts`: bloqueo inicial y liberación con test print o Solo KDS auditado |
| P-16 | Verde | `server/modules/configuracion/profile.test.ts`: perfil `bar` con cocina imprime sin cambiar de perfil |
| P-17 | Verde | `server/modules/configuracion/profile.test.ts`: cambio con comandas devuelve `PENDING_ORDERS_EXIST` |
| P-18 | Verde | `server/modules/impresion/acceptance.test.ts`: test print online <3 s / offline `PRINTER_OFFLINE`; cola offline en P-06 |
| P-19 | Verde | `server/modules/respaldos/automatic.test.ts`: restore invalida sesiones y emite `auth:expired backup_restore` |
| P-20 | Verde | `server/pos/store.test.ts` y `server/modules/acceso/acceso.test.ts`: idle cierra sesión, fichaje sigue abierto y reauth no duplica |
| P-23 | Verde | `server/modules/configuracion/onboarding.test.ts`: estación activa sin impresora bloquea guardar salvo Solo KDS |
| P-26 | Verde | `server/modules/auditoria/f3-06.test.ts`: retención <365 devuelve `RETENTION_BELOW_MINIMUM` |
| P-27 | Verde | `server/modules/respaldos/automatic.test.ts`: job crea archivo nuevo cada 15 min |
| P-28 | Verde | `server/modules/acceptance-f3.test.ts` y `server/pos/authHttp.test.ts`: rate limit de PIN activo (`PIN_RATE_LIMITED`) |
| P-29 | Verde | `server/modules/configuracion/onboarding.test.ts`: desactivar estación con comandas devuelve `STATION_IN_USE` |
| P-30 | Verde | `server/modules/auditoria/f3-06.test.ts`: CSV con actor/módulo/valores sin PIN ni hash |

**Deuda fuera de la aceptación automática:** siguen pendientes las comprobaciones manuales en Windows/Electron/navegador real documentadas en `docs/architecture-local.md` §2.1 (foco de ventana, diálogo nativo, corte de energía físico, test print físico, UI de perfil/onboarding/respaldos); F2-07 sigue parcial y F0-02 espera entorno Windows. No se abrió ningún ticket F3-12+. Observación de ejecución: en la primera corrida completa, `server/modules/auditoria/service.test.ts` falló por un falso positivo aleatorio (un UUID generado al azar contenía la subcadena `"1234"`); la repetición completa pasó 57/547 sin cambios de código.

## 11. Configuración del piloto La Recaída Bar (F4-06)

Esta sección documenta la configuración objetivo del piloto sin crear datos de producción. La evidencia automática vive en `server/modules/f4-06-go-live.test.ts` y en las pruebas de aceptación citadas; el procedimiento operativo está en `docs/runbook-piloto.md` y el acta en `docs/piloto-recaida.md` §Acta.

| Elemento | Configuración verificada / objetivo | Evidencia |
|---|---|---|
| Perfil `bar` | Existe en `business_profile` y `feature_flags`. El seed de F3-08 crea `bar` con `kitchen.enabled=true` (`is_override=1`, default del perfil `false`) y `bar.enabled=true` (`is_override=0`, default `true`). El perfil activo de instalación nueva sigue siendo `restaurante`; el admin activa `bar` en Settings. El override no cambia por sí solo el perfil activo (`RN-CFG-03`, D-05). | `server/modules/configuracion/profile.test.ts` P-16; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| Categorías → estaciones | Ejemplo de referencia: **Bebidas** → estación `bar` (barra) y **Alimentos** → estación `kitchen` (cocina). Los productos heredan la estación de su categoría (`stationOverride` la sustituye si existe) y una comanda mixta genera un pedido por estación con su job `order_delta`. Solo es ejemplo de prueba en memoria; no se crean categorías ni productos de producción. | `server/modules/f4-06-go-live.test.ts`; `server/modules/catalogo/f4-02.test.ts` |
| IVA | `settings.tax.iva_rate=16` (default del schema). Sobre $270.00: IVA 16 % = **$43.20 exacto** (4320 centavos) y total $313.20; la tasa se congela por línea y un cambio posterior a 8 % no altera ventas históricas. | `server/modules/acceptance-f2.test.ts` P-21; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| Impresoras y test print | Procedimiento manual por impresora en `docs/runbook-piloto.md` §4.1 y `docs/runbook-impresion.md` §5.2: IP fija, TCP:9100, **Settings → 7. Impresoras y ruteo → Probar**, ticket `** TEST DE IMPRESORA **` en menos de 3 s y `PRINTER_OFFLINE` en menos de 3 s si está apagada. La verificación física queda pendiente del operador en el hardware real. | Documentado; sin ejecución de hardware por el agente |
| Respaldos | `backups.interval_minutes=15`, respaldo periódico **siempre activo** (`RN-BAK-01`/`ESP-CFG-94`, no desactivable) y `backups.close_of_shift=true` por defecto; el scheduler arranca en `server/_core/index.ts` y genera `backups/auto-<timestamp>.db` verificado. `backups.external_path` tiene default `null`: sin ruta externa, los respaldos quedan dentro del equipo en la carpeta local `backups/`. Para el piloto se configura un USB o segundo disco en Settings o se copia el respaldo diario a USB. | `server/modules/respaldos/automatic.test.ts` P-27; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| Onboarding / personal | El entrenamiento del personal no es técnico: queda pendiente de ejecución y firma del operador en el acta. El runbook cubre turnos, KDS, impresoras, respaldos, arranque y reportes. | `docs/runbook-piloto.md`; `docs/piloto-recaida.md` |

**Pendientes manuales del operador (no verificables por el agente):** test print en cada impresora física, configurar/confirmar `external_path` en el equipo piloto, capacitación del personal y la semana de operación con firma del acta. El detalle está en `docs/piloto-recaida.md` y el checklist manual en `docs/architecture-local.md` §2.1.
