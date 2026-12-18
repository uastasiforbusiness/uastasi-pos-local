# ESTADO ACTUAL DEL CÓDIGO — Radiografía verificada del repositorio

| | |
|---|---|
| **Proyecto** | UASTASI POS Local — La Recaída Bar |
| **Documento** | `docs/estado-actual-codigo.md` |
| **Fecha de auditoría** | 17 de diciembre de 2026 |
| **Base auditada** | Repositorio local `uastasi-pos-local` (5 commits; en la auditoría había cambios de documentación sin commit) |
| **Propósito** | Fuente de verdad de lo que existe hoy, qué funciona, qué es lastre y a qué módulo destino va cada pieza |

> Este documento describe el código **tal como está**, no como debería estar. Las decisiones objetivo están en `docs/reglas.md` v1.2 y `docs/esquema-v2.md`.

---

## 1. Resumen ejecutivo

- El POS funciona hoy como **monolito de un solo archivo**: `server/pos/store.ts` (912 líneas, 51 KB) concentra todo el dominio y persiste **un único blob JSON** (`pos_state`) dentro de SQLite.
- El cliente es **una sola página** `client/src/pages/Home.tsx` (457 líneas, 89 KB) con todas las vistas, cálculos de dinero en el navegador y el ticket HTML por `window.print()`.
- El transporte en tiempo real es **Socket.io 4.8** con ~20 eventos y difusión de **estado completo** (`pos:state`) a todas las estaciones autenticadas.
- **tRPC 11 está montado pero vacío**: solo expone `system.*` y `auth.me`/`auth.logout` de la plantilla Manus; el POS no lo usa.
- **Drizzle está configurado para MySQL** (`mysql2`, `drizzle-orm/mysql-core`, `DATABASE_URL`) y no se usa en tiempo de ejecución; la persistencia real es `node:sqlite` (`DatabaseSync`).
- Queda **lastre de plantilla Manus**: `server/_core/*` (OAuth, storageProxy, LLM, mapas, voz, etc.), `client/public/__manus__/`, plugins de Vite de Manus, `template.json`, prototipo HTML de 244 KB, `mysql2`, `patches/wouter`.
- **Tests existentes:** 3 archivos Vitest con 27 pruebas (19 de `store`, 7 de `socketServer`, 1 de `auth.logout` de plantilla). No se pudieron ejecutar en esta sesión porque `node_modules` no está instalado.
- **`todo.md` tiene marcas `[x]` que no corresponden al código** (ej. "Eliminar lastre de la plantilla", "Migrar blob JSON a tablas relacionales", "Decidir runtime SQLite"). Este documento y el nuevo `todo.md` corrigen esa desviación.

---

## 2. Estructura real del repositorio

```text
uastasi-pos-local/
├── AGENTS.md                      # (nuevo en esta sesión) guía maestra para CLIs de IA
├── README.md                      # actualizado en esta sesión
├── todo.md                        # checklist vivo (actualizado en esta sesión)
├── package.json                   # scripts reales (§3)
├── pnpm-lock.yaml
├── drizzle.config.ts              # MySQL + DATABASE_URL (lastre)
├── vitest.config.ts               # include: server/**/*.test.ts | *.spec.ts
├── vite.config.ts                 # React + Tailwind + plugins Manus (lastre)
├── tsconfig.json                  # alias @, @shared, @assets
├── template.json                  # lastre de plantilla
├── UastasiProject_POS_corregido (1).html   # prototipo original, 244 KB (lastre)
├── patches/wouter@3.7.1.patch     # lastre de plantilla
├── scripts/check-sqlite.mjs       # healthcheck node:sqlite
├── desktop/
│   ├── main.cjs                   # Electron shell (149 líneas)
│   └── README.md                  # guía de escritorio
├── docs/                          # documentación oficial (ver §8)
├── drizzle/
│   ├── schema.ts                  # tabla `users` MySQL (lastre)
│   ├── relations.ts               # vacío
│   ├── 0000_cynical_fenris.sql    # migración MySQL de `users` (lastre)
│   └── meta/, migrations/
├── shared/
│   ├── const.ts                   # constantes OAuth/plantilla (lastre)
│   ├── types.ts                   # re-exporta drizzle/schema y _core/errors (lastre)
│   └── _core/errors.ts            # errores de plantilla (lastre)
├── server/
│   ├── pos/
│   │   ├── store.ts               # 912 líneas, 51 KB — TODO el dominio
│   │   ├── store.test.ts          # 19 pruebas
│   │   ├── socketServer.ts        # 155 líneas, 8.4 KB — eventos Socket.io
│   │   └── socketServer.test.ts   # 7 pruebas
│   ├── _core/                     # 20 archivos de plantilla Manus (lastre)
│   │   ├── index.ts               # arranque Express + Socket.io + tRPC + Vite
│   │   ├── oauth.ts, storageProxy.ts, sdk.ts, llm.ts, map.ts, ...
│   │   ├── trpc.ts, context.ts, systemRouter.ts
│   │   └── static.ts, vite.ts
│   ├── routers.ts                 # tRPC: system + auth (plantilla)
│   ├── db.ts                      # Drizzle MySQL (lastre)
│   ├── storage.ts                 # storage de plantilla (lastre)
│   └── auth.logout.test.ts        # prueba de plantilla
└── client/
    ├── index.html
    ├── public/__manus__/debug-collector.js   # lastre
    └── src/
        ├── App.tsx                # ErrorBoundary + ThemeProvider + Home
        ├── main.tsx
        ├── index.css
        ├── pages/Home.tsx         # 457 líneas, 89 KB — TODA la UI
        ├── pages/NotFound.tsx
        ├── lib/posSocket.ts       # cliente Socket.io + requestPos()
        ├── lib/trpc.ts            # cliente tRPC (no usado por Home)
        ├── lib/utils.ts
        ├── contexts/ThemeContext.tsx
        ├── hooks/                 # useComposition, useMobile, usePersistFn
        └── components/ui/         # 53 componentes shadcn/Radix
```

---

## 3. Scripts y dependencias reales (`package.json`)

### 3.1 Scripts verificados

| Script | Comando real | Estado |
|---|---|---|
| `pnpm dev` | `NODE_ENV=development tsx watch server/_core/index.ts` | Funciona en Linux/macOS; en Windows requiere `cross-env` o shell compatible |
| `pnpm build` | `vite build && esbuild server/_core/index.ts --platform=node --packages=external --bundle --format=esm --outdir=dist` | Genera `dist/public` y `dist/index.js` |
| `pnpm start` | `NODE_ENV=production node dist/index.js` | Sirve estáticos y API |
| `pnpm check` | `tsc --noEmit` | Typecheck |
| `pnpm test` | `vitest run` | 3 archivos de prueba |
| `pnpm format` | `prettier --write .` | — |
| `pnpm db:push` | `drizzle-kit generate && drizzle-kit migrate` | **Lastre MySQL**; se reemplaza en F0/F2 |
| `pnpm desktop:check` | `node --check desktop/main.cjs` | Sintaxis Electron |
| `pnpm desktop:dev` | `pnpm build && electron .` | Requiere Electron instalado |
| `pnpm desktop:package:dir` | `pnpm build && electron-builder --win --dir --x64` | Empaquetado sin instalador |
| `pnpm desktop:pack:win` | `pnpm build && electron-builder --win nsis --x64` | Instalador NSIS; validar en Windows (F0/D-04) |

### 3.2 Dependencias relevantes

- **Runtime POS:** `express` 4.21, `socket.io` 4.8.3, `socket.io-client` 4.8.3, `@trpc/server`/`client`/`react-query` 11.6, `drizzle-orm` 0.44.5, `zod` 4.1, `react` 19.2, `vite` 7.1, `tailwindcss` 4.1, `wouter` 3.3, `@tanstack/react-query` 5.90, `lucide-react`, Radix UI, `recharts`, `date-fns`, `nanoid`, `superjson`.
- **Escritorio:** `electron` 43.4, `electron-builder` 26.15.
- **Pruebas:** `vitest` 2.1.4, `tsx` 4.19, `typescript` 5.9.3.
- **Lastre a eliminar en F0:** `mysql2` 3.15, `drizzle-orm/mysql-core` (cambio a `sqlite-core`), `vite-plugin-manus-runtime`, `@builder.io/vite-plugin-jsx-loc`, `jose`, `axios`, `cookie` (si no se usa tras quitar OAuth), `patches/wouter@3.7.1.patch`, `template.json`, `client/public/__manus__/`, `UastasiProject_POS_corregido (1).html`.
- **Driver SQLite:** el código usa `node:sqlite` (`DatabaseSync`) vía `createRequire`. Node instalado en la máquina de auditoría: **v24.23.0**. `node:sqlite` es experimental en Node 22; D-04 exige validar el empaquetado Windows (`desktop:pack:win`) para decidir entre `node:sqlite` (Node 24 LTS) y `better-sqlite3`.

---

## 4. Persistencia actual

### 4.1 Cómo guarda el estado `server/pos/store.ts`

- Ruta por defecto: `POS_DATA_FILE` o `data/uastasi-pos.local.db`. Si se pasa un `.json`, se convierte a `.db` y el `.json` se usa como origen legado.
- Al abrir: `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;` y `CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updatedAt TEXT NOT NULL)`.
- **Toda la base de negocio es una sola fila JSON** (`id=1`). Cada mutación llama a `persist()`, que hace `BEGIN IMMEDIATE`, `INSERT ... ON CONFLICT(id) DO UPDATE`, `COMMIT` (o `ROLLBACK`).
- `initialize()`: lee `pos_state`; si el JSON es inválido, guarda cuarentena en `recovered/uastasi-pos-corrupt-<stamp>.json` y `.db` y arranca con semilla. Si no hay estado, intenta migrar `pos.json` legado; si no, siembra datos.
- **Respaldos:** `createBackup()` hace `PRAGMA wal_checkpoint(TRUNCATE)` y copia el `.db` a `backups/`; `restoreBackup()` cierra la DB, copia el respaldo sobre el archivo activo, reabre, recarga el blob y **limpia todas las sesiones en memoria**.
- **Sesiones:** `Map<token, employeeId>` en memoria. Reiniciar el servidor desloguea a todos.
- **Auditoría:** array `audit` dentro del blob, con `unshift` y **tope de 500 entradas** (`slice(0, 500)`).
- **Contadores:** `counters: { order, delivery, sale, shift }` dentro del blob; folios `ORD-00001`, `DEL-00001`, `VTA-00001`, `TUR-00001`.

### 4.2 Qué NO existe todavía

- Tablas relacionales de negocio (solo `pos_state`).
- `processed_commands`, `event_outbox`, `print_jobs`, `printers`, `printer_routes`, `feature_flags`, `business_profile`, `settings`, `sessions`, `audit_log` como tablas.
- Migración v1→v2 (solo existe migración JSON→blob SQLite).
- Dinero en centavos: todo es `number` decimal con `roundMoney()` local.
- Ledger de inventario como fuente de verdad: `products[].stock` se muta directo y se acompaña de `inventoryMovements` (que se recorta a 100 en `publicState`).
- Idempotencia por `commandId`.

---

## 5. Dominio actual en `server/pos/store.ts`

**Tipos y helpers (líneas 1–300):** `Role`, `Station`, `OrderStatus`, `PaymentMethod`, `PaymentAllocation`, `BusinessProfile` (`taqueria`/`cafe`/`restaurant`/`bar`), `BusinessFeatures` (`tables`, `delivery`, `pickup`, `kitchenStation`, `barStation`), `BusinessSettings`, `Employee`, `Product` (`type: sellable|ingredient`, `price`, `cost`, `stock`, `minStock`, `station`, `recipe`), `RestaurantTable`, `Order`, `OrderItem`, `Delivery`, `Sale`, `Shift`, `CashMovement`, `InventoryMovement`, `Attendance`, `AuditEntry`, `Data`, `LocalSession`, `CreateOrderInput`.
- `hashPin()`: scrypt con sal aleatoria (`scrypt2:<salt>:<hash>`); `verifyPin()` acepta `scrypt2`, `scrypt` legacy y sha256 legacy, y migra al iniciar sesión.
- `seedData()`: exige `UASTASI_INITIAL_ADMIN_PIN` de 4 dígitos (en producción) o usa `1234` en desarrollo; siembra 9 productos vendibles, 3 insumos, 2 recetas, 9 mesas de restaurante, movimientos de stock inicial.
- `profileDefaults`: `taqueria` (sin mesas, delivery/pickup/cocina), `cafe` (todo), `restaurant` (todo), `bar` (mesas, barra, sin cocina/delivery/pickup).
- `rolePermissions`: `admin` todo; `cashier` pos/tables/delivery/cash/reports; `waiter` pos/tables; `kitchen` kds; `courier` delivery.

**Clase `LocalPosStore` (líneas 301–912):**

| Método | Función | Módulo destino |
|---|---|---|
| `initialize`, `openDatabase`, `persist`, `quarantineCorruptState`, `loadLegacyJson`, `normalizeData` | Persistencia blob, cuarentena, migración JSON | Plataforma / migración F2 |
| `audit` | Auditoría con tope 500 | Auditoría |
| `nextCode` | Folios por contador | Plataforma (`sequences`) |
| `authenticate`, `resume`, `logout`, `getEmployeeFromToken` | Sesiones en memoria, PIN, asistencia | Acceso + Personal |
| `checkIn`, `checkOut` | Fichaje automático | Personal |
| `configureBusiness`, `completeInitialSetup` | Perfil, features, onboarding | Configuración + Personal |
| `publicState` | Estado completo para todos los roles; incluye `listBackups()` (lee disco) y `buildReports()` en cada llamada | Tiempo Real + Reportes |
| `createOrder` | Valida stock, descuenta productos e insumos, divide por estación, crea delivery, cobra si `paymentMethod` | Comandas + Inventario + Delivery + Ventas |
| `updateOrderStatus` | Máquina de estados; cancelar devuelve stock | Comandas + Inventario |
| `updateDelivery` | Estados y asignación de repartidor | Delivery |
| `checkoutTable`, `checkoutDelivery`, `registerSale` | Cobro, pagos mixtos, venta | Ventas + Caja |
| `transferTable` | Transferencia a mesa libre | Mesas |
| `openShift`, `addCashMovement`, `closeShift` | Caja y corte por ventana de turno | Caja |
| `saveProduct`, `saveRecipe`, `adjustInventory` | Catálogo, recetas, stock | Catálogo + Inventario |
| `saveEmployee` | Personal | Personal |
| `restoreOrderStock`, `syncDeliveryFromOrders` | Devolución de stock, sync delivery | Comandas + Inventario |
| `buildReports` | KPIs (ingresos, costo, utilidad, ticket promedio, stock bajo, laboral) | Reportes |
| `createBackup`, `listBackups`, `restoreBackup` | Respaldos | Respaldos |

**Lo que funciona hoy (verificado por lectura y por las pruebas existentes):**
- Login por PIN con hash scrypt + sal, rate limit en socket, bloqueo de operación hasta completar activación inicial.
- Perfiles de negocio con mesas/features y redirección de estación si falta cocina o barra.
- Catálogo vendible/insumo, recetas con descuento de insumos, stock, ajustes y kardex.
- Comandas divididas por estación, KDS con estados, cancelación con devolución exacta de stock.
- Mesas: estado derivado, transferencia a mesa libre, cobro con pago mixto/dividido.
- Delivery/pickup: estados, asignación de repartidor, cobro.
- Caja: apertura, movimientos, corte por ventana de turno, historial.
- Respaldos manuales SQLite, restauración con invalidación de sesiones, cuarentena de estado corrupto, migración desde `pos.json`.
- Ticket operativo HTML no fiscal desde Caja/Delivery/Reportes (con escape de HTML).

---

## 6. Transporte actual

### 6.1 Socket.io (`server/pos/socketServer.ts`)

- Rate limit de PIN: 5 intentos / 5 min por socket (`IP::socket.id`) + capa por IP de 20 intentos / 5 min; bloqueo 5 min.
- `auth:pin` → `store.authenticate`; `auth:resume` → `store.resume`; `auth:logout` → `store.logout`.
- `bindAction` envuelve cada evento: exige sesión, ejecuta handler, **emite `pos:state` completo a todos los sockets autenticados** y responde ack `{ ok, data | error }`.
- Eventos de acción actuales: `order:create`, `order:status`, `delivery:update`, `table:checkout`, `table:transfer`, `delivery:checkout`, `cash:open`, `cash:move`, `cash:close`, `product:save`, `recipe:save`, `inventory:adjust`, `employee:save`, `business:configure`, `setup:complete`, `backup:create`, `backup:restore`.
- `backup:restore` limpia `socket.data.posSession` de todos los sockets y emite `auth:expired`.
- **Problemas frente a la arquitectura objetivo:**
  - Broadcast de estado completo en cada acción (`pos:state`), recalculado por estación (incluye `buildReports()` y `listBackups()` que lee disco).
  - `publicState()` es idéntico para todos los roles: Cocina recibe ventas, caja, auditoría y respaldos.
  - Sin `commandId` ni idempotencia.
  - Sesiones en memoria y sin idle timeout.
  - Eventos administrativos mezclados con operación en tiempo real.

### 6.2 tRPC (`server/routers.ts`, `server/_core/trpc.ts`)

- `appRouter` solo tiene `system` (health/ping de plantilla) y `auth.me` / `auth.logout` (cookie OAuth Manus).
- `server/_core/index.ts` monta `/api/trpc` con `createExpressMiddleware`, además de `registerStorageProxy(app)` y `registerOAuthRoutes(app)` (lastre).
- `client/src/lib/trpc.ts` crea el cliente tRPC, pero `Home.tsx` no lo usa.
- No existe ningún router tRPC de POS/administración.

### 6.3 Cliente (`client/src/pages/Home.tsx`)

- 457 líneas (líneas muy largas), 89 KB. Un solo componente `Home` con estado local y ~25 subcomponentes definidos en el mismo archivo: `LoginScreen`, `PosView`, `SplitPaymentDialog`, `TablesView`, `KdsView`, `DeliveryView`, `DeliveryViewWithTickets`, `CashView`, `ProductsView`, `InventoryView`, `PersonalView`, `ReportsView`, `AdminView`, `BusinessSetupView`, `ProductsViewEnhanced`, `ProductsViewWithRecipes`, `RecipeManager`, `ProductsViewFinal`, `CashViewEnhanced`, `PersonalViewEnhanced`, `SectionIntro`, `Metric`, `Bar`.
- **Cálculos de dinero en el cliente:** `cartSubtotal`, `cartTax`, `cartTotal`, totales de mesa y delivery, efectivo esperado de caja, ticket HTML. Incumple `RT-13`.
- **Ticket HTML:** `printOperationalTicket()` abre un popup `window.open` y llama `window.print()`; escapa HTML dinámico (corrección A1), pero no usa ESC/POS ni cola (`RT-15`).
- **Sesión:** guarda `{ token, employee }` en `sessionStorage` (`uastasi-local-session`) y reanuda con `auth:resume` al reconectar. No hay IndexedDB ni estado operativo local, pero el token en `sessionStorage` debe revisarse en F3 (sesiones persistidas / almacenamiento seguro).
- **Suscripciones:** `pos:state`, `connect`, `disconnect`, `auth:expired`.
- **Vistas:** `pos`, `tables`, `kds`, `delivery`, `cash`, `products`, `inventory`, `personal`, `reports`, `admin`, `setup`; navegación filtrada por permisos y features.
- **UI:** 53 componentes shadcn/Radix en `client/src/components/ui/`; `App.tsx` envuelve con `ErrorBoundary`, `ThemeProvider`, `TooltipProvider`, `Toaster`.

---

## 7. Escritorio Electron (`desktop/main.cjs`)

- Arranca el servidor embebido importando `dist/index.js` con `UASTASI_EMBEDDED=true`, `NODE_ENV=production`, `POS_DATA_FILE=<userData>/data/uastasi-pos.local.json` (el store lo convierte a `.db`), `UASTASI_STATIC_DIR=<appRoot>/dist/public`.
- Genera un PIN inicial aleatorio de 4 dígitos en `<userData>/initial-activation.json` (modo `0600`), lo muestra en diálogo y lo pasa como `UASTASI_INITIAL_ADMIN_PIN`; al completar el setup lo borra y crea `activation-complete.json`.
- Ventana `BrowserWindow` 1440×920 con `contextIsolation: true`, `nodeIntegration: false`.
- Menú: abrir POS, abrir en navegador, mostrar direcciones LAN, autostart en Windows, ubicación de datos, salir.
- Diálogo claro si falta `dist/index.js` (instalación dañada).
- **Falta frente a `RN-ELE-01/02`:** single-instance lock, watchdog del servidor, `setWindowOpenHandler`, guardas de navegación, CSP, sandbox explícito, validación de `sender` IPC (no hay IPC propio aún).
- `desktop/README.md` describe uso y empaquetado.

---

## 8. Lastre de plantilla a eliminar en F0

| Archivo / dependencia | Por qué es lastre | Acción F0 |
|---|---|---|
| `server/_core/oauth.ts`, `sdk.ts`, `cookies.ts`, `context.ts`, `env.ts`, `dataApi.ts`, `heartbeat.ts`, `imageGeneration.ts`, `llm.ts`, `map.ts`, `notification.ts`, `storageProxy.ts`, `voiceTranscription.ts`, `types/*` | Flujos Manus/OAuth/LLM no usados por el POS | Eliminar; conservar solo lo necesario para arranque/estáticos/tRPC |
| `server/_core/systemRouter.ts`, `server/_core/trpc.ts`, `server/_core/context.ts`, `server/_core/cookies.ts` | Router/contexto/cookies de plantilla OAuth | Reemplazar por `trpc.ts` mínimo en F0-01 y por `server/trpc/` del POS en F2-10 |
| `server/db.ts`, `drizzle/schema.ts`, `drizzle/relations.ts`, `drizzle/0000_cynical_fenris.sql`, `drizzle/meta/*` | Esquema MySQL de `users` | Reemplazar por Drizzle SQLite + esquema v2 (`docs/esquema-v2.md`) |
| `drizzle.config.ts` | `dialect: mysql`, exige `DATABASE_URL` | Cambiar a `sqlite` y ruta local |
| `mysql2` | Driver MySQL sin uso | Quitar de `package.json` |
| `shared/const.ts`, `shared/types.ts`, `shared/_core/errors.ts` | Constantes/tipos de plantilla OAuth | Eliminar en F0-01; crear `shared/{types,money,settings,feature-flags}.ts` en F0-03 |
| `client/src/const.ts`, `client/src/main.tsx` (OAuth `startLogin`, `manus-cookie`) | Login OAuth Manus y token en `sessionStorage` | Simplificar en F0-01; conservar solo provider tRPC mínimo |
| `client/public/__manus__/debug-collector.js` | Colector de logs Manus | Eliminar |
| `vite.config.ts`: `vitePluginManusRuntime`, `vitePluginManusDebugCollector`, `jsxLocPlugin`, `allowedHosts` Manus | Plugins/hosts de plantilla | Limpiar; conservar React/Tailwind/alias |
| `vite-plugin-manus-runtime`, `@builder.io/vite-plugin-jsx-loc` | Dependencias de plantilla | Quitar |
| `UastasiProject_POS_corregido (1).html` (244 KB) | Prototipo HTML original | Eliminar (o mover fuera del repo) |
| `template.json`, `patches/wouter@3.7.1.patch` | Restos de plantilla | Eliminar; quitar `patchedDependencies` |
| `server/auth.logout.test.ts` | Prueba de auth OAuth de plantilla | Eliminar junto con `auth.logout` |
| `server/storage.ts` | Storage de plantilla | Eliminar si nada lo importa |
| `client/src/hooks/useComposition.ts`, `usePersistFn.ts`, `useMobile.tsx` | Hooks de plantilla; revisar si se usan | Eliminar los no usados |
| `client/src/lib/trpc.ts` | Cliente tRPC sin uso | Conservar; apuntar a `AppRouter` mínimo en F0-01 y a routers POS en F2-10 |

---

## 9. Tests actuales (Vitest)

`vitest.config.ts`: `environment: "node"`, `include: ["server/**/*.test.ts", "server/**/*.spec.ts"]`, alias `@`, `@shared`, `@assets`. F0-03 amplía el `include` con `shared/**/*.test.ts` para probar `shared/money.ts`.

| Archivo | Pruebas | Qué cubre |
|---|---|---|
| `server/pos/store.test.ts` | 19 | Activación inicial bloqueante, PIN scrypt + migración legacy, corte por ventana de turno, división cocina/barra + stock, permisos de cocina, edición/baja de producto, alta de personal, perfil taquería, redirección a barra en perfil bar, transferencia de mesa, ticket delivery, pago mixto, pago dividido, recetas, respaldo/restore, cuarentena de estado corrupto, devolución de stock al cancelar, migración JSON→SQLite |
| `server/pos/socketServer.test.ts` | 7 | Estación sin PIN no recibe estado, rate limit de PIN por socket, no bloqueo entre estaciones de la misma IP, bloqueo por activación inicial, difusión de orden a cocina, cobro dividido por socket, invalidación de sesiones tras restore |
| `server/auth.logout.test.ts` | 1 | Logout OAuth de plantilla (se elimina en F0) |

**Ejecutadas el 17 dic 2026 (Node 24.23, `node_modules` presente):** `vitest run` → 3 archivos, 27 pruebas verdes; `tsc --noEmit` → sin errores. La nota original de auditoría (“no se ejecutaron porque faltaba `node_modules`”) queda histórica.

---

## 10. Choques detectados entre el código actual y las decisiones nuevas

| # | Código actual | Decisión nueva | Resolución |
|---|---|---|---|
| 1 | Perfiles `restaurant` y `cafe` | Perfiles canónicos `restaurante` y `cafeteria` | Mapear en migración F2; actualizar `shared/feature-flags.ts` |
| 2 | `Product.type: "sellable" \| "ingredient"` (excluyente) | Flags combinables `sellable` + `ingredient` (D-06) | Cambiar a dos booleanos en v2; migrar `type` |
| 3 | `Product.stock` mutable en Catálogo | Stock derivado del ledger de Inventario (`RN-DAT-03`) | Quitar `stock` de `products`; vista `v_product_stock` |
| 4 | Bloqueo de orden por `product.stock < qty` siempre | Bloqueo solo si `trackStock=true` (D-07) | Añadir `track_stock`; condicionar validación |
| 5 | Precios/costos `number` decimal | Centavos enteros + `shared/money.ts` half-up | Migrar ×100; congelar en `order_items` |
| 6 | `publicState()` completo para todos | Estado filtrado por rol, calculado una vez (`RN-RT-02..04`) | Módulo Tiempo Real en F0/F2 |
| 7 | `pos:state` en cada acción | Eventos incrementales + `state:snapshot` | F0 base, F2 completo |
| 8 | Sesiones en `Map` en memoria | Sesiones en SQLite + idle timeout (D-02) | F3 |
| 9 | `audit` con tope 500 en blob | `audit_log` append-only, retención ≥365 días, redacción (`RN-AUD-06`) | F2/F3 |
| 10 | Ticket HTML `window.print()` en cliente | Impresión ESC/POS TCP:9100 desde server (`RT-15`) | F1 |
| 11 | Sin `commandId` | Idempotencia real con `processed_commands` (`RT-05`) | F0 esqueleto, F2 completo |
| 12 | `drizzle` MySQL + `mysql2` | SQLite + Drizzle `sqlite-core` | F0 |
| 13 | `todo.md` marca `[x]` tareas no hechas | Checklist vivo sincronizado con tickets | Reescrito en esta sesión |
| 14 | `README.md` enlaza `docs/architecture-local.md` inexistente | Documentación oficial en `docs/` | Creado `docs/architecture-local.md` como puente |
| 15 | `desktop/main.cjs` usa `uastasi-pos.local.json` como `POS_DATA_FILE` | Base SQLite `uastasi-pos.local.db` | El store ya convierte `.json`→`.db`; en F0 cambiar la ruta a `.db` explícita |
| 16 | `Home.tsx` guarda sesión en `sessionStorage` | Sin estado operativo local; sesiones en server | Mantener solo token mínimo hasta F3; no guardar estado operativo |
| 17 | Eventos admin por Socket.io (`product:save`, etc.) | Administración por tRPC; Socket.io solo operación | Migrar en F2/F4; mantener compatibilidad temporal |
| 18 | `server/_core/index.ts` monta OAuth/storageProxy y body 50 MB | Sin lastre Manus | Eliminar en F0 |
| 19 | `pnpm dev` usa `NODE_ENV=development ...` (sintaxis Unix) | Debe funcionar en Windows | Usar `cross-env` o `node --env-file` en F0 |
| 20 | `scripts/check-sqlite.mjs` usa `node:sqlite` | D-04: validar driver en Windows | Ejecutar en F0-02 junto con `desktop:pack:win` |

---

## 11. Mapa de migración: archivo actual → módulo destino

| Archivo / bloque actual | Módulo destino (`server/modules/...`) | Fase |
|---|---|---|
| `store.ts` → `authenticate`, `resume`, `logout`, `getEmployeeFromToken`, rate limit de `socketServer.ts` | `acceso/` (`service.ts`, `repo.ts` para `sessions`) | F2/F3 |
| `store.ts` → `checkIn`, `checkOut`, `saveEmployee` | `personal/` (`employees`, `attendance`) | F2 |
| `store.ts` → `saveProduct`, `saveRecipe`, `seedData` catálogo | `catalogo/` (`categories`, `products`, `recipes`) | F2 |
| `store.ts` → stock, `adjustInventory`, `restoreOrderStock`, movimientos | `inventario/` (`inventory_movements`, vista stock) | F2 |
| `store.ts` → `transferTable`, layout de mesas | `mesas/` (`zones`, `tables`) | F2 |
| `store.ts` → `createOrder`, `updateOrderStatus`, `syncDeliveryFromOrders` | `comandas/` (`orders`, `order_items`) | F2 |
| `store.ts` → `updateDelivery`, delivery en `createOrder` | `delivery/` (`deliveries`, `delivery_zones`) | F2 |
| `store.ts` → `registerSale`, `checkoutTable`, `checkoutDelivery` | `ventas/` (`sales`, `sale_payments`, `payment_methods`) | F2 |
| `store.ts` → `openShift`, `addCashMovement`, `closeShift` | `caja/` (`shifts`, `cash_movements`) | F2 |
| `store.ts` → `configureBusiness`, `completeInitialSetup`, `profileDefaults` | `configuracion/` (`settings`, `feature_flags`, `business_profile`, `printers`, `printer_routes`) | F2 |
| `store.ts` → `audit` | `auditoria/` (`audit_log`) | F2 |
| `store.ts` → `createBackup`, `listBackups`, `restoreBackup`, cuarentena | `respaldos/` | F2/F3 |
| `store.ts` → `buildReports` | `reportes/` (solo lectura) | F2 |
| `store.ts` → `publicState`, `socketServer.ts` broadcast | `tiempo-real/` (eventos incrementales + snapshot filtrado) | F0/F2 |
| `Home.tsx` → `printOperationalTicket` | `impresion/` (plantillas ESC/POS) | F1 |
| `Home.tsx` → vistas `PosView`, `TablesView`, `KdsView`, `DeliveryView`, `CashView`, `ProductsView`, `InventoryView`, `PersonalView`, `ReportsView`, `BusinessSetupView`, `AdminView` | `client/src/pages/{Pos,Tables,Kds,Delivery,Cash,Catalog,Inventory,Staff,Reports,Settings}/` | F2/F4 |
| `socketServer.ts` → handlers de acción | `server/socket/handlers/` (adaptadores delgados) | F2 |
| `routers.ts` → `system`/`auth` | `server/trpc/routers/` (POS) + `system.health` | F0/F2 |
| `drizzle/schema.ts` (MySQL `users`) | `server/modules/*/schema.ts` + `server/db/schema.ts` | F2 |
| `desktop/main.cjs` | Se conserva; endurecer en F3 | F3 |
| `scripts/check-sqlite.mjs` | Se conserva para validación D-04 | F0 |

---

## 12. Documentación existente antes de esta sesión

- `docs/` contenía 6 archivos de exportación de chat con escapes rotos (`\#`, `\*\*`): `DOC1.md`, `DOC2.md` (partes de `reglas.md` v1.2) y `1 de 4 de ...` a `4 de 4 de ...` (partes de `modulo-configuracion.md` v1.1).
- `README.md` enlazaba a `docs/architecture-local.md`, que **no existía**.
- En esta sesión esos 6 archivos se reemplazaron por los documentos limpios y canónicos listados en `README.md` §Documentación.

---

## 13. Actualización de endurecimiento (18 dic 2026)

Esta sección prevalece sobre los apartados anteriores donde exista contradicción y resume el estado real tras las correcciones de integridad de datos:

- **Dinero (F2-03 parcial, abierto):** los cálculos de ventas, caja, tickets y reportes de `server/pos/store.ts` operan en centavos enteros con `shared/money.ts` (`roundHalfUp`, `taxCents`, `sumCents`, `toCents`/`fromCents`). El blob v1 y la UI aún usan pesos decimales como contrato legado: la frontera `asLegacyPesos` serializa `fromCents(toCents(...))` y la migración v1→v2 convierte a `*_cents`. Los campos monetarios decimales restantes del blob y de `Home.tsx` se eliminan en el ticket explícito **F2-16**; hasta entonces F2-03 no se cierra.
- **Migración/re-migración v1→v2 (F2-12):** `migrateV1ToV2` sigue siendo automático e idempotente; `scripts/remigrate-v2.mjs` hace precheck de solo lectura (no-op si el hash ya migrado coincide), exige `--force` en `diverged` o `not_ready`, crea/verifica `backups/remigrate-<timestamp>.bak` antes de limpiar y registra hash y filas por tabla. `insertStockReconciliationAdjustment` deduplica el ajuste aditivo por `(product_id, type='adjustment', reason)` con id determinista.
- **Idempotencia (F2-07 parcial, abierto):** `server/middlewares/idempotency.ts` guarda en `processed_commands.result_json` un sobre `__uastasiIdempotency` con el hash SHA-256 canónico del payload y el resultado; replay con mismo payload no re-ejecuta, payload distinto lanza `IdempotencyConflictError` (`CONFLICT`) y persiste auditoría `idempotency_conflict`. El router `printers` ya lo aplica; `client/src/lib/posSocket.ts` agrega/preserva `commandId` antes del primer envío. Falta cubrir todos los servicios/comandos críticos.
- **Identidad tRPC:** `server/trpc/trpc.ts` ignora `ctx.actor` inyectado cuando `NODE_ENV=production`; la identidad solo puede venir del Bearer token de sesión resuelto contra el store (`AUTH_FAILED`/`UNAUTHORIZED` si falta o es inválido). Headers forjados siguen ignorados.
- **Verificación 18 dic 2026:** `./node_modules/.bin/tsc --noEmit` verde; `./node_modules/.bin/vitest run` 27 archivos / 285 pruebas verdes (incluye tests nuevos de idempotencia con payload, `commandId` de cliente, `remigrate --force`/`.bak`/dedupe, gates de actor en producción y cálculos de dinero en centavos).
