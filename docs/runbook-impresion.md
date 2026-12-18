# Runbook de impresión ESC/POS — Operación LAN sin Internet (F1-07)

> **Alcance:** operación de las impresoras térmicas de 80 mm de **La Recaída Bar** por TCP:9100 desde el servidor local. La especificación técnica vive en `docs/modulo-impresion.md`; las reglas normativas, en `docs/reglas.md` v1.2 (RN-IMP-*, ARQ-06). Este documento es el procedimiento operativo y el checklist de go-live.

## 1. Topología y supuestos

```text
Router LAN dedicado (sin Internet en operación)
├── Servidor + Caja (Windows)        IP fija  192.168.1.10   TCP:3000
│   └── Node.js + SQLite + worker ESC/POS + Electron
├── Impresora Cocina   (80 mm)       IP fija  192.168.1.51   TCP:9100
├── Impresora Barra    (80 mm)       IP fija  192.168.1.52   TCP:9100
└── Impresora Caja     (80 mm + cajón RJ11)  IP fija 192.168.1.53 TCP:9100
```

- **Sin Internet en operación diaria.** El router, el servidor y las impresoras forman una LAN aislada. No dependas de servicios en la nube, drivers de Windows ni diálogos del navegador.
- **Ethernet con IP fija, nunca USB** (`RN-IMP-11`). El servidor habla ESC/POS crudo por TCP:9100; no usa CUPS ni la cola de impresión de Windows.
- **Un solo socket activo por IP de impresora.** No asignes la misma IP a dos impresoras ni compartas IP entre estaciones; la cola se serializa por IP para no intercalar bytes.
- Papel térmico de **80 mm (48 columnas)**. Codepage por defecto **`PC858`** (alternativas válidas: `CP850`, `WPC1252`). El codepage debe coincidir con el soportado por el modelo para que se impriman bien `ñ`, acentos y `¿¡`.
- **UPS obligatorio** para laptop/servidor + router + switch. La base SQLite usa WAL + `synchronous=FULL`; un corte no debe corromper la cola, pero el UPS evita reinicios a mitad de turno.

> Las IP de la tabla son la propuesta de referencia. Si la red del local usa otro rango, sustituye todas por la misma subred (por ejemplo `192.168.10.x`) y documenta las IP reales en la sección 7 de Configuración.

## 2. Configuración de IPs fijas Ethernet (puerto 9100)

### 2.1 Preparación del router y direccionamiento

1. Conecta el servidor, las tres impresoras y el switch al router LAN dedicado. No conectes el router a Internet durante la operación.
2. Reserva el rango de infraestructura fuera del pool DHCP (o crea reservas DHCP por MAC). Ejemplo:
   - `192.168.1.1` router
   - `192.168.1.10` servidor + caja
   - `192.168.1.51` Cocina
   - `192.168.1.52` Barra
   - `192.168.1.53` Caja
   - Resto `192.168.1.100–199` DHCP para comandero Wi-Fi (si aplica).
3. Anota la **MAC** de cada impresora (sale en la página de autodiagnóstico o en la etiqueta trasera). Así se evita duplicar IP si una impresora se reemplaza.
4. En el servidor, configura la interfaz Ethernet con IP fija `192.168.1.10`, máscara `255.255.255.0` y puerta de enlace `192.168.1.1` (aunque no haya salida a Internet). Desactiva Wi-Fi del servidor durante la operación para que no salte a otra red.
5. Autoriza en el firewall de Windows el puerto **3000/TCP solo para red privada** (estaciones LAN). No hace falta abrir el 9100 en el servidor: el servidor es el cliente TCP hacia las impresoras.

### 2.2 Configurar cada impresora

1. Imprime la **página de autodiagnóstico** de fábrica (normalmente manteniendo el botón FEED al encender) para obtener IP actual, máscara, gateway, MAC y modelo.
2. Entra a la configuración de red de la impresora (herramienta del fabricante en una pc temporal o panel/web de la impresora) y fija:
   - IP estática: Cocina `192.168.1.51`, Barra `192.168.1.52`, Caja `192.168.1.53`.
   - Máscara `255.255.255.0`, gateway `192.168.1.1`.
   - **DHCP desactivado**.
   - **Puerto RAW/ESC-POS 9100** activo (aparece como `9100`, `RAW`, `Printer` o `ESC/POS` según marca); desactiva servicios que no uses.
   - Wi-Fi de la impresora desactivado (si el modelo tiene doble interfaz): solo Ethernet.
3. Desconecta y vuelve a conectar la impresora; imprime otro autodiagnóstico y confirma que la IP quedó guardada.
4. Repite la verificación física en cada extremo del cable Ethernet (LED de enlace encendido). Si el switch no enlaza, prueba otro cable/puerto antes de tocar configuración.

### 2.3 Verificar conectividad desde el servidor (sin Internet)

Abre PowerShell en el servidor y prueba cada IP. No requiere salida a Internet; solo la LAN local.

```powershell
ping 192.168.1.51
ping 192.168.1.52
ping 192.168.1.53
Test-NetConnection -ComputerName 192.168.1.51 -Port 9100
Test-NetConnection -ComputerName 192.168.1.52 -Port 9100
Test-NetConnection -ComputerName 192.168.1.53 -Port 9100
arp -a
```

Resultado esperado: respuesta de ping y `TcpTestSucceeded : True` en cada impresora. Si el ping falla, revisa cable/switch/IP/subred; si el ping responde pero el puerto 9100 no, revisa el puerto RAW/ESC-POS de la impresora.

### 2.4 Registrar impresoras y rutas en el POS

Entra como **admin** → **Configuración (Settings) → 7. Impresoras y ruteo**:

1. Crea cada impresora con:
   - **Nombre:** `Cocina`, `Barra`, `Caja` (claros para operación).
   - **IP / puerto:** la IP fija de la tabla, puerto `9100`.
   - **Estación:** `kitchen` (Cocina), `bar` (Barra), `cashier` (Caja); `expo` solo si se usa ticket consolidado.
   - **Ancho:** `80` mm (48 columnas).
   - **Codepage:** `PC858` (cambia a `CP850` o `WPC1252` solo si el modelo lo exige; valídalo con `ñ` y acentos en el test print).
   - **`supports_dle_eot`:** activo si el modelo responde a `DLE EOT`; si es un clon que se cuelga o no responde, déjalo desactivado (degradación por TCP:9100, sin bloquear envíos).
   - **Default fallback:** marca **una sola** impresora como respaldo, recomendable **Caja** (`is_default_fallback=1`). Solo puede existir una.
2. Crea las rutas base (`category_id = NULL`, prioridad `0`):
   - `kitchen` → Cocina
   - `bar` → Barra
   - `cashier` → Caja
   - `expo` → solo si `expo.enabled` y `settings.print.expo_always=true`.
3. Configura las categorías que deban desviarse a otra estación mediante ruta por categoría; si no existe ruta de categoría, aplica la ruta base de la estación.
4. **No desactives** una impresora con rutas activas: el POS lo bloquea con `PRINTER_IN_USE`. Primero borra o reasigna sus rutas.
5. Guarda cada cambio con su `commandId` (el botón/confirmación del panel genera uno único). Evita repetir capturas; la operación es idempotente por comando.

### 2.5 Ubicación física

- **Cocina/Barra:** térmica de 80 mm sobre superficie lejos de plancha, freidora o vapor; el calor oscurece el papel térmico (`RN-IMP-11`). Si no hay lugar frío, reubica la impresora o usa impacto.
- **Caja:** térmica con cajón RJ11 conectado al puerto `DK`/`DRW`; el pulso ESC/POS se envía por la impresora `cashier` al cobrar en efectivo con `payment_methods.opens_drawer=1`.
- Deja acceso libre al botón de avance, a la tapa y al rollo. Ten un rollo de repuesto junto a cada impresora.

## 3. Cómo funciona la cola (referencia rápida)

- Cada acción confirmada (crear comanda, cancelar, cobrar, delivery, test print) encola un `print_job` **en la misma transacción** que la venta/comanda. Si el encolado falla, se revierte la operación completa.
- Estados del job: `queued` → `printing` → `done`; si falla pasa a `retry` con reintentos a **5 s, 15 s, 60 s y 300 s**; al **5.º fallo** queda `dead_letter` y dispara fallback si existe impresora default fallback activa.
- El fallback es de **un solo nivel**: crea un job nuevo en la impresora fallback con el banner `⚠ FALLBACK: <impresora original>` y conserva el original en `dead_letter` para trazabilidad. Nunca encadena fallback de fallback.
- El envío por impresora es serializado por IP; los jobs de esa IP se imprimen en orden `created_at`, `id`.
- Eventos `print:jobUpdated` y `printer:statusChanged` se emiten solo a estaciones con sesión de **Caja** o **Admin** (`RN-RT-03`). Meseros, cocina y barra no reciben datos de caja.
- La salud (`online`/`offline`/`no_paper`/`open_cover`/`cutter_error`/`unknown`) se consulta con `DLE EOT` y se cachea 30 s; no se persiste en la tabla de impresoras.

## 4. Procedimiento ante papel atascado o impresora apagada

### 4.1 Detección y revisión de la cola

1. **Aviso en Caja/Admin:** llega `print:jobUpdated` con error/estado `retry` o `dead_letter`, y/o `printer:statusChanged` con `offline`/`no_paper`/`open_cover`. No ignores el aviso: la comanda sigue en la base, pero aún no salió en papel.
2. Abre **Configuración → 7. Impresoras y ruteo** y revisa:
   - **Estado en vivo** de la impresora afectada (`offline`, `no_paper`, `open_cover`, etc.).
   - **Cola de impresión** filtrando por estado: `queued`, `printing`, `retry`, `dead_letter` y `failed`.
   - El `textPreview` del job para confirmar qué comanda/ticket está pendiente.
3. Si hay un job en `printing` de un proceso anterior, el worker lo recupera al arrancar y lo pasa a `retry`; no lo borres a mano.

### 4.2 Impresora apagada o cable desconectado

1. Verifica **energía**, cable de corriente y cable Ethernet en ambos extremos (LED de enlace). Si el switch está apagado, enciéndelo.
2. Espera los reintentos automáticos (5 s, 15 s, 60 s, 300 s). Mientras la impresora esté apagada, el job permanece en `retry` y la comanda no se pierde.
3. Enciende la impresora y verifica que tenga la IP fija correcta (autodiagnóstico). El worker reintenta y envía los pendientes en orden; confirma que el estado vuelva a `online` y los jobs pasen a `done`.
4. Si la impresora agotó los 5 intentos (`dead_letter`) y hay fallback configurado:
   - Revisa la impresora fallback (normalmente Caja). Ya debe haber un job nuevo con banner `⚠ FALLBACK: <origen>` y el contenido original.
   - El job original queda en `dead_letter` como evidencia. Si el cliente necesita una copia limpia desde la impresora original, primero **corrige/reconecta la impresora** y usa el botón de reimprimir (§4.4).
5. Si no hay fallback o el fallback también falló, el ticket queda en `dead_letter` y la UI muestra alerta; avisa al mesero/encargado que la comanda existe en KDS/POS y que la impresión está pendiente.

### 4.3 Papel atascado, tapa abierta o sin papel

1. **No tires del papel hacia atrás** ni fuerces el mecanismo; puede dañar el cabezal o el cutter.
2. Abre la tapa, retira con cuidado el trozo atascado y cualquier residuo. Si el cutter está bloqueado, corta el papel con tijera por encima del corte y libera el mecanismo.
3. Coloca un rollo nuevo de 80 mm con la cara térmica hacia el cabezal (el lado que marca al raspar debe quedar hacia abajo/según el fabricante), cierra la tapa hasta escuchar el clic y presiona FEED para avanzar.
4. Imprime el autodiagnóstico de la impresora. Si el papel sale en blanco o con caracteres ilegibles, revisa orientación del rollo y codepage configurado en el POS.
5. En el POS, espera a que el estado cambie a `online` y la cola drene. Si la impresora estuvo caída hasta `dead_letter`, sigue el paso de reimpresión (§4.4).
6. Si el atasco se repite: revisa que el rollo sea del ancho correcto (80 mm), que el papel no esté húmedo/arrugado, que la tapa cierre completa y que el cutter no tenga restos. Cambia el rollo o la impresora si persiste.

### 4.4 Reimpresión manual desde la cola

Usar solo cuando la impresora ya esté encendida, con papel y en red (verifica con test print si hace falta).

1. En **7. Impresoras y ruteo → Cola de impresión**, localiza el job en `dead_letter` o `failed`.
2. Pulsa **Reimprimir** y confirma la acción. El diálogo pide motivo (opcional pero recomendable para auditoría).
3. El sistema crea un **job nuevo** con `commandId` nuevo, estado `queued`, marcado al inicio con **`*** REIMPRESIÓN / COPIA ***`**, y conserva el job original en `dead_letter`.
4. La acción queda registrada en `audit_log` (`module='impresion'`, `action='reprint'`) con el actor admin, el motivo y el id del job nuevo. No se crea una venta nueva ni se reabre la comanda; no se duplica dinero ni inventario.
5. Si la impresora falla de nuevo, el nuevo job sigue el mismo ciclo de reintentos/fallback. No pulses reimprimir repetidamente sin revisar la cola: cada confirmación con `commandId` nuevo es una copia física adicional.
6. Para abrir el cajón manualmente (sin venta), usa la acción auditada de apertura del panel de Configuración/Caja; requiere impresora `cashier` activa y registra `open_drawer`.

### 4.5 Tabla rápida de diagnóstico

| Síntoma | Causa probable | Acción |
|---|---|---|
| Estado `offline` y ping falla | Impresora apagada, cable/switch, IP cambiada por DHCP | Revisar energía/Ethernet; confirmar IP fija con autodiagnóstico |
| Ping responde, `Test-NetConnection -Port 9100` falla | Puerto RAW/ESC-POS desactivado o puerto distinto | Activar RAW/9100 en la impresora y volver a probar |
| Jobs en `retry` aumentando `attempts` | Impresora sin respuesta TCP o sin papel | Resolver causa física; esperar backoff o reimprimir si llegó a `dead_letter` |
| Jobs en `dead_letter` | 5 intentos agotados | Verificar impresora; si hay fallback, revisar la copia en fallback; reimprimir al recuperar |
| Banner `⚠ FALLBACK` en ticket | Impresora primaria caída >5 intentos | Atender primaria; el ticket ya salió en fallback, no reimprimir sin necesidad |
| Acentos/`ñ` salen raros | Codepage incorrecto | Cambiar codepage a `PC858`/`CP850`/`WPC1252` y repetir test print |
| `DLE EOT` sin respuesta pero imprime | Clon sin soporte `DLE EOT` | Desactivar `supports_dle_eot` en esa impresora |
| Ticket de caja sin pulso de cajón | Cajón mal conectado o impresora no es `cashier` | Revisar cable RJ11 y ruta `cashier`; probar con efectivo |
| Error `PRINTER_OFFLINE` en test print | Impresora apagada/inactiva o TCP rechazado | Encender, verificar IP/puerto; el error no bloquea el servidor |

## 5. Pruebas de go-live (en LAN sin Internet)

Ejecuta esta lista **antes de abrir al público** y otra vez tras cualquier cambio de red, impresora o configuración. Todo debe pasar sin conexión a Internet.

### 5.1 Checklist de hardware y red

- [ ] Router LAN dedicado operando sin salida a Internet; servidor, impresoras y switch conectados.
- [ ] UPS conectado a servidor + router + switch; batería probada.
- [ ] Servidor con IP fija `192.168.1.10` (o la acordada), Wi-Fi desactivado en operación.
- [ ] Cocina, Barra y Caja con IP fija estática, DHCP desactivado, misma subred y MAC anotada.
- [ ] Cables Ethernet Cat5e/Cat6 con LED de enlace en switch e impresora; sin conexiones USB.
- [ ] `ping` y `Test-NetConnection -Port 9100` exitosos a las tres impresoras desde el servidor.
- [ ] Impresoras de 80 mm (48 columnas) con rollo térmico suficiente y repuesto a la mano; lejos de calor extremo.
- [ ] Cajón RJ11 conectado a la impresora de Caja; monedero/billero abre con el pulso.
- [ ] Firewall de Windows permite solo red privada en puerto 3000; estaciones acceden por `http://192.168.1.10:3000`.
- [ ] Compuerta/estación de cocina no tiene acceso a configuración ni a ventas/caja.

### 5.2 Checklist de configuración y aceptación funcional

- [ ] **Settings → 7. Impresoras y ruteo:** tres impresoras activas con IP/puerto 9100, estación correcta, 80 mm y codepage validado; una sola impresora marcada default fallback.
- [ ] **Rutas base:** `kitchen → Cocina`, `bar → Barra`, `cashier → Caja` (y `expo` solo si aplica).
- [ ] **P-18 Test print por impresora activa:** desde el panel, cada impresora responde en **menos de 3 s** e imprime el ticket `** TEST DE IMPRESORA **` con `ñ`/acentos correctos.
- [ ] **P-18 Test print offline:** apaga una impresora (o usa IP sin respuesta) y ejecuta test print; debe devolver **`PRINTER_OFFLINE`** con error claro en **menos de 3 s** y el panel/servidor siguen respondiendo (no se cuelga).
- [ ] **`DLE EOT`:** confirma en el test print si el modelo lo soporta; si no, deja `supports_dle_eot` desactivado y valida que el estado se degrade por TCP sin bloquear.
- [ ] **Comanda a cocina/barra:** crea un pedido con producto de cocina y otro de barra; salen `order_delta` sin precios en cada impresora, con estación, ítems y notas.
- [ ] **Expo (si aplica):** con `expo.enabled=true` y `settings.print.expo_always=true`, el mismo pedido genera el ticket consolidado en la impresora `expo`.
- [ ] **Anulación:** cancela una comanda enviada; sale `void_ticket` en la estación correspondiente con motivo/actor.
- [ ] **Cobro en efectivo:** cobra una mesa en efectivo; sale `sale_ticket` (leyenda no fiscal, totales, pago) y se abre el cajón.
- [ ] **Delivery/pickup:** cobra un pedido de delivery; salen `sale_ticket` y `delivery_ticket` con hora prometida, dirección/conteo y sin abrir cajón si no es efectivo.
- [ ] **P-06 Impresora apagada / sin papel:** apaga Cocina y crea un pedido; el job queda en cola (`retry`), la comanda no se pierde, llega aviso a Caja/Admin. Enciende antes de agotar reintentos y verifica que se imprime al reconectar.
- [ ] **P-06 Fallback:** con Cocina apagada más allá de los 5 intentos, verifica que el original queda en `dead_letter` y sale una copia en la impresora fallback con banner `⚠ FALLBACK: Cocina`.
- [ ] **P-25 Reimpresión:** sobre un job `dead_letter`, pulsa Reimprimir y confirma; sale un ticket nuevo con `*** REIMPRESIÓN / COPIA ***`, queda registro en auditoría con actor y motivo, hay un `jobId` nuevo y **no** se duplica la venta ni la comanda.
- [ ] **Aislamiento de eventos:** una estación de cocina/barra no recibe eventos de impresión de caja/admin; caja y admin sí.
- [ ] **Prueba automática de aceptación:** en el servidor de desarrollo/QA ejecuta `./node_modules/.bin/vitest run server/modules/impresion/acceptance.test.ts` (P-06, P-18, P-25) y la suite completa `./node_modules/.bin/vitest run`; deben quedar verdes.

### 5.3 Contingencia operativa mínima

- **Impresora caída sin fallback disponible:** usar KDS/POS como fuente de verdad de la comanda; no perder el ticket. Al recuperar la impresora, revisar cola y reimprimir los `dead_letter` necesarios.
- **Sin papel en una estación:** el job espera en `retry`; reponer rollo antes de que se agoten los 5 intentos evita el fallback y la reimpresión.
- **Reinicio del servidor:** la cola y las comandas están en SQLite; al arrancar, el worker recupera jobs `printing` huérfanos y reintenta los pendientes. Verifica `system.health` y la cola en Settings.
- **Respaldo antes de tocar configuración crítica:** usar Respaldos (sección 15); restaurar invalida sesiones y requiere nuevo inicio de sesión.
- **Cambio de impresora/IP:** actualizar IP en la impresora y en Settings sección 7, ejecutar `Test-NetConnection`, test print y una comanda de prueba por estación antes de volver a operación.

---

**Referencias:** `docs/modulo-impresion.md` (§3 worker/backoff/fallback, §7 API, §8 parámetros, §9 criterios), `docs/reglas.md` v1.2 (RN-IMP-01..13, ARQ-06), `docs/architecture-local.md` (topología LAN), `server/modules/impresion/acceptance.test.ts` (P-06, P-18, P-25).
