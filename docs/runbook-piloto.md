# Runbook de operación y contingencia — Piloto La Recaída Bar (F4-06)

> **Alcance:** procedimiento operativo del piloto en La Recaída Bar. La configuración técnica vive en `docs/estado-actual-codigo.md` §11; las reglas normativas, en `docs/reglas.md` v1.14; la impresión, en `docs/runbook-impresion.md`. Este documento no simula la operación real: la ejecución en el local se registra y firma en `docs/piloto-recaida.md` §Acta.

## 1. Preparación antes de operar

1. Enciende el equipo servidor + caja y confirma que el UPS, el router LAN y el switch estén conectados.
2. Abre **Uastasi POS Local** solo en el equipo servidor. Una segunda instancia de Electron se cierra sola y enfoca la primera ventana.
3. Confirma que las estaciones (meseros, cocina/barra, reparto) abren `http://IP_DEL_SERVIDOR:3000` en la misma red; no uses `localhost` fuera del equipo servidor.
4. Entra como administrador y revisa **Configuración → Red y servidor**: IP, puerto y health. Si el piloto usa HTTPS local opcional, el puerto es `3443`.
5. Revisa que exista un respaldo reciente en **Configuración → Respaldos** antes de abrir al público.
6. Ejecuta la prueba de impresión de cada impresora (§5.1) si cambió algo en la red, las impresoras o la configuración.

## 2. Abrir turno y cerrar turno

### 2.1 Abrir turno

1. Inicia sesión con un usuario de rol **cajero** (o admin) en la estación de caja.
2. Abre **Caja → Caja y turnos**.
3. En «No hay una caja abierta», captura el **Fondo inicial en pesos** y pulsa **Abrir turno**.
4. Verifica que el turno muestre su folio, la hora de apertura y el fondo inicial. El servidor registra al empleado como titular del turno (`RN-CAJ-07`).

### 2.2 Movimientos de caja

1. En el turno abierto, usa **Movimiento de caja**: elige **Entrada de caja** o **Salida de caja**.
2. Captura el **Monto** y un **Motivo**; pulsa **Registrar**. El motivo es obligatorio y el movimiento queda en la auditoría.
3. Revisa el **Efectivo esperado** que calcula el servidor; no lo calcules a mano.

### 2.3 Cerrar turno

1. Cuenta físicamente el efectivo de la caja y ten el monto a la mano.
2. En **Corte de caja**, captura **Efectivo contado** y pulsa **Cerrar turno**.
3. El servidor calcula el esperado y guarda la diferencia en centavos. El historial muestra **Cuadrada** o la diferencia.
4. Si `backups.close_of_shift` está activo, el servidor crea los respaldos `pre-close-<turno>.db` y `post-close-<turno>.db` en la carpeta local de respaldos.
5. Solo el titular del turno puede cerrarlo; un cajero distinto recibe `SHIFT_NOT_OWNER`. Admin puede cerrar un turno ajeno y queda auditado.
6. Cierra la sesión en la estación al terminar el turno.

## 3. Si el KDS cae: fallback a papel (F3-03)

El KDS de cocina/barra no tiene tablas propias: es una vista de Comandas. La presencia se registra por sockets activos y por `kds:heartbeat`/`kds:ack`; si pasan más del umbral configurado (`settings.kds.offline_threshold_seconds`, por defecto **90 s**) sin señal, el servidor activa el fallback.

1. Confirma si la estación de cocina/barra tiene corriente, red Wi-Fi/LAN y la pantalla del KDS abierta en el navegador. Si se desconectó, vuelve a abrir la página e inicia sesión.
2. Mientras tanto, **no capturar dos veces la misma comanda**. La comanda sigue guardada en el servidor.
3. Si el KDS estuvo caído más allá del umbral, Caja/Admin recibe el aviso `kds:fallback_activated`. El servidor encola un ticket `order_delta` idempotente en la impresora de la estación para que cocina/barra trabaje con papel. La comanda no se pierde.
4. Si el aviso indica `missing_printer` (`MISSING_PRINTER`), la comanda no se bloquea, pero no hay ticket de respaldo. Configura una impresora activa para la estación o revisa la impresora antes de continuar.
5. Cuando el KDS vuelva a conectarse, la vista se sincroniza con snapshot + eventos sin duplicar ni perder tickets. Confirma que los tickets pendientes se vean en pantalla y que la impresión vuelva a su cauce normal.
6. Si el KDS no se recupera, opera con los tickets de papel de la estación hasta que soporte lo revise. Registra el incidente en el acta.

## 4. Si una impresora falla: cola, `dead_letter` y reimpresión (F1-03/F1-06)

### 4.1 Test print y verificación en hardware real

El agente no puede verificar hardware real. El operador debe repetir este procedimiento en cada impresora configurada antes del piloto y después de cualquier cambio de red o impresora.

1. Confirma que la impresora esté encendida, con papel térmico de 80 mm y cable Ethernet con LED de enlace. Verifica desde el servidor en PowerShell:

   ```powershell
   ping 192.168.1.51
   Test-NetConnection -ComputerName 192.168.1.51 -Port 9100
   ```

   Repite con la IP fija de cada impresora (Cocina, Barra, Caja). Sustituye las IP por las reales del local.

2. Entra como admin en **Configuración → 7. Impresoras y ruteo → Impresoras**.
3. En la fila de la impresora, pulsa **Probar**.
4. Resultado esperado: ticket `** TEST DE IMPRESORA **` impreso en **menos de 3 s**, con `ñ`, acentos y `¿¡` correctos. Si los caracteres salen raros, cambia el codepage a `PC858`/`CP850`/`WPC1252`, guarda y repite la prueba.
5. Si la impresora está apagada o no responde, el POS debe devolver **`PRINTER_OFFLINE`** en menos de 3 s sin bloquear el servidor. Enciende o corrige la impresora y repite.
6. Si `DLE EOT` no responde pero la impresora sí imprime, desactiva **Soporta DLE EOT** en esa impresora.
7. Repite el test print en Cocina, Barra y Caja y anota el resultado en el acta. El detalle de hardware y red está en `docs/runbook-impresion.md` §5.1–§5.2.

### 4.2 Impresora apagada, sin papel o sin red

1. Caja/Admin recibe avisos `print:jobUpdated` / `printer:statusChanged`. Revisa **Configuración → 7. Impresoras y ruteo → Cola** y el estado en vivo.
2. El worker reintenta a los **5 s, 15 s, 60 s y 300 s**. Mientras falla, el job queda en `retry` y la comanda sigue en la base.
3. Revisa energía, cable Ethernet, switch, IP fija y papel. Si la tapa está abierta o el papel está atascado, sigue `docs/runbook-impresion.md` §4.3. No tires del papel hacia atrás ni fuerces el cabezal.
4. Cuando la impresora vuelva, el job sale en orden. Si agotó los 5 intentos, el job queda en **`dead_letter`**.
5. Si hay una impresora marcada como **Fallback global**, el servidor crea un job nuevo en ella con el banner `⚠ FALLBACK: <impresora original>`; el original queda en `dead_letter`. El fallback es de un solo nivel.
6. Si no hay fallback, el ticket queda en `dead_letter`: la comanda existe en POS/KDS y se puede seguir preparando; corrígelo con reimpresión al recuperar la impresora.

### 4.3 Reimpresión manual

1. Corrige primero la causa (impresora encendida, con papel y en red).
2. En **7. Impresoras y ruteo → Cola**, localiza el job `dead_letter` o `failed`.
3. Pulsa **Reimprimir**, captura el motivo y confirma. Se crea un job nuevo marcado `*** REIMPRESIÓN / COPIA ***`; el original se conserva.
4. La acción queda registrada en `audit_log` (`impresion/reprint`) con el actor y el motivo. No duplica ventas, dinero ni inventario.
5. No reimprimas varias veces sin revisar la cola: cada confirmación con `commandId` nuevo es una copia física adicional.

## 5. Respaldos y recuperación de la base de datos

### 5.1 Política de respaldos del piloto

- **Respaldo automático cada 15 minutos:** está activo por política (`RN-BAK-01`/`ESP-CFG-94`) y **no se puede desactivar**. Genera `backups/auto-<timestamp>.db` junto a la base SQLite; cada archivo se verifica con `PRAGMA integrity_check`.
- **Al cierre de turno:** si `backups.close_of_shift=true` (default), se crean `pre-close-<turno>.db` y `post-close-<turno>.db`. Se puede activar o desactivar desde Settings.
- **Respaldo manual:** admin en **Configuración → Respaldos → Respaldar ahora**.
- **Ruta externa (`backups.external_path`):** por defecto queda vacía (`null`), así que los respaldos viven **solo en la carpeta local `backups/` junto a la base**, dentro del mismo equipo. Para el piloto se recomienda configurar un **USB o segundo disco** en **Configuración → Respaldos → Destino externo** y guardar; el servidor hace una copia diaria verificada y avisa si falla o si el respaldo tiene más de 24 h.
- **Si no se configura ruta externa:** al cierre del día el operador debe copiar a un USB el archivo más reciente de `backups/` y anotarlo en el acta. No dejes el único respaldo en el mismo equipo.
- **Ubicación típica en Windows:** carpeta `data/` dentro de los datos de la app (`%APPDATA%`); en desarrollo, `data/backups/`. No borres ni renombres los archivos de respaldo.

### 5.2 Si la base de datos se corrompe o el servidor reporta daño (restore F2-06/F3-04)

1. **Detén la operación:** pide a todas las estaciones que dejen de cobrar y capturar. No borres, muevas ni edites el archivo `.db` a mano.
2. Si el servidor aún responde, entra como admin y revisa **Configuración → Red y servidor** (health) y **Respaldos**. Si hay un error de integridad o el servidor no responde, pasa al paso 6.
3. En **Configuración → Respaldos → Historial de respaldos**, elige un respaldo reciente **Verificado** y pulsa **Restaurar**.
4. Escribe **`RESTORE`** en la confirmación y captura el **Motivo de la restauración**; confirma.
5. El servidor verifica el respaldo, conserva la base actual como `<db>.bak`, reemplaza de forma atómica y emite `restore:completed`. Si el respaldo está dañado, devuelve `BACKUP_RESTORE_FAILED` y conserva los datos actuales sin cambios.
6. Si el servidor o la UI no arrancan, **no reinstales ni borres datos**: llama a soporte (placeholder en §8) con el mensaje de error y la ruta de la base. Soporte puede recuperar desde `backups/` o desde la ruta externa.
7. Después de un restore exitoso, **todas las estaciones piden PIN de nuevo** (sesiones invalidadas, `RN-BAK-03`). Revisa turno abierto, últimas ventas, cola de impresión y registra el incidente en el acta.

## 6. Si el servidor no arranca: puerto y single-instance (F2-14/F3-07)

1. Verifica corriente, UPS, que el equipo esté encendido y que el disco tenga espacio libre.
2. Revisa si Uastasi POS ya está abierto: Electron usa **single-instance** (`app.requestSingleInstanceLock`). Una segunda instancia sale y enfoca la primera ventana; no abras otra copia del servidor ni ejecutes `pnpm start` en paralelo.
3. Si Electron muestra **«El puerto local ya está en uso.»**, otro programa está usando el puerto configurado (`PORT` o `3000` por defecto). En producción el puerto es **estricto**: el POS no cambia a otro puerto por su cuenta. Cierra el programa que lo ocupa o, con soporte, cambia el puerto de forma documentada.
4. En el Administrador de tareas revisa si quedó un proceso `Uastasi POS Server` colgado. Si el watchdog de Electron muestra **«Servidor local detenido»** tras 3 reintentos, cierra la app por completo y vuelve a abrirla.
5. Si el servidor arranca pero las estaciones no conectan, revisa que estén en la misma LAN, que usen `http://IP_DEL_SERVIDOR:3000` y que el firewall de Windows permita el puerto **solo en red privada**.
6. Si el problema persiste, toma captura del error y llama a soporte. No borres la base ni el archivo `local-https.json`/`certs/` sin indicación de soporte.

## 7. Exportar reportes para el corte del día (F4-04)

1. Al cerrar el turno, revisa el corte en **Caja** y confirma esperado, contado y diferencia.
2. Entra a **Reportes** como admin (el cajero solo ve su turno abierto actual).
3. Selecciona el rango de fechas del día (y, si aplica, turno, cajero o método de pago). El paginado muestra 50 filas por página; la exportación incluye todas las filas hasta el límite de 10 000.
4. Descarga los CSV que necesites:
   - **Ventas CSV**
   - **Métodos CSV**
   - **Productos CSV**
   - **Corte de caja CSV**
   - Admin: **Exportar auditoría CSV** y **Señales CSV**.
   También puedes exportar reportes por rango desde **Configuración → Reportes**.
5. Los archivos usan RFC 4180, BOM UTF-8 y saltos de línea compatibles con Excel/LibreOffice: deben abrir con acentos y `ñ` correctos. Guarda la carpeta del día en el equipo y una copia en el USB del piloto.
6. Cada exportación queda registrada en auditoría con el actor y los filtros. Los reportes son operativos: **no son comprobantes fiscales ni CFDI**.
7. La etiqueta **«Utilidad aproximada»** indica que el cálculo no incluye mermas ni gastos fijos; úsala solo como referencia administrativa.

## 8. Contacto de soporte (placeholder)

Completa estos datos antes de iniciar el piloto y pégalos también en la estación de caja:

| Rol | Nombre | Teléfono / WhatsApp | Correo | Horario |
|---|---|---|---|---|
| Soporte técnico primario | ____________________ | ____________________ | ____________________ | ____________________ |
| Soporte técnico suplente | ____________________ | ____________________ | ____________________ | ____________________ |
| Responsable del local | ____________________ | ____________________ | ____________________ | ____________________ |

**Escalamiento:** incidencia que impide cobrar o imprimir → llama de inmediato a soporte primario; si no responde en 10 minutos, llama al suplente. Registra el ticket en el acta con hora, síntoma y acción tomada.

## 9. Referencias

- `docs/architecture-local.md` — topología LAN, Electron, Windows y checklist manual.
- `docs/runbook-impresion.md` — red de impresoras, cola, fallback, reimpresión y checklist de hardware.
- `docs/estado-actual-codigo.md` §11 — configuración del piloto (perfil `bar`, override, categorías, IVA, respaldos).
- `docs/piloto-recaida.md` — checklist técnico y acta de piloto para firma del operador.
- `docs/reglas.md` v1.14 — reglas normativas.
