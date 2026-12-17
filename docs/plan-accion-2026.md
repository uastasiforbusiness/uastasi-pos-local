# Plan de acción — Uastasi POS Local (2026)

> **HISTÓRICO / NO NORMATIVO.** Documento conservado como contexto. No usar para implementar: las reglas vigentes están en `docs/reglas.md` v1.2 y `docs/estado-actual-codigo.md`.

> Plan estructurado antes de escribir código. Deriva de dos insumos: la revisión técnica del código actual
> y la investigación de mercado 2025–2026 (`research-pos-industry-2025-2026.md`).
> Principio rector: **la operación local es el plano primario; todo lo demás (pagos, fiscal, nube, IA) se
> agrega como adaptadores sobre un núcleo determinista.**

---

## 0. Estado actual (resumen honesto)

**Sólido:** alcance funcional completo para v1 (POS, mesas, KDS, delivery, caja, inventario, recetas,
respaldos, activación inicial forzada, pagos mixtos/divididos), pruebas de reglas críticas, docs comerciales.

**Deuda identificada:**
- D1 — **[RESUELTO]** Bug real: cancelar una comanda no devuelve stock (corregido en `bb683d7`; prueba en `store.test.ts`).
- D2 — Persistencia: todo el estado en un solo renglón JSON de SQLite; drizzle existe pero no se usa.
- D3 — Cada mutación re-difunde el estado completo a todas las estaciones por Socket.io.
- D4 — **[RESUELTO]** PIN: sal estática compartida (corregido en `f06f58c`: scrypt con sal aleatoria por empleado).
- D5 — `node:sqlite` es experimental en Node 22 (README recomienda Node 22 LTS).
- D6 — Lastre de plantilla: `_core` (LLM/OAuth/mapas), dependencias no usadas (AWS SDK, mysql2…), `dist/`,
  `data/*.db` y `vite.config.ts.bak` en el proyecto.
- D7 — Toda la UI en un `Home.tsx` de 445 líneas con tipos duplicados cliente/servidor.
- D8 — Dinero en floats.
- D9 — Servidor único Electron = punto único de falla sin historia de recuperación documentada.

---

## Fase 1 — Correcciones críticas (semana 1) · *bloquea el piloto*

Objetivo: cerrar los huecos que romperían la confianza en la primera semana de un restaurante real.

| # | Acción | Detalle | Criterio de aceptación |
|---|--------|---------|------------------------|
| 1.1 | Devolver stock al cancelar | `updateOrderStatus(→cancelled)` restaura stock de productos **e** insumos por receta, genera movimientos de inventario de tipo `return` y entrada de auditoría. | Cancelar una comanda devuelve exactamente el stock consumido; prueba unitaria y de socket. |
| 1.2 | Sal aleatoria por PIN | `scrypt` con sal única por empleado; migración transparente en el siguiente login (patrón ya existente con legacy hash). Fijar fecha de retiro del hash legacy (p. ej. 90 días). | Dos instalaciones no comparten hash para el mismo PIN; prueba de migración. |
| 1.3 | Decidir runtime SQLite | Opciones: (a) Node 24 + `node:sqlite` estable, (b) `better-sqlite3`. Criterio: soporte a largo plazo del empaquetado Electron. | Decisión documentada en README; arranque sin warnings experimentales. |
| 1.4 | Limpieza de lastre | Eliminar `_core` no usado, componentes Manus, deps no usadas, `dist/`, `data/*.db`, `*.bak` del árbol de trabajo; verificar `.gitignore`. | `pnpm build` + instalador NSIS más ligeros; `tsc --noEmit` y pruebas en verde. |

**Puerta de salida de Fase 1:** piloto operativamente seguro (sin deriva de inventario, PINs no rompibles por tabla arcoíris).

---

## Fase 2 — Núcleo de dominio y eventos (semanas 2–4) · *base de todo lo demás*

Objetivo: pasar de "blob JSON + re-difusión total" a **modelo de eventos canónico** — la decisión de
arquitectura más importante del proyecto, alineada con la dirección de Toast/Square 2025–2026.

| # | Acción | Detalle | Criterio de aceptación |
|---|--------|---------|------------------------|
| 2.1 | Tipos compartidos | Mover todos los tipos a `shared/`; cliente y servidor importan de ahí. Cero duplicación. | `Home.tsx` sin tipos locales duplicados. |
| 2.2 | Esquema relacional real | Migrar el blob a tablas (empleados, productos, órdenes, ventas, turnos, movimientos, auditoría) usando el esquema drizzle existente como base; migración automática del formato actual. | Arrancar sobre una base v1 existente la convierte sin pérdida; respaldo/restauración siguen funcionando. |
| 2.3 | Log de eventos append-only | Toda mutación = evento inmutable con `eventId`, `commandId` (idempotencia), `deviceId`, `actor`, `createdAt`. El estado se deriva de eventos o se mantiene en tablas proyectadas. | Replay del mismo `commandId` produce el mismo resultado sin duplicar efectos financieros. |
| 2.4 | Difusión por delta | Reemplazar `pos:state` completo por eventos incrementales + snapshot bajo demanda al reconectar. | En servicio cargado, el payload por acción no crece con el historial. |
| 2.5 | Dinero en centavos enteros | Conversión interna a enteros; formateo solo en presentación. | Pruebas de redondeo de impuesto y pagos divididos pasan en enteros. |
| 2.6 | Modularizar UI | Dividir `Home.tsx` en módulos (pos, mesas, kds, delivery, caja, admin) usando los tipos compartidos. | Cada vista en su archivo; sin regresiones visuales. |

**Puerta de salida de Fase 2:** mismo comportamiento observable, núcleo nuevo. El piloto puede correr sobre esto.

---

## Fase 3 — Endurecimiento operativo (semanas 5–6)

Objetivo: que la cocina y las estaciones sobrevivan a la realidad (reconexiones, cortes de luz, Wi-Fi malo).

| # | Acción | Detalle | Criterio de aceptación |
|---|--------|---------|------------------------|
| 3.1 | KDS idempotente | Ack durables con marca de agua de secuencia; una pantalla que se reconecta no duplica ni pierde tickets. | Prueba: reconexión de KDS durante servicio simulado. |
| 3.2 | Fallback de impresora | Ruta de impresión como resiliencia: ticket en papel cuando una pantalla de cocina cae. | Impresora térmica configurable por estación. |
| 3.3 | Estados de pago separados | `paymentStatus` pasa de booleano a máquina (`pending`, `authorized`, `captured`, `queued`, `unknown`). Nada se marca "pagado" sin confirmación. | Venta con estado `queued`/`unknown` visible y reconciliable. |
| 3.4 | Recuperación del servidor | Documentar y probar: corte de energía durante escritura, arranque con WAL, respaldo automático al cierre del día. | Prueba de ciclo de energía sin pérdida ni duplicación. |
| 3.5 | Seguridad LAN básica | Tokens con expiración, rotación por jornada, opción de HTTPS local con certificado autogenerado por instalación. | Sesión expirada rechazada por socket; tráfico cifrado opcional. |

**Puerta de salida de Fase 3:** los 8 tests de aceptación del estilo Toast/Square (cortar WAN, matar gateway, replay duplicado, deriva de reloj) ejecutables y en verde.

---

## Fase 4 — Piloto controlado (semana 7+) · *ya existía en el plan comercial*

Ejecutar `docs/piloto-mexico.md`: instalación en computadora de caja real, segunda estación LAN, medición
de fallos operativos durante 2–4 semanas. Métricas a medir (alineadas con la industria):

- Latencia de commit local por acción
- Latencia de ack del KDS
- Tasa de pagos con estado desconocido
- Excepciones de reconciliación por jornada
- Tiempo de recuperación tras caída

**Puerta de salida:** cero pérdida de datos en el piloto; diferencias de corte explicadas al 100%.

---

## Fase 5 — Pagos como adaptador (post-piloto)

- Interfaz de pago neutra (`PaymentAdapter`) con registro de capacidades por proveedor.
- Primera integración: terminal certificada (BBVA TPV o Stripe Terminal) — solo en línea al inicio.
- softPOS / Tap to Phone como canal **opcional** para meseros (contactless only).
- Cola offline de pagos solo después de controles de exposición (monto máx, edad de cola, tope por dispositivo).
- **Regla dura:** nunca PAN ni datos de tarjeta en el log de eventos, la base ni los respaldos.

## Fase 6 — Fiscal México como módulo (post-piloto, sin bloquear operación)

- Trabajo de fiscalización separado del cierre de cuenta, con ciclo propio: `pendiente → rechazado → certificado → cancelado`.
- Ticket provisional que declara "factura pendiente" cuando el PAC no responde.
- Datos de CFDI (versión, RFC, código postal fiscal del receptor) versionados y validados antes de enviar.
- Ticket de consumidor ≠ factura solicitada: flujos distintos.

## Fase 7 — Nube, multi-sucursal e IA (solo cuando lo anterior esté cobrado y funcionando)

- Outbox hacia nube para respaldo remoto, consulta a distancia y consolidación de sucursales.
- Capa semántica sobre el log de eventos; asistente de preguntas (ventas, labor, menú) con respuestas explicables.
- La IA recomienda; jamás muta dinero, impuestos ni inventario sin aprobación humana.

---

## Qué NO hacer (decisión explícita)

- No integrar procesador de pagos antes del piloto.
- No iniciar CFDI hasta tener clientes de pago pidiéndolo.
- No competir en conteo de funciones con Toast/Square: la promesa es **el plano transaccional local más confiable** con APIs limpias.
- No hardcodear reglas de país en el núcleo.

## Secuencia y dependencias

```
F1 (correcciones) ──► F2 (núcleo eventos) ──► F3 (endurecimiento) ──► F4 (PILOTO)
                                                    │
                                                    └──► F5 (pagos) ──► F7 (nube/IA)
                                                    └──► F6 (fiscal MX)
F5 y F6 son paralelizables entre sí, ambas dependen del piloto exitoso.
```
