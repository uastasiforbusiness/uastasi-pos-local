# Arquitectura local — Puente de documentación

> **Estado:** documento puente. La fuente de verdad normativa es `docs/reglas.md` v1.14. El inventario real del código está en `docs/estado-actual-codigo.md`. Este archivo conserva solo la información operativa de red y Windows que antes vivía en el README.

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
- Cada estación abre `http://IP_DEL_SERVIDOR:3000` (nunca `localhost`) o `https://IP_DEL_SERVIDOR:3443` si HTTPS local está activo (`settings.https.enabled=true`).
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
- Endurecimiento F3-07 (`desktop/main.cjs`, `desktop/hardening.cjs`, `desktop/preload.cjs`):
  - `BrowserWindow` con `sandbox:true`, `contextIsolation:true`, `nodeIntegration:false`, `webSecurity:true`, sin `webviewTag` y sin contenido mixto. El preload solo expone `window.uastasiDesktop.getInfo()` vía `contextBridge`; no expone `ipcRenderer` crudo.
  - `setWindowOpenHandler` permite solo URLs internas (`http(s)://localhost`, `127.0.0.1` o `::1`) y deniega con log cualquier `window.open` externo. `will-navigate` y `will-redirect` bloquean destinos externos; `will-attach-webview` se rechaza. Se deniegan permisos de sesión por default.
  - IPC `uastasi:desktop-info` valida `event.senderFrame.url`: exige URL interna y del mismo origen que el servidor local; un remitente inválido se rechaza y registra.
  - CSP servida por Express en todas las respuestas: `script-src 'self'` y sin `'unsafe-eval'` en producción; `style-src 'self' 'unsafe-inline'` para React/Tailwind. Cabeceras `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
  - Fuses de empaquetado (`package.json` → `build.electronFuses`): `runAsNode=false`, `enableNodeOptionsEnvironmentVariable=false`, `enableNodeCliInspectArguments=false`, `enableCookieEncryption=true`, `grantFileProtocolExtraPrivileges=false`.
  - El servidor embebido corre en un `utilityProcess` hijo (`desktop/server-process.cjs`); el watchdog (`desktop/watchdog.cjs`) lo reinicia si muere por crash/SIGKILL y muestra error fatal tras 3 reinicios consecutivos sin estabilidad. Autostart de Windows se conserva en el menú.
- HTTPS local opcional (F3-07, `server/_core/httpsLocal.ts`):
  - `settings.https.enabled` inicia `false`; `settings.https.port` inicia `3443`. Al activarlo, el servidor Express escucha por TLS en ese puerto.
  - El certificado autofirmado se genera sin dependencias externas (`node:crypto`) con SAN `localhost`, `127.0.0.1`, `::1` y las IPv4 LAN detectadas; se guarda en `certs/local-https.crt`, `certs/local-https.key` (modo 0600) y `local-https.json` junto a la base. Se regenera si cambian las SAN.
  - Si el certificado no se puede generar o el puerto HTTPS está ocupado, el arranque no se bloquea: registra un warning `[HTTPS]` y cae a HTTP en el puerto `PORT` (default 3000).
  - Electron acepta el error de certificado solo si la URL es localhost/127.0.0.1; un navegador en estación debe aceptar la excepción o instalar el certificado local en su almacén de confianza.
  - **Riesgos:** es un certificado autofirmado, no emitido por una CA pública; la primera visita muestra advertencia y alguien con acceso al archivo de llave podría suplantar el servidor local. No reemplaza VPN ni autenticación de red; el PIN/token y los permisos del servidor siguen siendo obligatorios. HTTP sigue siendo el default en LAN y HTTPS es opcional para redes donde se quiera cifrar el transporte.
- El PIN de activación inicial se genera con `crypto.randomInt(0, 10000)` y se rellena a 4 dígitos con `padStart(4, "0")`.
- Auth tRPC: el actor se resuelve en el servidor desde `Authorization: Bearer <token>` contra `LocalPosStore.getEmployeeFromToken`; los headers `x-actor-*` / `x-pos-actor` se ignoran. Token ausente/inválido → `UNAUTHORIZED`; sin permiso → `FORBIDDEN`.
- Auth Socket.io (F2-15): el handshake exige token de sesión (`auth.token` o `Authorization: Bearer`) validado con `LocalPosStore.getEmployeeFromToken`; sin token o con token inválido se rechaza la conexión (`AUTH_FAILED`) y se audita en `audit_log` (`permission_denied`). Cada evento valida el rol mínimo de `docs/reglas.md` §7 y audita denegados.
- Login por PIN (F2-15): `POST /api/auth/login` con JSON `{ pin }` y header opcional `x-device-id` (solo cubeta de rate limit, 5 intentos/5 min por dispositivo + 20 por IP) devuelve `{ ok: true, data: { token, employee } }`. El cliente conecta Socket.io con `auth: { token }`; el evento `auth:pin` ya no existe en Socket.io.
- CORS de Socket.io (F2-15): lista blanca configurable con `POS_ALLOWED_ORIGINS` (separada por comas); por defecto `http://localhost:*` y `http://127.0.0.1:*`, más las IPs locales de red y `settings.lanAddress` / `POS_SERVER_HOST` / `POS_SERVER_ORIGIN`. En producción un origen comodín es error de arranque claro.
- Límite de cuerpo HTTP (F2-15): JSON y urlencoded limitados a 1 MB; un cuerpo mayor responde `413`.

### 2.1 Checklist manual F2-14/F2-15 (Electron, puerto y red)

**Aceptación F2 (F2-11) — comprobaciones manuales PENDIENTES (no verificar en UI real en esta sesión)**

- **P-02/P-03 reinicio real del servidor en mitad de turno — verificación automática F3-07 verde; PENDIENTE prueba en Windows/navegador.** `server/db/recovery.test.ts` (P-03) inicia el servidor real, lo mata con `SIGKILL`, lo reinicia sobre la misma base y comprueba `PRAGMA integrity_check=ok`, sesión persistida reanudable, turno abierto, comanda y job de impresión. Falta repetirlo con el instalador Windows y una estación conectada.
- **P-05 corte de energía real — verificación automática F3-07 verde; PENDIENTE corte real en Windows.** `server/db/recovery.test.ts` (P-05) mata con `SIGKILL` un proceso escritor con transacción abierta en WAL + `synchronous=FULL`; al reabrir comprueba integridad y que lo no confirmado no queda. Falta un corte real de energía sobre el equipo piloto con UPS/switch (ver checklist F3-07 abajo).
- **P-12/P-21/P-22/P-24 en navegador — PENDIENTE verificación manual.** El flujo de mesa, cobro mixto, corte, cambio de IVA, receta combinada y bloqueo de mesa ocupada está cubierto por pruebas de módulo; falta repetirlo desde la UI en el piloto Windows conforme al checklist F2-09 anterior.

**Evidencia automática F2-11 (18 dic 2026):** `./node_modules/.bin/vitest run server/modules/acceptance-f2.test.ts` 11/11 verdes (1.74 s); `pnpm check` verde; `pnpm test` 45 archivos / 438 pruebas verdes (28.22 s); `pnpm build` verde. Detalle en `docs/estado-actual-codigo.md` §6 y §9. Estas pruebas no sustituyen la verificación en Windows/navegador real.

Usa el instalador Windows y datos de prueba. Registra la versión de Windows y el build probado. Sustituye el estado de cada ítem por «verificado manualmente el <fecha> por <quién>» solo si observas el resultado esperado.

**Doble instancia — automatizado a nivel de procesos (F3-10); foco de ventana PENDIENTE en Windows**

Automatizado en Linux (`server/e2e/desktopRuntime.test.ts`): dos procesos servidor compiten por el mismo puerto con datos aislados; el segundo sale con error de puerto ocupado y el primero sigue respondiendo. El foco/restauración de la ventana Electron y `requestSingleInstanceLock` se verifican manualmente en Windows:

1. Abre Uastasi POS Local y minimiza la ventana de caja.
2. Vuelve a abrir el acceso directo.
3. Confirma que la primera ventana se restaura y recibe el foco. No debe aparecer otra ventana de caja ni otro servidor. Electron puede usar varios procesos auxiliares.

**Puerto ocupado — automatizado (F3-10); diálogo nativo PENDIENTE en Windows**

Automatizado en Linux (`server/e2e/desktopRuntime.test.ts`): un puerto reservado hace fallar `findAvailablePort(..., { strict: true })` y un servidor hijo con `NODE_ENV=production` termina con error de puerto ocupado sin derivar a otro puerto. El texto del diálogo nativo de Electron se comprueba manualmente en Windows:

1. Cierra el POS y ocupa su puerto configurado con otro programa de prueba.
2. Abre el POS instalado.
3. Confirma que el diálogo nativo dice «El puerto local ya está en uso.».
4. Cierra el diálogo. Confirma que el POS sale y no escucha en un puerto alternativo.
5. Libera el puerto y confirma que el POS vuelve a arrancar.

**Reconexión — transport Socket.io automatizado (F3-10); verificación visual en navegador PENDIENTE en Windows**

Automatizado en Linux (`server/e2e/desktopRuntime.test.ts`): un cliente Socket.io real inicia sesión por PIN, mata el servidor con `SIGKILL`, lo reinicia sobre la misma base y reconecta automáticamente con el mismo token sin pedir PIN, recibiendo `state:snapshot`. La reacción visual de las vistas del navegador sigue manual:

1. Inicia sesión desde otra estación LAN. Recarga la página y comprueba que no solicita el PIN mientras el token sea válido.
2. Interrumpe la red de esa estación sin detener el servidor. Restablece la red y comprueba que la vista recupera el estado sin pedir PIN ni duplicar comandas.
3. Reinicia el servidor de prueba. Desde F3-01 las sesiones persisten en SQLite: dentro del idle del rol el token anterior sigue válido y la estación recupera su vista sin pedir PIN; pasada la ventana de inactividad, pide PIN sin bucle de reconexión.
4. Inicia sesión de nuevo y luego cierra sesión. Comprueba que el socket se desconecta y no vuelve a conectarse hasta el siguiente inicio de sesión.

**Evidencia automática:** `pnpm desktop:check` pasó en Linux el 18 dic 2026. La comprobación previa del selector de puerto en Linux confirmó que el modo estricto devuelve un error. `server/pos/socketServer.test.ts` comprueba la reconexión a nivel de transporte. Estas pruebas no sustituyen el escritorio ni el navegador reales.

**Checklist manual F3-07 (Electron endurecido, watchdog, HTTPS local y energía) — PENDIENTE verificación en Windows**

La evidencia automática en Linux headless está en `server/desktopHardening.test.ts` (7 pruebas), `server/_core/securityHeaders.test.ts` (3), `server/_core/httpsLocal.test.ts` (6) y `server/db/recovery.test.ts` (3: P-03, P-05, P-09). No sustituye el escritorio Windows real.

1. **Electron endurecido:** instala el build con `pnpm desktop:pack:win` en una máquina limpia. Abre el POS y confirma que la ventana carga sin errores de CSP en consola. Desde una prueba controlada intenta `window.open("https://example.com")` y navegación a dominio externo: deben quedar bloqueados y aparecer en log `[Electron] window.open denegado` / `navegación bloqueada`. Ejecuta `await window.uastasiDesktop.getInfo()` en DevTools: debe responder `{version, platform}` con preload sandbox operativo. Verifica que `ipcRenderer` no es accesible desde la página.
2. **Watchdog:** con el POS en operación, identifica el proceso hijo `Uastasi POS Server` (Administrador de tareas) y termínalo. La ventana debe recuperar el servicio tras el reinicio automático del hijo sin perder sesión; repite 3 fallos inmediatos y confirma el diálogo «Servidor local detenido» y la salida de la app. Comprueba que el lanzamiento automático al encender Windows sigue activo en el menú.
3. **HTTPS local opcional:** en datos de prueba activa `settings.https.enabled=true` y `settings.https.port=3443` (por tRPC de Configuración o `settings.set`), reinicia. Verifica `certs/local-https.crt` junto a la base y que `openssl x509 -in local-https.crt -noout -text` muestra SAN `DNS:localhost`, `IP Address:127.0.0.1`, `IP Address:::1` y la IPv4 LAN. Abre `https://IP_LAN:3443` en un navegador de estación: debe avisar del certificado autofirmado; acepta la excepción solo para esa IP y confirma carga. En Electron confirma que abre `https://127.0.0.1:3443` sin pedir confirmación manual. Prueba fallback: ocupa el puerto 3443 o impide crear `certs/` y reinicia; debe quedar un warning `[HTTPS]` y el POS debe seguir operativo en HTTP.
4. **Corte de energía real (P-03/P-05/P-09):** con el UPS/equipo piloto, abre turno, crea una comanda, encola un ticket y corta la alimentación durante escritura o mata el proceso con `taskkill /F`. Reabre: la base debe abrir sin error, la sesión debe estar vigente dentro del idle, el turno/comanda/cola deben conservarse y no deben aparecer filas a medias. Restaura un respaldo desde Configuración: todas las estaciones deben pedir PIN de nuevo (`backup_restore`).
5. **Fuses de empaquetado:** en el ejecutable empaquetado confirma que `ELECTRON_RUN_AS_NODE=1` no ejecuta Node y que `--inspect` no abre el inspector (`runAsNode`/`nodeCliInspect` off). Documenta el resultado en este checklist.

**Aceptación F3-09 — verificación automática verde; comprobaciones manuales PENDIENTES en piloto Windows/navegador (18 dic 2026)**

Las 16 pruebas P-03, P-05, P-07, P-09, P-15..P-20, P-23, P-26..P-30 tienen prueba automática verde en `pnpm test` (57 archivos / 547 pruebas, 42.96 s). Lo que depende de hardware, Windows real o UI visible sigue PENDIENTE de comprobación manual:

- **P-03/P-05/P-09:** repetir reinicio, corte de energía y restore en el equipo piloto Windows con UPS/switch (checklist F3-07 arriba).
- **P-07/P-20/P-28:** validar reconexión KDS, expiración por idle y bloqueo de PIN desde navegador/LAN real.
- **P-15/P-23/P-29:** validar en la UI de onboarding/perfil el bloqueo, el modo Solo KDS auditado y el error `STATION_IN_USE`.
- **P-16/P-17:** validar en la UI de Configuración el override `bar` con cocina y el bloqueo `PENDING_ORDERS_EXIST`.
- **P-18:** ejecutar test print contra impresora física en Windows; la prueba automática usa impresora simulada.
- **P-19/P-27:** validar restore y respaldos automáticos desde la UI/archivo real en Windows.
- **P-26/P-30:** validar retención y descarga CSV desde la UI con datos de prueba.

**Vistas por dominio F2-09 — PENDIENTE verificación manual en navegador**

No hay runner de navegador en este repo y la tarea F2-09 no ejecuta `pnpm dev`; el siguiente checklist queda documentado para ejecutarlo con `pnpm build && pnpm start` (o el instalador) sobre datos de prueba. Sustituir «PENDIENTE» por la fecha y el responsable solo al observar el resultado.

1. **Navegación por rol:** inicia sesión con cada rol y revisa la barra lateral. Cajero → Punto de venta, Mesas y Caja; mesero → Punto de venta y Mesas; cocina/bar → Cocina y bar (KDS); repartidor → Delivery (solo asignados); administrador → todas las vistas más Configuración. Con el perfil sin mesas, Mesas desaparece para cajero/mesero; el rol repartidor conserva Delivery.
2. **POS:** agrega productos al carrito, verifica subtotal/IVA/total en centavos con `formatMoney`, envía una orden de mostrador con pago y otra de mesa/delivery. No debe abrirse ninguna ventana de impresión del navegador; el ticket queda encolado por el servidor.
3. **Mesas:** abre una mesa libre, transfiere comandas a otra mesa libre, cobra con pago mixto y confirma que las aportaciones suman el total en centavos. Una mesa ocupada no aparece como destino libre.
4. **KDS:** con cocina/bar verifica que las comandas pendientes aparecen solo en su estación y avanza pendiente → preparación → listo → entregado; los cambios se reflejan sin recargar.
5. **Delivery:** asigna repartidor, avanza estado, verifica hora prometida/conteo de artículos y cobra en efectivo/tarjeta/mixto. Un repartidor solo ve y actualiza sus pedidos asignados.
6. **Caja:** abre turno con fondo, registra una entrada y una salida con motivo, cobra una venta, comprueba el esperado del servidor y cierra el turno; el historial de cortes muestra esperado, contado y diferencia en centavos.
7. **Administración:** Catálogo (categorías, productos, recetas), Inventario (ajuste con motivo), Personal (alta/edición/PIN), Reportes (utilidad aproximada etiquetada) y Configuración. Los cambios se guardan por tRPC y se reflejan en la vista.
8. **Reconexión/tiempo real:** recarga la página sin pedir PIN mientras el token siga vigente; el cliente pide `state:request` → `state:snapshot` y luego aplica eventos incrementales. No debe existir broadcast `pos:state` ni errores de consola por eventos sin política.

**Checklist manual F4-02 (Catálogo completo en UI) — PENDIENTE verificación en navegador/Windows**

Evidencia automática en Linux (18 dic 2026): `server/modules/catalogo/f4-02.test.ts` 15/15 verdes; `pnpm check` verde; `pnpm test` 58 archivos / 562 pruebas verdes (47.29 s); `pnpm build` verde. Cubre P-22 (producto combinado y `trackStock=false`), P-23 (bloqueo por estación sin impresora y bypass Solo KDS), SKU duplicado `CONFLICT`, precio 0 con advertencia, `stationOverride` en comanda e impresión, receta con descuento de insumos, stock de solo lectura, permisos de cajero y formato MXN. No sustituye la revisión visual en navegador real.

1. **Navegación:** inicia sesión como admin en Windows y abre Catálogo. Confirma que secciones Categorías, Productos, Recetas y Stock son accesibles y legibles; como cajero/mesero confirma que Catálogo no aparece en el menú y que un intento de mutación por API devuelve permiso denegado.
2. **Categorías:** crea una categoría con estación Cocina/Barra y orden; edítala; intenta darla de baja con un producto activo y verifica que aparece la advertencia y el servidor rechaza la baja con `CATEGORY_HAS_ACTIVE_PRODUCTS`. Desactiva primero el producto y confirma la baja lógica.
3. **Productos:** crea un producto vendible con precio `270.00` y costo `120.00`; confirma `$270.00`/`$120.00` en la lista y en POS. Crea un producto solo insumo y comprueba que no aparece en POS; crea un combinado vendible+insumo y confirma que aparece en POS y como insumo. Crea un producto con precio `0` y verifica el aviso «Producto gratuito». Intenta guardar un SKU duplicado y comprueba el mensaje claro de `CONFLICT`.
4. **P-23 y override:** con una estación activa sin impresora y sin bypass Solo KDS, intenta guardar un producto y confirma el bloqueo `MISSING_PRINTER`; configura impresora/ruta o activa el bypass y verifica que guarda. Asigna un `stationOverride` distinto a la categoría y envía una comanda desde POS: confirma que la comanda y el ticket/cola usan la estación override.
5. **Recetas y stock:** define una receta con insumo activo, envía una comanda desde POS y verifica el descuento en Inventario/kardex. Prueba `trackStock=true` con stock 0 (bloqueo `OUT_OF_STOCK`) y `trackStock=false` (no bloquea). Con una comanda abierta, cambia el control de stock y confirma la advertencia visual. En la sección Stock de Catálogo verifica que es solo lectura; pulsa «Ir a Inventario» y confirma que navega a Inventario, donde se registra el ajuste con motivo y se refleja al volver.
6. **Settings sección 6:** en Configuración > Catálogo verifica captura de precio/costo en pesos, aviso de producto gratuito y producto combinado, stock solo lectura sin formulario de ajuste, y guarda categoría/producto/receta.

**Checklist manual F4-01 (CRUD de mesas y zonas y transferencia) — PENDIENTE verificación en navegador/Windows**

Evidencia automática en Linux (18 dic 2026): `pnpm exec vitest run server/modules/mesas/f4-01.test.ts` 11/11 verdes; `pnpm check` verde; `pnpm test` 59 archivos / 573 pruebas verdes (41.85 s); `pnpm build` verde. Cubre CRUD de zonas/mesas con guard admin (cajero `FORBIDDEN`), número duplicado por zona `CONFLICT`, baja con comanda abierta `TABLE_HAS_OPEN_ORDERS` (P-24) con detalle de la comanda, baja lógica libre, bloqueo de zona con mesas ocupadas, transferencia a mesa libre con actualización de comanda/evento, transferencia a mesa ocupada `TABLE_HAS_OPEN_ORDERS` (P-24), cocina `FORBIDDEN`, estado derivado contra `v_table_status` y evento `tables:updated` por Socket.io en <1 s. No sustituye la revisión visual en navegador real.

1. **Vista Mesas:** inicia sesión como mesero/cajero/admin y abre Mesas. Confirma agrupación por zona, estados Libre/Ocupada coherentes con las comandas abiertas, y que al pulsar una mesa ocupada se muestra la comanda con sus ítems.
2. **Transferencia:** desde una mesa ocupada pulsa «Transferir mesa»; confirma que el dialog solo lista mesas libres. Transfiere a una mesa libre y verifica que las comandas se mueven, la mesa origen queda libre, la destino ocupada y el cambio se refleja en otra estación en ≤1 s. Si el destino se ocupa entre tanto, confirma el mensaje claro de `TABLE_HAS_OPEN_ORDERS`.
3. **Settings sección 4 — Zonas:** como admin crea una zona con nombre, perfil, orden y activa; edítala y verifica orden y estado. Comprueba que la baja de una zona con mesas activas/ocupadas está bloqueada con advertencia visible.
4. **Settings sección 4 — Mesas:** crea mesa con zona, número, nombre, capacidad y X/Y numéricos; edita capacidad/posición; intenta duplicar el número en la misma zona y verifica `CONFLICT`; confirma que el número sí se permite en otra zona.
5. **Baja con comandas abiertas (P-24):** con una comanda abierta en una mesa, intenta darla de baja desde Settings sección 4; confirma el error `TABLE_HAS_OPEN_ORDERS` con el detalle de la comanda que impide la baja y que la mesa permanece activa. Cierra la comanda o elige una mesa libre y confirma la baja lógica.
6. **Permisos y simplicidad:** como cajero/mesero intenta crear/editar/desactivar zonas o mesas por API (debe devolver `FORBIDDEN`); como cocina intenta transferir (debe devolver `FORBIDDEN`). Confirma que no hay editor drag & drop y que X/Y solo se capturan con inputs numéricos.

**Evidencia automática F2-09 (18 dic 2026):** `pnpm check` verde; `pnpm build` verde; `pnpm test` 44 archivos / 401 pruebas verdes (21.48 s) con `server/architecture.test.ts` verde dentro de la suite; `grep -rn "window.print" client/` sin resultados; `client/src/pages/Home.tsx` con 162 líneas (<200); matriz de navegación verificada con `allowedViewsForRole` (admin: todas + settings; cashier: pos/tables/cash; waiter: pos/tables; kitchen: kds; courier: delivery). La verificación visual en navegador queda pendiente conforme al checklist anterior.

**Checklist manual F4-05 (Settings 15 secciones, red y respaldos) — PENDIENTE verificación en Windows/navegador**

La evidencia automática en Linux está en `server/trpc/settings-f4-05.test.ts` (18 pruebas): persistencia por sección, guard de cajero, validaciones inválidas, restore con motivo/`RESTORE` que invalida sesiones, red/estaciones/health, estado de backup automático, CSV de auditoría sin secretos, idle de sesiones nuevas vs existentes y accesibilidad estática. La comprobación manual en el piloto es:

1. Entra como admin y recorre las 15 secciones con `Tab`/`Shift+Tab` y `Enter`; comprueba el foco visible en botones, inputs y navegación lateral (también con flechas, `Home`/`End`).
2. Abre el menú móvil y un diálogo de confirmación; pulsa `Esc` y confirma que se cierran sin guardar.
3. Guarda un cambio en Negocio, Personal, Delivery, Pagos, Seguridad, Caja, Auditoría, Reportes y Respaldos; recarga y verifica que persiste. Prueba un valor inválido y confirma el mensaje claro sin mutación.
4. Como cajero intenta abrir Settings o llama una sección administrativa; debe recibir `FORBIDDEN`/`PERMISSION_DENIED` (solo lectura operativa donde Reportes lo permite).
5. En Red y servidor con al menos dos estaciones conectadas, confirma la lista de estaciones, la IP/puerto y que health se refresca cada ~10 s.
6. En Respaldos crea uno manual, verifica el estado del último backup automático y el switch de cierre de turno. El respaldo periódico debe figurar siempre activo (RN-BAK-01/ESP-CFG-94).
7. Restaura un respaldo: escribe `RESTORE`, captura un motivo obligatorio, confirma y verifica que TODAS las estaciones piden PIN de nuevo. Revisa en Auditoría la entrada `respaldos/restore` con el motivo capturado y que el CSV no exponga secretos.
8. En Seguridad verifica la lista de sesiones activas y que «Revocar» invalida la estación correspondiente; en Caja prueba apertura manual del cajón con motivo (si hay impresora de caja).

> Nota de alcance: F4-03 (Delivery) sigue abierto en `todo.md`; F4-05 conectó su sección a los endpoints existentes sin marcarlo como cerrado.

**Checklist manual F4-04 (Reportes operativos, CSV, umbrales y fraude) — PENDIENTE verificación en Windows/navegador**

La evidencia automática en Linux está en `server/trpc/reports-f4-04.test.ts` (14 pruebas): alcance por turno del cajero, bloqueo de otros turnos/cajeros/umbrales/auditoría, filtros por fecha con reloj inyectado, paginado 50, CSV RFC 4180 con BOM/escaping, corte sin ventas fuera de turno, utilidad aproximada y umbrales que alteran las señales de F3-06. La comprobación manual es:

1. Entra como cajero con un turno abierto propio y otra estación con otro turno/cajero; en Reportes confirma que solo aparecen las ventas de tu turno, sin selectores de turno/cajero ni panel de auditoría/fraude.
2. Como cajero intenta abrir Settings o llamar `reports.admin.*` por API; debe responder `FORBIDDEN`/`PERMISSION_DENIED`.
3. Como admin en Reportes prueba filtros de rango de fechas, turno, cajero y método de pago; confirma que el paginado «Siguiente/Anterior» avanza de 50 en 50 y que el corte de caja muestra esperado, contado y diferencia.
4. Como admin descarga los cuatro CSV operativos (ventas, métodos, productos, corte) y ábrelos en Excel/LibreOffice: deben mostrar acentos/ñ correctos (BOM UTF-8), comillas/comas escapadas y todas las filas sin paginar.
5. En Settings → Reportes cambia margen, diferencia de caja y descuento máximo; guarda, recarga y confirma persistencia. Fuera de 25–35 % debe advertir sin bloquear.
6. Con una entrada de auditoría de diferencia de caja o descuento anómalo, activa/desactiva «Señales de fraude» y ajusta umbrales; confirma que la lista de señales aparece o desaparece en la vista Reportes admin. Abre «Ver entradas» y revisa el drill-down a `audit_log`.
7. Exporta auditoría y señales desde Reportes y confirma en Auditoría los registros `reportes/report_export/export` con actor y filtros, sin secretos en el CSV.
8. Confirma que la etiqueta «Utilidad aproximada» y su texto explicativo (no incluye mermas ni gastos fijos) son visibles en el reporte operativo y en Settings §13.

**Checklist manual F4-06 (go-live del piloto La Recaída Bar) — PARTE A en código; verificación en hardware/Windows y semana de operación PENDIENTE del operador**

La evidencia automática en Linux está en `server/modules/f4-06-go-live.test.ts` (9 pruebas): perfil `bar` con `kitchen.enabled=true` override y `bar.enabled=true`, P-16/P-17/P-29, categorías de ejemplo Bebidas→barra/Alimentos→cocina, IVA 16 % sobre $270.00 = $43.20 (P-21), respaldo automático cada 15 min (P-27) y presencia del runbook/acta sin firmar. La documentación está en `docs/runbook-piloto.md`, `docs/piloto-recaida.md` y `docs/estado-actual-codigo.md` §11. Lo que requiere el equipo real se completa y firma en el acta:

1. **Perfil y flags:** como admin en Settings revisa que `bar` tenga `kitchen.enabled` activo con override y `bar.enabled` activo; activa el perfil `bar` y confirma que una comanda de cocina y una de barra se enrutan a cada estación sin cambiar de perfil. Con una comanda abierta intenta cambiar de perfil: debe bloquearse con `PENDING_ORDERS_EXIST`; intenta desactivar una estación en uso: debe devolver `STATION_IN_USE`.
2. **Categorías y productos:** captura «Alimentos» → Cocina y «Bebidas» → Barra en Catálogo, crea un producto de cada categoría y confirma en POS que la comanda mixta imprime en cada impresora. No uses datos de producción para las pruebas; usa datos de prueba y elimínalos lógicamente al terminar.
3. **IVA:** confirma `16 %` en Settings y una venta de prueba de $270.00 con IVA $43.20 y total $313.20; verifica que el ticket y el reporte muestran el desglose correcto.
4. **Test print por impresora:** repite `docs/runbook-piloto.md` §4.1 en Cocina, Barra y Caja (IP fija, TCP:9100 y **Probar**): ticket `** TEST DE IMPRESORA **` en menos de 3 s, `ñ`/acentos correctos y `PRINTER_OFFLINE` en menos de 3 s con la impresora apagada. Anota impresora, fecha y resultado.
5. **Respaldos:** confirma en Settings → Respaldos el respaldo automático activo, el último archivo `auto-*.db` y la ruta externa configurada (USB/segundo disco) o la copia manual diaria a USB. Prueba un restore en datos de prueba si el operador lo autoriza: debe pedir `RESTORE` + motivo e invalidar todas las sesiones.
6. **Runbook y personal:** entrega `docs/runbook-piloto.md` al equipo y confirma que saben abrir/cerrar turno, operar con fallback de KDS, revisar la cola/reimprimir, restaurar un respaldo y exportar CSV del día.
7. **Semana de operación:** registra diariamente uptime, pedidos perdidos, diferencias de caja e incidencias en `docs/piloto-recaida.md` §Acta; al terminar los 7 días completa observaciones y firma el cierre. El agente no puede ejecutar esta parte ni firmar por el operador.

### 2.2 Decisión de automatización F3-10 (18 dic 2026)

**Decisión: opción B — scripts y pruebas en Node/Socket.io sin Electron real ni nuevas dependencias.** Motivo: valida de forma determinista el puerto estricto, la competencia de dos procesos y la reconexión con token en el servidor real, sin descargar Playwright/Chromium ni depender de una sesión gráfica en Linux headless. Consecuencia: estas pruebas corren en `pnpm test` en CI/Linux; el foco de la ventana Electron, el texto del diálogo nativo y la parte visual del navegador quedan en el checklist manual de Windows de arriba. Se reevaluará Playwright en F4 si el piloto exige automatizar la GUI real. Implementación: `server/e2e/desktopRuntime.test.ts` (4 pruebas: puerto reservado con `findAvailablePort` estricto, hijo bloqueado con puerto ocupado, doble proceso servidor y reconexión Socket.io tras `SIGKILL` + reinicio).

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
