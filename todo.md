# Project TODO

- [x] Auditar los flujos, datos y reglas del HTML POS original para conservar los procesos esenciales.
- [x] Documentar la arquitectura de servidor local offline, comunicación Socket.io y futura sincronización en nube.
- [x] Configurar Socket.io en el servidor local y el cliente para actualizaciones en tiempo real dentro de la LAN.
- [x] Implementar autenticación local mediante PIN de cuatro dígitos y sesiones por estación.
- [x] Definir permisos para los roles Admin, Cajero, Mesero, Cocinero y Repartidor.
- [x] Construir el catálogo del POS con búsqueda, categorías, carrito, impuestos y cobro por múltiples métodos de pago.
- [x] Implementar mapas de mesas por Salón, Terraza, Barra y Bar con comandas abiertas y cierre de mesa.
- [x] Implementar Kitchen Display System para Cocina y Bar con estados Pendiente, En preparación y Listo, filtros y temporizador.
- [x] Implementar pedidos para delivery y retiro, cambios de estado y asignación de repartidores.
- [x] Implementar apertura, movimientos, cortes e historial de caja.
- [x] Implementar productos, insumos, inventario, alertas de stock y kardex.
- [x] Implementar asistencia por inicio y cierre de sesión, horas y costo laboral.
- [x] Implementar historial de ventas, métricas de ingresos, ticket promedio y utilidad aproximada.
- [x] Diseñar una interfaz clara, adaptable a tableta y móvil, apropiada para operación de restaurante.
- [x] Crear pruebas unitarias de reglas críticas y verificar tipos, compilación y flujos principales.
- [x] Preparar guía para instalar y ejecutar el servidor local sin Internet, con ruta de migración futura a nube.
- [x] Agregar historial visible de turnos cerrados y diferencias de corte en Caja.
- [x] Diferenciar artículos vendibles e insumos en el formulario de productos para mantener separado el catálogo de venta.
- [x] Diagnosticar y corregir posibles errores de ejecución, compilación o sincronización Socket.io solicitados mediante /debug.
- [x] Definir país objetivo, tipo de restaurante, requisitos fiscales y propuesta comercial inicial.
- [x] Sustituir la persistencia JSON por una base de datos local transaccional con respaldos y restauración comprobada.
- [x] Implementar instalación local guiada, arranque automático, diagnóstico de red y administración segura de usuarios.
- [x] Incorporar pagos avanzados, movimientos de mesa, recetas, consumo de insumos e impresión térmica.
- [ ] Ejecutar un piloto controlado, medir fallos operativos y ajustar el producto antes de comercializarlo.
- [x] Diseñar la sincronización opcional en nube, las sucursales y el modelo de soporte comercial.
- [x] Adaptar el plan comercial y técnico para México, incluyendo facturación, impuestos, privacidad, pagos y periféricos aplicables.
- [ ] Definir y lanzar la oferta inicial mexicana sin CFDI, conservando una ruta técnica para añadirlo como módulo posterior.
- [x] Diseñar una versión modular para taquerías, cafeterías, restaurantes con mesas y bares mediante configuración por negocio.
- [x] Empaquetar una aplicación de escritorio que inicie y supervise el servidor local, permitiendo estaciones web conectadas por LAN.
- [x] Implementar configuración inicial del negocio con perfiles Taquería, Cafetería, Restaurante y Bar.
- [x] Aplicar el perfil seleccionado a zonas, flujos y navegación visibles en las estaciones.
- [x] Añadir un panel de servidor local para mostrar estado, dirección LAN, conexión de estaciones y recomendaciones de respaldo.
- [x] Aplicar perfiles a zonas y mesas del local, además de activar o desactivar bar y cocina según el negocio.
- [x] Mostrar una dirección LAN configurable y recomendaciones de respaldo utilizables desde el panel de servidor.
- [x] Aplicar perfiles también a cocina y bar, redirigiendo productos a la estación operativa y verificándolo con pruebas.
- [x] Mostrar ruta de datos y pasos concretos de respaldo y restauración en el panel de servidor local.
- [x] Crear un contenedor Electron para Windows que inicie el servidor local y separe los datos de la carpeta de instalación.
- [ ] Probar el instalador de Windows en una computadora de caja real y validar el acceso desde una segunda estación LAN.
- [x] Migrar el almacén operativo de JSON a SQLite local con escritura transaccional y recuperación de datos heredados.
- [x] Implementar creación, listado y restauración controlada de respaldos locales desde Administración.
- [x] Invalidar sesiones y sockets activos después de una restauración, forzando autenticación real en todas las estaciones.
- [x] Probar por Socket.io que una sesión previa no puede operar después de restaurar un respaldo.
- [x] Probar la migración automática de un archivo JSON heredado hacia SQLite local.
- [x] Implementar transferencia controlada de comandas entre mesas con auditoría.
- [x] Implementar pagos mixtos o divididos sin perder trazabilidad de la venta.
- [x] Permitir combinaciones de pago mixto con efectivo, tarjeta y transferencia desde mesa y delivery.
- [x] Implementar pagos divididos por personas o pagos parciales sin perder trazabilidad por orden.
- [x] Probar cobros mixtos con transferencia y pagos divididos de extremo a extremo.
- [x] Añadir diagnóstico de direcciones LAN e inicio automático opcional en la aplicación de escritorio para Windows.
- [x] Reforzar el hash de PIN, ocultar credenciales de demostración y limitar intentos de acceso local.
- [x] Implementar un primer arranque que obligue a configurar PIN de administrador y personal antes de operar.
- [x] Eliminar el uso operativo de PINes de demostración predecibles en instalaciones nuevas.
- [x] Probar que una instalación nueva no permite iniciar operación hasta completar la configuración segura.
- [x] Bloquear órdenes, cobros, caja e inventario hasta completar la activación inicial, incluso para el administrador.
- [x] Exigir el alta de personal mínimo o declarar explícitamente la activación administrada antes de habilitar la operación.
- [x] Eliminar el PIN alterno predecible fuera de Electron y probar el bloqueo operativo de primer arranque por Socket.io.
- [x] Probar por Socket.io que una instalación nueva rechaza órdenes, caja y cobros antes de completar la activación segura.
- [x] Probar por Socket.io que el cobro de mesa y delivery se bloquea antes de completar la activación segura.
- [x] Preparar guion de piloto, criterios de aceptación y oferta inicial mexicana sin CFDI.
- [x] Añadir ticket operativo imprimible y marcado como no fiscal para caja y delivery.
- [x] Añadir acceso directo a ticket operativo desde Caja y Delivery, además de Reportes.
- [x] Validar que una venta de delivery pueda imprimir su ticket no fiscal desde su propio módulo.
- [x] Definir recetas por producto y consumo automático de insumos al vender.
- [x] Evitar que estaciones sin autenticar reciban datos operativos por Socket.io y comprobarlo con pruebas.

<!-- Plan de acción 2026: docs/plan-accion-2026.md -->

## Fase 1 — Correcciones críticas (bloquea el piloto)

<!-- Detalle en docs/plan-correcciones-ocr.md (hallazgos OCR commit befdaec) -->
- [x] A1: Escapar todo el HTML dinámico del ticket imprimible (XSS por nombre de producto/nota).
- [x] A2: Preservar payload corrupto en cuarentena antes de resembrar (initialize destruye estado).
- [x] A3: Restaurar stock de productos e insumos al cancelar una comanda, con movimiento de inventario y auditoría.
- [ ] Probar por Socket.io que una comanda cancelada devuelve exactamente el stock consumido.
- [x] B1: Sal aleatoria por empleado en el hash scrypt del PIN, migrando formatos viejos en el login.
- [x] B2: Contar PINes legacy restantes y eliminar el código legacy cuando lleguen a cero.
- [x] B3: Borrar el archivo de activación con el PIN inicial tras completar la configuración en Electron.
- [x] B4: Rate limit de PIN por estación (socket) en vez de solo por IP, con capa secundaria por IP.
- [x] C1: Corregir el fallback de impuesto del cliente (0.1 vs 0.16) y no mostrar totales sin estado.
- [x] C2: Re-autenticar automáticamente la estación al reconectarse el socket.
- [x] C3: Acotar las ventas del corte de caja por turno y definir política de ventas fuera de turno.
- [x] C4: Mostrar diálogo claro de instalación dañada si falta dist en Electron.
- [x] Decidir y documentar el runtime de SQLite (Node 24 con node:sqlite estable, o better-sqlite3).
- [x] Eliminar lastre de la plantilla: _core no usado, componentes Manus, dependencias no usadas, dist/, data/*.db y *.bak del árbol.
- [x] Verificar build, instalador NSIS y pruebas en verde después de la limpieza.

## Fase 2 — Núcleo de dominio y eventos

- [ ] Mover todos los tipos compartidos a shared/ y eliminar la duplicación cliente/servidor.
- [ ] Migrar el blob JSON de SQLite a tablas relacionales reales usando el esquema drizzle existente.
- [ ] Migración automática sin pérdida desde bases v1 (blob) al nuevo esquema, incluidos respaldos.
- [ ] Implementar log de eventos append-only con eventId, commandId (idempotencia), deviceId y actor.
- [ ] Probar que el replay del mismo commandId no duplica efectos financieros.
- [ ] Reemplazar la difusión de estado completo por eventos incrementales y snapshot bajo demanda al reconectar.
- [ ] Convertir el manejo de dinero a centavos enteros con formateo solo en presentación.
- [ ] Modularizar la UI dividiendo Home.tsx en vistas independientes (pos, mesas, kds, delivery, caja, admin).

## Fase 3 — Endurecimiento operativo

- [ ] Hacer idempotentes los acknowledgements del KDS con marca de agua de secuencia por pantalla.
- [ ] Probar que un KDS que se reconecta no duplica ni pierde tickets.
- [ ] Implementar impresión en papel como fallback cuando una pantalla de cocina cae.
- [ ] Separar el estado de pago en máquina de estados propia (pending, authorized, captured, queued, unknown).
- [ ] Documentar y probar la recuperación ante corte de energía durante escritura (WAL y respaldo automático al cierre).
- [ ] Añadir expiración y rotación de sesiones por jornada, y HTTPS local opcional con certificado autogenerado.
- [ ] Ejecutar la batería de aceptación estilo Toast/Square: corte de WAN, muerte del gateway, replay duplicado y deriva de reloj.

## Fase 5 — Pagos como adaptador (post-piloto)

- [ ] Definir interfaz PaymentAdapter neutra con registro de capacidades por proveedor.
- [ ] Integrar una terminal certificada en línea (BBVA TPV o Stripe Terminal) como primer adaptador.
- [ ] Evaluar softPOS / Tap to Phone como canal opcional para meseros (solo contactless).
- [ ] Implementar cola offline de pagos solo con controles de exposición: monto máximo, edad de cola y tope por dispositivo.
- [ ] Garantizar que ningún dato de tarjeta entre al log de eventos, la base o los respaldos.

## Fase 6 — Fiscal México como módulo (post-piloto)

- [ ] Crear trabajo de fiscalización separado del cierre de cuenta con ciclo pendiente, rechazado, certificado y cancelado.
- [ ] Imprimir ticket provisional que declare factura pendiente cuando el PAC no responda.
- [ ] Versionar y validar datos CFDI (versión, RFC, código postal fiscal del receptor) antes del envío.
- [ ] Separar los flujos de ticket de consumidor y factura solicitada por el cliente.

## Fase 7 — Nube e IA (último)

- [ ] Implementar outbox hacia nube para respaldo remoto, consulta a distancia y consolidación de sucursales.
- [ ] Construir capa semántica sobre el log de eventos para analítica y asistente de preguntas (ventas, labor, menú).
- [ ] Garantizar que la IA recomienda pero nunca muta dinero, impuestos ni inventario sin aprobación humana.
