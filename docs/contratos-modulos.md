# Contratos entre módulos

**Versión:** 1.0 · **Fecha:** 18 dic 2026

**Fuentes normativas:** `docs/reglas.md` §4 (responsabilidades, propiedad de datos y fronteras), §4.2 (quién escribe qué), §4.3 (grafo permitido), §8 (eventos); `docs/esquema-v2.md` §1 (tablas) y §4 (contratos Socket.io).

Este documento responde una sola pregunta: **qué módulo necesita qué de otro y por dónde puede pedirlo**. Es de solo lectura: describe contratos, no implementa lógica.

## 1. Reglas de acoplamiento

- **`RT-11` / `RT-12`:** cada tabla tiene un único módulo escritor. Un módulo solo importa `service.ts` o `events.ts` ajeno; **jamás** `repo.ts` ajeno.
- **Lectura:** se hace por `service.ts` del dueño o por una proyección expuesta (vista SQL, snapshot por rol). Nunca por SQL directo a la tabla ajena.
- **Escritura:** solo el dueño escribe su tabla. Otro módulo pide un **comando** al `service.ts` dueño (por ejemplo, Comandas pide descontar stock a Inventario).
- **Eventos:** el acoplamiento débil es `events.ts` del emisor. Un consumidor no importa el `service.ts` del emisor solo para escuchar un evento.
- **Autorización:** todo comando pasa por el guard de Acceso (`RT-18`), nunca por un permiso decidido en la UI.
- **UI:** no importa repositorios ni SQLite; envía comandos por tRPC/Socket y presenta el estado.
- **`shared/`:** solo tipos, esquemas Zod y helpers puros (por ejemplo `shared/money.ts`). No contiene estado ni lógica de negocio.
- **Auditoría:** todo módulo escribe en `audit_log` únicamente por el servicio append-only de Auditoría (`RT-17`), con secretos redactados (`RN-AUD-06`).

## 2. Matriz de dependencias

| Consumidor | Proveedor | Qué necesita | Tipo | Punto de entrada |
|---|---|---|---|---|
| Comandas | Catálogo | producto vendible: precio, costo, estación, flags, receta | Lectura | `catalogo/service.ts` |
| Comandas | Inventario | validar y descontar stock al confirmar; devolver al cancelar | Comando | `inventario/service.ts` |
| Comandas | Mesas | validar mesa y leer su estado derivado | Lectura | `mesas/service.ts` |
| Comandas | Delivery | crear/sincronizar el pedido off-premises | Comando | `delivery/service.ts` |
| KDS | Comandas | comandas por estación, estado y `statusSeq` | Lectura | `comandas/service.ts` |
| Mesas | Comandas | comandas abiertas por mesa (estado derivado) | Lectura | `comandas/service.ts` |
| Mesas | Ventas | cobrar una mesa | Comando | `ventas/service.ts` |
| Delivery | Comandas | estado de comandas para sincronizar la ruta | Lectura | `comandas/service.ts` |
| Delivery | Ventas | cobrar un pedido | Comando | `ventas/service.ts` |
| Ventas | Comandas | órdenes a liquidar y marcarlas pagadas | Lectura / comando | `comandas/service.ts` |
| Ventas | Mesas | mesa de la orden | Lectura | `mesas/service.ts` |
| Ventas | Delivery | datos de envío y fee | Lectura | `delivery/service.ts` |
| Ventas | Caja | turno abierto y registro del efectivo | Comando | `caja/service.ts` |
| Caja | Ventas | ventas en efectivo dentro de la ventana del turno | Lectura | `ventas/service.ts` |
| Inventario | Catálogo | receta e insumos del producto | Lectura | `catalogo/service.ts` |
| Configuración | Catálogo | categorías para `printer_routes` | Lectura | `catalogo/service.ts` |
| Impresión | Configuración | impresoras y rutas resueltas | Lectura | `configuracion/service.ts` |
| Acceso | Personal | empleado, rol y hash de PIN | Lectura | `personal/service.ts` |
| Acceso | Configuración | timeouts de sesión por rol | Lectura | `configuracion/service.ts` |
| Tiempo Real | Todos | eventos tipados de `events.ts` | Eventos | `server/modules/*/events.ts` |
| Reportes | Todos | proyecciones de datos confirmados | Lectura | `service.ts` de cada módulo |
| Respaldos | Acceso | invalidar sesiones al restaurar | Comando | `acceso/service.ts` |
| Respaldos | Configuración | política y destino de respaldos | Lectura | `configuracion/service.ts` |
| Auditoría | Todos | recibe entradas append-only | Comando | `auditoria/service.ts` |

> KDS no es un módulo con tablas: es una vista de Comandas (`RT-14`). Tiempo Real tampoco posee datos: solo transporta eventos y proyecta el snapshot filtrado por rol.

## 3. Grafo permitido

```text
UI ──comandos/tRPC──→ [Acceso: guard] ──→ módulos de dominio

Comandas ──→ Catálogo      (lee precio/estación/receta)
Comandas ──→ Inventario    (descuenta/devuelve vía servicio)
Comandas ──→ Mesas         (valida mesa)
Comandas ──→ Delivery      (crea/sincroniza pedido)
Mesas ────→ Ventas         (cobra mesa)
Delivery ─→ Ventas         (cobra pedido)
Ventas ───→ Caja           (efectivo del turno)
Caja ─────→ Ventas         (lee ventas del turno)
Todos ──evento──→ Auditoría · Tiempo Real · Impresión (vía outbox)
Reportes ──lee──→ todos    (nunca escribe)
```

## 4. Aristas prohibidas

El linter de fronteras y los tests de arquitectura deben rechazar:

- KDS → `sales` / `cash_movements`.
- Impresión → escribir `orders` (solo recibe jobs resueltos, `RT-15`).
- Reportes → cualquier `INSERT` / `UPDATE` (`RT-16`).
- UI → SQLite o `repo.ts`.
- Configuración → escribir directo `tables`, `employees`, `products`, `delivery_zones`, `sessions` o `audit_log`; su UI administrativa delega al servicio dueño.
- Inventario → precios de venta.
- Mesas → calcular totales.
- Personal → decidir permisos de negocio.
- Electron → lógica de dominio (`RT-19`).
- Cualquier módulo → importar `repo.ts` ajeno.

## 5. Contratos por módulo

| Módulo | Expone (público) | Consume de | Eventos que emite |
|---|---|---|---|
| Catálogo | Productos, categorías, recetas, precios/estaciones | — | Ninguno (§8) |
| Inventario | Stock derivado, ledger, ajustes | Catálogo | `inventory:lowStock` |
| Mesas | Zonas, mesas, estado derivado | Comandas | `tables:updated` |
| Comandas | Órdenes, ítems, máquina de estados | Catálogo, Inventario, Mesas, Delivery | `order:created`, `order:statusChanged` |
| Delivery | Pedidos, zonas, asignación de repartidor | Comandas | `delivery:updated` |
| Ventas | Ventas, pagos, folio VTA | Comandas, Mesas, Delivery, Caja | `sale:completed` |
| Caja | Turnos, movimientos, corte | Ventas | `shift:closed` |
| Personal | Empleados, asistencia (sin credenciales) | — | `employees:updated` |
| Configuración | Settings, flags, perfil, impresoras, rutas | Catálogo | `settings:updated`, `featureFlags:updated`, `profile:changed`, `printers:updated`, `onboarding:statusChanged` |
| Acceso | Sesiones y guard de permisos | Personal, Configuración | `auth:expired` |
| Auditoría | `audit_log` append-only | Todos (recibe) | `audit:fraudAlert` (interno `audit:entry-recorded`) |
| Respaldos | Crear/restaurar/verificar respaldos | Acceso, Configuración | `backup:completed` |
| Reportes | Proyecciones de solo lectura | Todos | Ninguno |

Los nombres y payloads de eventos están fijados en `docs/eventos.md`; los tipos de dominio compartidos, en `shared/types.ts`.

## 6. Notas de frontera

- **Catálogo vs Inventario:** Catálogo define el producto y su receta; Inventario custodia las existencias. `products.stock` deja de ser verdad de Catálogo y pasa a ser proyección del ledger (`RN-DAT-03`).
- **Mesas vs Comandas:** el estado `free`/`occupied` se deriva de comandas impagas no canceladas; nunca se guarda como verdad independiente (`RN-MES-01`).
- **Comandas vs Ventas:** Comandas no cobra. El cobro lo ejecuta Ventas, que congela precio, costo e IVA por línea en la venta (`RN-DAT-02`).
- **Ventas vs Caja:** Ventas confirma la transacción; Caja custodia el efectivo del turno. El corte usa solo ventas dentro de la ventana del turno (`RN-CAJ-03`).
- **Delivery vs Comandas:** Delivery sincroniza su estado desde las comandas; no opera una cola separada (`RN-DEL-01/03`).
- **Personal vs Acceso:** Personal guarda identidad y `pin_hash`; Acceso autentica y autoriza. El hash nunca sale del servidor (`RN-PER-03`).
- **Configuración vs demás módulos:** la UI de Settings agrupa 15 secciones, pero Configuración solo posee sus cinco tablas; las demás mutan por el servicio dueño.
- **Respaldos vs Acceso:** restaurar un respaldo invalida todas las sesiones y emite `auth:expired` con `reason=backup_restore` (`RN-BAK-03`).
- **Reportes, KDS y Tiempo Real:** son de solo lectura. Reportes no posee tablas; KDS no posee datos; Tiempo Real no persiste estado propio.
