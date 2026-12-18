# MÓDULO DE IMPRESIÓN — Especificación Técnica Implementable (F1)

| | |
|---|---|
| **Proyecto** | UASTASI POS Local — La Recaída Bar |
| **Documento** | `docs/modulo-impresion.md` |
| **Versión** | 1.1 — Aprobado para F1 |
| **Fecha** | 18 de diciembre de 2026 |
| **Documento padre** | `docs/reglas.md` v1.2 (§6.13, RN-IMP-01..13, RT-15) |
| **Documentos relacionados** | `docs/modulo-configuracion.md` v1.1 (§8.7) · `docs/esquema-v2.md` |

---

## 0. Propósito y frontera

El módulo **Impresión** es un **ejecutor tonto** (`RT-15`): recibe trabajos ya resueltos (impresora destino, tipo de documento, datos de render), los encola en SQLite, los envía por TCP:9100 en bytes ESC/POS y reporta estado.

**SÍ hace:**
- Persistir `print_jobs` dentro de la transacción de la acción que los origina.
- Renderizar plantillas de texto a bytes ESC/POS con el `codepage` de la impresora.
- Serializar el envío por IP de impresora (un solo socket activo por IP).
- Reintentar con backoff, degradar a fallback y marcar `dead_letter`.
- Consultar salud con `DLE EOT` y cachear estado en memoria.
- Abrir el cajón RJ11 con pulso ESC/POS.

**NO hace:**
- No decide a qué impresora va un ítem (lo resuelve Comandas con `printer_routes` de Configuración).
- No calcula precios, impuestos, totales ni stock.
- No escribe `orders`, `sales`, `products` ni ninguna tabla ajena (`RT-11`).
- No imprime desde el navegador (`window.print()` se elimina en F1/F2).

**Propiedad de tablas:** `print_jobs` (Impresión). `printers` y `printer_routes` pertenecen a **Configuración**; Impresión solo las lee vía `configuracion/service.ts` o proyección de solo lectura.

**Ubicación en el repo:**

```text
server/modules/impresion/
├── service.ts            # API pública: enqueueJobs, testPrint, getStatus, retryJob, processPending
├── repo.ts               # privado: print_jobs (Drizzle/SQLite)
├── events.ts             # print:jobUpdated, printer:statusChanged
├── schema.ts             # tabla print_jobs
├── worker.ts             # worker serializado por IP + backoff + fallback
├── health.ts             # DLE EOT + caché TTL 30 s
├── escpos/
│   ├── encoder.ts        # texto/estilos → bytes ESC/POS
│   ├── commands.ts       # constantes de bytes
│   └── codepage.ts       # PC858 / CP850 / WPC1252
├── templates/
│   ├── index.ts          # render(documentType, data) → PrintDoc
│   ├── orderDelta.ts
│   ├── voidTicket.ts
│   ├── expoTicket.ts
│   ├── saleTicket.ts
│   ├── deliveryTicket.ts
│   └── testPrint.ts
└── impresion.test.ts     # tests unitarios (encoder, plantillas, worker con socket falso)
```

---

## 1. Modelo de datos

DDL de referencia: la fuente normativa única es `docs/esquema-v2.md` §1.9 (y `docs/modulo-configuracion.md` §6.3.3/§6.3.6 como copia); ante diferencia gana `esquema-v2.md`.

```sql
CREATE TABLE printers (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  ip                    TEXT NOT NULL,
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
CREATE UNIQUE INDEX uq_printers_default_fallback ON printers(is_default_fallback) WHERE is_default_fallback = 1;

CREATE TABLE printer_routes (
  id            TEXT PRIMARY KEY,
  station       TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'cashier', 'expo')),
  category_id   TEXT REFERENCES categories(id),
  printer_id    TEXT NOT NULL REFERENCES printers(id),
  priority      INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0),
  updated_by    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_printer_routes ON printer_routes(station, IFNULL(category_id, '*'), priority);

CREATE TABLE print_jobs (
  id              TEXT PRIMARY KEY,
  printer_id      TEXT NOT NULL REFERENCES printers(id),
  document_type   TEXT NOT NULL CHECK (document_type IN ('order_delta', 'void_ticket', 'expo_ticket', 'sale_ticket', 'delivery_ticket', 'test_print')),
  document_id     TEXT NOT NULL,
  payload_json    TEXT NOT NULL,          -- { bytesBase64, textPreview, meta }
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printing', 'done', 'failed', 'retry', 'dead_letter')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error      TEXT,
  command_id      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (command_id, printer_id, document_type)
);
CREATE INDEX idx_print_jobs_status ON print_jobs(status);
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, status);
```

**Reglas de datos:**
- `payload_json` guarda los bytes ya renderizados (`bytesBase64`) y una vista de texto (`textPreview`) para depuración/UI. Si cambia el `codepage` de la impresora, los jobs ya encolados conservan los bytes originales.
- La llave idempotente es `(command_id, printer_id, document_type)` (`RN-IMP-02`): un mismo comando puede imprimir en cocina, barra y expo.
- Fallback KDS (F3-03): si la estación está offline, Comandas reutiliza `enqueueOrderDelta` con la misma llave `(command_id, printer_id, 'order_delta')` que el ticket normal; si ese job ya existe no se duplica. Sin impresora configurada no se encola nada y el aviso a Caja lleva `fallbackStatus='missing_printer'` (`MISSING_PRINTER`), sin bloquear la comanda (`RN-KDS-08`).
- `document_id`: `order.id` para `order_delta`/`void_ticket`/`expo_ticket`, `sale.id` para `sale_ticket`, `delivery.id` para `delivery_ticket`, `'test'` para `test_print`.
- `test_print` usa `command_id` único por prueba (UUID) para permitir repetir pruebas.

---

## 2. Resolución de ruteo (vive en Comandas, no en Impresión)

Al confirmar una acción, **Comandas** (o Ventas/Delivery) resuelve los destinos y llama a `impresion/service.ts#enqueueJobs(commandId, jobs)` dentro de la misma transacción.

**Algoritmo para un ítem de comanda:**

1. `station = product.station_override ?? category.station` (`kitchen` o `bar`).
2. Buscar ruta con `station = item.station` y `category_id = item.category_id`; si existe, ordenar por `priority ASC`.
3. Si no hay ruta de categoría, usar rutas con `station = item.station` y `category_id IS NULL`, ordenar por `priority ASC`.
4. La ruta con menor `priority` es la primaria; las siguientes son fallbacks en cascada.
5. Si no hay ninguna ruta activa → error `MISSING_PRINTER` antes de confirmar la orden.

**Destinos por evento:**

| Acción confirmada | `document_type` | Impresora(s) |
|---|---|---|
| Crear comanda (envío a producción) | `order_delta` | Ruta primaria de la estación de cada orden (`kitchen`/`bar`) |
| Crear comanda con `expo.enabled=true` y `settings.print.expo_always=true` | `expo_ticket` | Ruta primaria de estación `expo` |
| Cancelar comanda ya enviada | `void_ticket` | Ruta primaria de la estación de la orden |
| Cobrar mesa/delivery/mostrador | `sale_ticket` | Ruta primaria de estación `cashier` |
| Cobrar delivery/pickup | `delivery_ticket` | Ruta primaria de estación `cashier` (copia maestra de empaque) |
| Cobro en efectivo con `payment_methods.opens_drawer=1` | (sin job) | Pulso de cajón en impresora de estación `cashier` |
| Test print desde Configuración | `test_print` | Impresora seleccionada |

**Cajón:** el pulso se envía por la impresora de estación `cashier` activa (ruta base `priority=0`). Si no existe, se registra advertencia y no se bloquea el cobro. La apertura manual se audita (`RN-IMP-09`).

---

## 3. Worker serializado por IP (TCP:9100)

### 3.1 Regla de serialización

**Un único socket TCP activo por IP de impresora.** Dos impresoras con la misma IP (configuración inválida) comparten la misma cola. La clave del mutex es `printer.ip`, no `printer.id`.

```text
Map<ip, IpQueue>
IpQueue = {
  running: boolean,
  chain: Promise<void>,       // ejecuta un job a la vez por IP
  socket: net.Socket | null   // solo durante el envío de un job
}
```

- El worker arranca con el servidor y se despierta por: (a) nueva transacción que encola jobs, (b) temporizador de reintentos (cada 1 s), (c) arranque tras reinicio (recupera `queued`/`retry` vencidos y `printing` huérfanos → `retry`).
- Los jobs `printing` que quedaron de un proceso anterior se marcan `retry` con `attempts` incrementado al arrancar (recuperación tras corte de energía, P-03/P-05).
- Orden de procesamiento por IP: `created_at ASC, id ASC`.
- La consulta de salud (`DLE EOT`) también pasa por la misma cola de la IP para no intercalar bytes con un ticket.

### 3.2 Envío de un job

1. Tomar el siguiente job `queued` o `retry` con `next_attempt_at <= now` de una impresora activa en esa IP.
2. Marcar `status='printing'`, `attempts = attempts + 1`, `updated_at = now` (transacción corta).
3. Abrir socket TCP a `ip:port` con timeout de conexión **3 s**.
4. Escribir `Buffer.from(payload.bytesBase64, 'base64')`; esperar `drain` si aplica; `socket.end()` y esperar cierre o timeout de escritura **5 s**.
5. Éxito → `status='done'`, `last_error=null`, `next_attempt_at=null`, `updated_at=now`; actualizar `printers.last_seen_at`; emitir `print:jobUpdated`.
6. Error de conexión/escritura → cerrar socket; aplicar backoff (§3.3).

### 3.3 Backoff y `dead_letter`

- Reintentos máximos: **5 intentos totales** (1 envío inicial + 4 reintentos).
- Retrasos tras fallo (según `attempts` ya incrementado): `attempts=1 → 5 s`, `2 → 15 s`, `3 → 60 s`, `4 → 300 s`.
- Al fallar el 5.º intento (`attempts >= 5`): `status='dead_letter'`, `last_error` con el motivo, y disparar fallback (§3.4).
- Mientras espera: `status='retry'`, `next_attempt_at = now + delay`.
- El estado `failed` se usa solo para errores de renderizado/validación no reintentables (ej. plantilla inválida); pasa directo a `dead_letter` si no hay corrección.

### 3.4 Fallback sin pérdida (RN-IMP-05)

Al pasar un job a `dead_letter`:

1. Si el job **no** es ya un fallback y la impresora destino **no** es la `is_default_fallback=1`:
   - Buscar la impresora activa con `is_default_fallback=1` (distinta de la destino).
   - Si existe, crear un nuevo job en la misma transacción con:
     - `printer_id` = impresora fallback,
     - `document_type` = el mismo,
     - `document_id` = el mismo,
     - `command_id` = el mismo (la llave compuesta permite la fila),
     - `payload_json` = bytes del documento original con un banner inicial `⚠ FALLBACK: <nombre impresora original>` (se re-renderiza o se antepone el bloque ESC/POS de banner).
   - El nuevo job nace `queued`; el original queda `dead_letter` para trazabilidad.
2. Si no hay fallback o el job ya era fallback: emitir `print:jobUpdated` con `status='dead_letter'` y `error`; la UI de Caja/Admin muestra alerta. El admin puede reimprimir desde `printJobs.retry`.
3. El fallback es de **un solo nivel** (nunca encadena fallback de fallback).
4. Toda reimpresión manual (`printJobs.retry` o reimpresión desde venta) crea un job nuevo con `command_id` nuevo y marca el documento con `REIMPRESIÓN / COPIA` (`RN-IMP-06`), auditado.

### 3.5 Reimpresión

- `printJobs.retry({ id, commandId })`: si el job está en `dead_letter` o `failed`, crea un job nuevo `queued` con `command_id` nuevo, mismo `printer_id`/`document_type`/`document_id`, y `payload_json` re-renderizado con la marca `REIMPRESIÓN / COPIA`. Audita actor y motivo.
- Reimprimir un ticket de venta **no** crea una venta nueva ni reabre la orden.

---

## 4. Protocolo ESC/POS

### 4.1 Comandos base (`escpos/commands.ts`)

| Función | Bytes | Notas |
|---|---|---|
| Inicializar | `1B 40` (`ESC @`) | Al inicio de cada documento |
| Seleccionar codepage | `1B 74 n` (`ESC t n`) | `n` según tabla §4.2 |
| Alinear | `1B 61 n` (`ESC a n`) | `0` izquierda, `1` centro, `2` derecha |
| Negrita on/off | `1B 45 1` / `1B 45 0` (`ESC E`) | |
| Doble alto | `1B 21 0x10` (`ESC !`) | Combinable con doble ancho |
| Doble ancho | `1B 21 0x20` | |
| Doble alto+ancho | `1B 21 0x30` | Para encabezados de estación |
| Tamaño normal | `1B 21 0x00` | |
| Avanzar línea | `0A` | |
| Alimentar n líneas | `1B 64 n` (`ESC d n`) | `n` = 1..8 |
| Corte parcial | `1D 56 42 00` (`GS V 66 0`) | Deja el papel listo para arrancar |
| Corte total | `1D 56 00` (`GS V 0`) | Configurable; default parcial |
| Pulso cajón (pin 2) | `1B 70 00 19 FA` (`ESC p 0 25 250`) | 50 ms on / 500 ms off |
| Pulso cajón (pin 5) | `1B 70 01 19 FA` | Alternativa según modelo |
| Beep (opcional) | `1B 42 03 02` (`ESC B 3 2`) | Solo si `settings.print.beep=true` |
| DLE EOT | `10 04 n` | Ver §5 |

### 4.2 Codepages (`escpos/codepage.ts`)

| `codepage` | `ESC t n` | Uso |
|---|---|---|
| `PC858` (default) | `19` | Multilingüe con €; acentos y `ñ` |
| `CP850` | `2` | Multilingüe clásico |
| `WPC1252` | `16` | Windows-1252 (si el clon lo soporta) |

- El encoder convierte cada string con `Buffer.from(text, 'latin1')` tras mapear caracteres fuera de Latin-1 a `?` (o transliterar `€`→`E` si el codepage no lo soporta). `ñ`, `á`, `é`, `í`, `ó`, `ú`, `ü`, `¿`, `¡` están en Latin-1 y se envían tal cual.
- La tabla `ESC t n` es configurable en un solo archivo; si un clon ignora el comando, el test print muestra `Ñandú áéíóú ¿¡` para verificación visual.
- **Nunca** enviar UTF-8 crudo a la impresora.

### 4.3 Estructura de un documento (`PrintDoc`)

```ts
type Align = "left" | "center" | "right";
type PrintBlock = {
  text: string;
  align?: Align;
  bold?: boolean;
  doubleHeight?: boolean;
  doubleWidth?: boolean;
  feedAfter?: number; // líneas extra (0..8)
};
type PrintDoc = {
  blocks: PrintBlock[];
  cut?: "partial" | "full" | "none";
  openDrawer?: boolean;
};
```

`encoder.ts` recorre `blocks`, emite `ESC @`, `ESC t n`, y por bloque aplica alineación/estilos, escribe el texto con `\n` por línea, restaura tamaño normal, y al final emite corte y/o pulso de cajón. El ancho de columna se calcula con `columns = paper_width_mm >= 80 ? 48 : 32`.

### 4.4 Utilidades de formato de texto

- `center(text, cols)`: centra con espacios; si excede, recorta con `…` (o `...` si el codepage no tiene `…`; usar `...`).
- `leftRight(left, right, cols)`: `left` + espacios + `right` alineado al borde derecho; si no cabe, trunca `left` con `...`.
- `wrap(text, cols)`: parte por palabras; respeta `\n` explícitos.
- `divider(cols)`: `"-".repeat(cols)`.
- `money(cents)`: `$` + entero con separador de miles `,` + `.` + 2 dígitos (ej. `$1,313.20`). Solo presentación; los cálculos vienen en centavos desde Ventas.
- `qtyName(qty, name, cols)`: `"{qty}x {name}"` con `qty` en negrita/doble alto cuando el bloque lo permite; si excede, envuelve la continuación con 3 espacios.

---

## 5. Salud de impresora (`DLE EOT`)

- Comando: `10 04 n`; la impresora responde **1 byte**. Timeout de lectura **1.5–2 s** (default 1800 ms). Máximo **4 comandos consecutivos** esperando respuesta; luego se aborta el sondeo y se degrada.
- `n=1` estado general: `bit0` cajón abierto (0 cerrado / 1 abierto), `bit1` offline (0 online / 1 offline), `bit2` esperando recuperación online, `bit3` botón de avance presionado.
- `n=2` causa de offline: `bit0` tapa abierta, `bit1` avance por botón, `bit2` atasco de papel, `bit3` fin de papel, `bit6` error presente.
- `n=3` causa de error: `bit1` error de cutter, `bit2` error auto-recuperable.
- `n=4` sensor de papel: `bit0`/`bit1` papel near-end, `bit2`/`bit3` papel end (los bits exactos varían por modelo; validar en el test print del piloto).
- Mapeo a estado de UI: `online`, `offline`, `no_paper`, `open_cover`, `cutter_error`, `unknown`.
- Si `supports_dle_eot=0`: **no** se envía `DLE EOT`; el estado se deriva de TCP:9100 (conexión aceptada = `online`, rechazada = `offline`) y se reporta `unknown` para papel/tapa. No se bloquea el envío de tickets.
- Si `supports_dle_eot=1` pero no hay respuesta en el timeout: se marca `unknown` (no `offline`) si TCP:9100 acepta conexión; se registra `last_error="DLE EOT timeout"` en caché.
- Caché en memoria por `printer_id` con TTL **30 s**; nunca se persiste en `printers` (`ESP-CFG-17`). `printers.last_seen_at` solo se actualiza tras un envío TCP exitoso.
- Evento `printer:statusChanged` cuando cambia el estado cacheado.

---

## 6. Plantillas exactas (80 mm, 48 columnas)

Todas las plantillas producen `PrintDoc`. Los marcadores `{{...}}` son datos; los textos fijos van en español. `cols = 48` por defecto. Las líneas mostradas respetan 48 columnas.

### 6.1 Comanda delta de cocina / barra (`order_delta`)

**Regla:** solo ítems nuevos de la orden recién creada; **sin precios**; estación arriba en doble alto; notas y modificadores indentados; `ENVÍO #n` = número de orden dentro del grupo o consecutivo de envío de la mesa.

```text
            ** COCINA **
ORD-00042                    Mesa 4
Mesa 4 · Mesero: Ana        14:32
------------------------------------------------
2x Hamburguesa Clásica
   + Sin cebolla
   + Término medio
1x Papas fritas (extra)
------------------------------------------------
ENVÍO #2 · 14:32
```

- Para barra, encabezado `** BARRA **`.
- Si la orden es delivery/pickup: segunda línea `DEL-00023 · Juan Pérez` y tercera `Delivery · 15:40` (hora prometida) o `Pickup · 15:40`.
- Si es reimpresión: primera línea `*** REIMPRESIÓN / COPIA ***` centrada y negrita.
- Si el ítem tiene `note`, se imprime como línea indentada `   + <nota>`; si hay nota general de orden, al final `NOTA: <nota>`.
- Si el ítem es `qty > 1`, se imprime `Nx Nombre` (no se desglosa por unidad).
- `ENVÍO #n` usa el contador de envíos del grupo (`orders` del mismo `group_id` ordenados por `created_at`).

### 6.2 Ticket de anulación (`void_ticket`)

```text
           ** ANULACIÓN **
ORD-00042 · COCINA
Mesa 4 · 14:40
------------------------------------------------
MOTIVO: Error de captura
CANCELÓ: Ana (Admin)
------------------------------------------------
2x Hamburguesa Clásica        [CANCELADO]
   + Sin cebolla
1x Papas fritas (extra)
------------------------------------------------
NO PREPARAR · Avisar a cocina
```

- Si la orden ya estaba `ready` o `delivered`, la última línea es `YA PREPARADO · Descartar y avisar a cocina`.
- Si es delivery/pickup, segunda línea `DEL-00023 · Juan Pérez`.
- El motivo viene de `orders.cancel_reason` (obligatorio al cancelar, F2) o `"Sin motivo"` si el flujo legado no lo captura.

### 6.3 Ticket expo consolidado (`expo_ticket`)

```text
      ** EXPO · PEDIDO COMPLETO **
ORD-00042 · Mesa 4 · 14:32
Cliente: Mesa 4 · Mesero: Ana
------------------------------------------------
[COCINA]
2x Hamburguesa Clásica
   + Sin cebolla
1x Papas fritas (extra)
[BARRA]
1x Limonada
------------------------------------------------
TOTAL ARTÍCULOS: 4
Envío: 14:32 · Grupo: 3f2a
```

- Agrupa por estación en orden `COCINA` y luego `BARRA`; solo incluye estaciones con ítems.
- Para delivery/pickup: `Cliente: Juan Pérez · Delivery · 15:40` y `Dirección: Calle 1 #23`.
- Si `expo.enabled=false`, no se encola.

### 6.4 Ticket de venta no fiscal (`sale_ticket`)

```text
           LA RECAÍDA BAR
      Comprobante operativo no fiscal
------------------------------------------------
VTA-00017                 18/12/26 14:55
Mesa 4 · Cajero: María
------------------------------------------------
2x Hamburguesa Clásica              $240.00
1x Limonada                          $30.00
   1x Extra queso                     $0.00
------------------------------------------------
Subtotal                            $270.00
IVA (16%)                            $43.20
TOTAL                               $313.20
------------------------------------------------
Pago: Mixto
  Efectivo                          $200.00
  Tarjeta                           $113.20
------------------------------------------------
      ¡Gracias por su visita!
```

- Encabezado: `business.name` centrado en doble alto; segunda línea `business.ticket_legend` (default `Comprobante operativo no fiscal`); si `business.rfc` existe, línea `RFC: <rfc>`; si `business.address` existe, línea envuelta a 48 columnas.
- Línea de folio: `VTA-00017` a la izquierda y `dd/mm/aa hh:mm` a la derecha.
- Contexto: `Mesa 4 · Cajero: María`, o `Mostrador · Cajero: María`, o `Delivery DEL-00023 · Cajero: María`.
- Ítems: `Nx Nombre` a la izquierda y `money(unit_price_cents * qty)` a la derecha; notas indentadas sin precio. Si el nombre excede, se envuelve y el importe va en la primera línea.
- Subtotal = suma de ítems + fee de envío (si aplica); IVA = `tax_cents` congelado; Total = `total_cents`. La tasa mostrada es `IVA (16%)` con el `tax_rate_pct` congelado de la venta (si hay líneas con tasas distintas, mostrar `IVA` sin porcentaje y el total de impuesto).
- Desglose de pago: una línea por `sale_payments` con `label` si existe (`Persona 1 · Efectivo`).
- Si es reimpresión: banner `*** REIMPRESIÓN / COPIA ***` arriba.
- **Nunca** incluir la palabra "factura" ni datos CFDI (`ESP-CFG-31`).

### 6.5 Ticket delivery / pickup (`delivery_ticket`)

```text
          ** DELIVERY **
DEL-00023                 18/12/26 15:10
Hora prometida: 15:40 (30 min)
Cliente: Juan Pérez
Tel: 555-000-0000
Dir: Calle 1 #23, Col. Centro
------------------------------------------------
2x Hamburguesa Clásica
   + Sin cebolla
1x Limonada
------------------------------------------------
ARTÍCULOS: 3
Envío:                               $50.00
Subtotal                            $320.00
IVA (16%)                            $51.20
TOTAL                               $371.20
Pago: Efectivo (por cobrar)
------------------------------------------------
EMPACAR: bolsa sellada · cubiertos
```

- Para pickup, encabezado `** PICKUP **` y `Dir:` se sustituye por `Retiro en local`.
- `Hora prometida` = `deliveries.promised_at` formateada `hh:mm` + `(<promised_minutes> min)`; si no existe, `Lo antes posible`.
- `ARTÍCULOS` = suma de `qty` de todos los ítems.
- `Pago:` muestra método y estado (`Pagado` / `por cobrar`); si es mixto, lista las aportaciones como en el ticket de venta.
- Notas de empaque configurables en `settings.print.packing_notes` (default `bolsa sellada · cubiertos`).
- Copia maestra de empaque (`RN-DEL-05`): este ticket es el único que lleva todos los ítems; cocina/barra reciben solo sus ítems.

### 6.6 Test print (`test_print`)

```text
        ** TEST DE IMPRESORA **
Impresora: Caja 1
IP: 192.168.1.53:9100
Estación: cashier · 80mm · PC858
Fecha: 18/12/2026 15:02:11
------------------------------------------------
Ñandú áéíóú üñ ¿¡ €
0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ
------------------------------------------------
Ancho: 48 columnas
DLE EOT: soportado (online)
------------------------------------------------
Prueba de corte parcial
```

- Si `supports_dle_eot=0`: `DLE EOT: no soportado (degradación TCP)`.
- Si el test se ejecuta con `openDrawer=true` (opción de Configuración), añade `Pulso de cajón enviado` y emite el pulso.
- El test print se encola como job normal (`document_type='test_print'`, `document_id='test'`) para pasar por el worker serializado; `printers.test` espera el resultado del job (hasta 5 s) y devuelve `{ ok, durationMs, status }` o error `PRINTER_OFFLINE`/`PRINTER_UNREACHABLE`/`PRINT_FAILED`.

---

## 7. API pública del módulo (`impresion/service.ts`)

```ts
// Llamado por Comandas/Ventas/Delivery dentro de su transacción
enqueueJobs(tx, commandId: string, jobs: EnqueueJobInput[]): string[] // ids de print_jobs

type EnqueueJobInput = {
  printerId: string;
  documentType: DocumentType;
  documentId: string;
  doc: PrintDoc;              // se renderiza con el codepage de la impresora
  meta?: Record<string, unknown>;
};

// Configuración / administración
testPrint(input: { printerId: string; commandId: string; openDrawer?: boolean }): Promise<{ ok: true; durationMs: number; status: PrinterStatus }>
getStatus(printerId: string): PrinterStatus            // caché 30 s; refresca si expiró
retryJob(input: { jobId: string; commandId: string; actorId: string; reason?: string }): { newJobId: string }
openDrawer(input: { commandId: string; actorId: string; reason: string }): { ok: true } // manual auditado
processPending(): void                                  // despierta al worker
```

- `enqueueJobs` inserta con `INSERT ... ON CONFLICT(command_id, printer_id, document_type) DO NOTHING` y devuelve los ids existentes/nuevos. Si el comando se repite (replay), no duplica jobs.
- `testPrint` no se ejecuta dentro de la transacción de configuración; encola el job y espera su resultado.
- `openDrawer` manual escribe auditoría (`module='impresion'`, `action='open_drawer'`) y envía el pulso por la impresora `cashier`.

**Eventos emitidos (`events.ts`):**
- `print:jobUpdated` → `{ jobId, printerId, status, error?, commandId }` a Caja/Admin.
- `printer:statusChanged` → `{ printerId, status, error? }` a Caja/Admin.

**Errores:** `PRINTER_OFFLINE`, `PRINTER_UNREACHABLE`, `PRINT_FAILED`, `NOT_FOUND`, `PERMISSION_DENIED`, `INVALID_INPUT` (ver `docs/reglas.md` §5.5).

---

## 8. Parámetros y configuración

| Parámetro | Default | Dónde |
|---|---|---|
| Puerto TCP | `9100` | `printers.port` |
| Ancho de papel | `80` mm (48 columnas) | `printers.paper_width_mm` |
| Codepage | `PC858` | `printers.codepage` |
| `supports_dle_eot` | `1` | `printers.supports_dle_eot` |
| Timeout conexión TCP | `3000` ms | constante `worker.ts` |
| Timeout escritura | `5000` ms | constante `worker.ts` |
| Timeout `DLE EOT` | `1800` ms (rango 1500–2000) | constante `health.ts` |
| TTL caché de salud | `30` s | constante `health.ts` |
| Reintentos máximos | `5` intentos | constante `worker.ts` |
| Backoff | `5s, 15s, 60s, 300s` | constante `worker.ts` |
| `settings.print.expo_always` | `false` | `settings` categoría `print` |
| `settings.print.packing_notes` | `bolsa sellada · cubiertos` | `settings` categoría `print` |
| `settings.print.beep` | `false` | `settings` categoría `print` |
| `settings.print.cut_mode` | `partial` | `settings` categoría `print` |

> `settings` categoría `print` ya está catalogada en `docs/modulo-configuracion.md` §6.1; este documento fija sus claves por defecto.

---

## 9. Criterios de aceptación y pruebas (F1)

| Prueba | Escenario | Criterio |
|---|---|---|
| **P-06** | Impresora apagada / sin papel | Job queda en `queued`/`retry`, fallback a impresora default con banner `⚠ FALLBACK`, evento `print:jobUpdated`, se imprime al recuperar |
| **P-18** | Test print por impresora activa | Ticket de prueba en <3 s; offline devuelve `PRINTER_OFFLINE` sin colgar el server |
| **P-25** | Reimpresión manual desde cola | Job nuevo con banner `REIMPRESIÓN / COPIA`, auditoría con actor; no duplica venta ni comanda |
| Unitario | Encoder ESC/POS | Bytes exactos para init, codepage, alineación, negrita, doble, corte, cajón, `DLE EOT` |
| Unitario | Plantillas | Golden strings de las 6 plantillas con 48 columnas y acentos/`ñ` |
| Unitario | Idempotencia | Mismo `commandId` + `printerId` + `documentType` no crea segunda fila; distinto `printerId` sí |
| Unitario | Serialización por IP | Dos jobs a la misma IP nunca abren dos sockets simultáneos (socket falso) |
| Unitario | Backoff | Secuencia de `next_attempt_at` = 5/15/60/300 s y `dead_letter` al 5.º fallo |
| Integración | Comanda → cocina + barra + expo | Un `order:create` genera jobs `order_delta` por estación y `expo_ticket` si aplica, todos en la misma transacción |
| Integración | Cobro en efectivo | Job `sale_ticket` + pulso de cajón si `opens_drawer=1` |

**Comando de prueba:** `pnpm test -- server/modules/impresion` (o `pnpm test` completo) y `pnpm check`.

---

## 10. Plan de tickets F1

El detalle atómico está en `docs/plan-implementacion-ia.md` (F1-01..F1-07). Resumen:

1. **F1-01** — Esquema y repo de `printers`, `printer_routes`, `print_jobs`; servicio de configuración.
2. **F1-02** — Encoder ESC/POS + codepages + comandos + tests unitarios.
3. **F1-03** — Worker serializado por IP + backoff + fallback + recuperación de jobs huérfanos.
4. **F1-04** — Plantillas de las 6 plantillas + golden tests.
5. **F1-05** — Integración transaccional en Comandas/Ventas/Caja (jobs + cajón) y eventos.
6. **F1-06** — tRPC de impresoras/rutas/cola + UI mínima de Configuración sección 7 + test print.
7. **F1-07** — Pruebas de aceptación P-06, P-18, P-25 y documentación de operación.
