# Arquitectura local — Puente de documentación

> **Estado:** documento puente. La fuente de verdad normativa es `docs/reglas.md` v1.2. El inventario real del código está en `docs/estado-actual-codigo.md`. Este archivo conserva solo la información operativa de red y Windows que antes vivía en el README.

## 1. Topología LAN (sin Internet en operación)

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

- La primera instalación de paquetes necesita Internet. La operación diaria no.
- El servidor usa el puerto de `PORT` o `3000` por defecto. En desarrollo busca el siguiente libre hasta +20; en producción embebida (Electron) el puerto es **estricto**: si está ocupado falla con error claro en lugar de derivar a otro puerto (F2-14).
- Cada estación abre `http://IP_DEL_SERVIDOR:3000` (nunca `localhost`).
- Autorizar el puerto en el firewall **solo para la red privada**.
- Reservar la IP del servidor por DHCP (`RN-CFG-05`).
- UPS obligatorio para laptop + router + switch.
- Assets 100 % locales: cero CDNs.

## 2. Aplicación de escritorio (Windows)

- `desktop/main.cjs` inicia el servidor embebido (`dist/index.js`) y abre la ventana de caja.
- Datos en `%APPDATA%` (userData) de la app, fuera de la carpeta de instalación: `data/uastasi-pos.local.db` (el código actual pasa `.json` y el store lo convierte a `.db`; F0 lo corrige a `.db` explícito).
- PIN inicial de activación en `initial-activation.json`; se purga al completar el onboarding (`RN-CFG-02`).
- Menú: abrir POS, abrir en navegador, mostrar direcciones LAN, autostart en Windows, ubicación de datos.
- Comandos: `pnpm desktop:dev`, `pnpm desktop:check`, `pnpm desktop:pack:win` (instalador NSIS en `release/`), `pnpm desktop:package:dir`.
- El instalador debe probarse en una computadora Windows limpia y con una segunda estación LAN antes de distribuirlo.
- `app.requestSingleInstanceLock()`: una segunda instancia de Electron sale de inmediato; la primera enfoca la ventana existente (`second-instance`).
- El PIN de activación inicial se genera con `crypto.randomInt(0, 10000)` y se rellena a 4 dígitos con `padStart(4, "0")`.
- Auth tRPC: el actor se resuelve en el servidor desde `Authorization: Bearer <token>` contra `LocalPosStore.getEmployeeFromToken`; los headers `x-actor-*` / `x-pos-actor` se ignoran. Token ausente/inválido → `UNAUTHORIZED`; sin permiso → `FORBIDDEN`.

### 2.1 Checklist manual F2-14 (doble instancia y puerto ocupado)

Verificación ejecutada el 17 dic 2026 en Linux:

- `node --check desktop/main.cjs`: OK.
- `findAvailablePort(pid, { strict: true })` con el puerto ocupado: lanza `El puerto <puerto> está ocupado...`; con `strict: false` deriva al siguiente puerto libre. OK.
- Doble instancia de Electron (Windows, pendiente de confirmar en máquina con escritorio):
  1. Abrir Uastasi POS Local (primera instancia).
  2. Abrir de nuevo el acceso directo: la segunda instancia debe cerrarse sola y la ventana existente debe enfocarse.
  3. Confirmar en el Administrador de tareas que hay un solo proceso servidor/Electron activo.
- Puerto ocupado en producción embebida (pendiente de confirmar en Windows):
  1. Detener Uastasi POS Local.
  2. Ocupar el puerto 3000 con otro programa.
  3. Abrir Uastasi POS Local: debe mostrar el diálogo "El puerto local ya está en uso" y no arrancar un segundo servidor sobre la misma base.

La UI de Electron no se pudo ejecutar en este entorno Linux sin escritorio; los pasos manuales quedan para verificación en Windows.

## 3. Datos y respaldos

- Base SQLite local en `data/uastasi-pos.local.db` (o `POS_DATA_FILE`).
- Respaldos manuales en `backups/` junto a la base; restauración invalida sesiones y sockets (`RN-BAK-03`).
- En una instalación comercial nueva no hay PINes predeterminados: Electron genera un código de activación único; fuera de Electron en producción se exige `UASTASI_INITIAL_ADMIN_PIN`.
- `data/`, `*.db`, `*.bak`, `dist/`, `release/` están en `.gitignore`.

## 4. Dónde está cada cosa

| Necesitas… | Lee |
|---|---|
| Reglas de negocio, fronteras, eventos, roadmap | `docs/reglas.md` v1.2 |
| Especificación del panel de administración (15 secciones) | `docs/modulo-configuracion.md` v1.1 |
| Impresión ESC/POS, cola, plantillas | `docs/modulo-impresion.md` |
| DDL v2 y contratos Socket.io/tRPC | `docs/esquema-v2.md` |
| Qué existe hoy en el repo y qué es lastre | `docs/estado-actual-codigo.md` |
| Tickets atómicos F0..F4 | `docs/plan-implementacion-ia.md` |
| Checklist vivo | `todo.md` |
| Reglas para CLIs de IA | `AGENTS.md` |

## 5. Evolución futura (fuera del núcleo LAN)

La nube/sucursales, el adaptador de pagos y el módulo fiscal CFDI son fases posteriores (`F5+`). El núcleo LAN no cambia: el servidor local sigue siendo la única fuente de verdad (`RT-01`) y el outbox (`event_outbox`) queda listo para una sincronización futura sin rediseño.
