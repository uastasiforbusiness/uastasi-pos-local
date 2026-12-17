# Plan de correcciones — Revisión OCR (pre-piloto)

> **HISTÓRICO / NO NORMATIVO.** Varias correcciones A1–C5 ya se aplicaron; otras referencias apuntan a archivos que ya no existen. No usar este documento para implementar: ver `docs/reglas.md` v1.2 y `docs/estado-actual-codigo.md`.

> Objetivo: cerrar los 3 hallazgos críticos y los 4 altos de la revisión de código
> (`open-code-review`, commit `befdaec`) para poder probar la aplicación con seguridad.
> Orden por riesgo y dependencia. Cada corrección incluye: qué cambiar, dónde, y cómo se verifica.
> Las correcciones de rendimiento/medianas (Fase 2–3 del `plan-accion-2026.md`) NO se tocan aquí:
> primero un build estable y seguro; la modernización del núcleo va después.

---

## Bloque A — Críticos (harán que la app sea segura de probar)

### A1. XSS en el ticket imprimible
**Archivo:** `client/src/pages/Home.tsx` (función `printOperationalTicket`, líneas ~58–61)

**Problema:** el ticket se construye con template literals e interpola sin escapar
`businessName`, nombres de producto, notas de orden y labels de pago, inyectándolo con
`document.write`. Un nombre de producto con `<script>...` ejecuta código en la ventana del ticket.

**Solución:**
1. Crear función `escapeHtml(value: string): string` que reemplace `& < > " '`.
2. Aplicarla a **toda interpolación dinámica** del ticket: nombre del negocio, código de venta,
   fecha, nombres de producto, notas, labels de pago y disclaimer.
3. Cambiar `popup.document.write(...)` por asignación segura: crear el documento con
   `popup.document.documentElement.innerHTML = ...` (o `document.write` se mantiene pero ya sin
   riesgo porque todo lo dinámico está escapado — se prefiere innerHTML por regla de OCR).

**Verificación:**
- Prueba manual: crear producto llamado `<img src=x onerror=alert(1)>`, venderlo e imprimir el
  ticket → debe mostrarse el texto literal, sin alerta.
- `pnpm check` sin errores.

---

### A2. Destrucción del estado al encontrar payload corrupto
**Archivo:** `server/pos/store.ts` (`initialize()`, líneas ~301–310)

**Problema:** si el renglón `pos_state` existe pero su JSON no parsea, el `catch` vacío cae a
`seedData()` + `persist()`, que **sobrescribe el payload corrupto con datos semilla**. El
comentario ("Se crea una base nueva sin destruir la copia previa") es falso: `ON CONFLICT DO
UPDATE` destruye. Un único byte corrupto = todo el negocio a cero.

**Solución:**
1. En el `catch` del parseo: **antes** de resembrar, copiar el payload corrupto a un archivo de
   cuarentena `data/recovered/uastasi-pos-corrupt-<timestamp>.json` (y también respaldar el
   `.db` completo con `copyFileSync`).
2. Escribir entrada de auditoría permanente ("Estado corrupto preservado en ...") que sobreviva
   la re-siembra (insertarla después de sembrar).
3. Corregir el comentario para reflejar el comportamiento real.

**Verificación:**
- Prueba unitaria nueva: escribir un payload inválido en un `.db` temporal, llamar
  `initialize()`, verificar que (a) el archivo de cuarentena existe con el contenido corrupto,
  (b) la base quedó operativa con datos semilla, (c) la auditoría registra el evento.

---

### A3. Cancelar comanda no devuelve stock
**Archivo:** `server/pos/store.ts` (`updateOrderStatus`, líneas ~618–628)

**Problema:** `createOrder` descuenta stock de productos e insumos por receta al crear; cancelar
en `updateOrderStatus` no lo devuelve. Deriva de inventario en operación real.

**Solución:**
1. En la transición a `"cancelled"` (solo desde `pending` o `preparing` — nunca re-cancelar):
   - Recorrer `order.items`: devolver `qty` al stock de cada producto.
   - Recalcular el consumo de insumos por receta (`product.recipe × qty`) y devolverlo.
   - Registrar movimientos de inventario tipo `"in"` con reason `"Cancelación de comanda"`
     y `resultingStock` correcto.
2. Proteger contra doble devolución: si la orden ya está `cancelled`, la transición se rechaza
   (ya lo hace el mapa `allowed`) — la devolución vive **dentro** de esa transición única.
3. Entrada de auditoría: `"{código} cancelada; stock devuelto"`.
4. Caso borde: orden ya `delivered` no se puede cancelar (regla existente) → sin devolución.

**Verificación:**
- Prueba unitaria: crear orden con producto con receta, verificar stock tras crear, cancelar,
  verificar que stock de producto **e** insumo vuelven exactamente al valor original.
- Prueba por socket (extensión de `socketServer.test.ts`): mismo flujo extremo a extremo.

---

## Bloque B — Altos de seguridad

### B1. Sal estática en hash de PIN
**Archivo:** `server/pos/store.ts` (`hashPin`, línea ~214)

**Problema:** sal fija `"uastasi-local-pos:v2"` compartida por todos los usuarios e
instalaciones → tabla arcoíris universal de 10,000 PINs.

**Solución (formato nuevo `scrypt2:\<salt\>:\<hash\>`):**
1. `hashPin(pin)` genera sal aleatoria de 16 bytes por llamada:
   `scrypt2:${saltHex}:${scryptSync(pin, saltHex, 32).toString("hex")}`.
2. `authenticate`: aceptar tres formatos — nuevo, `scrypt:` v2 (migrar en el login, patrón ya
   existente) y legacy sha256 (migrar también, con auditoría).
3. Al migrar, borrar el formato viejo (reemplazo, no convivencia permanente).
4. Pruebas existentes de login siguen pasando.

**Verificación:**
- Prueba unitaria: mismo PIN produce hashes distintos en dos llamadas; login con los 3 formatos
  funciona; tras login con formato viejo, `pinHash` queda en formato nuevo.

### B2. Retiro del hash legacy
**Archivo:** `server/pos/store.ts` (`authenticate`, línea ~387)

**Solución:** mantener la aceptación del legacy solo durante esta fase de migración automática
(cada login lo convierte). Añadir en `publicState().server` un contador de `legacyPins`
restantes; cuando llegue a 0 en una instalación, el código legacy queda muerto en la práctica y
se elimina en Fase 2. (No rompe instalaciones existentes: todos los empleados entran con PIN al
menos una vez por jornada.)

**Verificación:** contador visible en panel de administración; prueba de migración sha256→scrypt2.

### B3. Archivo de activación persistente en Electron
**Archivo:** `desktop/main.cjs` (`initialPinInfo`, líneas ~11–17)

**Problema:** el PIN inicial queda en claro en `initial-activation.json` para siempre.

**Solución:**
1. Exponer en el servidor un aviso cuando `settings.setupCompleted` pasa a `true` (el store ya
   lo sabe; `main.cjs` consulta `runtime` tras el arranque o al foco de ventana).
2. Al detectar `setupCompleted === true`, `fs.unlinkSync(initial-activation.json)`.
3. `initialPinInfo()` ya maneja archivo inexistente (lo regenera) — pero tras borrarlo, si el
   setup YA está completo, el servidor nunca vuelve a pedir `UASTASI_INITIAL_ADMIN_PIN`
   (seedData solo corre en instalación nueva), así que no lo regeneramos: guardar el estado
   `activated` en el propio `initial-activation.json` → renombrado a `activation-complete.json`
   sin contenido sensible.

**Verificación:** manual en el build de escritorio — completar activación, verificar que el
archivo con el PIN desaparece del directorio de datos y que la app sigue arrancando.

### B4. Bloqueo global de PIN por IP colapsada
**Archivo:** `server/pos/socketServer.ts` (`pinAttemptKey`, líneas ~12–14)

**Problema:** `handshake.address` puede estar vacío (→ bucket global único) y en la práctica
todas las tablets comparten IP de gateway: 5 intentos fallidos de cualquiera bloquean a todo el
restaurante 5 minutos.

**Solución:**
1. Clave compuesta: `${address || "unknown"}::${socket.id}` — el rate limit pasa a ser por
   **conexión** (estación), no por red.
2. Mantener bloqueo por IP únicamente como capa secundaria con umbral alto (p. ej. 20 fallas/5
   min) para retener protección contra fuerza bruta distribuida sin auto-DoS.

**Verificación:**
- Prueba en `socketServer.test.ts`: 5 fallos desde un socket NO bloquean a otro socket con la
  misma IP; 20 fallos desde la misma IP sí bloquean sockets nuevos de esa IP.

---

## Bloque C — Medianos que afectan la prueba (rápidos, se hacen con A/B)

### C1. Fallback de impuesto inconsistente (`Home.tsx:144`)
`state?.settings.taxRate || 0.1` → `|| 0.16` y, mejor, no renderizar el total del carrito hasta
tener `state` (evita el problema de raíz). Verificación: cargar con servidor caído → sin totales
fantasma.

### C2. Re-resume automático al reconectar (`client/src/lib/posSocket.ts`)
En el handler de `connect` (en `Home.tsx` o en un hook): si hay token en `sessionStorage`,
emitir `auth:resume`; si falla, limpiar sesión. La estación ya no queda "viva pero muerta" tras
un reinicio del servidor. Verificación manual: reiniciar el servidor con una estación abierta.

### C3. Ventas fuera de turno en el corte (`store.ts:738`)
`closeShift` debe acotar por `sale.createdAt <= shift.closedAt` además del filtro actual, y las
ventas cobradas sin turno abierto quedan explícitamente fuera del cálculo (documentado en el
mensaje del corte). Verificación: prueba unitaria con venta antes de abrir turno.

### C4. Diálogo claro si falta `dist` en Electron (`desktop/main.cjs:88`)
Envolver el `import()` con try/catch que muestre "Instalación dañada: reinstale Uastasi POS" en
lugar del stack crudo. (El catch general ya existe — solo mejorar el mensaje para
`ERR_MODULE_NOT_FOUND`.)

### C5. Limpieza de lastre (plan Fase 1.4, se confirma aquí)
Eliminar `server/_core` no usado, `server/db.ts`, `server/storage.ts`, `server/routers.ts`,
`client/src/_core`, `AIChatBox`, `Map.tsx`, `ComponentShowcase`, `ManusDialog`, deps no usadas
del `package.json` (AWS SDK, mysql2, axios, trpc si no se usa…), `vite.config.ts.bak`,
`pos-industry-2025-2026.*` (ya está la versión en `docs/`). Punto de control **obligatorio**
después: `pnpm install && pnpm check && pnpm test && pnpm build && pnpm desktop:package:dir` en
verde. *Nota: se verifica primero con `grep` qué es referenciado por `vite.config.ts`/`index.ts`
antes de borrar — la plantilla tiene hilos cruzados.*

---

## Orden de ejecución (3 sesiones de trabajo)

```
Sesión 1 (seguridad del dato):  A2 → A3 → pruebas de tienda
Sesión 2 (seguridad de acceso):  B1 → B2 → B4 → C3 → pruebas de socket
Sesión 3 (cliente y limpieza):   A1 → C1 → C2 → C4 → B3 → C5 → build completo + instalador
```

Reglas durante todo el fix:
- Un commit por corrección (A1, A2, …) con su prueba incluida — push a `main` privado.
- `pnpm check` y `pnpm test` en verde antes de cada commit.
- Al final: `pnpm build && pnpm desktop:package:dir` y humo de 5 minutos (login → orden →
  cancelación → corte → respaldo) antes de entregarte la app para probar.

## Criterio de "listo para probar"

- [ ] Los 3 críticos corregidos con pruebas.
- [ ] Los 4 altos corregidos con pruebas o verificación manual documentada.
- [ ] C1–C4 corregidos; C5 ejecutado con build verde.
- [ ] `pnpm check`, `pnpm test`, `pnpm build` sin errores.
- [ ] Prueba de humo completa en el build de escritorio.
