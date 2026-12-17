# Plan de profesionalización de UastasiProject POS Local

> **HISTÓRICO / NO NORMATIVO.** Documento conservado como contexto. No usar para implementar: las reglas vigentes están en `docs/reglas.md` v1.2 y `docs/estado-actual-codigo.md`.

## Objetivo

Transformar el MVP actual en un **producto local confiable, instalable y vendible** a pequeños restaurantes en México. La operación dentro de la red local seguirá siendo la prioridad; la nube se incorporará después como respaldo, consulta remota y consolidación, no como dependencia de la jornada de trabajo.

> La primera venta debe ocurrir cuando el restaurante pueda instalar, usar, respaldar y recuperar el sistema sin depender de conocimientos técnicos del propietario ni de una conexión a Internet.

## Lanzamiento inicial en México sin CFDI

La primera versión comercial mexicana se posicionará como un **POS local de operación de restaurante**, no como una plataforma de facturación. Caja, mesas, cocina, bar, delivery, inventario y reportes deben continuar operando dentro de la LAN aunque no haya Internet. Los tickets iniciales se identificarán claramente como comprobantes operativos no fiscales y no se prometerá timbrado, emisión CFDI ni factura desde el sistema en esta etapa.

El SAT publica material de CFDI 4.0 y recursos para factura global, por lo que el modelo de ventas conservará identificadores, importes, impuestos configurables y métodos de pago para facilitar una integración futura. El módulo fiscal se incorporará posteriormente mediante un adaptador a un Proveedor Autorizado de Certificación seleccionado de la lista oficial del SAT, en vez de codificar un proveedor dentro del núcleo del POS. [1] [2]

El sistema también debe incluir configuración de aviso de privacidad, política de retención y permisos para datos de clientes de delivery y personal. La Ley Federal de Protección de Datos Personales en Posesión de los Particulares aparece como texto vigente en la Cámara de Diputados, con última reforma indicada al 14 de noviembre de 2025; un abogado o contador mexicano debe validar la configuración antes de comercializarla. [3]

| Tema mexicano | Decisión de producto |
|---|---|
| Tickets de la primera versión | Emitir ticket operativo claramente identificado como no fiscal; no incluir funciones ni promesas de CFDI. |
| Timbrado futuro | Elegir un PAC autorizado después de comparar costo, API, soporte y disponibilidad; conservar una cola de timbrado y estados claros. |
| Datos fiscales futuros | Reservar el modelo necesario, sin solicitar ni almacenar certificados del cliente hasta activar el módulo CFDI. |
| Datos personales | Incluir aviso de privacidad configurable, controles de acceso, exportación y depuración de datos según la política aprobada. |
| Pagos locales | Priorizar efectivo, tarjeta, transferencia y QR; después integrar la pasarela que prefieran los restaurantes piloto. |
| Impresoras | Certificar una o dos familias de impresoras térmicas comunes para ticket, cocina y corte antes del lanzamiento. |

## Alcance comercial inicial recomendado

La primera edición comercial debe concentrarse en restaurantes de servicio rápido, cafeterías, bares pequeños y locales con una sola sucursal. Esta decisión limita la complejidad inicial y permite validar el producto con una operación real antes de añadir cadenas, franquicias o funciones fiscales de múltiples países.

| Elemento | Propuesta inicial |
|---|---|
| Cliente objetivo | Restaurantes pequeños en México con 1 caja, 1–3 estaciones de producción y hasta 10 dispositivos conectados. |
| Modelo de operación | Un computador servidor en la LAN; estaciones mediante navegador, tableta o PC. |
| Oferta mínima | POS, mesas, KDS, delivery, caja, inventario, personal, reportes, respaldo y soporte básico. |
| Entrega | Instalación guiada en la computadora servidor, capacitación inicial y guía de respaldo. |
| Expansión posterior | Integración de pagos, facturación del país objetivo, varias sucursales y sincronización en nube. |

## Fase 1. Mercado mexicano y alcance de la primera venta

El país de lanzamiento ya está definido: **México**. Antes de profundizar la programación se debe escoger el tipo de restaurante prioritario y confirmar, con un contador y un abogado locales, el esquema de comprobantes, impuestos, privacidad y datos fiscales aplicable al cliente piloto. También se prepara una propuesta comercial sencilla: qué incluye la licencia, qué cubre el soporte y cómo se realiza la instalación.

| Trabajo | Entregable | Criterio para cerrar la fase |
|---|---|---|
| Elegir segmento inicial en México | Documento de alcance comercial | Existe una lista de requisitos de impuestos, comprobantes, privacidad y hardware para un solo mercado. |
| Delimitar el alcance fiscal | Mensajes comerciales, tickets y condiciones de venta | Ningún cliente entiende erróneamente que la primera versión timbra CFDI. |
| Entrevistar locales piloto | Lista priorizada de flujos diarios | Al menos tres operaciones reales confirman qué funciones son indispensables. |
| Definir oferta | Paquetes, alcance de soporte y proceso de incorporación | El cliente entiende qué compra, qué necesita aportar y cómo solicita ayuda. |

## Fase 2. Confiabilidad de datos y recuperación local

La persistencia actual (SQLite con un blob JSON `pos_state`) es apropiada para un prototipo, pero una instalación comercial necesita un modelo relacional transaccional. La aplicación debe poder reiniciarse, recuperarse después de un corte eléctrico y restaurar información sin perder ventas confirmadas.

| Trabajo | Entregable | Criterio para cerrar la fase |
|---|---|---|
| Migrar a una base de datos local | Esquema versionado y migraciones | Las órdenes, caja, inventario y auditoría conservan integridad en reinicios. |
| Implementar copias de seguridad | Respaldo programable, cifrado opcional y restauración guiada | Se puede restaurar una copia en una computadora limpia y seguir operando. |
| Añadir registro de auditoría robusto | Eventos trazables de caja, anulaciones, PINes y ajustes | Cada modificación crítica identifica usuario, hora, motivo y resultado. |
| Probar fallos operativos | Pruebas de corte de energía, reconexión y reinicio | El sistema recupera un estado consistente sin duplicar órdenes. |

## Fase 3. Flujos de restaurante y periféricos para la primera venta

Esta fase completa las tareas que más se repiten durante un turno real. Se prioriza reducir errores de caja y cocina antes de añadir reportes avanzados o funciones de marketing.

| Función | Resultado esperado |
|---|---|
| Cuentas y mesas | Dividir, transferir y cerrar cuentas; pagos parciales, mixtos, propinas, descuentos y anulaciones con autorización. La fusión de mesas queda desactivada en v1/piloto (decisión `D-01`). |
| Producción | Modificadores, notas por producto, tiempos objetivo, alertas de KDS, reimpresión y rutas por estación. |
| Inventario | Recetas, descuentos automáticos de insumos, conteos físicos, mermas y costo real por preparación. |
| Hardware | Impresión térmica de ticket, comanda y corte; apertura de cajón y configuración de impresoras por estación. |
| Delivery | Datos de cliente, zonas, asignación, estados, comprobante y conciliación con caja. |

La integración fiscal se construirá como un módulo independiente después de validar el producto operativo con el piloto. La primera versión debe distinguir claramente entre ticket operativo y comprobante fiscal, evitando confundir al restaurante o a sus clientes. Esta decisión mantiene el lanzamiento enfocado en la continuidad local de la operación.

## Fase 4. Instalación profesional, seguridad y soporte

El restaurante debe recibir una solución que pueda poner en marcha sin editar archivos ni utilizar una terminal. La experiencia de instalación debe incluir descubrimiento de red, protección de datos y herramientas de diagnóstico para soporte.

| Trabajo | Entregable | Criterio para cerrar la fase |
|---|---|---|
| Empaquetado local | Instalador para el sistema operativo elegido y arranque automático | Un técnico o cliente capacitado instala y actualiza con una guía. |
| Gestión de usuarios | PINes seguros, bloqueo temporal, caducidad de sesión y recuperación administrativa | No hay credenciales de demostración en una instalación nueva. |
| Seguridad de red | Configuración de acceso LAN, sesiones seguras y roles validados en servidor | Una estación no puede ejecutar operaciones fuera de su rol. |
| Soporte | Panel de salud, exportación de diagnóstico y manuales de operador | Los problemas comunes se identifican y resuelven con pasos repetibles. |

## Fase 5. Piloto controlado y calidad antes de vender

El piloto debe realizarse en uno o más locales reales, inicialmente con acompañamiento. La finalidad no es únicamente corregir errores técnicos: es comprobar que caja, cocina y meseros terminan el turno con menos fricción que con su sistema anterior.

| Prueba | Evidencia requerida |
|---|---|
| Turno completo | Apertura, pedidos, producción, pagos, delivery, corte y respaldo ejecutados en una jornada real. |
| Operación multiestación | Órdenes de caja y mesero aparecen en la estación correcta sin recargar la pantalla. |
| Fallos controlados | Reconexión Wi‑Fi, reinicio del servidor y recuperación de copia validados. |
| Usabilidad | Operadores nuevos completan los flujos básicos con capacitación breve. |
| Retroalimentación | Lista de incidencias clasificada en bloqueantes, importantes y mejoras futuras. |

Solo cuando no existan incidencias bloqueantes de caja, datos o comunicación en tiempo real se debe pasar a la venta general.

## Fase 6. Comercialización y módulos posteriores

La comercialización inicial debe ofrecer una ruta de instalación, capacitación, soporte y actualización. La versión en nube se diseña como una capacidad adicional, no como una sustitución prematura del servidor local.

| Línea de trabajo | Resultado esperado |
|---|---|
| Oferta comercial | Precio, contrato de soporte, proceso de alta y material de demostración que indique expresamente que CFDI no está incluido en la primera versión. |
| Operación de soporte | Base de conocimientos, respaldo de emergencia y proceso de actualización. |
| Nube opcional | Respaldo externo, consulta de reportes, usuarios por sucursal y sincronización por eventos. |
| CFDI posterior | Facturación, timbrado y factura global como módulo adicional, validado con contador y proveedor PAC antes de ofrecerlo. |
| Escalamiento | Multi-sucursal, consolidación de inventario y administración central cuando el piloto lo justifique. |

## Orden recomendado de inversión

1. Definir tipo de restaurante y pilotos en México.
2. Reemplazar la persistencia de prototipo y probar respaldo/restauración.
3. Completar caja, mesas, recetas e impresión térmica.
4. Crear instalador, seguridad de usuarios y herramientas de soporte.
5. Ejecutar el piloto y resolver incidencias bloqueantes.
6. Vender la versión local validada sin CFDI; construir facturación y nube después de estabilizar el soporte.

## Decisiones que se necesitan del negocio

Para iniciar la Fase 1 se deben confirmar el tipo de restaurante prioritario en México, los sistemas operativos que se soportarán, una o dos marcas de impresora y el contador que validará el flujo fiscal. También conviene decidir si se venderá como pago único con mantenimiento, suscripción mensual o una combinación de ambos.

## Referencias

[1] [SAT — Material de ayuda para facturar](https://www.sat.gob.mx/minisitio/Factura/emite_materialdeayudaparafactura.htm)

[2] [SAT — Lista de Proveedores Autorizados de Certificación de CFDI](https://www.sat.gob.mx/portal/public/tramites/lista-de-proveedores-autorizados-de-certificacion-de-cfdi)

[3] [Cámara de Diputados — Ley Federal de Protección de Datos Personales en Posesión de los Particulares](http://www.diputados.gob.mx/LeyesBiblio//ref/lfpdppp.htm)
***
