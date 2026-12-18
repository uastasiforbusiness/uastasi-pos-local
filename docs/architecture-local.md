# Arquitectura local — Puente de documentación

> **Estado:** documento puente. La fuente de verdad normativa es `docs/reglas.md` v1.3. El inventario real del código está en `docs/estado-actual-codigo.md`. Este archivo conserva solo la información operativa de red y Windows que antes vivía en el README.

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
- Datos en `%APPDATA%` (userData) de la app, fuera de la carpeta de instalación: `data/uastasi-pos.local.db`.
- PIN inicial de activación en `initial-activation.json`; se purga al completar el onboarding (`RN-CFG-02`).
- Menú: abrir POS, abrir en navegador, mostrar direcciones LAN, autostart en Windows, ubicación de datos.
- Comandos: `pnpm desktop:dev`, `pnpm desktop:check`, `pnpm desktop:pack:win` (instalador NSIS en `release/`), `pnpm desktop:package:dir`.
- El instalador debe probarse en una computadora Windows limpia y con una segunda estación LAN antes de distribuirlo.
- `app.requestSingleInstanceLock()`: una segunda instancia de Electron sale de inmediato; la primera enfoca la ventana existente (`second-instance`).
- El PIN de activación inicial se genera con `crypto.randomInt(0, 10000)` y se rellena a 4 dígitos con `padStart(4, "0")`.
- Auth tRPC: el actor se resuelve en el servidor desde `Authorization: Bearer <token>` contra `LocalPosStore.getEmployeeFromToken`; los headers `x-actor-*` / `x-pos-actor` se ignoran. Token ausente/inválido → `UNAUTHORIZED`; sin permiso → `FORBIDDEN`.
- Auth Socket.io (F2-15): el handshake exige token de sesión (`auth.token` o `Authorization: Bearer`) validado con `LocalPosStore.getEmployeeFromToken`; sin token o con token inválido se rechaza la conexión (`AUTH_FAILED`) y se audita en `audit_log` (`permission_denied`). Cada evento valida el rol mínimo de `docs/reglas.md` §7 y audita denegados.
- Login por PIN (F2-15): `POST /api/auth/login` con JSON `{ pin }` y header opcional `x-device-id` (solo cubeta de rate limit, 5 intentos/5 min por dispositivo + 20 por IP) devuelve `{ ok: true, data: { token, employee } }`. El cliente conecta Socket.io con `auth: { token }`; el evento `auth:pin` ya no existe en Socket.io.
- CORS de Socket.io (F2-15): lista blanca configurable con `POS_ALLOWED_ORIGINS` (separada por comas); por defecto `http://localhost:*` y `http://127.0.0.1:*`, más las IPs locales de red y `settings.lanAddress` / `POS_SERVER_HOST` / `POS_SERVER_ORIGIN`. En producción un origen comodín es error de arranque claro.
- Límite de cuerpo HTTP (F2-15): JSON y urlencoded limitados a 1 MB; un cuerpo mayor responde `413`.

### 2.1 Checklist manual F2-14/F2-15 (Electron, puerto y red)

Usa el instalador Windows y datos de prueba. Registra la versión de Windows y el build probado. Sustituye el estado de cada ítem por «verificado manualmente el <fecha> por <quién>» solo si observas el resultado esperado.

**Doble instancia — PENDIENTE verificación en Windows**

1. Abre Uastasi POS Local y minimiza la ventana de caja.
2. Vuelve a abrir el acceso directo.
3. Confirma que la primera ventana se restaura y recibe el foco. No debe aparecer otra ventana de caja ni otro servidor. Electron puede usar varios procesos auxiliares.

**Diálogo de puerto ocupado — PENDIENTE verificación en Windows**

1. Cierra el POS y ocupa su puerto configurado con otro programa de prueba.
2. Abre el POS instalado.
3. Confirma que el diálogo nativo dice «El puerto local ya está en uso.».
4. Cierra el diálogo. Confirma que el POS sale y no escucha en un puerto alternativo.
5. Libera el puerto y confirma que el POS vuelve a arrancar.

**Reconexión en un navegador real — PENDIENTE verificación en Windows**

1. Inicia sesión desde otra estación LAN. Recarga la página y comprueba que no solicita el PIN mientras el token sea válido.
2. Interrumpe la red de esa estación sin detener el servidor. Restablece la red y comprueba que la vista recupera el estado sin pedir PIN ni duplicar comandas.
3. Reinicia el servidor de prueba. Las sesiones actuales viven en memoria, por lo que el token anterior deja de ser válido. Comprueba que aparece la pantalla de PIN sin un bucle de reconexión.
4. Inicia sesión de nuevo y luego cierra sesión. Comprueba que el socket se desconecta y no vuelve a conectarse hasta el siguiente inicio de sesión.

**Evidencia automática:** `pnpm desktop:check` pasó en Linux el 18 dic 2026. La comprobación previa del selector de puerto en Linux confirmó que el modo estricto devuelve un error. `server/pos/socketServer.test.ts` comprueba la reconexión a nivel de transporte. Estas pruebas no sustituyen el escritorio ni el navegador reales.

**Seguimiento F3-10:** evaluar Playwright con Electron para la segunda instancia y Playwright en navegador para la reconexión. Evaluar el diálogo nativo por separado. Mantener la prueba manual en Windows si el runner no puede observarlo.

## 3. Datos y respaldos

- Base SQLite local en `data/uastasi-pos.local.db` (o `POS_DATA_FILE`).
- Respaldos manuales en `backups/` junto a la base; restauración invalida sesiones y sockets (`RN-BAK-03`).
- En una instalación comercial nueva no hay PINes predeterminados: Electron genera un código de activación único; fuera de Electron en producción se exige `UASTASI_INITIAL_ADMIN_PIN`.
- `data/`, `*.db`, `*.bak`, `dist/`, `release/` están en `.gitignore`.

## 4. Dónde está cada cosa

| Necesitas… | Lee |
|---|---|
| Reglas de negocio, fronteras, eventos, roadmap | `docs/reglas.md` v1.3 |
| Especificación del panel de administración (15 secciones) | `docs/modulo-configuracion.md` v1.1 |
| Impresión ESC/POS, cola, plantillas | `docs/modulo-impresion.md` |
| DDL v2 y contratos Socket.io/tRPC | `docs/esquema-v2.md` |
| Qué existe hoy en el repo y qué es lastre | `docs/estado-actual-codigo.md` |
| Tickets atómicos F0..F4 | `docs/plan-implementacion-ia.md` |
| Checklist vivo | `todo.md` |
| Reglas para CLIs de IA | `AGENTS.md` |

## 5. Evolución futura (fuera del núcleo LAN)

La nube/sucursales, el adaptador de pagos y el módulo fiscal CFDI son fases posteriores (`F5+`). El núcleo LAN no cambia: el servidor local sigue siendo la única fuente de verdad (`RT-01`) y el outbox (`event_outbox`) queda listo para una sincronización futura sin rediseño.
