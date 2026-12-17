# AGENTS.md — Guía maestra para agentes de IA

Este archivo lo leen `freebuff`, `opencode` y `omp` antes de tocar el repo. Es corto a propósito: el detalle vive en `docs/`. Si algo aquí contradice `docs/reglas.md` v1.2, gana `docs/reglas.md`.

## 1. Qué es este proyecto

**Uastasi POS Local** es un POS 100 % offline en LAN para restaurante-bar (piloto: **La Recaída Bar**). Un equipo Windows actúa como servidor local (Node + SQLite + cola de impresión ESC/POS); caja usa Electron y las demás estaciones (meseros, cocina/barra, reparto) usan navegador en la misma red. Sin Internet en operación.

**Stack real (verificado en `package.json`):**
- Server: Node.js + Express 4 + Socket.io 4.8 + tRPC 11 + Zod 4.
- Persistencia: SQLite vía `node:sqlite` (`DatabaseSync`) con WAL + `synchronous=FULL`; Drizzle 0.44 (hoy configurado para MySQL = lastre de plantilla, se corrige en F0).
- Cliente: React 19 + Vite 7 + Tailwind 4 + Radix/shadcn + wouter + TanStack Query.
- Escritorio: Electron 43 + electron-builder (NSIS Windows).
- Pruebas: Vitest 2.

**Estado actual:** el dominio vive en `server/pos/store.ts` (blob JSON `pos_state`) y la UI en `client/src/pages/Home.tsx`. La migración a módulos y esquema v2 está planificada en F0–F4. Radiografía real: `docs/estado-actual-codigo.md`.

**Estructura objetivo (se construye en F0–F2):**

```text
server/
├── modules/<modulo>/{service.ts, repo.ts, events.ts, schema.ts}
├── trpc/routers/            # adaptadores delgados (Zod + guard + service)
├── middlewares/             # permissions.ts, audit.ts, idempotency.ts
├── db/                      # client.ts, migrations/, migrate-v1-v2.ts
└── socket/                  # handlers Socket.io delgados
shared/                      # types.ts, money.ts, settings.ts, feature-flags.ts
client/src/pages/            # Pos, Tables, Kds, Delivery, Cash, Catalog, Inventory, Staff, Reports, Settings
```

## 2. Comandos exactos

| Objetivo | Comando |
|---|---|
| Desarrollo | `pnpm dev` |
| Typecheck | `pnpm check` |
| Pruebas | `pnpm test` |
| Una prueba | `pnpm test -- server/pos/store.test.ts` |
| Build | `pnpm build` |
| Producción | `pnpm start` |
| Formato | `pnpm format` |
| Sintaxis Electron | `pnpm desktop:check` |
| Electron dev | `pnpm desktop:dev` |
| Instalador Windows | `pnpm desktop:pack:win` |
| Empaquetado sin instalador | `pnpm desktop:package:dir` |
| Healthcheck SQLite | `node scripts/check-sqlite.mjs` |
| Drizzle (lastre actual) | `pnpm db:push` — no usar hasta F0-04 |

Si `node_modules` no existe: `pnpm install --frozen-lockfile`. No agregues dependencias sin justificarlo en el ticket.

## 3. Reglas inviolables para la IA

1. **Dinero en centavos enteros MXN.** Nunca floats en dominio, SQLite ni contratos. Redondeo `half-up` solo en `shared/money.ts`; formatear solo al presentar. Precio, costo e IVA se congelan por línea en `order_items`.
2. **Fronteras de módulos (`RT-11`, `RT-12`).** Estructura objetivo: `server/modules/<modulo>/{service.ts, repo.ts, events.ts, schema.ts}`. Solo `service.ts` y `events.ts` son públicos. **Prohibido importar `repo.ts` ajeno.** Cada tabla tiene un único módulo escritor.
3. **Prohibido IndexedDB** y cualquier almacén local de estado operativo en clientes (`RT-01`). El servidor local es la única fuente de verdad. `sessionStorage` solo puede guardar el token de sesión mínimo.
4. **Prohibida la lógica de negocio en la UI (`RT-13`).** La UI presenta estado y envía comandos; no calcula dinero, stock, permisos ni transiciones. El server valida permisos en cada acción (`RT-07`).
5. **Flujo único de mutación (`RT-02`):** validación Zod en server → transacción SQLite (`BEGIN IMMEDIATE`, WAL, `synchronous=FULL`) → auditoría → outbox/evento. Sin atajos.
6. **Idempotencia real (`RT-05`):** toda mutación con efecto financiero, de stock o configuración crítica lleva `commandId` y se registra en `processed_commands` (`UNIQUE(command_id)`) dentro de la misma transacción. Replay devuelve el resultado previo sin duplicar efectos. En `print_jobs` la llave es `(command_id, printer_id, document_type)`.
7. **Redacción de secretos (`RN-AUD-06`):** nunca escribir `pin`, `pin_hash`, códigos de activación ni tokens en `audit_log`, logs, respuestas de listados ni commits. Los PINs se hashean con scrypt + sal por empleado.
8. **Nada se borra físicamente (`RT-06`):** baja lógica `active=false` en catálogo, zonas, mesas y empleados; ventas, movimientos y auditoría son append-only. Inventario es ledger aditivo con `resulting_stock`.
9. **No agregar features nuevas a `store.ts` ni a `Home.tsx`** cuando exista (o esté planificado en el ticket) un módulo destino en `server/modules/` o `client/src/pages/`. En F0–F2 solo se permite mantener compatibilidad y extraer código, **salvo los cambios expresamente listados en un ticket** (p. ej. F0-04 adapta `store.ts` al cliente SQLite y F1-05 integra la impresión). Si un cambio no está en el ticket, no va.
10. **Impresión (`RT-15`):** Impresión no decide negocio ni ruteo; recibe jobs resueltos. Un solo socket TCP:9100 activo por IP de impresora. Nada de `window.print()` cuando exista el módulo de impresión.
11. **KDS es vista de Comandas (`RT-14`).** No tiene tablas ni toca dinero/stock. Cocina/Barra nunca recibe ventas, caja, auditoría ni empleados.
12. **Reportes es read-only (`RT-16`).** Auditoría solo se escribe vía su servicio append-only (`RT-17`). Autorización solo en el guard de Acceso (`RT-18`). Electron es shell sin lógica (`RT-19`).
13. **Configuración:** la UI unifica 15 secciones, pero en servidor solo posee `settings`, `feature_flags`, `business_profile`, `printers`, `printer_routes`; las demás secciones delegan al `service.ts` dueño. Solo Admin modifica configuración, tarifas de delivery, reglas de caja y umbrales.
14. **Valores canónicos:** roles `admin|cashier|waiter|kitchen|courier`; estaciones `kitchen|bar`; estaciones de impresora `kitchen|bar|cashier|expo`; perfiles `restaurante|bar|taqueria|cafeteria`; flags `kitchen.enabled`, `bar.enabled`, `delivery.enabled`, `pickup.enabled`, `tables.enabled`, `expo.enabled`, `kds.enabled`. No inventes otros.
15. **No toques código productivo fuera del alcance del ticket.** No hagas `git push`, `reset` ni cambios destructivos sin pedirlo.

## 4. Mapa de lectura bajo demanda (ahorra contexto)

| Si la tarea es… | Lee primero |
|---|---|
| Entender reglas, fronteras, permisos, eventos, roadmap | `docs/reglas.md` v1.2 (§0.1 valores canónicos, §4 fronteras, §5 datos, §8 eventos) |
| Panel de administración / Settings / 15 secciones / tRPC admin | `docs/modulo-configuracion.md` v1.1 |
| Impresión ESC/POS, cola, worker, plantillas, cajón, DLE EOT | `docs/modulo-impresion.md` |
| Tablas v2, DDL, migración v1→v2, contratos Socket.io/tRPC | `docs/esquema-v2.md` |
| Saber qué existe hoy, lastre de plantilla, mapeo a módulos | `docs/estado-actual-codigo.md` |
| Ticket atómico a implementar y su prueba | `docs/plan-implementacion-ia.md` |
| Checklist vivo de avance | `todo.md` |
| Red LAN, Windows, Electron, respaldos operativos | `docs/architecture-local.md` |
| Código de dominio actual | `server/pos/store.ts` (no agregar features ad-hoc; solo cambios de ticket hasta F2) |
| Transporte actual | `server/pos/socketServer.ts`, `client/src/lib/posSocket.ts` |
| UI actual | `client/src/pages/Home.tsx` (no agregar features ad-hoc; solo cambios de ticket hasta F2) |
| Arranque y escritorio | `server/_core/index.ts`, `desktop/main.cjs` |

No leas todo `docs/` en cada tarea. Lee el documento dueño del tema y el ticket.

**Estado de `docs/`:** normativos = `reglas.md` (v1.2), `esquema-v2.md`, `modulo-configuracion.md` (v1.1), `modulo-impresion.md`, `plan-implementacion-ia.md`; puente operativo = `architecture-local.md`. El resto (`plan-accion-2026.md`, `plan-correcciones-ocr.md`, `plan-profesionalizacion.md`, `piloto-mexico.md`, `oferta-inicial-mexico.md`, `research-*.md`) es **histórico / no normativo**: puede contradecir decisiones vigentes y no se usa para implementar.

## 5. Flujo obligatorio por tarea

1. **Leer la spec:** `AGENTS.md` + el ticket de `docs/plan-implementacion-ia.md` + el doc normativo que referencie.
2. **Verificar archivos reales:** abrir los archivos listados en "Leer" del ticket; confirmar nombres, rutas y estado actual. No confíes en memoria.
3. **Implementar el mínimo del ticket:** respetar fronteras, valores canónicos y códigos de error de `docs/reglas.md` §5.5. Si el ticket necesita una regla nueva, actualiza primero el doc y registra el cambio de versión.
4. **Probar:** ejecutar `pnpm test -- <ruta>` para la lógica tocada y `pnpm check`. Si el ticket toca build/empaquetado, `pnpm build` o `pnpm desktop:check`. Si toca dinero, stock, permisos o impresión, añade/actualiza test Vitest en el mismo ticket.
5. **Actualizar `todo.md`:** marcar el ticket `[x]` solo si la prueba pasó; anotar el comando ejecutado y cualquier bloqueo.
6. **Reportar:** qué cambió, qué se probó, qué no se pudo probar y por qué. No afirmes que algo funciona si no lo viste.

## 6. Definición de terminado (DoD)

Un ticket se considera terminado solo si:

- [ ] El cambio cumple el criterio de aceptación escrito en `docs/plan-implementacion-ia.md`.
- [ ] `pnpm check` pasa sin errores nuevos.
- [ ] `pnpm test -- <ruta>` pasa; si el ticket toca dinero, stock, permisos o impresión, hay test nuevo o actualizado.
- [ ] No se agregó lógica de negocio a la UI ni se importó `repo.ts` ajeno.
- [ ] No se escribieron secretos en logs, auditoría ni respuestas.
- [ ] `todo.md` quedó actualizado con el ticket marcado y el comando ejecutado.
- [ ] Si cambió una regla, tabla, evento o error: el doc normativo se actualizó y se registró la versión.

## 7. Convenciones de documentación y cambios

- `docs/reglas.md` es normativo y versionado (v1.2). Todo cambio de regla se anota en §16 Control de cambios.
- `docs/modulo-configuracion.md` (v1.1) y `docs/modulo-impresion.md` (v1.0) detallan módulos; no contradicen `reglas.md`.
- `docs/esquema-v2.md` es la única fuente del DDL y de los contratos Socket.io/tRPC. Si cambias una tabla o evento, actualiza ese archivo y `docs/reglas.md` §8.
- `docs/estado-actual-codigo.md` describe el código real; actualízalo cuando el repo cambie de forma relevante.
- `docs/plan-implementacion-ia.md` y `todo.md` deben permanecer sincronizados: mismo ID de ticket, mismo estado.
- No borres documentos históricos de contexto (`docs/plan-accion-2026.md`, `docs/plan-correcciones-ocr.md`, `docs/piloto-mexico.md`, etc.) sin pedirlo.
- Commits (solo si el usuario los pide): mensaje en español, 1–2 frases que digan el porqué, sin secretos ni datos reales del negocio.

## 8. Trampas comunes del repo

- `vitest.config.ts` hoy solo incluye `server/**/*.test.ts` y `server/**/*.spec.ts`; no hay entorno de pruebas de cliente. F0-03 amplía el `include` a `shared/**/*.test.ts` para las pruebas puras de `shared/money.ts` (ticket explícito). Mientras no se aplique, un test en `shared/` no se ejecuta aunque el comando salga verde.
- `pnpm dev` usa sintaxis de entorno Unix (`NODE_ENV=development ...`); en Windows falla hasta F0-01.
- `drizzle.config.ts` actual es MySQL y exige `DATABASE_URL`; no ejecutes `pnpm db:push` hasta F0-04.
- `desktop/main.cjs` pasa `POS_DATA_FILE=...uastasi-pos.local.json`; el store lo convierte a `.db`. No asumas que el archivo real es `.json`.
- `server/pos/store.ts` y `client/src/pages/Home.tsx` son código legado en extracción: no los hagas crecer fuera de los cambios listados en un ticket.
- `node:sqlite` es experimental en Node 22; la máquina de referencia usa Node 24. No cambies el driver sin el ticket F0-02.
- Los tests de `store` y `socketServer` usan `process.env.UASTASI_INITIAL_ADMIN_PIN = "1234"`; no dependas de PINes de producción.
- `data/`, `*.db`, `dist/`, `release/` están ignorados por git; nunca subas bases ni respaldos reales.

## 9. Errores y contratos que no debes inventar

- Códigos de error canónicos: `docs/reglas.md` §5.5 (`INVALID_INPUT`, `PERMISSION_DENIED`, `NOT_FOUND`, `CONFLICT`, `PENDING_ORDERS_EXIST`, `STATION_IN_USE`, `MISSING_PRINTER`, `PRINTER_IN_USE`, `CATEGORY_HAS_ACTIVE_PRODUCTS`, `ONBOARDING_INCOMPLETE`, `TABLE_HAS_OPEN_ORDERS`, `ATTENDANCE_ALREADY_OPEN`, `RETENTION_BELOW_MINIMUM`, `PRINTER_OFFLINE`, `PRINTER_UNREACHABLE`, `PRINT_FAILED`, `BACKUP_RESTORE_FAILED`, `IDLE_TOO_LONG`, `RATE_LIMIT_DISABLED`, `SESSION_EXPIRED`, `AUTH_FAILED`, `PIN_RATE_LIMITED`, `OUT_OF_STOCK`, `INVALID_ORDER_STATE`, `INVALID_PAYMENT_SPLIT`, `MIGRATION_FAILED`).
- Eventos Socket.io: lista canónica en `docs/reglas.md` §8 y payloads en `docs/esquema-v2.md` §4. No inventes nombres nuevos sin actualizar ambos.
- Procedimientos tRPC: `docs/modulo-configuracion.md` §9 y `docs/esquema-v2.md` §5.
- Tablas y columnas: `docs/esquema-v2.md` §1. No agregues columnas sin actualizar el DDL y la migración.

## 10. Prioridad actual

- **Fase activa:** F0 — Higiene y fronteras.
- **Siguiente ticket:** **F0-01** (limpiar lastre de plantilla y fijar línea base), luego F0-02..F0-09. El resumen ejecutable está en `docs/plan-implementacion-ia.md` §7; la fila detallada, en §1.
- **Línea base verificada (17 dic 2026):** `tsc --noEmit` en verde, `vitest run` 3 archivos / 27 pruebas verdes, `node --check desktop/main.cjs` OK, `node scripts/check-sqlite.mjs` OK con Node 24.23.
- No adelantes F1/F2 sin cerrar F0. El detalle de cada ticket y su criterio de aceptación está en `docs/plan-implementacion-ia.md` §1.
- Si encuentras una contradicción entre docs y código, gana `docs/reglas.md`; repórtala y corrígela en el doc correspondiente antes de implementar.
