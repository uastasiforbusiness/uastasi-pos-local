# Oferta inicial: UastasiProject POS Local para México

> **HISTÓRICO / NO NORMATIVO.** Documento comercial de contexto. El alcance técnico vigente está en `docs/reglas.md` v1.2.

## Posicionamiento

UastasiProject POS Local es un sistema de operación para restaurantes pequeños que prioriza continuidad dentro del local. Una computadora de caja ejecuta el servidor y las estaciones se conectan desde navegador por la red Wi-Fi o cableada. La oferta inicial está diseñada para taquerías, cafeterías, restaurantes casuales y bares mediante perfiles configurables.

## Alcance de la primera venta

| Incluido | Condición comercial |
|---|---|
| Caja, órdenes, mesas según perfil, KDS, delivery, inventario, recetas, personal, reportes y respaldos locales. | El cliente proporciona equipo Windows, router privado y dispositivos de estación. |
| Aplicación de escritorio de caja y estaciones web por LAN. | La instalación física requiere prueba en el sitio y reserva de IP local. |
| Tickets operativos de 80 mm y pagos en efectivo, tarjeta, transferencia o divididos. | Los tickets son no fiscales. La arquitectura objetivo usa ESC/POS por TCP:9100; el ticket HTML transitorio usa la impresora del sistema operativo. |
| Asistencia de personal, auditoría y activación inicial segura. | El administrador del negocio conserva los PINes y respaldos. |

## Exclusiones declaradas

La primera versión no ofrece CFDI, timbrado PAC, factura global, integración bancaria automática, multi-sucursal en nube ni acceso remoto por Internet. Estos módulos se planificarán por separado para evitar que una falla externa interrumpa la operación local.

## Entrega propuesta

La entrega debe incluir activación segura, selección de perfil, alta de productos y personal inicial, conexión de estaciones, prueba de ticket, respaldo inicial y capacitación breve de caja y cocina. El piloto documentado en [`piloto-mexico.md`](piloto-mexico.md) debe completarse antes de usar el mismo instalador en otros locales.
