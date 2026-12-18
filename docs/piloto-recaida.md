# Piloto La Recaída Bar — Go-live y acta de operación (F4-06)

> **Estado:** Parte A (checklist técnico) cerrada en código y documentación el 18 dic 2026. **Parte B (operación real durante una semana) PENDIENTE DE FIRMA DEL OPERADOR.** El agente no simuló la operación, no creó datos de producción y no puede firmar esta acta.

## 1. Alcance y separación de partes

- **Parte A — Checklist técnico:** verificación en código, configuración de referencia y documentación. La evidencia automática está en `server/modules/f4-06-go-live.test.ts` y en las pruebas de aceptación citadas.
- **Parte B — Operación real:** una semana de uso en La Recaída Bar. Solo la puede ejecutar y firmar el operador/equipo. El acta está al final de este documento en la sección **Acta** y se entrega en blanco.
- **Regla de no simulación:** no se crearon ventas, turnos, empleados, categorías ni respaldos de producción. Los ejemplos de categorías y configuración viven solo en pruebas con bases en memoria o temporales.

## 2. Checklist técnico (Parte A)

| # | Ítem del go-live | Estado | Evidencia / qué queda en el sitio |
|---|---|---|---|
| 1 | Perfil `bar` con override `kitchen.enabled=true` y `bar.enabled=true` (`P-16`, `P-17`; `P-29` como bloqueo de estación) | **CERRADO en código y pruebas** | El seed de configuración crea el perfil `bar` con `kitchen.enabled=true` (`is_override=1`) y `bar.enabled=true` (heredado del default). `setActiveProfile`/`configureProfile` activan `bar` sin cambiar de perfil y una comanda mixta imprime en cocina y barra. `P-16`, `P-17` y `P-29` verdes en `server/modules/configuracion/profile.test.ts`, `server/modules/configuracion/onboarding.test.ts` y `server/modules/f4-06-go-live.test.ts`. En producción el admin activa el perfil `bar` en Settings; no se modifica el perfil para simular el piloto. |
| 2 | Categorías → estaciones (ejemplo de bar: Bebidas → barra, Alimentos → cocina) | **CERRADO en prueba de ejemplo** | Prueba en memoria: categoría **Bebidas** con estación `bar` y **Alimentos** con estación `kitchen`; los productos heredan la estación y la comanda genera un pedido por estación con su job de impresión. No se crearon categorías en producción. En el local, el admin captura estas categorías en **Catálogo** y las rutas de impresora en **Settings → 7. Impresoras y ruteo**. |
| 3 | IVA validado (16 % sobre $270.00 = $43.20) | **CERRADO en prueba (`P-21`)** | `settings.tax.iva_rate` tiene default **16**; prueba de La Recaída: subtotal 27 000 centavos, IVA 4 320 centavos ($43.20 exacto) y total 31 320 centavos ($313.20). Cambiar la tasa a 8 % no altera ventas históricas. Evidencia previa: `server/modules/acceptance-f2.test.ts` P-21 y re-verificación en `server/modules/f4-06-go-live.test.ts`. |
| 4 | Test print por cada impresora configurada | **DOCUMENTADO; verificación física PENDIENTE del operador** | El procedimiento está en `docs/runbook-piloto.md` §4.1 y en `docs/runbook-impresion.md` §5.2: encender impresora, verificar IP fija y TCP:9100, pulsar **Probar** en **Settings → 7. Impresoras y ruteo**, confirmar ticket `** TEST DE IMPRESORA **` en menos de 3 s con `ñ`/acentos y error `PRINTER_OFFLINE` en menos de 3 s si está apagada. El agente no tiene acceso al hardware real. |
| 5 | Respaldos: automático cada 15 min, cierre de turno y ruta externa (`external_path`) | **CERRADO en código y prueba; ruta externa pendiente de configurar en el equipo piloto** | `backups.interval_minutes=15` y `backups.auto_enabled` efectivamente activo (no desactivable, `RN-BAK-01`/`ESP-CFG-94`); `backups.close_of_shift=true` por defecto; el scheduler arranca en `server/_core/index.ts` y genera `backups/auto-<timestamp>.db` verificado. `external_path` tiene default `null`: sin valor, la copia queda **dentro del mismo equipo** en la carpeta local `backups/`. Para el piloto configura un USB/segundo disco en **Settings → Respaldos → Destino externo** o copia manualmente el respaldo diario a USB. Evidencia: `server/modules/respaldos/automatic.test.ts` P-27 y `server/modules/f4-06-go-live.test.ts`. |
| 6 | Personal entrenado | **NO TÉCNICO — pendiente del operador** | La capacitación y firma corresponden al operador/equipo. El procedimiento está en `docs/runbook-piloto.md` (turnos, KDS, impresoras, respaldos, arranque y exportación). |
| 7 | Runbook de operación y contingencia | **CERRADO** | `docs/runbook-piloto.md` contiene apertura/cierre de turno, fallback de KDS a papel, cola/`dead_letter`/reimpresión, restore, servidor que no arranca, exportación de reportes y contacto de soporte (placeholder). La prueba verifica que existen todas las secciones. |
| 8 | Documentación del piloto y acta | **CERRADO el documento; acta SIN FIRMAR** | Este archivo contiene checklist técnico, métricas esperadas y acta en blanco. La firma de la parte B la hace el operador. |

### 2.1 Pruebas de aceptación relacionadas

| Prueba | Resultado | Evidencia |
|---|---|---|
| P-16 — Bar con cocina por override imprime cocina y barra sin cambiar de perfil | Verde | `server/modules/configuracion/profile.test.ts`; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| P-17 — Cambio de perfil con comandas pendientes | Verde (`PENDING_ORDERS_EXIST`) | `server/modules/configuracion/profile.test.ts`; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| P-29 — Desactivar estación con comandas activas | Verde (`STATION_IN_USE`) | `server/modules/configuracion/onboarding.test.ts`; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| P-21 — IVA 16 % sobre 270.00 = 43.20 exacto | Verde | `server/modules/acceptance-f2.test.ts`; re-verificación en `server/modules/f4-06-go-live.test.ts` |
| P-27 — Respaldo automático cada 15 min | Verde | `server/modules/respaldos/automatic.test.ts`; re-verificación en `server/modules/f4-06-go-live.test.ts` |

> Nota: las pruebas automáticas de P-16, P-17, P-21 y P-29 validan la lógica del servidor. La verificación visual en Windows/navegador sigue en el checklist manual de `docs/architecture-local.md` §2.1 y se completa en el piloto.

## 3. Configuración de referencia del piloto

Estos valores son la configuración objetivo para La Recaída Bar; no son datos de producción creados por el agente. El admin los confirma o captura en el equipo piloto.

| Elemento | Valor objetivo | Dónde se configura |
|---|---|---|
| Perfil activo | `bar` (el perfil `restaurante` es el default de instalación) | Settings → Negocio/Perfil |
| `kitchen.enabled` en perfil `bar` | `true`, override (`is_override=1`) | Seed de configuración; selector de perfil |
| `bar.enabled` en perfil `bar` | `true`, heredado del default | Seed de configuración; selector de perfil |
| Categoría de ejemplo «Bebidas» | estación `bar` (barra) | Catálogo → Categorías |
| Categoría de ejemplo «Alimentos» | estación `kitchen` (cocina) | Catálogo → Categorías |
| `tax.iva_rate` | `16` (16 %) | Settings → Negocio/Impuestos |
| `business.name` | La Recaída Bar | Settings → Negocio |
| `backups.interval_minutes` | `15` | Valor por defecto; el respaldo periódico siempre está activo |
| `backups.close_of_shift` | `true` | Settings → Respaldos |
| `backups.external_path` | USB o segundo disco fuera del equipo (ejemplo: `E:\uastasi-respaldos`) | Settings → Respaldos → Destino externo |
| Impresoras | Cocina (`kitchen`), Barra (`bar`), Caja (`cashier`, con cajón) por TCP:9100 | Settings → Impresoras y ruteo |

## 4. Procedimiento manual de test print (hardware real)

El agente no puede ejecutar esta parte. El operador debe hacerla en el equipo piloto y anotar el resultado en el acta:

1. En cada impresora: confirmar energía, papel de 80 mm, cable Ethernet y ping/TCP:9100 desde el servidor.
2. Entrar como admin en **Settings → 7. Impresoras y ruteo → Impresoras**.
3. Pulsar **Probar** en Cocina, Barra y Caja.
4. Confirmar ticket `** TEST DE IMPRESORA **` en menos de 3 s, con `ñ` y acentos correctos.
5. Apagar una impresora de prueba y pulsar **Probar**: debe devolver `PRINTER_OFFLINE` en menos de 3 s sin colgar el servidor.
6. Registrar en el acta: impresora, resultado, fecha y responsable.

## 5. Política de respaldos del piloto

- Respaldo automático cada **15 minutos**, siempre activo y verificado (`PRAGMA integrity_check`), en `backups/auto-<timestamp>.db`.
- Respaldos `pre-close-<turno>.db` y `post-close-<turno>.db` al cerrar turno si `backups.close_of_shift=true`.
- Respaldo manual disponible como admin en **Settings → Respaldos**.
- **Ruta externa:** por defecto vacía; los respaldos quedan dentro del equipo. Para el piloto: configurar USB/segundo disco en `external_path` o copiar el respaldo más reciente a USB al cierre de cada día.
- Restore desde **Settings → Respaldos → Historial → Restaurar**: requiere escribir `RESTORE`, captura motivo, conserva la base anterior como `.bak` e invalida todas las sesiones. Un restore fallido devuelve `BACKUP_RESTORE_FAILED` sin perder datos.
- No se debe operar una semana sin al menos una copia fuera del disco principal del servidor.

## Acta

> **ACTA DE PILOTO — LA RECAÍDA BAR — PARTE B**
>
> **ESTADO: PENDIENTE DE FIRMA DEL OPERADOR.** Las secciones de firma están en blanco a propósito. El agente no operó el bar ni simuló esta semana. El operador/equipo debe llenar los campos, anexar evidencia y firmar al terminar la semana de operación.

### Acta — datos generales

| Campo | Valor |
|---|---|
| Negocio / sucursal | La Recaída Bar — ______________________________ |
| Domicilio del local | ____________________________________________________________ |
| Servidor / equipo | ____________________________________________________________ |
| IP fija del servidor y puerto | ____________________________________________________________ |
| Versión / build instalado | ____________________________________________________________ |
| Fecha de inicio del piloto | ____/____/________ |
| Fecha de fin del piloto | ____/____/________ |
| Duración planeada | 7 días de operación |
| Responsable del local (operador/encargado) | ____________________________________________________________ |
| Responsable técnico / soporte | ____________________________________________________________ |
| ADMIN del sistema | ____________________________________________________________ |

### Acta — responsables y condiciones de inicio

| Rol | Nombre y cargo | Teléfono / correo | Firma de inicio |
|---|---|---|---|
| Operador / encargado del local | ____________________ | ____________________ | ______________________________ |
| Administrador del sistema | ____________________ | ____________________ | ______________________________ |
| Soporte técnico | ____________________ | ____________________ | ______________________________ |

**Condiciones verificadas al inicio** (marcar solo si se observó el resultado):

- [ ] Perfil `bar` activo con `kitchen.enabled=true` (override) y `bar.enabled=true`.
- [ ] Categorías de ejemplo mapeadas: Bebidas → barra; Alimentos → cocina.
- [ ] IVA configurado en 16 % y verificado en una venta de prueba.
- [ ] Test print exitoso en cada impresora real (Cocina, Barra, Caja).
- [ ] Respaldo automático activo y ruta externa configurada o copia diaria a USB definida.
- [ ] Personal capacitado en apertura/cierre de turno, KDS, impresoras y contingencia.
- [ ] Runbook `docs/runbook-piloto.md` disponible en el local.

### Acta — métricas esperadas del piloto

| Métrica | Criterio esperado / objetivo | Resultado registrado |
|---|---|---|
| **Uptime del servidor** | ≥ 99 % del horario de operación; sin caídas no planificadas | ____________________ |
| **Pedidos perdidos** | 0 comandas perdidas; toda incidencia recuperada o documentada | ____________________ |
| **Diferencias de caja** | 0 diferencias inexplicadas; diferencias explicadas y documentadas | ____________________ |
| **Tickets de soporte** | Registro completo de cada ticket, con tiempo de respuesta y resolución | ____________________ |
| Disponibilidad de impresoras (referencia) | Sin tickets `dead_letter` sin reimprimir al cierre del día | ____________________ |
| Respaldos verificados por día (referencia) | Al menos 1 respaldo verificado y 1 copia externa/USB por día | ____________________ |

### Acta — registro diario de operación (7 días)

Registrar un renglón por día. Las columnas de resultado se llenan al final de cada jornada.

| Día | Fecha | Uptime / horas | Pedidos perdidos | Diferencia de caja | Incidencias / tickets | Visto bueno (firma) |
|---|---|---|---|---|---|---|
| Día 1 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 2 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 3 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 4 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 5 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 6 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |
| Día 7 | ____/____/______ | __________ | __________ | __________ | ______________________ | ____________________ |

### Acta — incidencias y tickets de soporte

| # | Fecha / hora | Estación / módulo | Síntoma | Acción tomada | Ticket | Estado | Tiempo de respuesta | Tiempo de resolución |
|---|---|---|---|---|---|---|---|---|
| 1 | ______________ | ______________ | ____________________ | ____________________ | __________ | __________ | __________ | __________ |
| 2 | ______________ | ______________ | ____________________ | ____________________ | __________ | __________ | __________ | __________ |
| 3 | ______________ | ______________ | ____________________ | ____________________ | __________ | __________ | __________ | __________ |
| 4 | ______________ | ______________ | ____________________ | ____________________ | __________ | __________ | __________ | __________ |
| 5 | ______________ | ______________ | ____________________ | ____________________ | __________ | __________ | __________ | __________ |

### Acta — observaciones

Escribe aquí comentarios del equipo, mejoras solicitadas, incidencias no técnicas y cualquier decisión pendiente:

________________________________________________________________________________

________________________________________________________________________________

________________________________________________________________________________

________________________________________________________________________________

________________________________________________________________________________

### Acta — cierre y firmas

**Resultado del piloto** (marcar una opción al terminar la semana):

- [ ] Aprobado: se cumplen los criterios de uptime, pedidos perdidos, diferencias de caja y soporte.
- [ ] Aprobado con observaciones: hay incidencias documentadas y plan de corrección.
- [ ] No aprobado: explicar en observaciones y reprogramar.

**Firmas de cierre (dejar en blanco hasta el final del piloto):**

Firma del operador/encargado: ______________________________________________

Nombre y cargo: ______________________________________________

Fecha: ____/____/________

Firma del administrador: ______________________________________________

Nombre y cargo: ______________________________________________

Fecha: ____/____/________

Firma del responsable de soporte técnico: ______________________________________________

Nombre y cargo: ______________________________________________

Fecha: ____/____/________
