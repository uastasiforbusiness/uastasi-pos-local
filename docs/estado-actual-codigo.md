# Estado actual del código — Auditoría del 18 de diciembre de 2026

Este documento describe el código del repositorio. Las reglas objetivo están en [reglas.md](reglas.md) y [esquema-v2.md](esquema-v2.md). Los tickets abiertos están en [`todo.md`](../todo.md).

## 1. Resumen

El servidor local comparte una base SQLite entre la operación, la configuración y la cola de impresión. El esquema relacional v2 existe y puede recibir datos migrados. El flujo operativo principal todavía lee y escribe `pos_state`. El esquema v2 y el flujo legado conviven: no se ha completado el cambio de fuente de verdad.

## 2. Módulos y puntos de entrada

| Área | Código activo | Qué falta |
|---|---|---|
| POS, comandas, mesas y reparto | `server/pos/store.ts`, `server/pos/socketServer.ts`, `client/src/pages/{Pos,Tables,Kds,Delivery,Cash,Catalog,Inventory,Staff,Reports}/` y `client/src/pages/Home.tsx` (shell) | Completar la migración del store legado a los módulos v2 en la operación server-side; la UI ya está separada por dominio y consume tRPC + snapshot/eventos incrementales. |
| Catálogo, inventario, ventas, caja y personal | `LocalPosStore`. `shared/money.ts` aporta conversión y redondeo. | Los módulos `catalogo`, `inventario`, `ventas`, `caja` y `personal` aún no tienen servicios operativos propios. |
| Configuración | `server/modules/configuracion/` administra settings, perfiles, flags, impresoras y rutas. `client/src/pages/Settings/` organiza 15 secciones. | La sección de impresoras tiene conexión tRPC. No todas las secciones del panel tienen un procedimiento propio. |
| Acceso y auditoría | `server/modules/acceso/service.ts` define la matriz de roles. `server/middlewares/permissions.ts` aplica esa matriz. `server/modules/auditoria/` escribe `audit_log`. | El store conserva controles propios por rol, sesiones en memoria y un historial de auditoría en el blob. |
| Reportes y respaldos | `LocalPosStore` calcula los reportes operativos y gestiona respaldos manuales. | `reportes` y `respaldos` son esqueletos. |
| Tiempo real | `server/pos/socketServer.ts` emite eventos incrementales por rol y `state:snapshot` bajo demanda; el cliente pide `state:request` y aplica eventos desde el último `seq`. `pos:state` eliminado. | Validar reconexión y eventos incrementales en navegador/LAN real (checklist manual §2.1). |
| Impresión | `server/modules/impresion/` implementa la cola, el worker, el encoder, las plantillas y el estado de impresoras. | El ticket HTML y `window.print()` fueron eliminados de `Home.tsx`; las vistas delegan la impresión al servidor. Validar impresión física en el piloto Windows. |

## 3. Persistencia y migración

### 3.1 Esquema y runtime (F0-04, F2-01)

`drizzle.config.ts` usa el dialecto SQLite. `drizzle/schema.ts` define `pos_state`. El DDL relacional v2 se aplica desde `server/db/schema.ts`, no desde ese archivo de Drizzle.

`server/db/client.ts` comparte una conexión `node:sqlite`, usa el adaptador SQLite de Drizzle y configura WAL, `synchronous=FULL` y claves foráneas. El helper de escrituras abre las transacciones con `BEGIN IMMEDIATE`. El store guarda el estado legado y encola sus trabajos de impresión en la misma transacción.

### 3.2 Validación del driver (F0-02)

`node scripts/check-sqlite.mjs` pasó en Linux con Node 24.23.0. Esto no valida el driver dentro del instalador Windows. El empaquetado y la prueba de instalación limpia siguen pendientes.

### 3.3 Migración v1→v2 y remigración (F2-02, F2-12)

- `server/db/migrations/v2Migration.ts` migra el blob elegible con respaldo previo y verificación de ventas, pagos, stock y contadores. Persiste el hash del payload migrado. La semilla de demostración no se migra por defecto.
- `system.health` expone el estado de migración. Si cambia el hash del blob después de migrar, el estado es `diverged`. El arranque no sobrescribe las tablas v2 para resolverlo.
- El ajuste aditivo compensa la diferencia entre el stock del blob y la suma del historial. Se deduplica por producto, tipo `adjustment` y motivo de conciliación, con ID determinista.
- `scripts/remigrate-v2.mjs` no escribe si coincide el hash ya migrado. Exige `--force` para `diverged` y `not_ready`. Antes de limpiar tablas, crea y verifica una copia `.bak`. La prueba automatizada verifica que repetir la operación no duplica stock ni pagos. Consulta el procedimiento en [esquema-v2.md §3.1](esquema-v2.md#31-protocolo-de-transición-divergencia-v1v2).

## 4. Impresión (F1, F2-13)

Los routers `printers`, `printerRoutes` y `printJobs` dan acceso a la configuración y a la cola. El worker ESC/POS serializa los envíos por IP y reintenta los trabajos fallidos. El encoder contiene tablas de bytes para CP850, PC858 y WPC1252. Las pruebas comprueban acentos, `ñ` y el euro donde corresponde. `health.ts` valida los bits fijos de las respuestas DLE EOT antes de interpretar el estado. Las pruebas usan respuestas simuladas, no impresoras físicas en el piloto.

## 5. Transporte y escritorio (F2-14, F2-15)

- `server/routers.ts` monta `system.health` y los tres routers de impresión. En producción, los procedimientos protegidos resuelven el actor desde el token de sesión Bearer. Ignoran el actor inyectado y los headers de actor. El guard traduce `PERMISSION_DENIED` a `FORBIDDEN`.
- El navegador inicia sesión por PIN en HTTP y se conecta a Socket.io con el token. El servidor filtra las vistas por rol. Las sesiones en memoria no sobreviven a un reinicio del servidor.
- `desktop/main.cjs` inicia el servidor embebido y abre la ventana de caja. Usa el bloqueo de instancia única y enfoca la primera ventana cuando recibe el evento de una segunda instancia. El servidor embebido falla si el puerto configurado está ocupado. Electron muestra un diálogo y sale.
- El cliente Socket.io genera `commandId` antes de enviar el comando. El middleware de idempotencia rechaza la reutilización con payload diferente cuando hay un hash registrado. Los routers de impresión lo usan. No todos los comandos operativos pasan por ese middleware.

## 6. Verificación

| Comando | Resultado en Linux |
|---|---|
| `pnpm check` (`tsc --noEmit`) | Verde |
| `pnpm test` (`vitest run`) | **27 archivos y 300 pruebas**. Se añadieron 5 de cobros, 5 de stock y 5 de permisos sobre la base de 285 pruebas. |
| `pnpm test -- server/pos/store.test.ts server/middlewares/permissions.test.ts server/db/v2Migration.test.ts` | Verde, incluidas las pruebas existentes de no duplicación en remigración. |
| `vitest run --coverage` | No generó informe: falta `@vitest/coverage-v8`. No se añadió la dependencia. No hay un porcentaje de líneas verificado. |
| `pnpm build`, `pnpm desktop:check`, `node scripts/check-sqlite.mjs` | Verdes. |

## 7. Tabla de riesgos originales (F2)

| Riesgo | Estado | Evidencia | Ticket | Commit |
|---|---|---|---|---|
| Socket.io auth / CORS / payload 1 MB / headers actor | CERRADO | `grep -rn "origin: true"` → 0; middleware auth en handshake (`server/pos/socketServer.ts:146`); pruebas de `socketSecurity.test.ts` (handshake sin token), `bodyLimits.test.ts` (payload >1 MB → 413), `socketServer.test.ts` (rol por evento) | F2-14, F2-15 | 9e50fab, 9e50fab |
| Dinero flotante / centavos | CERRADO | `shared/money.ts` con `toCents`/`fromCents`/`roundHalfUp`/`formatMoney`; `server/pos/store.ts` persiste el blob `moneyVersion: 2` solo con campos `*Cents` enteros (ventas, pagos, productos, comandas, delivery, turnos, caja, tarifas y reportes); `order_items` congela `unit_price_cents`, `unit_cost_cents` y `tax_rate_pct`; el migrador v1→v2 convierte decimales históricos con `toCents` half-up y soporta el blob actual en centavos; la UI usa `formatMoney` y sin campos monetarios flotantes. Evidencia: `shared/money.test.ts`, `server/pos/store.test.ts`, `server/db/v2Migration.test.ts`, `server/modules/ventas/ventas.test.ts`, `pnpm test` 44 archivos / 406 pruebas verdes; grep de campos `total/subtotal/tax/cost: number` sin campos monetarios | F2-03, F2-16 | 95899b3, F2-16 |
| Lastre de plantilla Manus | CERRADO | `grep __manus__` / `template.json` sin imports en código; eliminado del lockfile | F0-01 | b56dea6 |
| Autorización por evento en socket | CERRADO | `SOCKET_EVENT_POLICY` en `server/pos/socketServer.ts:26` con roles por evento; `authorizeSocketEvent` valida rol, niega evento sin política y audita; pruebas `socketServer.test.ts` (kitchen denegado cash:open/product:save, cashier permitido order:create, headers forjados ignorados) | F2-15 | 9e50fab |
| Cobertura de módulos críticos (pagos/stock/permisos) | ABIERTO | `vitest run --coverage` no ejecuta (falta `@vitest/coverage-v8`) | F3-11 | pendiente |

## 7.1 Riesgos abiertos (deuda)

- **Datos:** los cambios del store aún pueden dejar v2 desactualizado. El dinero del blob y la UI ya se persiste y consume en centavos enteros (`moneyVersion: 2`, F2-16). La idempotencia no cubre todos los comandos críticos (F2-07).
- **Cobros:** CERRADO en F2-17. El cobro valida desglose exacto, métodos activos, importes positivos y efectivo entregado ≥ asignado antes de mutar orden, delivery, venta, stock o caja; persiste `cash_assigned_cents` y `cash_tendered_cents` en `sales` y expone el vuelto en centavos. El checkout legado ya no marca la orden como pagada antes de validar. Pendiente menor: la UI de cobro aún no captura el efectivo entregado (el ingreso tRPC quedó congelado en F2-17; el dominio acepta `cashTenderedCents`).
- **Permisos de caja:** CERRADO en F2-18. `RN-CAJ-07`: solo el titular del turno (`shifts.opened_by`) puede cerrarlo; otro cajero recibe `SHIFT_NOT_OWNER` (`FORBIDDEN`); Admin puede cerrar uno ajeno con auditoría `close_foreign`; un turno legacy sin titular solo lo cierra Admin. Aplicado en `caja/service.ts`, `LocalPosStore.closeShift` y el guard `canCloseShift` de `middlewares/permissions.ts`.
- **Windows:** queda por confirmar el instalador, el foco de la ventana, el diálogo nativo de puerto ocupado y la reconexión desde un navegador real. Consulta [el checklist operativo](architecture-local.md#21-checklist-manual-f2-14f2-15-electron-puerto-y-red).

## 8. Higiene de plantilla (F0-01)

No hay plugins ni archivos de plantilla Manus en el código productivo. El manifiesto y el lockfile excluyen el driver MySQL opcional de Drizzle de la resolución. El grep aún encuentra la exclusión, los metadatos del peer opcional en el lockfile y menciones históricas en el plan y las reglas. No son imports ni dependencias instaladas.
