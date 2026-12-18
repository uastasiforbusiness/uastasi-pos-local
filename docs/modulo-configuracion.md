# MÓDULO DE CONFIGURACIÓN — Documento de Especificación Técnica

| | |
|---|---|
| **Proyecto** | UASTASI POS Local — La Recaída Bar |
| **Documento** | `docs/modulo-configuracion.md` |
| **Versión** | 1.11 — Aprobado |
| **Fecha** | 18 de diciembre de 2026 |
| **Propietario** | Gabriele Grasso |
| **Documento padre** | `docs/reglas.md` v1.14 — Documento Maestro de Reglas de Negocio, Arquitectura y Operación |
| **Documentos relacionados** | `docs/modulo-impresion.md` · `docs/esquema-v2.md` · `docs/plan-implementacion-ia.md` |

---

## Tabla de contenido

- [0. Cómo usar este documento](#0-cómo-usar-este-documento)
- [1. Resumen ejecutivo](#1-resumen-ejecutivo)
- [2. Contexto y justificación](#2-contexto-y-justificación)
- [3. Alcance](#3-alcance)
- [4. Principios rectores del módulo](#4-principios-rectores-del-módulo)
- [5. Arquitectura del módulo](#5-arquitectura-del-módulo)
- [6. Modelo de datos](#6-modelo-de-datos)
- [7. Sistema de permisos](#7-sistema-de-permisos)
- [8. Especificación funcional por sección](#8-especificación-funcional-por-sección)
- [9. Contratos de API (tRPC)](#9-contratos-de-api-trpc)
- [10. Contratos de eventos en tiempo real](#10-contratos-de-eventos-en-tiempo-real)
- [11. Interfaz de usuario](#11-interfaz-de-usuario)
- [12. Auditoría y trazabilidad](#12-auditoría-y-trazabilidad)
- [13. Validaciones y errores](#13-validaciones-y-errores)
- [14. Seguridad](#14-seguridad)
- [15. Criterios de aceptación](#15-criterios-de-aceptación)
- [16. Plan de implementación por fases](#16-plan-de-implementación-por-fases)
- [17. Gestión de riesgos](#17-gestión-de-riesgos)
- [18. Registro de decisiones cerradas](#18-registro-de-decisiones-cerradas)
- [19. Glosario](#19-glosario)
- [20. Referencias](#20-referencias)
- [21. Control de versiones](#21-control-de-versiones)

---

## 0. Cómo usar este documento

Este documento es la **especificación técnica oficial** del Panel Administrativo y Módulo de Configuración del proyecto. Complementa y detalla el **Documento Maestro de Reglas de Negocio** (`docs/reglas.md` v1.2), del cual hereda todas las reglas normativas y al cual no puede contradecir. En cualquier cuestión de propiedad de tablas o fronteras entre módulos prevalece `docs/reglas.md` §4. Los valores canónicos de enum, perfiles y flags están en `docs/reglas.md` §0.1.

- Las reglas usan lenguaje normativo: **DEBE** (obligatorio), **NO DEBE** (prohibido), **PUEDE** (opcional).
- Cada regla tiene un ID (`RN-CFG-NN` para reglas heredadas del Documento Maestro, `ESP-CFG-NN` para reglas específicas de este módulo, `ARQ-CFG-NN` para decisiones de arquitectura del módulo).
- Cada sección indica su estado de implementación en el repositorio: ✅ Existe · 🟡 Parcial · ❌ Falta.
- Toda decisión de código que contradiga este documento requiere una modificación explícita y versionada de este documento antes de tocar el código.

---

## 1. Resumen ejecutivo

El proyecto **UASTASI POS Local** cuenta hoy con configuración **dispersa y fragmentaria**: la configuración de red y activación inicial están incrustadas en el flujo de arranque del escritorio Electron, la gestión de personal, mesas, catálogo e impresoras no existe como interfaz unificada, y varias reglas del Documento Maestro (§6.11 y §6.13) carecen de contraparte en el código.

Este documento define el **Panel Administrativo y Módulo de Configuración v2**, una interfaz unificada en el cliente que consolida la administración del sistema en **15 secciones** organizadas en **4 bloques**, respetando en el servidor las fronteras modulares de `docs/reglas.md` §4: el módulo de **Configuración** posee sus tablas propias (`settings`, `feature_flags`, `business_profile`, `printers`, `printer_routes`) y las secciones de otros dominios (Mesas, Personal, Catálogo, Delivery, Caja, Sesiones, Auditoría, Respaldos) operan mediante delegación explícita al `service.ts` del módulo propietario.

El módulo satisface las reglas heredadas **RN-CFG-01..05**, **RN-IMP-01/08/13**, **RN-SES-02/03**, **RN-PER-01..06**, **RN-MES-01..04** y **RN-BAK-01..04**, y cierra las brechas identificadas en la revisión del repositorio.

**Objetivo de entrega:** funcionalidades críticas de configuración operativas antes del piloto en La Recaída Bar (Fase F4 de la hoja de ruta del Documento Maestro), dejando mejoras visuales/avanzadas no bloqueantes marcadas para iteración post-piloto.

---

## 2. Contexto y justificación

### 2.1 Estado actual del repositorio

La revisión del repositorio (dic 2026; detalle completo en `docs/estado-actual-codigo.md`) identifica los siguientes fragmentos de configuración existentes y sus brechas:

| Componente | Estado actual | Brecha identificada |
|---|---|---|
| Configuración de red | 🟡 Parcial — pantalla "Negocio y servidor" en `Home.tsx` + menú Electron | Sin panel de estado de estaciones ni diagnóstico de red (RN-CFG-05) |
| Activación inicial | 🟡 Parcial — bloqueo de arranque (`setupCompleted`), PIN inicial en Electron y `setup:complete` | Sin checklist guiado de go-live (RN-CFG-04) |
| Perfiles de negocio | 🟡 Parcial — `profileDefaults` en `store.ts` con 4 perfiles y aplica mesas/features | Sin UI de selección, sin tabla `business_profile`, sin `feature_flags` ni overrides |
| Gestión de mesas | 🟡 Parcial — layout por perfil derivado de la constante; transferencia y cobro | Sin CRUD de zonas/mesas ni editor |
| Gestión de personal | 🟡 Parcial — CRUD básico vía `employee:save` | Sin asistencia desacoplada, tarifas en centavos ni correcciones auditadas |
| Catálogo | 🟡 Parcial — CRUD de productos y recetas vía `product:save`/`recipe:save` | Sin categorías como tabla, sin flags combinables, sin `trackStock`, sin ruteo a impresora |
| Impresión | ❌ Falta — solo `printOperationalTicket()` HTML con `window.print()` | Módulo completo por construir (`docs/modulo-impresion.md`) |
| Respaldos | 🟡 Parcial — manual desde `backup:create` / `backup:restore` | Sin respaldo automático programado (RN-BAK-01/02) |
| Sesiones y seguridad | ✅ Sesiones persistidas con idle por rol y rate limit PIN | Sesiones en SQLite; expiración por inactividad sin cerrar fichaje |
| Auditoría | 🟡 Parcial — log en el blob con tope de 500 entradas | Sin retención configurable, redacción ni alertas automáticas |

### 2.2 Justificación

La ausencia de un panel administrativo coherente produce tres problemas operativos:

1. **Fragmentación**: el administrador debe navegar entre múltiples pantallas para completar una configuración coherente (ej. alta de producto → asignación a categoría → ruteo a impresora → test print).
2. **Riesgo operativo**: la configuración dispersa impide validar reglas de negocio globales al momento de la escritura (ej. no se puede impedir guardar una categoría sin impresora asignada si no existe relación validada en servidor).
3. **Deuda con el Documento Maestro**: las reglas **RN-CFG-01..05** y **RN-IMP-01** no tienen implementación verificable en el código, lo que impide declarar el proyecto listo para el piloto.

La consolidación de la UI administrativa con delegación limpia a servicios de dominio en servidor resuelve los tres problemas sin violar las fronteras de módulos (`RT-11`, `RT-12`) y permite cumplir los criterios de salida de las Fases F0 a F4.

---

## 3. Alcance

### 3.1 Dentro del alcance

- **Interfaz de administración unificada** (`client/src/pages/Settings/`) con navegación lateral por bloques.
- **15 secciones funcionales** descritas en §8 de este documento (priorizando núcleo operativo para F4 y marcando alcance post-piloto donde aplica).
- **Modelo de datos relacional** propio de Configuración (`settings`, `feature_flags`, `business_profile`, `printers`, `printer_routes`) e integración vía `service.ts` con las tablas de los módulos propietarios (`§4.2` de `docs/reglas.md` v1.2).
- **Capa tRPC** como adaptadores delgados tipados para administración.
- **Eventos de tiempo real** (Socket.io) incrementales para sincronización entre estaciones.
- **Auditoría obligatoria** de toda mutación (con redacción de secretos, `RN-AUD-06`).
- **Sistema de permisos** consistente con la matriz del Documento Maestro §7.
- **Feature flags por perfil** para resolver `RN-CFG-03`.

### 3.2 Fuera del alcance

- **Módulo de impresión ESC/POS** completo: se especifica aquí la **interfaz de configuración** (§8.7), pero la implementación de la cola serializada por IP, el worker TCP:9100, el manejo de codepages, el protocolo ESC/POS y las plantillas pertenecen a `docs/modulo-impresion.md`.
- **Módulo fiscal CFDI**: gestionado por agente externo, no se toca en este documento.
- **Terminal de pagos bancaria**: adaptador posterior (Fase F5+ del Documento Maestro).
- **Sincronización en nube**: fuera del núcleo LAN.
- **Migración v1→v2 de datos históricos**: se define la estrategia en §6.5, pero la ejecución pertenece a la Fase F2 de la hoja de ruta.

---

## 4. Principios rectores del módulo

### 4.1 Principios heredados del Documento Maestro

El módulo hereda íntegramente los principios **RT-01..RT-20** del Documento Maestro §2. En particular:

| ID | Principio | Aplicación al módulo |
|---|---|---|
| RT-01 | El servidor local es la única fuente de verdad | La configuración se lee del servidor; los clientes no persisten valores de configuración local |
| RT-02 | Validación en server → transacción SQLite → auditoría → evento | Cada escritura de configuración sigue esta secuencia sin excepción |
| RT-03 | Un módulo, una responsabilidad; esquemas compartidos en `shared/` | Los tipos y schemas Zod viven en `shared/settings.ts` y `shared/feature-flags.ts` |
| RT-04 | El dinero se maneja en centavos enteros | Tarifas, fees de delivery, fondos de caja: todos en centavos |
| RT-05 | Todo comando con efecto financiero, de stock o configuración crítica es idempotente | Las mutaciones llevan `commandId` persistido en `processed_commands`; replay con payload distinto → `CONFLICT` auditado |
| RT-06 | Nada se borra físicamente; baja lógica y append-only | Zonas, mesas, empleados, productos: baja lógica con `active=false` |
| RT-07 | El server valida permisos en cada acción | Cada procedimiento tRPC aplica el guard transversal de Acceso |
| RT-08 | Offline es el modo normal | El módulo de configuración funciona 100 % en LAN, sin dependencia de Internet |
| RT-09 | Migraciones probadas + respaldo previo automático | Antes de aplicar el esquema v2, se genera respaldo verificado |
| RT-10 | Tests automatizados antes de merge | Cada procedimiento de escritura y frontera tiene test automatizado |
| RT-11 / RT-12 | Propiedad única de tabla y frontera pública `service.ts` + `events.ts` | Los routers tRPC de administración delegan en el `service.ts` del módulo dueño; prohibido importar `repo.ts` ajeno |

### 4.2 Principios específicos del módulo

| ID | Principio | Justificación |
|---|---|---|
| ESP-CFG-01 | **Un punto de entrada único en la UI para toda configuración administrativa**, delegando en servidor al `service.ts` de cada dominio propietario. | Elimina fragmentación en UX sin crear un monolito en backend; satisface `RT-11`, `RT-12` y `RN-CFG-01..05` |
| ESP-CFG-02 | **Validación de coherencia global.** Una configuración no puede guardarse si deja el sistema en un estado operativamente inválido (ej. estación activa sin impresora asignada si hay impresión activa). | Previene errores operativos que la UI dispersa no detecta |
| ESP-CFG-03 | **Separación entre perfil y overrides.** El perfil de negocio define defaults; los overrides de `feature_flags` permiten activar/desactivar módulos específicos sin cambiar de perfil. | Resuelve `RN-CFG-03` (bar con cocina activa) |
| ESP-CFG-04 | **Toda mutación registra valores anterior y nuevo con redacción de secretos.** Se registra el estado antes y después, excluyendo PINs, hashes y tokens (`RN-AUD-06`). | Fortalece `RN-AUD-01` para auditoría forense sin filtrar credenciales |
| ESP-CFG-05 | **La UI de configuración solo es accesible para rol admin.** Ningún otro rol modifica parámetros globales ni tarifas. | Consistencia estricta con la matriz de permisos del Documento Maestro §7 y control antifraude |
| ESP-CFG-06 | **El módulo es funcionalmente completo en modo sin Internet.** Ninguna pantalla de configuración requiere recursos remotos. | Alineado con `RT-08` y con el modelo offline-first del proyecto |

---

## 5. Arquitectura del módulo

### 5.1 Visión general

```text
┌─────────────────────────────────────────────────────────────────┐
│                   CLIENTE (React + Radix UI)                    │
│                                                                 │
│  Settings/index.tsx ─── navegación lateral 15 secciones         │
│      ├─ sections/Business.tsx          (sección 1)              │
│      ├─ sections/Modules.tsx           (sección 2)              │
│      ├─ sections/Onboarding.tsx        (sección 3)              │
│      ├─ sections/Tables.tsx            (sección 4)              │
│      ├─ sections/Employees.tsx         (sección 5)              │
│      ├─ sections/Catalog.tsx           (sección 6)              │
│      ├─ sections/Printers.tsx          (sección 7)              │
│      ├─ sections/Delivery.tsx          (sección 8)              │
│      ├─ sections/Payments.tsx          (sección 9)              │
│      ├─ sections/Sessions.tsx          (sección 10)             │
│      ├─ sections/Cash.tsx              (sección 11)             │
│      ├─ sections/Audit.tsx             (sección 12)             │
│      ├─ sections/Reports.tsx           (sección 13)             │
│      ├─ sections/Network.tsx           (sección 14)             │
│      └─ sections/Backups.tsx           (sección 15)             │
└──────────────────────┬──────────────────────────────────────────┘
                       │ tRPC (HTTP) + Socket.io (eventos)
┌──────────────────────▼──────────────────────────────────────────┐
│            TRANSPORTE tRPC (Adaptadores delgados)               │
│                                                                 │
│  middlewares/permissions.ts  (guard transversal de Acceso)      │
│  middlewares/audit.ts        (contexto actor/deviceId/ip)       │
│                                                                 │
│  trpc/routers/{settings, business, tables, employees, catalog,  │
│    printers, delivery, payments, security, audit, reports,      │
│    network, backups}.ts  ──→ solo valida Zod y llama service.ts │
└──────────────────────┬──────────────────────────────────────────┘
                       │ frontera pública: service.ts (RT-12)
┌──────────────────────▼──────────────────────────────────────────┐
│       MÓDULOS DE DOMINIO (server/modules/<modulo>/)             │
│                                                                 │
│  • configuracion/service.ts  → settings, feature_flags,         │
│                                business_profile, printers,      │
│                                printer_routes                   │
│  • mesas/service.ts          → zones, tables                    │
│  • personal/service.ts       → employees, attendance            │
│  • catalogo/service.ts       → categories, products, recipes    │
│  • inventario/service.ts     → inventory_movements              │
│  • delivery/service.ts       → deliveries, delivery_zones       │
│  • ventas/service.ts         → sales, sale_payments,            │
│                                payment_methods                  │
│  • caja/service.ts           → shifts, cash_movements           │
│  • impresion/service.ts      → print_jobs, worker ESC/POS       │
│  • acceso/service.ts         → sessions, guard                  │
│  • auditoria/service.ts      → audit_log                        │
│  • respaldos/service.ts      → copias locales/externas/restore  │
│  • tiempo-real/service.ts    → eventos incrementales/snapshot   │
└──────────────────────┬──────────────────────────────────────────┘
                       │ repo.ts privado + Drizzle ORM
┌──────────────────────▼──────────────────────────────────────────┐
│              SQLITE (WAL + synchronous=FULL)                    │
└─────────────────────────────────────────────────────────────────┘
```

### 5.2 Decisiones de arquitectura

| ID | Decisión | Justificación |
|---|---|---|
| ARQ-CFG-01 | La capa tRPC se divide en **routers delgados por dominio funcional**, que solo validan input Zod, aplican el guard de Acceso y delegan al `service.ts` dueño. | Mantiene `RT-11` y `RT-12`; evita duplicar lógica de negocio fuera de `server/modules/` |
| ARQ-CFG-02 | Los tipos y schemas Zod viven en **`shared/settings.ts`** y **`shared/feature-flags.ts`**, nunca duplicados en cliente y servidor. | `RT-03`; previene drift de tipos |
| ARQ-CFG-03 | La configuración simple (nombre de negocio, IVA, idle timeouts) se persiste en la tabla **`settings` key-value tipada** con schemas Zod por categoría. | Flexibilidad para agregar configuraciones sin migración de esquema; validación por categoría |
| ARQ-CFG-04 | La configuración estructurada (mesas, empleados, impresoras, productos) se persiste en **tablas relacionales** dentro de su módulo propietario. | Consultas eficientes; integridad referencial; satisface `ARQ-02` del Documento Maestro |
| ARQ-CFG-05 | Los **feature flags** se modelan como tabla separada indexada por `(key, profile_id)` con marca `is_override`, no como columna en `business_profile`. | Permite defaults por perfil y overrides independientes; resuelve `RN-CFG-03` sin cambiar el perfil activo |
| ARQ-CFG-06 | Toda validación de coherencia global se ejecuta dentro del **`service.ts` correspondiente** en el servidor antes de confirmar la transacción. | Satisface `ESP-CFG-02`; previene configuraciones inválidas |
| ARQ-CFG-07 | Los eventos de tiempo real del módulo usan **eventos incrementales** (`settings:updated`, `tables:updated`) vía Socket.io, no difusión de estado completo. | Satisface `RN-RT-02` del Documento Maestro; reduce tráfico |

### 5.3 Ubicación en el repositorio

```text
client/src/pages/Settings/
├── index.tsx                    # layout + navegación lateral
├── sections/                    # 15 secciones (§8)
├── components/                  # formularios, tabs, validadores UI
└── hooks/                       # hooks tRPC tipados

server/modules/<modulo>/         # dueño real de lógica y datos (RT-12)
├── service.ts                   # frontera pública + transacciones + outbox
├── repo.ts                      # privado del módulo (Drizzle)
├── events.ts                    # emisión de eventos incrementales
└── schema.ts                    # tablas del módulo

server/trpc/routers/             # adaptadores tRPC delgados (§5.2 ARQ-CFG-01)
server/middlewares/
├── audit.ts                     # contexto actor/deviceId/commandId
├── permissions.ts               # guard de Acceso (RT-18)
└── idempotency.ts               # processed_commands (RT-05)

shared/
├── settings.ts                  # tipos + Zod schemas
├── feature-flags.ts             # catálogo de flags + defaults por perfil
└── money.ts                     # redondeo half-up en centavos (RN-DAT-01)
```

---

## 6. Modelo de datos

> **Nota de DDL:** los bloques SQL de esta sección son copias de referencia. La fuente normativa única es `docs/esquema-v2.md` §1; ante cualquier diferencia gana `esquema-v2.md`.
>
> **Nota de propiedad (`RT-11`):** Dentro de este esquema, **Configuración** es el único módulo escritor de `settings`, `feature_flags`, `business_profile`, `printers` y `printer_routes`. Las demás tablas listadas aquí (`zones`, `tables`, `payment_methods`, `delivery_zones`, `print_jobs`, `processed_commands`, `employees`, `audit_log`, `sessions`) se documentan por integración funcional y pertenecen a sus respectivos módulos propietarios (`docs/reglas.md` §4.2), accediéndose únicamente mediante su `service.ts`. El DDL completo de todas las tablas v2 está en `docs/esquema-v2.md`.

### 6.1 Tabla `settings`

Configuración simple key-value tipada (propiedad de **Configuración**).

```sql
CREATE TABLE settings (
  key          TEXT PRIMARY KEY,
  value        TEXT NOT NULL,          -- JSON serializado
  category     TEXT NOT NULL CHECK (category IN ('business','tax','session','security','cash','reports','backups','network','onboarding','migration','print','kds','https')),
  updated_by   TEXT NOT NULL,          -- employee id
  updated_at   TEXT NOT NULL           -- ISO-8601 UTC (RN-DAT-06)
);
CREATE INDEX idx_settings_category ON settings(category);
```

**Categorías y claves conocidas:**

| Categoría | Claves ejemplo | Schema Zod |
|---|---|---|
| `business` | `business.name`, `business.rfc`, `business.address`, `business.phone`, `business.currency`, `business.ticket_legend` | `BusinessSettingsSchema` |
| `tax` | `tax.iva_rate` (16 por defecto), `tax.rounding` (`half-up`) | `TaxSettingsSchema` |
| `session` | `session.idle_min_cashier`, `session.idle_min_waiter`, `session.idle_min_kitchen`, `session.idle_min_admin` | `SessionSettingsSchema` |
| `security` | `security.pin_rate_socket`, `security.pin_rate_ip`, `security.audit_retention_days`, `security.next_account_review_date` (F4-05, fecha `YYYY-MM-DD` o `null`) | `SecuritySettingsSchema` |
| `cash` | `cash.min_fund_cents`, `cash.movement_types`, `cash.rounding_cents` | `CashSettingsSchema` |
| `reports` | `reports.labor_target_pct_min`, `reports.labor_target_pct_max`, `reports.low_stock_default`, `reports.cash_difference_percent`, `reports.cash_difference_cents`, `reports.max_discount_percent`, `reports.max_discount_cents`, `reports.fraud_signals_enabled` | `ReportsSettingsSchema` |
| `backups` | `backups.interval_minutes`, `backups.external_path`, `backups.close_of_shift` | `BackupsSettingsSchema` |
| `network` | `network.host_ip`, `network.port` | `NetworkSettingsSchema` |
| `onboarding` | `onboarding.completed_at`, `onboarding.checklist`, `onboarding.no_printer_mode` | `OnboardingSettingsSchema` |
| `migration` | `migration.v2_completed_at` | `MigrationSettingsSchema` |
| `print` | `print.expo_always`, `print.packing_notes`, `print.beep`, `print.cut_mode` | `PrintSettingsSchema` (se añade en F1, ver `docs/modulo-impresion.md` §8) |
| `kds` | `kds.offline_threshold_seconds` (default 90 s; rango 0–3600, F3-03) | `KdsSettingsSchema` |
| `https` | `https.enabled` (default `false`), `https.port` (default `3443`) — HTTPS local opcional F3-07 | `HttpsSettingsSchema` |

**Reglas:**

- **ESP-CFG-07**: Toda escritura en `settings` **DEBE** validarse contra el schema Zod correspondiente a su categoría. Si falla, la transacción se revierte y se devuelve error tipado al cliente.
- **ESP-CFG-08**: Toda escritura **DEBE** registrar el valor anterior y el nuevo en `audit_log` con redacción de secretos (`RN-AUD-06`, ver §12).

### 6.2 Tabla `feature_flags`

Feature flags de módulos activos por perfil (propiedad de **Configuración**).

```sql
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

**Default de cada flag por perfil** (semilla inicial y restauración de defaults; ver `docs/reglas.md` §6.11):

| Flag | `restaurante` | `bar` | `taqueria` | `cafeteria` |
|---|---|---|---|---|
| `kitchen.enabled` | ✅ | ❌ | ✅ | ✅ |
| `bar.enabled` | ✅ | ✅ | ❌ | ✅ |
| `delivery.enabled` | ✅ | ❌ | ✅ | ✅ |
| `pickup.enabled` | ✅ | ❌ | ✅ | ✅ |
| `tables.enabled` | ✅ | ✅ | ❌ | ✅ |
| `expo.enabled` | ✅ | ❌ | ❌ | ✅ |
| `kds.enabled` | ✅ | ✅ | ✅ | ✅ |

**Reglas:**

- **ESP-CFG-09**: Un flag **PUEDE** tener un override (`is_override=1`) para activarlo o desactivarlo en un perfil respecto al default. El override **NO** cambia el perfil activo (`RN-CFG-03`). Para La Recaída Bar (perfil `bar`) se activa `kitchen.enabled=true` con `is_override=1` (D-05).
- **Perfil `bar` de La Recaída (F3-08):** al sembrar una instalación nueva, `bar` queda con flags efectivos `kitchen.enabled=true` (override, default `false`), `bar.enabled=true` (heredado, default `true`), `delivery.enabled=false`, `pickup.enabled=false`, `tables.enabled=true`, `expo.enabled=false` y `kds.enabled=true`. El perfil activo por defecto sigue siendo `restaurante`; el administrador activa `bar` cuando corresponde.
- **ESP-CFG-10**: Si `kitchen.enabled=true` en el perfil activo y `onboarding.no_printer_mode=false`, **DEBE** existir al menos una impresora activa de estación `kitchen` o un fallback definido. Lo mismo aplica a `bar.enabled=true` con estación `bar`. De lo contrario, la escritura se rechaza (`ESP-CFG-02`).
- **ESP-CFG-11**: Cambiar `kitchen.enabled` o `bar.enabled` de `true` a `false` con comandas pendientes en esa estación **DEBE** rechazarse con error `STATION_IN_USE`.

### 6.3 Tablas estructurales nuevas

#### 6.3.1 `business_profile` *(dueño: Configuración)*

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
```

Solo una fila puede tener `active=1`. Cambiar el perfil activo con comandas pendientes **DEBE** rechazarse (`RN-MES-02`).

#### 6.3.2 `zones` y `tables` *(dueño: Mesas)*

```sql
CREATE TABLE zones (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,              -- 'Salón', 'Terraza', 'Barra', 'Bar'
  profile_id   TEXT NOT NULL REFERENCES business_profile(id),
  layout_json  TEXT,
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE tables (
  id            TEXT PRIMARY KEY,
  zone_id       TEXT NOT NULL REFERENCES zones(id),
  number        TEXT NOT NULL,
  name          TEXT,
  capacity      INTEGER NOT NULL CHECK (capacity > 0),
  position_x    INTEGER NOT NULL DEFAULT 0,
  position_y    INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (zone_id, number)
);
```

**Reglas:**

- **ESP-CFG-12**: El estado `occupied` de una mesa es **derivado** de comandas no pagadas y no canceladas (`RN-MES-01`): `EXISTS (SELECT 1 FROM orders WHERE table_id = tables.id AND payment_status = 'unpaid' AND status <> 'cancelled')`. **NO DEBE** almacenarse como columna.
- **ESP-CFG-13**: La baja de una mesa con comandas pendientes **DEBE** rechazarse con `TABLE_HAS_OPEN_ORDERS`. Primero se transfieren o cierran las comandas.
- **ESP-CFG-14**: Conforme a la decisión cerrada `D-01` (`docs/reglas.md` §13), la fusión de mesas permanece **desactivada en v1/piloto** (solo transferencia a mesa libre). Cuando se habilite en F5+, requerirá override de manager y registro en `audit_log` con mesa origen, mesa destino, comandas consolidadas y actor.

#### 6.3.3 `printers` y `printer_routes` *(dueño: Configuración)*

```sql
CREATE TABLE printers (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  ip                    TEXT NOT NULL,       -- IPv4 fija (RN-IMP-11)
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

CREATE TABLE printer_routes (
  id            TEXT PRIMARY KEY,
  station       TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'cashier', 'expo')),
  category_id   TEXT REFERENCES categories(id),   -- NULL = ruta base de la estación; valor = override de categoría
  printer_id    TEXT NOT NULL REFERENCES printers(id),
  priority      INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0), -- 0 primaria; >0 fallback en cascada
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_printers_default_fallback ON printers(is_default_fallback) WHERE is_default_fallback = 1;
CREATE UNIQUE INDEX uq_printer_routes ON printer_routes(station, IFNULL(category_id, '*'), priority);
```

**Reglas:**

- **ESP-CFG-15**: Cada estación activa (`kitchen`, `bar`, `cashier`, `expo`) **DEBE** tener una ruta primaria `priority=0` con `category_id IS NULL` (ruta base) si hay impresión activa (`onboarding.no_printer_mode=false`). Una categoría **PUEDE** definir rutas propias (`category_id` no nulo) que sobreescriben la ruta base de su estación; prioridades > 0 son fallbacks en cascada. Cada ítem resuelve a una sola impresora primaria (`RN-IMP-01`). Los productos **PUEDEN** hacer override de estación (`station_override`, `RN-CAT-02`).
- **ESP-CFG-16**: Solo una impresora puede tener `is_default_fallback=1`. Cambiar esta marca desmarca la anterior en la misma transacción.
- **ESP-CFG-17**: El estado en vivo de la impresora (`online`/`offline`/`no_paper`/`open_cover`/`cutter_error`/`unknown`) se consulta vía `DLE EOT` (`RN-IMP-08`) con timeout corto (1.5–2 s) y degradación elegante si `supports_dle_eot=0` o el clon no responde manteniendo TCP:9100 abierto; **NO** se persiste en `printers` y se cachea en memoria con TTL de 30 segundos.

#### 6.3.4 `payment_methods` *(dueño: Ventas y Pagos)*

```sql
CREATE TABLE payment_methods (
  id              TEXT PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,       -- 'cash' | 'card' | 'transfer' | 'mixed'
  name            TEXT NOT NULL,
  requires_change INTEGER NOT NULL DEFAULT 0 CHECK (requires_change IN (0, 1)),
  opens_drawer    INTEGER NOT NULL DEFAULT 0 CHECK (opens_drawer IN (0, 1)),  -- RN-IMP-09
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
```

#### 6.3.5 `delivery_zones` *(dueño: Delivery)*

```sql
CREATE TABLE delivery_zones (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  fee_cents         INTEGER NOT NULL CHECK (fee_cents >= 0),   -- RT-04
  promised_minutes  INTEGER NOT NULL DEFAULT 30 CHECK (promised_minutes > 0),
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  updated_by        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
```

#### 6.3.6 `print_jobs` *(dueño: Impresión)* y `processed_commands` *(Plataforma)*

Declaradas aquí por referencia de integración con §8.7 y la idempotencia transversal `RT-05`:

```sql
CREATE TABLE print_jobs (
  id              TEXT PRIMARY KEY,
  printer_id      TEXT NOT NULL REFERENCES printers(id),
  document_type   TEXT NOT NULL CHECK (document_type IN ('order_delta', 'void_ticket', 'expo_ticket', 'sale_ticket', 'delivery_ticket', 'test_print')),
  document_id     TEXT NOT NULL,          -- id de la orden, venta, delivery o 'test'
  payload_json    TEXT NOT NULL,          -- bytes ESC/POS en base64 + metadata de render
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'done', 'failed', 'retry', 'dead_letter')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error      TEXT,
  command_id      TEXT NOT NULL,          -- RT-05 idempotencia
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (command_id, printer_id, document_type)
);
CREATE INDEX idx_print_jobs_status ON print_jobs(status);
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, status);

CREATE TABLE processed_commands (
  command_id     TEXT PRIMARY KEY,
  module         TEXT NOT NULL,
  result_json    TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
```

### 6.4 Modificaciones a tablas existentes

#### 6.4.1 `employees` *(dueño: Personal)* y `products` *(dueño: Catálogo)*

```sql
ALTER TABLE employees ADD COLUMN rate_cents_per_hour INTEGER NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN hire_date TEXT;
-- active ya existe en el modelo actual

-- Productos v2 (D-06, D-07; DDL completo en docs/esquema-v2.md):
-- sku, name, category_id, sellable, ingredient, track_stock, station_override,
-- price_cents, cost_cents, min_stock, emoji, active, updated_by, updated_at
-- El stock sale de products y pasa a ser proyección del ledger de Inventario.
```

**Reglas:**

- **ESP-CFG-18**: `rate_cents_per_hour` en centavos (`RT-04`); `0` significa "sin tarifa configurada".
- **ESP-CFG-19**: La baja lógica de un empleado (`active=false`) **NO DEBE** eliminar sus fichajes, ventas, ni entradas de auditoría (`RN-DAT-08`).

#### 6.4.2 `audit_log` *(dueño: Auditoría)*

```sql
CREATE TABLE audit_log (
  id              TEXT PRIMARY KEY,
  created_at      TEXT NOT NULL,
  actor_id        TEXT NOT NULL,          -- employee id o 'system'
  actor_name      TEXT NOT NULL,
  module          TEXT NOT NULL,          -- 'settings' | 'tables' | 'employees' | ...
  entity          TEXT NOT NULL,
  entity_id       TEXT,
  action          TEXT NOT NULL,          -- 'create' | 'update' | 'deactivate' | 'denied' | ...
  detail          TEXT,
  previous_value  TEXT,                   -- JSON redactado
  new_value       TEXT,                   -- JSON redactado
  reason          TEXT,
  command_id      TEXT,
  device_id       TEXT,
  ip              TEXT
);
```

**Reglas:**

- **ESP-CFG-20**: Toda mutación de configuración **DEBE** escribir `module='settings'` (o el módulo correspondiente) y los valores anterior/nuevo en `audit_log` (`ESP-CFG-04`), redactando obligatoriamente `pin`, `pin_hash`, códigos de activación y tokens (`RN-AUD-06`).
- **ESP-CFG-21**: La retención por defecto de `audit_log` es de 365 días, configurable en `settings.security.audit_retention_days` (`RN-AUD-02`). El tope actual de 500 entradas se elimina en la migración v1→v2.

#### 6.4.3 `sessions` *(dueño: Acceso)*

```sql
CREATE TABLE sessions (
  token_hash      TEXT PRIMARY KEY,       -- SHA-256 del token entregado al cliente
  employee_id     TEXT NOT NULL REFERENCES employees(id),
  device_id       TEXT,
  idle_minutes    INTEGER NOT NULL CHECK (idle_minutes BETWEEN 5 AND 15), -- según rol (RN-SES-02)
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  expires_at      TEXT NOT NULL,          -- fin de jornada
  revoked_at      TEXT,
  revoked_reason  TEXT                    -- idle | logout | backup_restore | expired
);
```

**Reglas:**

- **ESP-CFG-22**: Las sesiones **DEBEN** persistir en SQLite y sobrevivir reinicio del servidor (`RN-SES-03`). Desde F3-01 la composición raíz (`LocalPosStore`/HTTP/Socket.io) usa `sessions` y un job de expiración por inactividad que emite `auth:expired` con `reason='idle'`.
- **ESP-CFG-23**: El idle timeout se evalúa por rol (`RN-SES-02`, `D-02`): **caja 10 min** (configurable 5–15 min), mesero 10 min, cocina 15 min, admin 10 min. Los valores se configuran en `settings.session` y **nunca cierran fichajes abiertos** (`RN-PER-02`).

### 6.5 Estrategia de migración v1 → v2

La migración se ejecuta en la **Fase F2** de la hoja de ruta del Documento Maestro. Sigue este protocolo:

1. **Respaldo previo verificado** (`RN-BAK-04`): `wal_checkpoint(TRUNCATE)` + copia a `backups/pre-migration-<timestamp>.db`.
2. **Detección** de `pos_state(id=1)` con blob JSON.
3. **Parseo** del blob y población de tablas relacionales nuevas en su módulo propietario, aplicando los mapeos de `docs/reglas.md` §5.3.
4. **Verificación de totales**: comparar sumas de ventas, stock, contadores entre blob y tablas.
5. **Cuarentena del blob original** en `backups/pos_state-v1-<timestamp>.json` antes de eliminarlo.
6. **Marcar migración completada** en `settings.migration.v2_completed_at`.
7. **Si cualquier verificación falla**: rollback completo y restauración del respaldo; el arranque se detiene con error explícito (`MIGRATION_FAILED`).

**Regla ESP-CFG-24**: La migración es **idempotente**. Si el arranque detecta `migration.v2_completed_at` ya establecido, se salta la migración sin efecto.

---

## 7. Sistema de permisos

### 7.1 Matriz de permisos del módulo (UI de Configuración)

| Sección | Admin | Cajero | Mesero | Cocina/Bar | Repartidor |
|---|---|---|---|---|---|
| 1. Negocio | ✅ | — | — | — | — |
| 2. Perfil y módulos | ✅ | — | — | — | — |
| 3. Activación inicial | ✅ | — | — | — | — |
| 4. Mesas y zonas | ✅ | 👁️ lectura | 👁️ lectura | — | — |
| 5. Personal | ✅ | — | — | — | — |
| 6. Catálogo | ✅ | — | — | — | — |
| 7. Impresoras y ruteo | ✅ | — | — | — | — |
| 8. Delivery (zonas y fees) | ✅ | — | — | — | — |
| 9. Pagos (métodos y cajón) | ✅ | — | — | — | — |
| 10. Sesiones y seguridad | ✅ | — | — | — | — |
| 11. Caja y turnos (reglas globales) | ✅ | 👁️ lectura | — | — | — |
| 12. Auditoría | ✅ | — | — | — | — |
| 13. Reportes (umbrales y auditoría) | ✅ | — | — | — | — |
| 14. Red y servidor | ✅ | — | — | — | — |
| 15. Respaldos | ✅ | — | — | — | — |

> **Nota operativa:** En las pantallas operativas fuera de Configuración (`docs/reglas.md` §7), el **Cajero** sí tiene acceso `✅` para operar su turno de Caja, asignar repartidores/zonas en Delivery y consultar **reportes operativos de su turno**, pero **no** modifica parámetros administrativos globales.

**Leyenda:** ✅ escritura · 👁️ solo lectura · — sin acceso

### 7.2 Reglas de permisos

- **ESP-CFG-25**: El rol admin **DEBE** ser el único que puede modificar configuraciones que afecten la operación global (negocio, perfil, módulos activos, tarifas de delivery, reglas de caja, impresoras, seguridad, respaldos).
- **ESP-CFG-26**: El cajero **NO DEBE** modificar tarifas de delivery (`delivery_zones.fee_cents`), reglas de redondeo/fondo mínimo de caja ni métodos de pago globales, previniendo manipulación interna de cobros (`RN-AUD-03`).
- **ESP-CFG-27**: La separación entre **reportes operativos** (visibles para Cajero en su módulo de Caja/Reportes) y **reportes de auditoría/fraude y configuración de umbrales** (Admin-only dentro de Configuración sección 13) **DEBE** aplicarse con permisos diferenciados en el guard de Acceso.
- **ESP-CFG-28**: Todo intento de escritura por un rol sin permiso **DEBE** registrar entrada en `audit_log` con `module='permission_denied'`, actor, sección y acción solicitada.

---

## 8. Especificación funcional por sección

### 8.1 Sección 1 — Negocio e identidad

**Estado en el repo:** 🟡 Parcial (`settings` dentro del blob `pos_state`)

**Propósito:** configurar los datos fiscales y de identidad del negocio que aparecen en tickets, reportes y respaldos.

**Campos:**

| Campo | Tipo | Default | Validación |
|---|---|---|---|
| `business.name` | string (1–120) | — | Requerido; único por instalación |
| `business.rfc` | string (12–13) | `null` | Opcional; regex RFC mexicano si presente |
| `business.address` | string (≤300) | `null` | Opcional |
| `business.phone` | string (≤20) | `null` | Opcional |
| `business.currency` | `'MXN'` | `'MXN'` | Fijo en v1; editable en v2 |
| `tax.iva_rate` | integer (0–100) | `16` | Requerido; en puntos porcentuales |
| `tax.rounding` | `'half-up'` | `'half-up'` | Fijo en v1 |
| `business.ticket_legend` | string (≤120) | `'Comprobante operativo no fiscal'` | Requerido |

**Reglas:**

- **ESP-CFG-29**: El campo `business.name` es obligatorio para completar el onboarding (§8.3).
- **ESP-CFG-30**: Cambiar `tax.iva_rate` **NO DEBE** alterar ventas históricas (`RN-DAT-02`). Las ventas previas congelan el IVA vigente en `order_items`.
- **ESP-CFG-31**: La leyenda del ticket **NO DEBE** contener la palabra "factura" ni referencias a CFDI (`RN-CAJ-05`); el módulo fiscal vive separado.

**Criterios de aceptación:**

- El cambio de IVA a 8 % genera nueva venta con 8 % en `order_items.tax_rate_pct`, pero ventas previas mantienen 16 %.
- La leyenda "Comprobante operativo no fiscal" aparece en el ticket de prueba.

---

### 8.2 Sección 2 — Perfil y módulos activos

**Estado en el repo:** ✅ Implementado (F3-08: `business.profile.state/validate/configure`, `feature_flags` con overrides, UI sección 2 conectada y coherencia en servidor)

**Propósito:** configurar el perfil de negocio (`restaurante`/`bar`/`taqueria`/`cafeteria`) y los módulos activos, con overrides independientes (`D-05`).

**Funcionalidad (F3-08):**

1. **Selector de perfil:** 4 perfiles (`restaurante`, `bar`, `taqueria`, `cafeteria`). Al seleccionar, el adaptador presenta los flags efectivos del perfil calculados por el servidor (solo Admin puede leerlos o guardar).
2. **Toggles de módulos activos:** cocina, barra, delivery, retiro, mesas, expo, KDS. Cada toggle muestra insignia `Heredado` (`is_override=0`) u `Override` (`is_override=1`); «Heredar del perfil» restaura el default del perfil.
3. **Indicador de coherencia:** insignia `Coherente`/`Incoherente` y alerta roja con los errores devueltos por `business.profile.validate` (borrador) y por `business.profile.state` (estado guardado). Si falta impresora para una estación activa o hay comandas pendientes, se bloquea «Guardar cambios» y el servidor rechaza igualmente la escritura.
4. **Bloqueo por comandas pendientes:** si cambia de perfil con comandas pendientes, el borrador queda `Incoherente` y `profile.set`/`profile.configure` devuelve `PENDING_ORDERS_EXIST` (`RN-MES-02`, P-17).
5. **Runtime:** al crear una comanda, una estación desactivada redirige su producción a la otra; el flag `expo.enabled` junto con `print.expo_always=true` controla el encolado de `expo_ticket`.

**Reglas:**

- **ESP-CFG-32**: El perfil activo **DEBE** ser uno solo a la vez. Cambiar de perfil archiva el anterior en `business_profile` con `active=0` y `activated_at=NULL`, y activa el nuevo.
- **ESP-CFG-33**: Un override de feature **DEBE** poder activar un módulo que el perfil tiene apagado (ej. bar con cocina activa, `RN-CFG-03`, `D-05`), pero **NO DEBE** poder desactivar un módulo necesario para comandas u órdenes activas (ej. no se puede desactivar `kds.enabled` en Restaurante sin antes resolver comandas abiertas o reasignar categorías).
- **ESP-CFG-34**: Si `kitchen.enabled=true` (heredado u override) y `onboarding.no_printer_mode=false`, **DEBE** existir al menos una impresora activa de estación `kitchen` o un fallback definido (`ESP-CFG-10`). Igual para `bar.enabled`.
- **ESP-CFG-35**: Cambiar el perfil activo **DEBE** registrarse en `audit_log` con el perfil anterior y el nuevo.

**Criterios de aceptación (`P-16`, `P-17`):**

- Bar con override `kitchen.enabled=true` → estación cocina imprime sin cambiar perfil activo (`P-16`).
- Cambio de perfil con comandas pendientes → bloqueado con error `PENDING_ORDERS_EXIST` (`P-17`).

---

### 8.3 Sección 3 — Activación inicial (onboarding)

**Estado en el repo:** ✅ Implementado (F3-05: checklist de 7 ítems, guards `ONBOARDING_INCOMPLETE`, bypass auditado, modo consulta y purga del PIN)

**Propósito:** guiar la configuración mínima obligatoria antes de operar por primera vez. Bloquea el POS, Caja, Inventario y Mesas hasta completarla (`RN-CFG-01`).

**Checklist guiado (7 ítems):**

| # | Ítem | Validación real | Bloquea operación |
|---|---|---|---|
| 1 | Perfil de negocio configurado | Perfil activo y `settings.business.name` no vacío (`ESP-CFG-29`) | ✅ |
| 2 | Al menos un empleado admin con PIN | `employees` activo con rol `admin` y `pin_hash` no vacío | ✅ |
| 3 | Al menos una impresora configurada *(o modo Solo KDS)* | Impresora activa en `printers`, o `onboarding.no_printer_mode=true` | ✅ |
| 4 | Al menos una categoría y un producto | Categoría activa y producto activo en Catálogo | ✅ |
| 5 | Al menos una zona/mesa o delivery configurado | Zona o mesa activa en Mesas, o zona de delivery activa | ✅ |
| 6 | Al menos un método de pago activo | `payment_methods` con al menos un método `active=1` | ✅ |
| 7 | Test print exitoso o modo "Solo KDS" aceptado | `print_jobs` con `document_type='test_print'` y `status='done'`, o `onboarding.no_printer_mode=true` confirmado por Admin | ✅ |

**Reglas:**

- **ESP-CFG-36**: El onboarding **DEBE** estar completo para habilitar POS, Caja, Inventario y Mesas (`RN-CFG-01`). Los endpoints operativos responden `ONBOARDING_INCOMPLETE`; la UI puede bloquear, pero el servidor valida.
- **ESP-CFG-37**: El PIN de activación inicial es desechable y **DEBE** purgarse de disco al completar el onboarding o al cambiar el PIN (`RN-CFG-02`). La purga deja un marcador sin secretos y audita `initial_pin_purged`.
- **ESP-CFG-38**: El checklist **NO DEBE** permitir saltos: los ítems bloqueantes se completan en orden y con validación real. Para pruebas o contingencia sin impresora física, el Admin **PUEDE** activar explícitamente `onboarding.no_printer_mode=true` con motivo obligatorio (auditoría `action='onboarding_bypass'` con motivo, actor y timestamp, `RN-CFG-04`). El bypass satisface los ítems 3 y 7 y libera KDS sin impresora; el fallback papel de F3-03 sigue activo.
- **ESP-CFG-39**: Una vez completo el onboarding (`onboarding.completed_at`), la sección queda en modo **consulta** para el admin: las mutaciones responden `CONFLICT` y se usa cada sección individual para re-configurar.
- **ESP-CFG-40**: El onboarding **PUEDE** repetirse en instalaciones nuevas; en instalaciones existentes no.
- **ESP-CFG-41**: Al completar se emite `onboarding:completed` (`{ completedAt, noPrinterMode }`) solo a Admin; `getOnboardingStatus` devuelve `{ completedAt, completed, readOnly, checklist, noPrinterMode }`.

**Criterios de aceptación (`P-15`, `P-23`, `P-29`):**

- Instalación nueva sin onboarding completo → POS/Caja/Inventario/Mesas bloqueados con `ONBOARDING_INCOMPLETE` y mensaje "Configure el sistema antes de operar".
- Onboarding completo (con las 7 validaciones, test print `done` o modo "Solo KDS" auditado) → acceso liberado.
- Estación activa sin impresora asignada → no permite guardar salvo `onboarding.no_printer_mode=true` (`P-23`).
- Desactivar una estación con comandas abiertas → `STATION_IN_USE` (`P-29`).

---

### 8.4 Sección 4 — Mesas y zonas

**Estado en el repo:** 🟡 Parcial (layout por perfil y transferencia/cobro en `store.ts`)

**Propósito:** gestionar la topología física del salón (zonas y mesas).

**Funcionalidad:**

1. **CRUD de zonas:** nombre, perfil asociado, layout inicial.
2. **CRUD de mesas:** número único por zona, capacidad, posición X/Y en cuadrícula.
3. **Editor visual drag & drop** *(alcance post-piloto `F5+`; en `F4` basta CRUD con orden/coordenadas simples)*.
4. **Transferencia de comandas entre mesas:** destino libre (`RN-MES-03`).
5. **Fusión de mesas** *(desactivada en v1/piloto por decisión `D-01`; reservada para `F5+`)*.

**Reglas:**

- **ESP-CFG-41**: El número de mesa es único por zona, no global. Ej. Zona Salón puede tener mesa "01" y Zona Terraza también.
- **ESP-CFG-42**: La baja lógica de una mesa (`active=0`) con comandas pendientes **DEBE** rechazarse con `TABLE_HAS_OPEN_ORDERS` (`ESP-CFG-13`).
- **ESP-CFG-43**: La transferencia de comandas entre mesas requiere que el destino esté libre (`RN-MES-03`, regla vigente en v1).
- **ESP-CFG-44**: El estado `occupied` de las mesas **NO DEBE** almacenarse; se deriva con `EXISTS (SELECT 1 FROM orders WHERE table_id = tables.id AND payment_status = 'unpaid' AND status <> 'cancelled')` (`ESP-CFG-12`).
- **ESP-CFG-45**: La fusión de mesas permanece **desactivada en v1/piloto** (`D-01`). Si se habilita en `F5+`, **DEBE** requerir override de manager y registrar en auditoría mesa origen, destino, comandas consolidadas, actor y motivo.

**Criterios de aceptación (`P-24`):**

- Cambio de zona o alta de mesa persiste en DB y se refleja en POS de meseros en ≤1 s vía evento incremental `tables:updated`.
- Baja de mesa con comanda abierta → error `TABLE_HAS_OPEN_ORDERS` (`P-24`).

---

### 8.5 Sección 5 — Personal

**Estado en el repo:** 🟡 Parcial (CRUD básico vía `employee:save`; asistencia automática al login/logout)

**Propósito:** gestionar empleados, roles, PINs, tarifas y asistencia.

**Funcionalidad:**

1. **CRUD de empleados:** nombre, rol, PIN (4 dígitos), tarifa/hora en centavos opcional, fecha de ingreso.
2. **Reset de PIN:** genera nuevo PIN, audita quién lo pidió (sin guardar el PIN en auditoría ni logs).
3. **Asistencia:** ver fichajes abiertos y cerrados por empleado; corregir con motivo y auditoría.
4. **Cierre de turno:** cierra todos los fichajes abiertos automáticamente (`RN-PER-06`).
5. **Lista de empleados activos e inactivos** (baja lógica).

**Reglas:**

- **ESP-CFG-46**: El PIN **DEBE** hashearse con scrypt y sal aleatoria por empleado (`RN-PER-01`) al crear o cambiar.
- **ESP-CFG-47**: El PIN **NUNCA** se devuelve al cliente en listados ni consultas (`employees.list()` no incluye `pin_hash` ni `pin_plain`) ni se escribe en `audit_log` (`RN-PER-03`, `RN-AUD-06`). La verificación ocurre solo en server.
- **ESP-CFG-48**: El fichaje es automático: entrada al autenticar, salida al cerrar sesión o cerrar turno (`RN-PER-02`). **Un solo fichaje abierto por empleado**; abrir uno ya abierto devuelve error `ATTENDANCE_ALREADY_OPEN`.
- **ESP-CFG-49**: El idle timeout (`RN-SES-02`) **NO DEBE** cerrar fichajes abiertos. Solo el logout explícito o el cierre de turno lo hacen.
- **ESP-CFG-50**: La baja lógica de un empleado con fichajes abiertos **DEBE** cerrar esos fichajes primero, con nota "cierre por baja de empleado".
- **ESP-CFG-51**: La corrección manual de asistencia **DEBE** requerir rol admin, motivo y auditoría (`RN-PER-06`).

**Criterios de aceptación (`P-20`, `P-28`):**

- Idle timeout de caja (10 min por defecto, configurable 5–15) → sesión cerrada pero fichaje sigue abierto; reauth no duplica fichaje (`P-20`).
- PIN incorrecto 5 veces → cuenta bloqueada 5 min por socket (`RN-SES-01`, `P-28`).

---

### 8.6 Sección 6 — Catálogo

**Estado en el repo:** 🟡 Parcial (CRUD de productos y recetas sobre el blob; soporte de estación y flags `type`)

**Propósito:** gestionar categorías, productos, recetas e inventario con relación a estaciones e impresión.

**Funcionalidad:**

1. **CRUD de categorías:** nombre, estación por defecto (`kitchen`/`bar`), ruta de impresión (relación con §8.7).
2. **CRUD de productos:** SKU único case-insensitive, flags combinables (`sellable`/`ingredient`), `trackStock` (`D-07`), `stationOverride` opcional, precio, costo, `minStock`, receta.
3. **CRUD de recetas:** ingredientes + cantidades.
4. **Edición de stock:** delega al servicio de Inventario generando movimiento de kardex con motivo "Edición de producto" (`RN-CAT-03`).
5. **Baja lógica** de productos y categorías.

**Reglas:**

- **ESP-CFG-52**: Un producto **PUEDE** ser simultáneamente `sellable` e `ingredient` (`D-06`, ej. salsa que se vende como extra y se usa en receta) y configurar `trackStock` (`D-07`, booleano). El flag `sellable` controla si aparece en POS.
- **ESP-CFG-53**: El SKU **DEBE** ser único por instalación, comparación case-insensitive.
- **ESP-CFG-54**: Toda categoría **DEBE** tener estación por defecto (`kitchen` o `bar`) y **DEBE** resolver a una impresora primaria vía `printer_routes` (`ESP-CFG-15`) cuando haya impresión activa. Un producto **PUEDE** definir `stationOverride` (`kitchen`/`bar`) si pertenece a una categoría mixta (`RN-CAT-02`).
- **ESP-CFG-55**: El precio y costo se almacenan en centavos (`price_cents`, `cost_cents`; `RN-DAT-01`) y **DEBEN** ser ≥ 0.
- **ESP-CFG-56**: Un producto activo con `sellable=true` **PUEDE** tener precio `= 0` (ej. extras o cortesías sin costo, `RN-CAT-03`), mostrando una confirmación/advertencia preventiva en la UI de catálogo para evitar capturas accidentales.
- **ESP-CFG-57**: La baja de una categoría con productos activos **DEBE** rechazarse con `CATEGORY_HAS_ACTIVE_PRODUCTS`; primero se reasignan o desactivan los productos.
- **ESP-CFG-58**: Cambiar precio o costo **NO DEBE** alterar ventas históricas (`RN-DAT-02`).

**Criterios de aceptación (`P-22`, `P-23`):**

- Producto combinado (`sellable + ingredient`) descuenta insumos al vender y aparece en POS (`P-22`).
- Estación activa sin impresora asignada → no permite guardar si (`kitchen.enabled` o `bar.enabled`) y `onboarding.no_printer_mode=false` (`P-23`).

---

### 8.7 Sección 7 — Impresoras y ruteo

**Estado en el repo:** ❌ Falta (módulo completo pendiente, `docs/modulo-impresion.md`)

**Propósito:** configurar impresoras ESC/POS por TCP:9100, rutear categorías/estaciones a impresoras, probar impresión y monitorear estado.

**Funcionalidad:**

1. **CRUD de impresoras:** nombre, IP, puerto (9100), estación (`kitchen`/`bar`/`cashier`/`expo`), ancho (80 mm), `codepage` (`PC858`/`CP850`/`WPC1252`), `supports_dle_eot`, default-fallback.
2. **Ruteo:** ruta base `priority=0` por estación + overrides por categoría + fallbacks en cascada.
3. **Test print:** por impresora, botón "Probar impresión".
4. **Estado en vivo:** online/offline, sin papel, tapa abierta, error de cutter (`DLE EOT`, `RN-IMP-08`).
5. **Cola de impresión:** ver `print_jobs` en `queued`, `retry`, `dead_letter`; reimprimir manualmente.
6. **Configuración de cajón de dinero:** marcar el método de pago que abre el cajón (`payment_methods.opens_drawer`, `RN-IMP-09`).

**Reglas:**

- **ESP-CFG-59**: Cada estación activa **DEBE** tener exactamente una ruta base primaria (`priority=0`, `category_id IS NULL`). Una categoría **PUEDE** tener su propia ruta primaria (`priority=0`) que sobreescribe la base; fallbacks con `priority>0` son opcionales (`ESP-CFG-15`).
- **ESP-CFG-60**: Si una impresora se marca `is_default_fallback=1`, las demás **DEBEN** tenerlo en `0` (transacción atómica).
- **ESP-CFG-61**: El test print **DEBE** ejecutarse contra la impresora real (vía el worker serializado por IP) y reportar éxito (ticket en <3 s) o error claro (`PRINTER_OFFLINE`, `PRINTER_UNREACHABLE`, `PRINT_FAILED`).
- **ESP-CFG-62**: El estado en vivo **NO** se persiste; se consulta bajo demanda con `DLE EOT` (timeout 1.5–2 s y degradación elegante si `supports_dle_eot=0`) y se cachea 30 s (`ESP-CFG-17`).
- **ESP-CFG-63**: La reimpresión manual **DEBE** marcarse en el ticket como "REIMPRESIÓN / COPIA" y auditarse (`RN-IMP-06`).
- **ESP-CFG-64**: Los jobs en `dead_letter` **PUEDEN** reimprimirse desde esta sección por el admin.
- **ESP-CFG-65**: La baja de una impresora con rutas activas **DEBE** rechazarse con `PRINTER_IN_USE`; primero se reasignan las rutas.

**Criterios de aceptación (`P-18`, `P-25`):**

- Test print en impresora activa → ticket de prueba en <3 s (`P-18`).
- Test print en impresora offline → error claro sin colgar el servidor.
- Cola de impresión muestra jobs en `retry` / `dead_letter` y permite reimprimir con leyenda "REIMPRESIÓN" y auditoría (`P-25`).

---

### 8.8 Sección 8 — Delivery

**Estado en el repo:** 🟡 Parcial (delivery funcional con fee global; sin zonas ni zonas configurables)

**Propósito:** configurar zonas de delivery, tarifas de envío (`fee_cents`) y hora prometida; consultar repartidores disponibles (administrado solo por **Admin**, `ESP-CFG-26`).

**Funcionalidad:**

1. **CRUD de zonas de delivery:** nombre, fee en centavos, `promised_minutes` (default 30; 45/60 para zonas lejanas).
2. **Lista de repartidores:** consulta de empleados con rol `courier` activos.
3. **Hora prometida:** offset configurable por zona; usada en el ticket (`RN-DEL-04`).

**Reglas:**

- **ESP-CFG-66**: El fee de envío se suma al subtotal **antes** de impuesto (`RN-DEL-06`).
- **ESP-CFG-67**: El fee se almacena en centavos (`RT-04`) y solo puede ser creado o editado por Admin (`ESP-CFG-26`).
- **ESP-CFG-68**: La asignación operativa de repartidor a un pedido la hace caja o admin en el módulo operativo de Delivery (`RN-DEL-02`); esta sección solo administra el catálogo de zonas y muestra los repartidores activos.
- **ESP-CFG-69**: La baja lógica de una zona **NO** afecta pedidos históricos; solo impide nuevas asignaciones.

**Criterios de aceptación:**

- Fee de $50.00 MXN → ticket de delivery muestra $50.00 antes de IVA.
- Zona inactiva → no aparece en POS de delivery.

---

### 8.9 Sección 9 — Pagos

**Estado en el repo:** 🟡 Parcial (métodos fijos en código/cliente)

**Propósito:** configurar métodos de pago activos y comportamiento del cajón de dinero.

**Funcionalidad:**

1. **Toggles de métodos:** efectivo, tarjeta, transferencia, mixto.
2. **Configuración de cajón:** qué método abre el cajón (`payment_methods.opens_drawer`, `RN-IMP-09`).
3. **Requiere cambio:** marcar efectivo como "requiere cambio" (impacta UI de cobro).

**Reglas:**

- **ESP-CFG-70**: El método `mixed` (mixto) **SIEMPRE** debe estar disponible si al menos dos métodos están activos (`RN-PAG-01`).
- **ESP-CFG-71**: El cajón de dinero **DEBE** abrirse con pulso ESC/POS desde la impresora de estación `cashier` (`RN-IMP-09`). Si no hay impresora de caja configurada, el campo `opens_drawer` no tiene efecto.
- **ESP-CFG-72**: La apertura manual del cajón **DEBE** registrarse en auditoría con actor y motivo.
- **ESP-CFG-73**: Ningún dato de tarjeta entra a la base (`RN-PAG-06`). Esta sección **NO** configura terminales bancarias; solo métodos.

**Criterios de aceptación:**

- Desglose mixto debe sumar exactamente el total (`RN-PAG-01`) — validado en Ventas/POS, configurado aquí como método activo.

---

### 8.10 Sección 10 — Sesiones y seguridad

**Estado en el repo:** 🟡 Parcial (rate limit PIN por socket e IP; sesiones en memoria)

**Propósito:** configurar idle timeouts por rol, rate limits y recordatorio de revisión de cuentas.

**Funcionalidad:**

1. **Idle timeouts por rol:** `cashier`, `waiter`, `kitchen`, `admin`.
2. **Rate limits:** intentos de PIN por socket y por IP.
3. **Persistencia de sesiones:** activada por defecto; sin toggle (`RN-SES-03`).
4. **Recordatorio de revisión de cuentas:** fecha de próxima revisión (cada 6 meses, `RN-SES-06`).

**Reglas:**

- **ESP-CFG-74**: Los idle timeouts **DEBEN** ser ≤ 15 min para cumplir PCI 8.2.8 (`RN-SES-02`). Valores por defecto por rol (`D-02`): **caja 10 min** (rango configurable 5–15 min), mesero 10 min, cocina 15 min, admin 10 min.
- **ESP-CFG-75**: El rate limit por socket (5/5 min) y por IP (20) es configurable pero **NO DEBE** poder desactivarse (`RN-SES-01`).
- **ESP-CFG-76**: Las sesiones **DEBEN** persistir en SQLite y sobrevivir reinicio del server (`RN-SES-03`).
- **ESP-CFG-77**: El idle timeout **NO DEBE** cerrar fichajes abiertos (`ESP-CFG-49`).
- **ESP-CFG-78**: Restaurar un respaldo **INVALIDA** todas las sesiones activas y fuerza relogin (`RN-BAK-03`).

**Criterios de aceptación (`P-20`):**

- Idle de caja (10 min por defecto o valor configurado) → sesión cerrada, fichaje abierto, reauth no duplica fichaje (`P-20`).
- Reinicio del server → sesiones persistidas, no desloguea.

---

### 8.11 Sección 11 — Caja y turnos

**Estado en el repo:** 🟡 Parcial (caja funcional; sin configuración global)

**Propósito:** configurar reglas globales de caja: fondo mínimo, catálogo de tipos de movimiento y redondeo (solo **Admin**, `ESP-CFG-26`).

**Funcionalidad:**

1. **Fondo mínimo de apertura:** monto en centavos.
2. **Tipos de movimiento:** catálogo de motivos predefinidos para entrada/salida.
3. **Redondeo de efectivo:** a moneda disponible (`0.50`, `1.00`, `5.00`, `10.00` MXN).
4. **Historial de cortes:** consulta de cortes anteriores.

**Reglas:**

- **ESP-CFG-79**: El fondo mínimo **DEBE** ser ≥ 0 y en centavos (`RT-04`).
- **ESP-CFG-80**: Los tipos de movimiento **DEBEN** tener motivo; no se aceptan movimientos sin motivo (`RN-CAJ-02`).
- **ESP-CFG-81**: El corte **NO** es el cierre fiscal (`RN-CAJ-05`); CFDI vive en módulo separado.
- **ESP-CFG-82**: El corte se calcula en centavos (`RN-CAJ-06`).
- **ESP-CFG-83**: Solo cuentan ventas dentro de la ventana del turno (`RN-CAJ-03`); las de fuera se revelan como diferencia explicable.

**Criterios de aceptación:**

- Corte con venta fuera de turno → diferencia explicable, no error.

---

### 8.12 Sección 12 — Auditoría

**Estado en el repo:** ✅ Implementado (F3-06: retención ≥365, CSV sin secretos, visor filtrado y señales de fraude; job de archivo a `archive/` documentado como F3-06b post-piloto)

**Propósito:** consultar el log de auditoría, configurar retención y revisar señales de fraude.

**Funcionalidad:**

1. **Visor con filtros:** actor, módulo, acción, entidad y fechas, con paginación (`limit`/`offset` o `page`/`pageSize`).
2. **Retención configurable:** `security.audit_retention_days` (mínimo 365, default 365, `RN-AUD-02`). Valor menor a 365 → `RETENTION_BELOW_MINIMUM` (validación Zod + servicio).
3. **Archivo automático a `archive/`:** estructura definida `archive/audit-YYYYMM.jsonl` (una línea JSON redactada por fila, con `id` original); el job de archivado/purga queda como TODO F3-06b post-piloto y nunca se expone como endpoint de edición.
4. **Señales de fraude:** consulta directa `audit.fraudSignals({ from, to })` sobre `audit_log`; cada señal incluye `entryIds` con las entradas que la sustentan. Las alertas en background y toast son post-piloto.
5. **Exportación:** CSV de entradas filtradas con columnas `timestamp,actor,action,module,entity_type,entity_id,detail_json`; `detail_json` incluye valores anterior/nuevo redactados.

**Reglas:**

- **ESP-CFG-84**: El log de auditoría es **append-only** e inmutable y redacta secretos (`RN-AUD-06`). Ni el admin **PUEDE** editar entradas (`RN-AUD-05`). No existe endpoint `update`, `delete`, `purge` ni `clear` de `audit_log`; correcciones se hacen con asientos compensatorios.
- **ESP-CFG-85**: La retención mínima es de 365 días (`RN-AUD-02`). El sistema **NO DEBE** permitir configurar valores menores; el error canónico es `RETENTION_BELOW_MINIMUM` (`P-26`).
- **ESP-CFG-86**: Las alertas de fraude se notifican al admin en la UI (badge + toast) cuando estén habilitadas.
- **ESP-CFG-87**: El tope actual de 500 entradas se elimina en la migración v1→v2 (`ESP-CFG-21`).
- **ESP-CFG-116 (F3-06)**: El endpoint `audit.exportCsv` es solo `admin`. La exportación omite claves sensibles y limpia texto libre: `pin`, `pin_hash`, `token` y `activation_code` nunca aparecen en el CSV (`P-30`, `RN-AUD-06`). `audit.list` y `audit.fraudSignals` también son solo `admin`.

**Señales de fraude (umbrales por defecto, `F3-06`):**

| Señal | Condición | Umbral / gravedad |
|---|---|---|
| Cancelación sospechosa | `comandas/status` con `newValue.status='cancelled'` y motivo atípico (`prueba`, `test`, `error`, `equivoc*`, `cortesía`, `ajuste`, `sin cargo`, `gratis`, `duplicad*`, `temporal`, `sospech*`, `fraude`, `raro`, `sin motivo`, `n/a`) o ≥3 cancelaciones del mismo actor en el rango | Frecuencia 3; cancelación con motivo sospechoso = `high` |
| Diferencia de caja | `caja/close`: `abs(difference_cents) > 10000` (100 MXN) **o** `expected_cash_cents > 0` y `abs(diff) > 5 %` del esperado; severidad `high` al duplicar cualquiera de los dos umbrales | 100 MXN o 5 % |
| Ajuste negativo de inventario | `inventario/adjustment` con `qty ≤ -10` unidades; además ≥3 ajustes negativos del mismo actor en el rango | 10 unidades; frecuencia 3 |
| Descuento anómalo | Entrada de descuento (`action`/`entity`/`detail` o clave `discount`/`descuento`) con `discount_cents > 5000` (50 MXN), porcentaje > 20 % del total o ≥3 descuentos del mismo actor | 50 MXN o 20 %; frecuencia 3 |

Todas las señales son cálculos en vivo sobre `audit_log`; cada una devuelve `entryIds` y no modifica ni borra entradas. Los umbrales por defecto viven en `FRAUD_THRESHOLDS` (`server/modules/auditoria/service.ts`).

**Criterios de aceptación (`P-26`, `P-30`):**

- Exportar CSV de las últimas 100 entradas → archivo descargable con actor, módulo, valores anterior/nuevo (sin PINs ni hashes) (`P-30`).
- Cambiar retención a 90 días → error `RETENTION_BELOW_MINIMUM` (`P-26`).
- `audit.list` filtra por actor, módulo, acción, entidad y fechas; la respuesta sigue siendo `AuditEntry[]` paginada con `limit`/`offset` o `page`/`pageSize`.

---

### 8.13 Sección 13 — Reportes

**Estado en el repo:** 🟢 Implementado en servidor y UI (F2-06 + F4-04): `buildReports()` y `reports.sales/shift` calculan KPIs, pagos, categorías, top productos, corte y utilidad aproximada; `reports.admin.*` cubre umbrales, señales de fraude y auditoría; Settings sección 13 y vista Reportes están conectadas.

**Propósito:** configurar umbrales de KPIs y consultar reportes de auditoría/fraude (Admin-only, `ESP-CFG-27`). Los **reportes operativos del turno** del Cajero se consumen en su vista operativa de Reportes/Caja.

**Funcionalidad:**

1. **Umbrales configurables (solo admin):** % laboral objetivo (25–35 %, `RN-REP-01`), stock bajo por defecto, diferencia de caja tolerable (% y MXN), descuento máximo por ticket (% y MXN) y switch de señales de fraude (`reports.fraud_signals_enabled`). Los umbrales alimentan `auditoria.fraudSignals` (F3-06).
2. **Separación de vistas:** reportes operativos del turno (Caja/Admin en módulo Reportes) vs reportes de auditoría/fraude y configuración de umbrales (Admin-only aquí, `ESP-CFG-27`). El cajero solo consulta su turno abierto actual; nunca otro turno, otro cajero, umbrales ni auditoría.
3. **Exportación:** CSV operativo (ventas, métodos de pago, productos vendidos y corte de caja) y CSV de auditoría filtrado, ambos RFC 4180 con BOM UTF-8, descarga directa vía Blob; cada exportación registra actor, reporte y filtros en `audit_log`.
4. **Listados:** paginados de 50 en 50 (máximo 100 por página); exportación sin paginado hasta 10 000 filas. Filtros de fecha, turno, cajero (solo admin) y método de pago.

**Reglas:**

- **ESP-CFG-88**: Los umbrales de % laboral **DEBEN** estar dentro del rango recomendado 25–35 % (`RN-PER-05`, `RN-REP-01`). Fuera del rango se advierte pero se permite guardar.
- **ESP-CFG-89**: Todo KPI se calcula desde el ledger y ventas confirmadas (`RN-REP-02`). **NO** se acepta estado editable.
- **ESP-CFG-90**: El reporte de "utilidad aproximada" **DEBE** etiquetarse como aproximado (`RN-PER-05`) por no incluir impuestos patronales ni prestaciones.

**Criterios de aceptación:**

- Cajero consulta reportes operativos de su turno sin acceder a umbrales ni reportes de auditoría; admin accede a reportes de auditoría con señales de fraude.
- Reporte de utilidad incluye la etiqueta "aproximado".

---

### 8.14 Sección 14 — Red y servidor

**Estado en el repo:** 🟢 Implementado en servidor (panel UI de la sección queda para F4-05): `system.health` / `network.health` reportan DB, cola de impresión, última migración v2, respaldos local/auto/externo y advertencias.

**Propósito:** mostrar estado del servidor, estaciones conectadas y health check.

**Funcionalidad:**

1. **Panel de estado:** IP LAN fija, puerto, uptime, versión, build.
2. **Estaciones conectadas en vivo:** nombre, rol, última actividad, IP.
3. **Health check:** DB OK, cola de impresión OK, backups OK.
4. **Dirección LAN para estaciones:** IP y puerto visibles para configurar estaciones navegador.

**Reglas:**

- **ESP-CFG-91**: La IP LAN **DEBE** ser fija por reserva DHCP (`RN-CFG-05`).
- **ESP-CFG-92**: El panel **DEBE** mostrar la dirección LAN que las estaciones navegador usarán (`RN-CFG-05`).
- **ESP-CFG-93**: El health check **DEBE** verificar: DB accesible, cola de impresión sin `dead_letter` críticos, último backup < 24 h.

**Criterios de aceptación:**

- Estación navegador nueva conecta con la IP mostrada.
- Health check reporta backup desactualizado como advertencia amarilla.

---

### 8.15 Sección 15 — Respaldos

**Estado en el repo:** 🟢 Backend implementado (F2-06 + F3-04) y UI conectada en F4-05: respaldo manual/restore atómico, job automático cada `backups.interval_minutes` (default 15 min), respaldos pre/post cierre de turno, copia diaria externa con reintentos y health con advertencias. El respaldo periódico es siempre activo (RN-BAK-01/ESP-CFG-94); la UI muestra su estado y permite configurar el respaldo al cierre de turno. El restore exige motivo y confirmación escrita `RESTORE`.

**Propósito:** configurar respaldos automáticos, ejecutar respaldo manual y restaurar.

**Funcionalidad:**

1. **Respaldo automático:** cada 15 min + al cierre de turno + diario externo (`RN-BAK-01`, `RN-BAK-02`).
2. **Respaldo manual:** botón "Respaldar ahora".
3. **Restore:** seleccionar archivo y restaurar; invalida sesiones activas (`RN-BAK-03`).
4. **Destino externo:** ruta de USB o segundo disco configurable.
5. **Historial de respaldos:** lista con timestamp, tamaño, verificados.

**Reglas:**

- **ESP-CFG-94**: El respaldo automático **DEBE** ejecutarse cada 15 min durante operación y al cierre de turno (`RN-BAK-01`). Los intervalos son configurables pero no desactivables.
- **ESP-CFG-95**: El respaldo externo diario **DEBE** copiarse a un medio fuera de la carpeta de instalación (`RN-BAK-02`). Si el medio no está accesible, se reporta advertencia y se reintenta.
- **ESP-CFG-96**: Restaurar un respaldo **DEBE** invalidar todas las sesiones y sockets activos (`RN-BAK-03`).
- **ESP-CFG-97**: Antes de toda migración de esquema se crea respaldo automático verificado (`RN-BAK-04`).
- **ESP-CFG-98**: La restauración **DEBE** ser atómica: si falla, se restaura el estado anterior y se reporta error (`BACKUP_RESTORE_FAILED`).

**Criterios de aceptación (`P-19`, `P-27`):**

- Restore desde la UI → todas las sesiones invalidadas, relogin global forzado (`P-19`).
- Respaldo automático cada 15 min → archivo nuevo cada 15 min en `backups/auto-<timestamp>.db` (`P-27`).
- Health reporta advertencia si el respaldo local, el automático o la copia externa superan 24 h o si falla la copia externa (`BACKUP_EXTERNAL_FAILED`).

---

## 9. Contratos de API (tRPC)

Todos los routers tRPC son **adaptadores delgados** (`ARQ-CFG-01`) que delegan en el `service.ts` del módulo propietario (`RT-11`, `RT-12`) y comparten:

- **Input** validado con Zod (schemas en `shared/`).
- **Output** tipado.
- **Guard transversal de Acceso** (`server/middlewares/permissions.ts`, `RT-18`). En producción la identidad se resuelve solo desde el Bearer token de sesión; `ctx.actor` inyectado o headers de actor se ignoran.
- **Contexto de auditoría** (`server/middlewares/audit.ts`, redactando secretos según `RN-AUD-06`).
- **Idempotencia** con `commandId` persistido en `processed_commands` para toda mutación (`RT-05`). El resultado guarda el hash canónico del payload: mismo payload devuelve el resultado previo sin re-ejecutar; payload distinto responde `CONFLICT` y audita `idempotency_conflict`. El cliente genera el `commandId` antes del primer intento y lo preserva en reintentos.

Los nombres exactos de procedimientos y tipos se replican en `docs/esquema-v2.md` §Contratos tRPC.

### 9.1 `settings.ts` *(delega a `configuracion/service.ts`)*

```text
settings.get(input: { key: string }): { value: unknown; category: string; updated_at: string }
settings.set(input: { key: string; value: unknown; category: string; commandId: string }): { ok: true }
settings.list(input: { category?: string }): SettingsEntry[]
```

### 9.2 `business.ts` *(delega a `configuracion/service.ts`)*

```text
business.get(): BusinessInfo
business.update(input: BusinessUpdateInput & { commandId: string }): BusinessInfo

business.profile.list(): BusinessProfile[]
business.profile.state(): { activeProfileId, profiles, flagsByProfile, coherence }
business.profile.validate(input: { profileId: string; flags?: Array<{ key: string; enabled: boolean }> }): ProfileCoherence
business.profile.set(input: { profileId: string; commandId: string }): { ok: true }
business.profile.configure(input: { profileId: string; flags: Array<{ key: string; enabled: boolean }>; commandId: string }): { ok: true; profileId; changedProfile; changedFlags }

business.featureFlags.list(input: { profileId?: string }): FeatureFlag[]
business.featureFlags.set(input: { key: string; profileId: string; enabled: boolean; commandId: string }): { ok: true }
business.featureFlags.validate(input: { key: string; profileId: string; enabled: boolean }): { valid: boolean; errors: string[] }

business.onboarding.status(): { completedAt: string | null; completed: boolean; readOnly: boolean; checklist: ChecklistItem[]; noPrinterMode: boolean }
business.onboarding.complete(input: { commandId: string }): { ok: true; status: OnboardingStatus }
business.onboarding.completeStep(input: { stepId: number; commandId: string }): { ok: true }
business.onboarding.enableNoPrinterMode(input: { reason: string; commandId: string }): { ok: true }
```

### 9.3 `tables.ts` *(delega a `mesas/service.ts`)*

```text
zones.list(input: { profileId?: string }): Zone[]
zones.create(input: ZoneCreateInput & { commandId: string }): Zone
zones.update(input: { id: string; commandId: string } & ZoneUpdateInput): Zone
zones.deactivate(input: { id: string; commandId: string }): { ok: true }

tables.list(input: { zoneId?: string }): Table[]
tables.create(input: TableCreateInput & { commandId: string }): Table
tables.update(input: { id: string; commandId: string } & TableUpdateInput): Table
tables.deactivate(input: { id: string; commandId: string }): { ok: true }
tables.move(input: { tableId: string; toZoneId: string; commandId: string }): { ok: true }
// tables.merge(...) reservado para F5+ (desactivado en v1/piloto por decisión D-01)
```

### 9.4 `employees.ts` *(delega a `personal/service.ts`)*

```text
employees.list(): Employee[]                       // sin PIN ni hash (RN-PER-03)
employees.create(input: EmployeeCreateInput & { commandId: string }): Employee
employees.update(input: { id: string; commandId: string } & EmployeeUpdateInput): Employee
employees.deactivate(input: { id: string; commandId: string }): { ok: true }
employees.pin.reset(input: { id: string; commandId: string }): { newPin: string } // devuelto una vez; no se audita en claro (RN-AUD-06)

attendance.list(input: { employeeId?: string; from?: string; to?: string }): AttendanceEntry[]
attendance.correct(input: { id: string; reason: string; commandId: string }): { ok: true }
```

### 9.5 `printers.ts` *(delega a `configuracion/service.ts` e `impresion/service.ts`)*

```text
printers.list(): Printer[]
printers.create(input: PrinterCreateInput & { commandId: string }): Printer // incluye codepage, supportsDleEot
printers.update(input: { id: string; commandId: string } & PrinterUpdateInput): Printer
printers.deactivate(input: { id: string; commandId: string }): { ok: true }
printers.test(input: { id: string; commandId: string }): { ok: true; durationMs: number; status: PrinterStatus }
printers.status(input: { id: string }): PrinterStatus

printerRoutes.list(): Route[]
printerRoutes.set(input: { station: string; categoryId?: string | null; printerId: string; priority: number; commandId: string }): { ok: true }
printerRoutes.delete(input: { id: string; commandId: string }): { ok: true }

printJobs.list(input: { status?: string; printerId?: string }): PrintJob[]
printJobs.retry(input: { id: string; commandId: string }): { newJobId: string }
```

### 9.6 `delivery.ts` *(delega a `delivery/service.ts`, Admin-only para zonas/fees)*

```text
deliveryZones.list(): DeliveryZone[]
deliveryZones.create(input: DeliveryZoneCreateInput & { commandId: string }): DeliveryZone
deliveryZones.update(input: { id: string; commandId: string } & DeliveryZoneUpdateInput): DeliveryZone
deliveryZones.deactivate(input: { id: string; commandId: string }): { ok: true }
```

### 9.7 `payments.ts` *(delega a `ventas/service.ts`)*

```text
paymentMethods.list(): PaymentMethod[]
paymentMethods.update(input: { id: string; opensDrawer?: boolean; requiresChange?: boolean; active?: boolean; commandId: string }): PaymentMethod
```

### 9.8 `security.ts` *(delega a `configuracion/service.ts` y `acceso/service.ts`)*

```text
security.idleTimeouts.get(): { cashier: number; waiter: number; kitchen: number; admin: number }
security.idleTimeouts.set(input: { cashier: number; waiter: number; kitchen: number; admin: number; commandId: string }): { ok: true }
security.rateLimit.get(): { socket: number; ip: number }
security.rateLimit.set(input: { socket: number; ip: number; commandId: string }): { ok: true }
```

### 9.9 `audit.ts` *(delega a `auditoria/service.ts`)*

```text
audit.list(input: AuditFilterInput): AuditEntry[] // filtros actor/actor_id, module, action, entity_type/entity, from, to; paginación limit/offset o page/pageSize
audit.export(input: AuditFilterInput): { fileUrl: string; fileName: string; count: number; csv: string }
audit.exportCsv(input: AuditFilterInput): { fileUrl: string; fileName: string; count: number; csv: string }
audit.retention.get(): { days: number }
audit.retention.set(input: { days: number; commandId: string }): { ok: true } // <365 → RETENTION_BELOW_MINIMUM
audit.fraudSignals(input: { from?: string; to?: string }): FraudSignal[] // cada señal incluye entryIds de audit_log
audit.fraudAlerts.list(input: AuditFilterInput): FraudSignal[] // alias de solo lectura
```

### 9.10 `reports.ts` *(delega a `reportes/service.ts` y `configuracion/service.ts`)*

```text
reports.thresholds.get(): { laborTargetMin; laborTargetMax; lowStockDefault } // compatibilidad F2-10, solo admin
reports.thresholds.set(input: ThresholdsInput & { commandId: string }): { ok: true } // compatibilidad F2-10
reports.operational.list/csv(input: OperationalFilter): OperationalReport | CsvFile     // compatibilidad; Caja/Admin
reports.audit.list(input: AuditReportFilterInput): AuditReport                          // compatibilidad; solo admin
reports.sales.list(input: { shiftId?; from?; to?; now?; cashierId?; paymentMethod?; page?; pageSize? }): SalesReportPage // Caja/Admin; cajero scope=su turno
reports.sales.csv(input: SalesFilter & { dataset?: 'sales'|'payments'|'products'|'cash' }): CsvFile // Caja/Admin; exportación auditada
reports.shift.list(): { shifts: Shift[]; cashiers: Array<{ id; name; role }> } // Caja/Admin
reports.shift.summary(input: SalesFilter): ShiftReport                                 // Caja/Admin
reports.admin.thresholds.get(): ReportThresholds & { warnings: string[] }              // solo admin
reports.admin.thresholds.set(input: ReportThresholds & { commandId: string }): { ok: true } // solo admin
reports.admin.fraudSignals.list(input: { from?; to?; page?; pageSize? }): FraudSignalsPage // solo admin
reports.admin.fraudSignals.entries(input: { ids: string[] }): AuditEntry[]              // solo admin, drill-down F3-06
reports.admin.fraudSignals.csv(input: { from?; to? }): CsvFile                           // solo admin
reports.admin.audit.list(input: AuditFilter & { page?; pageSize? }): AuditPageResult     // solo admin
reports.admin.audit.csv(input: AuditReportFilterInput): CsvFile                        // solo admin, reutiliza exportación F3-06
```

> Los CSV usan RFC 4180, escapan comillas/comas/saltos de línea y anteponen BOM UTF-8 para Excel. Las exportaciones registran `reportes/report_export/export` en `audit_log` con actor, filtros y conteo.

### 9.11 `network.ts` *(delega a `tiempo-real` / `plataforma`)*

```text
network.status(): { ip: string; port: number; uptime: number; version: string; build: string }
network.stations(): Station[]
network.health(): { db: HealthStatus; printQueue: HealthStatus; backups: HealthStatus }
```

### 9.12 `backups.ts` *(delega a `respaldos/service.ts`)*

```text
backups.list(): BackupEntry[]
backups.create(input: { commandId: string }): BackupEntry
backups.restore(input: { fileId: string; commandId: string }): { ok: true }
backups.schedule.get(): { intervalMinutes: number; externalPath: string; closeOfShift: boolean }
backups.schedule.set(input: BackupScheduleInput & { commandId: string }): { ok: true }
```

### 9.13 `catalog.ts` *(delega a `catalogo/service.ts` e `inventario/service.ts`)*

```text
categories.list(): Category[]
categories.create(input: CategoryCreateInput & { commandId: string }): Category
categories.update(input: { id: string; commandId: string } & CategoryUpdateInput): Category
categories.deactivate(input: { id: string; commandId: string }): { ok: true }

products.list(input: { categoryId?: string; includeInactive?: boolean }): Product[]
products.create(input: ProductCreateInput & { commandId: string }): Product     // incluye sellable, ingredient, trackStock, stationOverride
products.update(input: { id: string; commandId: string } & ProductUpdateInput): Product
products.deactivate(input: { id: string; commandId: string }): { ok: true }
products.adjustStock(input: { productId: string; delta: number; reason: string; commandId: string }): { resultingStock: number } // delega a inventario/service.ts

recipes.get(input: { productId: string }): RecipeItem[]
recipes.set(input: { productId: string; items: RecipeItemInput[]; commandId: string }): { ok: true }
```

---

## 10. Contratos de eventos en tiempo real

Todos los eventos llevan `eventId`, `commandId`, `deviceId`, `actor`, `timestamp` y número de secuencia, y se emiten respetando el filtrado por rol (`RN-RT-03`). La lista canónica completa está en `docs/reglas.md` §8.

| Evento | Emisor | Receptores | Payload mínimo |
|---|---|---|---|
| `settings:updated` | Server | Estaciones conectadas (filtrado por rol) | `key`, `category`, `commandId` |
| `featureFlags:updated` | Server | Admin, Caja, Mesero, Cocina | `flags`, `flags_diff { flag: { from, to } }`, `actor_id`, `commandId` |
| `profile:changed` | Server | Admin, Caja, Mesero, Cocina | `from`, `to`, `newProfileId`, `actor_id`, `commandId` |
| `tables:updated` | Server | Mesero, Caja, Admin | `zoneId`, `tableId`, `action` (`create`/`update`/`deactivate`/`move`) |
| `employees:updated` | Server | Caja, Admin | `employeeId`, `action` |
| `printers:updated` | Server | Caja, Admin | `printerId`, `action` |
| `printer:statusChanged` | Worker de impresión | Caja, Admin | `printerId`, `status`, `error` |
| `print:jobUpdated` | Worker de impresión | Caja, Admin | `jobId`, `printerId`, `status`, `error` |
| `onboarding:statusChanged` | Server | Admin | `checklist`, `commandId` |
| `onboarding:completed` | Server | Admin | `completedAt`, `noPrinterMode`, `commandId` |
| `backup:completed` | Server | Admin | `fileId`, `size`, `durationMs` |
| `auth:expired` | Server | Estación afectada / todas | `reason` (`idle`/`logout`/`backup_restore`) |
| `audit:fraudAlert` | Server | Admin | `alertId`, `type`, `severity` |

**Regla ESP-CFG-99**: Todo evento de este módulo **DEBE** ser incremental (no difusión de estado completo), cumpliendo `RN-RT-02` del Documento Maestro.

---

## 11. Interfaz de usuario

### 11.1 Estructura de navegación

```text
┌─ Configuración ──────────────────────────────┐
│                                              │
│  A · NEGOCIO E IDENTIDAD                     │
│    1. Negocio                                │
│    2. Perfil y módulos activos               │
│    3. Activación inicial                     │
│                                              │
│  B · OPERACIÓN                               │
│    4. Mesas y zonas                          │
│    5. Personal                               │
│    6. Catálogo                               │
│    7. Impresoras y ruteo                     │
│    8. Delivery                               │
│    9. Pagos                                  │
│                                              │
│  C · CONTROL                                 │
│   10. Sesiones y seguridad                   │
│   11. Caja y turnos                          │
│   12. Auditoría                              │
│   13. Reportes                               │
│                                              │
│  D · INFRAESTRUCTURA                         │
│   14. Red y servidor                         │
│   15. Respaldos                              │
│                                              │
└──────────────────────────────────────────────┘
```

### 11.2 Patrones de UI

- **Layout de dos columnas:** navegación lateral fija + contenido con scroll.
- **Formularios con validación inline** en tiempo real (Zod en cliente).
- **Botón "Guardar" deshabilitado** si hay cambios sin guardar y validación fallida.
- **Diálogo de confirmación** para acciones destructivas (baja, restore).
- **Badges de estado** en impresoras (online/offline) y alertas de fraude.
- **Toast de feedback** tras cada guardado exitoso o error.
- **Modo kiosk:** la UI de configuración **NO** está disponible en pantallas KDS ni en estaciones navegador; solo en la caja con sesión admin.

### 11.3 Regla de accesibilidad

- **ESP-CFG-100**: La UI de configuración **DEBE** ser navegable por teclado (`Tab`/`Enter`/`Escape`) y cumplir WCAG 2.1 AA en contraste y foco visible, consistente con el uso de Radix UI.

---

## 12. Auditoría y trazabilidad

### 12.1 Modelo de auditoría

Toda mutación del módulo escribe en `audit_log`:

```json
{
  "id": "uuid",
  "created_at": "2026-12-18T15:30:00Z",
  "actor_id": "employee_id_123",
  "actor_name": "Gabriele",
  "module": "settings",
  "entity": "settings",
  "entity_id": "tax.iva_rate",
  "action": "update",
  "detail": "Cambio de IVA",
  "previous_value": "{\"value\":16}",
  "new_value": "{\"value\":8}",
  "reason": null,
  "command_id": "uuid",
  "device_id": "caja-01",
  "ip": "192.168.1.10"
}
```

### 12.2 Reglas de trazabilidad

- **ESP-CFG-101**: Toda mutación de configuración **DEBE** registrar `previous_value` y `new_value` (`ESP-CFG-04`), aplicando redacción obligatoria sobre campos sensibles (`pin`, `pin_hash`, códigos de activación y tokens, `RN-AUD-06`).
- **ESP-CFG-102**: La entrada de auditoría **DEBE** escribirse en la **misma transacción SQLite** que la mutación. Si la mutación falla, la auditoría no se escribe.
- **ESP-CFG-103**: Los intentos de escritura rechazados (permisos, validación) **DEBEN** registrarse con `action='denied'` y el motivo.
- **ESP-CFG-104**: El `command_id` de la mutación **DEBE** coincidir con el `command_id` de la auditoría para trazabilidad end-to-end (`RT-05`).

---

## 13. Validaciones y errores

### 13.1 Códigos de error tipados

Todos los errores del módulo retornan `{ code: string, message: string, field?: string }`. La lista canónica completa está en `docs/reglas.md` §5.5. Los códigos usados por este módulo son:

| Código | Descripción | Sección |
|---|---|---|
| `INVALID_INPUT` | Fallo de validación Zod | Todas |
| `PERMISSION_DENIED` | Rol sin permiso | Todas |
| `NOT_FOUND` | Entidad inexistente | Todas |
| `CONFLICT` | Conflicto de unicidad (SKU, número de mesa) o `commandId` reutilizado con payload distinto (auditado) | 4, 6, 9 |
| `PENDING_ORDERS_EXIST` | Cambio bloqueado por comandas pendientes | 2, 4 |
| `STATION_IN_USE` | Desactivar estación con comandas activas | 2 |
| `MISSING_PRINTER` | Estación/categoría sin impresora o cocina sin impresora | 2, 6, 7 |
| `PRINTER_IN_USE` | Baja de impresora con rutas activas | 7 |
| `CATEGORY_HAS_ACTIVE_PRODUCTS` | Baja de categoría con productos activos | 6 |
| `ONBOARDING_INCOMPLETE` | Operación bloqueada por onboarding | 3 |
| `TABLE_HAS_OPEN_ORDERS` | Baja de mesa con comandas | 4 |
| `ATTENDANCE_ALREADY_OPEN` | Fichaje ya abierto | 5 |
| `RETENTION_BELOW_MINIMUM` | Retención < 365 días | 12 |
| `PRINTER_OFFLINE` | Test print contra impresora offline | 7 |
| `BACKUP_RESTORE_FAILED` | Restore fallido, rollback aplicado | 15 |
| `IDLE_TOO_LONG` | Idle timeout > 15 min | 10 |
| `RATE_LIMIT_DISABLED` | Intento de desactivar rate limit | 10 |
| `MIGRATION_FAILED` | Migración v1→v2 falló; rollback aplicado | 6.5 |

### 13.2 Reglas de validación

- **ESP-CFG-105**: Toda escritura **DEBE** validar el schema Zod en server **Y** en cliente. La validación server es autoritativa (`RT-02`, `RT-07`).
- **ESP-CFG-106**: Los errores de validación **DEBEN** indicar el campo específico (`field`) para que la UI muestre el error inline.
- **ESP-CFG-107**: Las validaciones de coherencia global (`ESP-CFG-02`) **DEBEN** ejecutarse antes de escribir y retornar error tipado sin modificar la DB.

---

## 14. Seguridad

### 14.1 Principios de seguridad

- **ESP-CFG-108**: Toda escritura del módulo **DEBE** validar rol en server (`RT-07`). La UI oculta pero no confía.
- **ESP-CFG-109**: Los PINs **NUNCA** se devuelven al cliente en listados ni en hash (`ESP-CFG-47`), ni se registran en `audit_log` (`RN-AUD-06`). El reset de PIN devuelve el nuevo PIN **una sola vez** al admin solicitante y lo hashea inmediatamente.
- **ESP-CFG-110**: Las sesiones **DEBEN** persistir en SQLite y ser invalidadas al restaurar un respaldo (`RN-BAK-03`, `ESP-CFG-78`).
- **ESP-CFG-111**: Los rate limits de PIN **NO DEBEN** poder desactivarse (`ESP-CFG-75`).
- **ESP-CFG-112**: Ningún dato de tarjeta entra a la base (`RN-PAG-06`). Esta sección no configura terminales bancarias.
- **ESP-CFG-113**: El acceso a la sección de configuración **DEBE** ser solo desde la caja con sesión admin. Estaciones navegador (mesero, cocina, bar) **NO** tienen acceso.

### 14.2 Endurecimiento Electron (heredado de RN-ELE-01)

- **ESP-CFG-114**: La UI de configuración corre dentro del Electron con `contextIsolation:true`, `nodeIntegration:false`, CSP `script-src 'self'`. Cumple `RN-ELE-01`.
- **ESP-CFG-115**: Todo IPC del módulo **DEBE** validar el `sender` y no exponer `ipcRenderer` crudo.

---

## 15. Criterios de aceptación

Batería de aceptación del módulo (extiende la batería `P-01..P-13` del Documento Maestro v1.2):

| # | Escenario | Criterio de aceptación |
|---|---|---|
| **P-15** | Instalación nueva sin onboarding completo | POS/Caja/Inventario bloqueados con mensaje explícito (`RN-CFG-01`), habilitados al completar test print o modo "Solo KDS" auditado |
| **P-16** | Bar con cocina activada por override | Estación cocina imprime sin cambiar perfil activo (`RN-CFG-03`, `D-05`) |
| **P-17** | Cambio de perfil con comandas pendientes | Bloqueado con error `PENDING_ORDERS_EXIST` (`RN-MES-02`) |
| **P-18** | Test print por impresora activa | Ticket de prueba en <3 s o error ESC/POS explícito |
| **P-19** | Restore de respaldo desde Configuración | Todas las sesiones invalidadas; relogin global (`RN-BAK-03`) |
| **P-20** | Idle timeout de caja (10 min por defecto, rango 5–15 min) | Sesión cerrada, fichaje abierto; reauth no duplica fichaje (`D-02`, `ESP-CFG-49`) |
| **P-21** | Cambio de IVA de 16 % a 8 % | Nuevas ventas usan 8 %; ventas históricas mantienen 16 % (`RN-DAT-02`) |
| **P-22** | Producto combinado `sellable+ingredient` | Aparece en POS y descuenta insumos de receta (`D-06`) |
| **P-23** | Estación activa sin impresora asignada | No permite guardar si hay cocina/barra activos y `no_printer_mode=false` |
| **P-24** | Baja de mesa con comandas abiertas | Error `TABLE_HAS_OPEN_ORDERS` |
| **P-25** | Reimpresión manual desde cola de impresión | Ticket marcado "REIMPRESIÓN", auditado |
| **P-26** | Retención de auditoría < 365 días | Error `RETENTION_BELOW_MINIMUM` |
| **P-27** | Respaldo automático cada 15 min | Archivo nuevo cada 15 min en `backups/` |
| **P-28** | Empleado con PIN incorrecto 5 veces | Cuenta bloqueada 5 min por socket |
| **P-29** | Cambio de `kitchen.enabled` con comandas activas | Error `STATION_IN_USE` |
| **P-30** | Exportación de auditoría a CSV | Archivo con actor, módulo, valores anterior/nuevo (sin PINs ni hashes) |

---

## 16. Plan de implementación por fases

El módulo se implementa en paralelo con la hoja de ruta del Documento Maestro §12. Se integra en las fases F0 a F4 (y F5+ para mejoras no bloqueantes). El desglose atómico en tickets está en `docs/plan-implementacion-ia.md`.

| Fase | Contenido del módulo | Criterio de salida |
|---|---|---|
| **F0 — Higiene** | Esqueleto de `Settings/` con navegación de 15 secciones; fronteras en `server/modules/` + routers tRPC delgados; tablas `settings` y `business_profile`; `feature_flags`; `processed_commands`; middlewares de auditoría (con redacción) y permisos; validar build Windows (`desktop:pack:win`); migración de `business.name` y `business.phone` del blob a `settings` | Build + tests verdes; admin ve las 15 secciones; `P-15` se completa en F3 |
| **F1 — Impresión** | Sección 7 completa (`printers` con `codepage`/`supports_dle_eot`, `printer_routes`, `print_jobs` con llave compuesta, test print, status `DLE EOT`, cola serializada por IP); ruteo de estaciones/categorías | `P-18` verde; ruteo funcional; cola visible |
| **F2 — Datos v2** | Secciones 1, 4 (CRUD simple sin drag & drop), 5, 6 sobre tablas relacionales en sus módulos dueños; migración v1→v2 del blob `pos_state`; centavos enteros; idempotencia `commandId`; eventos incrementales | Migración sin pérdida; `P-17`, `P-21`, `P-22`, `P-24` verdes |
| **F3 — Endurecimiento** | Secciones 2, 3, 10, 12 (visor + CSV + retención ≥365d), 15 (perfil + módulos, onboarding con bypass "Solo KDS", sesiones persistidas, respaldos automáticos); KDS idempotente | `P-16`, `P-19`, `P-20`, `P-26`, `P-27`, `P-28`, `P-29`, `P-30` verdes |
| **F4 — Piloto** | Secciones 8, 9, 11, 13 (umbrales + CSV), 14 completas; checklist de go-live 100 % funcional; documentación de operación | Todos `P-15..P-30` verdes; una semana de operación sin pérdida de comandas |
| **F5+ — Post-piloto** | Editor visual drag & drop de mesas, fusión de mesas (`D-01`), combos (`D-08`), exportación PDF, archivo automático a `archive/`, alertas antifraude en background | No bloquea el piloto en La Recaída Bar |

---

## 17. Gestión de riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| Migración v1→v2 pierde datos del blob | Media | Alto | Respaldo previo verificado (`RN-BAK-04`); verificación de totales post-migración; cuarentena del blob original |
| Configuración inválida deja el sistema inoperante | Media | Alto | Validación de coherencia global (`ESP-CFG-02`, `ESP-CFG-107`); onboarding bloqueante con bypass auditado para "Solo KDS" |
| Cambio de perfil con comandas activas corrompe estado | Baja | Alto | Bloqueo explícito (`P-17`); auditoría obligatoria |
| Impresora mal configurada o clon ESC/POS pierde/mezcla tickets | Media | Alto | Test print obligatorio (`P-18`), cola serializada por IP, `codepage` configurable, timeout corto en `DLE EOT` (`ESP-CFG-17`), fallback en cascada (`ESP-CFG-59`) |
| Idle timeout cierra fichajes indebidamente | Alta | Medio | Desacoplamiento explícito (`ESP-CFG-49`, `P-20`) |
| Retención de auditoría insuficiente | Baja | Medio | Mínimo 365 días (`ESP-CFG-21`, `ESP-CFG-85`); eliminación del tope de 500 |
| Sesiones en memoria se pierden al reiniciar | Alta | Medio | Persistencia en SQLite (`ESP-CFG-76`, `P-20`) |
| Respaldo externo no se ejecuta por USB desconectado | Media | Alto | Advertencia + reintento automático + health check (`ESP-CFG-93`); respaldo local siempre activo |

---

## 18. Registro de decisiones cerradas

Las decisiones para v1 están resueltas y alineadas con `docs/reglas.md` v1.2 §13:

| ID | Tema | Decisión aprobada | Impacto normativo |
|---|---|---|---|
| **D-01** | Fusión de mesas (`RN-MES-03`) | **Desactivada en v1/piloto** (solo transferencia a mesa libre). | §6.3.2 (`ESP-CFG-12`), §8.4 (`ESP-CFG-45`), `F5+` |
| **D-02** | Idle timeout de caja (`RN-SES-02`) | **10 min por defecto** (rango configurable 5–15 min); no cierra fichajes. | §6.4.3 (`ESP-CFG-23`), §8.10 (`ESP-CFG-74`), `P-20` |
| **D-03** | IVA por defecto | **16 % (MXN)**, redondeo `half-up`. | §8.1, `P-21` |
| **D-05** | Overrides por perfil (`RN-CFG-03`) | **Aprobados** (`kitchen.enabled=true` + `bar.enabled=true` en perfil `bar`). | §6.2 (`ESP-CFG-09`), §8.2 (`ESP-CFG-33`), `P-16` |
| **D-06** | Productos combinables y precio $0 | **`sellable` e `ingredient` combinables**; `precio >= 0` permitido (advertencia UI si = 0). | §6.4.1, §8.6 (`ESP-CFG-52`, `ESP-CFG-56`), `P-22` |
| **D-07** | Control de stock por producto | Campo `trackStock` por producto; bloqueo por inventario (`RN-INV-02`) solo cuando `trackStock=true`. | §6.4.1, §8.6 (`ESP-CFG-52`) |
| **D-08** | Combos multi-estación | **Post-piloto (`F5+`)**; descomposición en `order_items` por estación al confirmar. | §16 (`F5+`) |

---

## 19. Glosario

Términos específicos de este documento (complementan el glosario del Documento Maestro §14):

- **Configuración**: valor persistido en `settings` (key-value) o tabla estructural propia que afecta el comportamiento del sistema.
- **Feature flag**: interruptor booleano de módulo (`kitchen.enabled`, `bar.enabled`). Con `is_override=1` puede activarse sin cambiar el perfil activo.
- **Perfil de negocio**: uno de `{restaurante, bar, taqueria, cafeteria}`, define defaults de features, zonas y navegación.
- **Override**: activación o desactivación manual de un flag por encima del default del perfil.
- **Checklist de go-live**: lista bloqueante de ítems mínimos para habilitar la operación (onboarding).
- **Coherencia global**: conjunto de reglas que impiden guardar configuración que deja el sistema inoperante.
- **DLE EOT**: comando ESC/POS para consultar estado de impresora en tiempo real (`RN-IMP-08`).
- **Idle timeout**: tiempo de inactividad tras el cual una sesión se cierra automáticamente sin cerrar fichajes de asistencia.
- **Dead letter**: job de impresión que agotó reintentos y requiere acción manual.

---

## 20. Referencias

Las fuentes externas son las mismas que el Documento Maestro §15. Se referencian las aplicables a este módulo:

1. **Electron — Security Checklist**: `github.com/electron/electron/blob/master/docs/tutorial/security.md` (aplica a §14.2)
2. **PCI Security Standards Council — Document Library** (req. 8.2.8, 10): `pcisecuritystandards.org/document_library` (aplica a §8.10, §8.12)
3. **Epson — ESC/POS Command Reference, DLE EOT**: `download4.epson.biz/sec_pubs/pos/reference_en/escpos/dle_eot.html` (aplica a §8.7)
4. **Toast Support — Configurar un Expedidor**: `support.toasttab.com/es-US/article/Setting-Up-an-Expediter` (aplica a §8.7)
5. **Kitchfly Help — Print receipts and kitchen tickets**: `help.kitchfly.com/daily-operations/printing` (aplica a §8.7)
6. **Código verificado**: `github.com/uastasiforbusiness/uastasi-pos-local` (`server/pos/store.ts`, `server/pos/socketServer.ts`, `client/src/pages/Home.tsx`, `desktop/main.cjs`, `todo.md`; dic 2026)

---

## 21. Control de versiones

| Versión | Fecha | Autor | Cambios |
|---|---|---|---|
| 1.0 | 18 dic 2026 | Gabriele Grasso | Borrador inicial para aprobación |
| 1.1 | 18 dic 2026 | Gabriele Grasso | Alineación completa con `docs/reglas.md` v1.2: fronteras `RT-11/RT-12` (routers tRPC delgados + delegación a `service.ts`), permisos estrictos para Cajero en Delivery/Caja, idempotencia compuesta en `print_jobs` + `processed_commands`, `codepage` y `supports_dle_eot` en impresoras, bypass auditado "Solo KDS" en onboarding, redacción de secretos en `audit_log`, unificación de eventos/referencias y cierre de decisiones `D-01..D-08`. Normalización de valores canónicos (`restaurante`/`bar`/`taqueria`/`cafeteria`, `kitchen`/`bar`, `printers` con estaciones `kitchen`/`bar`/`cashier`/`expo`), `feature_flags` por `(key, profile_id)` y `printer_routes` por estación + override de categoría |
| 1.2 | 18 dic 2026 | Gabriele Grasso | Alineación con `docs/reglas.md` v1.4: idempotencia rechaza `commandId` reutilizado con payload distinto (`CONFLICT` + auditoría), cliente genera/preserva `commandId` desde el primer intento y en producción la identidad tRPC solo viene del Bearer token de sesión |
| 1.6 | 18 dic 2026 | Buffy | F3-05: checklist de onboarding de 7 ítems con validaciones reales, bloqueo `ONBOARDING_INCOMPLETE` en POS/Caja/Inventario/Mesas, bypass "Solo KDS" con motivo y auditoría `onboarding_bypass`, purga del PIN inicial al completar o cambiar PIN, modo consulta tras completar, evento `onboarding:completed`, y reglas P-23/P-29 en perfil/estaciones |
| 1.7 | 18 dic 2026 | Buffy | F3-06: retención ≥365 con `RETENTION_BELOW_MINIMUM`, exportación CSV sin secretos (`audit.exportCsv`), visor paginado con filtros, señales de fraude (`audit.fraudSignals`: cancelación sospechosa/frecuente, diferencia de caja, ajuste negativo de inventario, descuento anómalo) y estructura de archivo `archive/audit-YYYYMM.jsonl` (job post-piloto F3-06b) |
| 1.9 | 18 dic 2026 | Buffy | F3-07: categoría `https` (`https.enabled=false`, `https.port=3443`), certificado autofirmado local con SAN y fallback HTTP con warning; documentación de riesgos en `docs/architecture-local.md` |
| 1.8 | 18 dic 2026 | Buffy | F3-08: sección 2 conectada a `business.profile.state/validate/configure`, UI con selector de perfil, toggles heredado/override, coherencia visual y bloqueo por comandas; override La Recaída `bar` (`kitchen.enabled=true`, `bar.enabled=true`), runtime de flags en Comandas/Impresión (`expo_ticket`), payloads `profile:changed { from, to, actor_id }` y `featureFlags:updated { flags_diff, actor_id }` por Socket.io |
| 1.10 | 18 dic 2026 | Buffy | F4-05: 15 secciones conectadas a tRPC, panel de red/estaciones/health, respaldos con restore motivo+`RESTORE` que invalida sesiones, apertura de cajón con motivo, sesiones activas/revocación y accesibilidad de teclado |
| 1.11 | 18 dic 2026 | Buffy | F4-04: umbrales de reportes (margen 25–35 %, diferencia de caja, descuento máximo y switch de señales de fraude), reportes por turno paginados, CSV operativo/auditoría RFC 4180 con BOM y exportación auditada, alcance estricto del cajero, etiqueta de utilidad aproximada y panel admin de señales con drill-down a `audit_log` |

**Instrucciones de versionado:**

- Todo cambio a este documento **DEBE** incrementar la versión y registrarse en esta tabla.
- Los cambios que rompen compatibilidad con implementación existente **DEBEN** documentarse con `BREAKING CHANGE:` en la entrada.

---

*Fin del documento v1.11. Toda modificación se versiona aquí antes de tocarse el código.*
