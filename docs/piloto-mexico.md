# Piloto de UastasiProject POS Local en México

> **HISTÓRICO / NO NORMATIVO.** Documento conservado como contexto. No usar para implementar: las reglas vigentes están en `docs/reglas.md` v1.2 y `docs/estado-actual-codigo.md`.

## Objetivo y alcance

El piloto valida que UastasiProject POS Local pueda sostener una jornada de operación dentro de la red local de un restaurante pequeño en México. La primera versión comercial opera sin Internet y **no emite CFDI**; genera únicamente tickets operativos no fiscales. El restaurante piloto conserva su mecanismo actual de facturación mientras se valida la operación de caja, mesas, cocina, bar y delivery.

| Incluido en piloto | No incluido en piloto |
|---|---|
| POS, mesas, KDS, delivery, caja, inventario, recetas, personal, respaldos y tickets operativos. | CFDI, timbrado PAC, facturación global, integración bancaria automática y acceso remoto desde Internet. |
| Servidor local de caja Windows, estaciones web por LAN y perfiles configurables por negocio. | Multi-sucursal en nube, sincronización externa y soporte de impresora propietario sin validación física. |

## Perfil del local piloto

Se recomienda iniciar con un negocio que tenga una computadora Windows en caja, un router Wi-Fi privado, una estación de cocina y una estación de mesero o caja adicional. Puede ser taquería, cafetería, restaurante casual o bar; durante la activación se selecciona el perfil correspondiente.

| Recurso | Mínimo para piloto | Validación requerida |
|---|---|---|
| Caja | Computadora Windows conectada al router. | Apertura de la aplicación de escritorio y arranque automático. |
| Red local | Wi-Fi o cableado privado que conecte todos los equipos. | Acceso de dos estaciones a la dirección LAN mostrada por caja. |
| Cocina / bar | Tableta, PC o pantalla con navegador. | Llegada de comandas y cambios de estado en tiempo real. |
| Impresión | Impresora térmica de 80 mm por TCP:9100 (ESC/POS) para la arquitectura objetivo; transitoriamente, la impresora del sistema operativo sirve el ticket HTML actual. | Ticket operativo no fiscal desde caja y delivery. |
| Respaldo | USB o disco externo protegido. | Creación y restauración controlada al terminar el turno de prueba. |

## Guion de validación

> El piloto debe usar una base nueva, perfiles y PINes reales del local. Nunca se debe probar sobre el único respaldo histórico del restaurante.

| Escenario | Resultado esperado | Registro a recopilar |
|---|---|---|
| Activación inicial | Se cambian el código inicial y los PINes de administrador, Caja y Cocina; ninguna venta funciona antes de completarlo. | Confirmación de usuarios y fecha de activación. |
| Estaciones LAN | Caja, mesero y cocina se conectan al mismo servidor mediante la IP privada. | Número de equipos conectados y dirección LAN usada. |
| Comanda | Una orden creada desde mesa o POS aparece en KDS sin recargar. | Hora de envío y hora de recepción en cocina. |
| Cobro | Caja liquida la orden con efectivo, tarjeta, transferencia o división de pagos. | Total, desglose de pago y ticket impreso. |
| Delivery | Se asigna repartidor, cambia de estado y se cobra desde Delivery. | Estado final y ticket operativo. |
| Inventario | Una receta descuenta insumos y registra kardex. | Stock previo, movimiento y stock final. |
| Recuperación | Se crea un respaldo, se restaura y las estaciones vuelven a iniciar sesión. | Nombre del respaldo y resultado de restauración. |
| Corte | Se realiza cierre de caja y se revisa diferencia. | Importe esperado, contado y diferencia. |

## Criterios para avanzar a venta

El producto está listo para ofrecerse a otros locales cuando el piloto valide todos los escenarios críticos en al menos un turno completo, no se pierdan datos después de un reinicio normal del servidor y la restauración de respaldo sea entendida por la persona responsable. Los hallazgos se deben clasificar en bloqueantes, operativos y mejoras antes de distribuir el instalador a un segundo cliente.
