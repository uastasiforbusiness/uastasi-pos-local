# Project TODO — Checklist vivo

> Sincronizado con `docs/plan-implementacion-ia.md`. Marca `[x]` solo cuando la prueba del ticket pasó. No agregues tareas aquí sin su ticket en el plan.

## F0 — Higiene y fronteras

- [x] **F0-01** Limpiar lastre de plantilla y fijar línea base (Ticket #1) — `pnpm check && pnpm test && pnpm build && pnpm desktop:check` ✅ 17 dic 2026: `tsc` verde, 26 pruebas, build y `desktop:check` verdes
- [ ] **F0-02** Validar driver SQLite y empaquetado Windows (D-04) — `node scripts/check-sqlite.mjs` + `pnpm desktop:pack:win` — pendiente de `pnpm desktop:pack:win` en Windows y del registro de la decisión en `docs/estado-actual-codigo.md` §3.2 / `docs/reglas.md` §13
- [x] **F0-03** Esqueleto `server/modules/` y `shared/{types,money,settings,feature-flags}.ts` + test de fronteras — `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `tsc` verde; `vitest` 12 archivos / 165 pruebas verdes (incluye 79 de `shared/` y 5 de `server/architecture.test.ts`); 15 módulos con `{service,repo,events,schema}.ts`; `shared/types.ts` con tipos canónicos
- [x] **F0-04** Drizzle SQLite + cliente de base y transacciones (`BEGIN IMMEDIATE`, WAL, `synchronous=FULL`) — `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `tsc` verde; `vitest` 13 archivos / 171 pruebas verdes; `server/db/client.ts` configura WAL/FULL/foreign_keys/busy_timeout, `withTransaction` con `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK` y Drizzle sqlite-proxy; `store.ts` usa el cliente compartido; `drizzle.config.ts` y `drizzle/schema.ts` pasan a SQLite sin `DATABASE_URL`; se eliminaron los artefactos MySQL de `drizzle/` (no se ejecutó `pnpm db:push` en el repo)
- [x] **F0-05** Middlewares guard, auditoría con redacción de secretos e idempotencia (`processed_commands`) ✅ 17 dic 2026: `tsc` verde; suite completa 17 archivos / 204 pruebas verdes
- [x] **F0-06** Tiempo real: snapshot filtrado por rol y broadcast calculado una vez ✅ 17 dic 2026: `tsc` verde; suite completa 17 archivos / 204 pruebas verdes
- [x] **F0-07** Configuración base: `settings`, `business_profile`, `feature_flags` + defaults por perfil ✅ 17 dic 2026: `tsc` verde; suite completa 17 archivos / 204 pruebas verdes
- [x] **F0-08** Shell de UI `Settings/` con 15 secciones (solo admin) ✅ 17 dic 2026: `SettingsPage` montado en `Home.tsx` solo para admin; `tsc` y `vite build` verdes
- [x] **F0-09** Cierre de F0: suite completa verde y `todo.md` actualizado ✅ 17 dic 2026: `tsc --noEmit` verde, `vitest run` 17 archivos / 204 pruebas verdes, `vite build` verde, `node --check desktop/main.cjs` OK, `node scripts/check-sqlite.mjs` OK

## F1 — Impresión ESC/POS

- [x] **F1-01** Esquema y repositorio de impresión (`printers`, `printer_routes`, `print_jobs`) y resolución de ruteo ✅ 17 dic 2026: DDL `printers`/`printer_routes` en `configuracion` integrado a `applyCoreSchema`; CRUD con auditoría, `is_default_fallback` atómico y `PRINTER_IN_USE` (ESP-CFG-65); ruteo categoría → estación → fallback global con `station_override`; `PrinterRegistry` SQLite en `impresion/service.ts`; 9 pruebas nuevas (suite 18 archivos / 213 pruebas)
- [x] **F1-02** Encoder ESC/POS, codepages (`PC858`/`CP850`/`WPC1252`) y comandos + tests de bytes ✅ 17 dic 2026: `server/modules/impresion/escpos/` con 11 pruebas de bytes (golden por comando, `PC858→19`/`CP850→2`/`WPC1252→16`, Latin-1 nunca UTF-8)
- [x] **F1-03** Worker serializado por IP, backoff 5/15/60/300 s, `dead_letter` y fallback de un nivel ✅ 17 dic 2026: `worker.ts` + `health.ts` con 8 + 9 pruebas; secuencia exacta de backoff verificada; fallback único con banner `⚠ FALLBACK` (bytes `! FALLBACK` por codepage) y payload original verificado end-to-end; sin fallback de fallback
- [x] **F1-04** Plantillas: comanda delta, anulación, expo, venta, delivery/pickup y test print + golden tests ✅ 17 dic 2026: `server/modules/impresion/templates/` con 15 golden tests (6 plantillas, comanda sin precios, leyenda no fiscal, delivery con hora prometida y conteo, reimpresión marcada)
- [x] **F1-05** Integración transaccional en Comandas/Ventas/Caja (jobs + pulso de cajón) y eventos ✅ 17 dic 2026: `store.ts` encola `order_delta`/`expo_ticket`/`void_ticket`/`sale_ticket`/`delivery_ticket` en la transacción y pulso de cajón en efectivo; pruebas de `store.test.ts` (5 de impresión) y suite completa verdes (20 archivos / 232 pruebas)
- [x] **F1-06** tRPC de impresoras/rutas/cola + UI Settings sección 7 + test print y reimpresión auditada ✅ 17 dic 2026: routers `printers`/`printerRoutes`/`printJobs` con guard admin e idempotencia; UI `PrintersSectionConnected` sección 7; `server/trpc/routers/printers.test.ts` (6 pruebas) y `client/src/pages/Settings/` verificados; suite completa verde (20 archivos / 232 pruebas)
- [x] **F1-07** Aceptación F1: P-06, P-18, P-25 + runbook de impresión ✅ 17 dic 2026: `LocalPosStore`, tRPC y `printRuntime` comparten conexión SQLite/eventos (worker de fondo arranca en servidor); `server/modules/impresion/acceptance.test.ts` (5 pruebas: P-06 reconexión, P-06 fallback, P-18 online/offline, P-25 reimpresión auditada y runtime compartido) verde; `docs/runbook-impresion.md` creado; `tsc --noEmit`, `vitest run` (20 archivos / 232 pruebas), `vite build`, `node --check desktop/main.cjs` y `node scripts/check-sqlite.mjs` verdes

## F2 — Datos v2 y modularización

- [x] **F2-01** DDL v2 completo, migraciones, seed y vistas derivadas (`v_product_stock`, `v_table_status`) ✅ 17 dic 2026: `server/db/schema.ts` con DDL normativo de todas las tablas v2 restantes, CHECK, índices únicos y vistas; `applyCoreSchema` compone Configuración, Auditoría, idempotencia, Impresión y esquema v2 de forma idempotente; `server/db/schema.test.ts` (4 pruebas: creación limpia/FKs, CHECK e índices parciales, stock derivado y estado de mesa derivado) verde; `tsc --noEmit` y suite completa verdes (21 archivos / 236 pruebas)
- [x] **F2-02** Migración automática e idempotente v1→v2 con respaldo previo, verificación de totales y cuarentena ✅ 17 dic 2026: migrador en `server/db/migrations/v2Migration.ts` (detección de `pos_state`, respaldo verificado `backups/pre-migration-*.db`, transacción atómica con mapeo a tablas v2, verificación de ventas/comandas/stock/contadores, rollback + restauración + `MIGRATION_FAILED`, cuarentena `backups/pos_state-v1-*.json` y `migration.v2_completed_at`); integrado al arranque de `LocalPosStore`; `server/db/v2Migration.test.ts` (5 pruebas: migración realista, idempotencia, fallo con rollback/restauración, estado corrupto y arranque automático) verde; `tsc --noEmit` y `vitest run` verdes (22 archivos / 241 pruebas)
- [ ] **F2-03** Dinero en centavos (`shared/money.ts` half-up) y congelamiento de precio/costo/IVA por línea — *Parcial 18 dic 2026:* cálculos de ventas, caja, tickets y reportes de `server/pos/store.ts` en centavos con `shared/money.ts` y serialización decimal solo en la frontera del blob v1 (`asLegacyPesos = fromCents(toCents(...))`); `./node_modules/.bin/vitest run server/pos/store.test.ts` verde. **No cerrado:** quedan campos monetarios decimales en el blob `pos_state` y en `Home.tsx` → ticket explícito **F2-16**
- [x] **F2-04** Módulos Catálogo, Inventario y Mesas (flags combinables, `trackStock`, ledger, estado derivado) ✅ 18 dic 2026: `pnpm check` verde; `pnpm test` 30 archivos / 321 pruebas verdes (21 nuevas: 7 Catálogo, 6 Inventario, 8 Mesas); `server/architecture.test.ts` verde dentro de la suite; stock y estado de mesa leídos de `v_product_stock`/`v_table_status`; eventos `inventory:lowStock` y `tables:updated` tipados en `events.ts` con sobre `EventEnvelope`
- [x] **F2-05** Módulos Comandas, Delivery, Ventas y Caja (máquinas de estado, pagos mixtos, corte en centavos) ✅ 18 dic 2026: `pnpm check` verde; `pnpm test` 34 archivos / 340 pruebas verdes (19 nuevas: 6 Comandas, 4 Delivery, 4 Ventas, 5 Caja); `server/architecture.test.ts` verde dentro de la suite; `orders`/`order_items` con precio, costo y IVA congelados por línea; `sales`/`sale_payments` en centavos con folio VTA; turno TUR con corte por ventana y diferencia; idempotencia queda pendiente en F2-07 (`TODO(F2-07)` en cada servicio)
- [x] **F2-06** Módulos Personal, Configuración, Acceso, Auditoría, Respaldos y Reportes ✅ 18 dic 2026: `pnpm check` verde; `pnpm test` 40 archivos / 369 pruebas verdes (29 nuevas: 7 Personal, 6 Acceso, 5 Respaldos, 4 Reportes, 4 Configuración, 3 Auditoría; 22.18 s); `server/architecture.test.ts` verde dentro de la suite; PIN scrypt con sal aleatoria y fichaje único abierto; sesiones persistidas con token hasheado e invalidación en restore; respaldos verificables con restore atómico y rollback; reportes solo lectura con utilidad aproximada etiquetada; idle timeout pendiente en F3-01 (`TODO(F3-01)`)
- [ ] **F2-07** Idempotencia `commandId` en todos los comandos + pruebas de replay (P-04) (incluye generación de commandId en el cliente, no solo el middleware) — *Parcial 18 dic 2026:* `server/middlewares/idempotency.ts` guarda hash canónico del payload en sobre `__uastasiIdempotency` dentro de `result_json`; replay mismo payload devuelve resultado sin re-ejecutar, payload distinto → `CONFLICT` + auditoría `idempotency_conflict`; router `printers` migrado; `client/src/lib/posSocket.ts` genera/preserva `commandId` antes del primer intento. `./node_modules/.bin/vitest run server/middlewares/idempotency.test.ts server/trpc/routers/printers.test.ts server/pos/posSocket.test.ts` verde. Pendiente: aplicar a todos los servicios/comandos críticos (órdenes, cobros, caja, catálogo, etc.)
- [x] **F2-08** Eventos incrementales por rol + `state:snapshot`; eliminar broadcast `pos:state` ✅ 18 dic 2026: `pnpm check` verde; `pnpm test` 41 archivos / 379 pruebas verdes (10 nuevas: 4 tiempo-real y 6 socketServer; 22.75 s); `server/architecture.test.ts` verde dentro de la suite; `REALTIME_EVENT_POLICY`/`SOCKET_EVENT_POLICY` por rol, sobre `{ type, seq, payload, role_visible }`, `seq` global monotónico y `state:request` → `state:snapshot` filtrado solo al solicitante; broadcast legacy eliminado de `server/` y tests (`grep` 0 en `server/` y tests); quedan 2 referencias en `client/src/pages/Home.tsx` por la restricción de no tocar UI (F2-09)
- [x] **F2-09** Partir `Home.tsx` en vistas y quitar ticket HTML (`window.print()`) ✅ 18 dic 2026: `pnpm check` verde; `pnpm build` verde (vite build + esbuild server); `pnpm test` 44 archivos / 401 pruebas verdes (21.48 s); `server/architecture.test.ts` verde dentro de la suite; vistas por dominio en `client/src/pages/{Pos,Tables,Kds,Delivery,Cash,Catalog,Inventory,Staff,Reports}/index.tsx` + `Settings/SettingsRoute.tsx`; `client/src/pages/Home.tsx` 162 líneas (shell de navegación); `grep -rn "window.print" client/` 0; `grep -rn "Math.round\|toFixed" client/src/pages/` 0; `grep -rn "pos:state" client/` 0; matriz de roles verificada (admin todas+settings, cajero pos/tables/cash, mesero pos/tables, cocina kds, repartidor delivery); checklist manual de navegador documentado como pendiente en `docs/architecture-local.md` §2.1
- [x] **F2-10** Routers tRPC delgados + guard + auditoría + `system.health` ✅ 18 dic 2026: `pnpm check` verde; `pnpm test` 44 archivos / 401 pruebas verdes (22 nuevas en `server/trpc/routers/{admin,operations,guard-health}.test.ts`; 21.44 s); `server/architecture.test.ts` verde dentro de la suite; 17 routers compuestos en `server/routers.ts` + `system.health` con DB ping/printQueue/backupAge/sockets/migración; guard por rol `UNAUTHORIZED`/`FORBIDDEN`, `commandId` obligatorio, replay idempotente y `CONFLICT` auditado, routers sin `repo.ts` ajeno; `client/src/lib/trpc.ts` solo usa `Authorization: Bearer`; `grep -rni "oauth\|startLogin" server/ client/` sin resultados
- [ ] **F2-11** Aceptación F2: P-01, P-02, P-05, P-08, P-10, P-11, P-12, P-13, P-21, P-22, P-24
  - Auditoría del 18 dic 2026: `pnpm check`, `pnpm build` y `pnpm test` verdes (27 archivos, 300 pruebas, 15 nuevas en cobros, stock y permisos). `vitest run --coverage` no generó informe por falta del proveedor. Queda pendiente medir el porcentaje de líneas en un entorno con el proveedor aprobado.
- [x] **F2-12** Endurecimiento post-auditoría de migración v1→v2: reconciliación de stock aditiva,
  detección de divergencia + protocolo de cutover, no migrar seed demo, auditoría de atribución
  (createdBy), check de pagos, seed de configuración en arranque fresco — `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `tsc` verde; `vitest` 22 archivos / 250 pruebas verdes (9 pruebas nuevas en `server/db/v2Migration.test.ts`); `scripts/remigrate-v2.mjs` probado sobre base temporal; `docs/esquema-v2.md` §3 actualizado con el protocolo de cutover
  - *Endurecimiento adicional 18 dic 2026:* remigrate no-op si el hash ya migrado coincide, `--force` obligatorio en `diverged`/`not_ready`, respaldo `backups/remigrate-<timestamp>.bak` verificado antes de limpiar, logs de hash/filas por tabla y dedupe del ajuste de stock por producto; `./node_modules/.bin/vitest run server/db/v2Migration.test.ts` (18 pruebas) y `./node_modules/.bin/tsc --noEmit` verdes
- [x] **F2-13** Hotfixes P0 impresión: codepage real CP850/PC858/WPC1252 (acentos/ñ) +
  máscaras DLE EOT correctas con fixtures válidos (0x12) — `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `tsc` verde; `vitest` 22 archivos / 255 pruebas verdes (golden bytes PC858/CP850/WPC1252, € por codepage, fallback sin truncar; DLE EOT con bits fijos, fixtures válidos por fallo y 0x00 inválido)
- [x] **F2-14** Hotfixes P0 seguridad/infra: auth tRPC por token de sesión (no headers),
  single-instance lock + puerto estricto en Electron, PIN de activación con crypto — `node --check desktop/main.cjs && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `desktop:check` OK; `tsc` verde; `vitest` 23 archivos / 259 pruebas verdes (4 pruebas nuevas de auth tRPC en `server/trpc/trpc.test.ts`; `findAvailablePort` estricto verificado por script; checklist manual de doble instancia/puerto ocupado documentado en `docs/architecture-local.md` §2.1, pendiente de confirmar UI en Windows)
- [x] **F2-15** Seguridad de red post-auditoría: auth Socket.io por token de sesión en handshake y rol mínimo por evento, CORS en lista blanca (`POS_ALLOWED_ORIGINS`), límite de payload HTTP 1 MB, headers de actor ignorados y auditoría de intentos denegados — `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vitest run` ✅ 17 dic 2026: `tsc` verde; `vitest` 26 archivos / 274 pruebas verdes (15 pruebas nuevas: `socketServer.test.ts` handshake sin token/token inválido, headers forjados, rol denegado + auditoría, rol permitido, CORS y reconexión; `socketSecurity.test.ts`, `authHttp.test.ts` y `bodyLimits.test.ts`); `grep -rn "origin: true" server/` sin resultados; checklist manual de reconexión en navegador en `docs/architecture-local.md` §2.1 (pendiente de confirmar en navegador real/Windows)
  - *Endurecimiento adicional 18 dic 2026:* en producción `ctx.actor` inyectado por contexto o headers se ignora; la identidad tRPC solo se resuelve desde el Bearer token de sesión (`server/trpc/trpc.ts`); `./node_modules/.bin/vitest run server/trpc/trpc.test.ts` (5 pruebas) verde. Suite completa `./node_modules/.bin/vitest run` 27 archivos / 285 pruebas verdes y `./node_modules/.bin/tsc --noEmit` verde
- [ ] **F2-16** Eliminar dinero decimal remanente en blob v1 y UI (seguimiento F2-03): usar centavos enteros y `shared/money.ts` half-up en dominio/blob/UI, congelar precio/costo/IVA por línea y preservar la conversión del migrador v1→v2. Campos legacy detectados: `server/pos/store.ts` Sale.total/subtotal/tax (119-121); `client/src/pages/Home.tsx` PaymentDialogState.total (15) y Sale.total/subtotal/tax/cost (25); `server/db/migrations/v2MigrationMapping.ts:127` cast total:number. F2-03 no se cierra hasta completarlo — pendiente

- [ ] **F2-17** Validar el cobro antes de cambiar el estado y definir el efectivo entregado y el vuelto. Un desglose inválido debe permitir reintentar sin recargar el estado.
- [ ] **F2-18** Definir y aplicar la política de titularidad del turno. Un cajero no puede cerrar el turno de otro.

## F3 — Endurecimiento

- [ ] **F3-01** Sesiones persistidas + idle timeout por rol sin cerrar fichaje (P-20, P-28)
- [ ] **F3-02** KDS idempotente con `seq` watermark y `kds:ack` (P-07)
- [ ] **F3-03** Fallback a papel cuando KDS cae (RN-KDS-08)
- [ ] **F3-04** Respaldos automáticos 15 min + cierre de turno + externo + health (P-27, P-19)
- [ ] **F3-05** Onboarding completo con bypass auditado "Solo KDS / Sin impresora" (P-15, P-23, P-29)
- [ ] **F3-06** Auditoría retención ≥365 días, CSV sin secretos y señales de fraude (P-26, P-30)
- [ ] **F3-07** Endurecimiento Electron, HTTPS local opcional y recuperación de energía (P-03, P-05, P-09)
- [ ] **F3-08** UI perfil/feature flags + override `bar` con cocina y barra activas (P-16, P-17)
- [ ] **F3-09** Aceptación F3: P-03, P-05, P-07, P-09, P-15..P-20, P-23, P-26..P-30
- [ ] **F3-10** Evaluar automatización de doble instancia y reconexión con un runner de escritorio y navegador. Validar el diálogo nativo manualmente en Windows si el runner no puede observarlo. Checklist: `docs/architecture-local.md` §2.1. `pnpm desktop:check` verde en Linux; verificación de escritorio pendiente.
- [ ] **F3-11** Medir cobertura real de pagos/stock/permisos con proveedor aprobado (p. ej. `@vitest/coverage-v8`) y registrar % por módulo. Bloqueado por política de no agregar dependencias sin ticket aprobado.

## F4 — Piloto La Recaída Bar

- [ ] **F4-01** CRUD simple de mesas y zonas (sin drag & drop) (P-24)
- [ ] **F4-02** Catálogo completo en UI (categorías, flags, `trackStock`, override, recetas, precio 0) (P-22, P-23)
- [ ] **F4-03** Delivery: zonas, fees, hora prometida, repartidores y ticket delivery/pickup
- [ ] **F4-04** Reportes CSV y separación operativo/auditoría + umbrales
- [ ] **F4-05** Settings 15 secciones integradas + red/servidor + respaldos UI
- [ ] **F4-06** Checklist de go-live y piloto La Recaída Bar (P-16, P-17, P-29; una semana de operación)

## F5+ — Post-piloto (no bloquea el piloto)

- [ ] Editor visual drag & drop de mesas
- [ ] Fusión de cuentas (D-01)
- [ ] Combos multi-estación (D-08)
- [ ] Exportación PDF de reportes
- [ ] Archivo automático de auditoría a `archive/`
- [ ] Alertas antifraude en background
- [ ] Adaptador de terminal de pagos (`PaymentAdapter`)
- [ ] Módulo fiscal CFDI (agente externo)
- [ ] Outbox a nube / sucursales

---

## Histórico previo (completado antes de esta sesión)

- [x] POS local con PIN, roles, catálogo, carrito, impuestos, pagos mixtos/divididos, mesas, delivery/retiro, KDS, caja, inventario, recetas, asistencia, reportes y respaldos.
- [x] Persistencia SQLite con blob `pos_state`, migración desde `pos.json`, cuarentena de estado corrupto y respaldo/restore con invalidación de sesiones.
- [x] Activación inicial bloqueante, PIN scrypt con sal aleatoria, rate limit de PIN por socket/IP y purga del PIN inicial en Electron.
- [x] Ticket operativo HTML no fiscal con escape de HTML (se reemplaza por ESC/POS en F1).
- [x] Contenedor Electron para Windows con datos fuera de la carpeta de instalación y autostart.
- [x] Pruebas Vitest de `store` (19) y `socketServer` (7).

> Nota: algunas marcas `[x]` del `todo.md` anterior (limpieza de plantilla, migración a tablas relacionales, decisión de runtime SQLite, impresión térmica) no correspondían al código real y se movieron a los tickets F0–F2. Ver `docs/estado-actual-codigo.md` para el estado vigente.
