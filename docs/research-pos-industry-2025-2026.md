# Investigación: El mundo POS internacional 2025–2026

> **HISTÓRICO / NO NORMATIVO.** Investigación de contexto; no define arquitectura ni reglas de implementación.

> Documento de referencia generado por investigación profunda en fuentes online (agosto 2026).
> Contiene únicamente información de mercado, tecnología, jugadores, pagos, seguridad y fiscalidad.
> Fuentes citadas al final. Cifras de empresas son reportes de los propios emisores, no estimaciones independientes.

---

## 1. Panorama general del mercado

El mercado POS internacional 2025–2026 se está reorganizando en torno a tres modelos de negocio que se superponen:

1. **Suite vertical de restaurante** — un solo proveedor cubre POS, pagos, inventory, nómina, reservaciones, hardware y IA (Toast es el arquetipo).
2. **Plataforma de comercio liderada por el procesador** — el adquirente extiende su relación de pagos hacia software de pedidos, lealtad, kioscos y multi-sucursal (Clover/Fiserv, BBVA y bancos en LatAm).
3. **Infraestructura de pagos API-first** — proveedores que exponen terminales, SDKs y capacidades de pago que otros integran (Stripe, Adyen).

La consolidación aceleró en 2025: **Fiserv adquirió CardFree el 4 de septiembre de 2025** para integrar capacidades de drive-through, kiosco, sub-inventario e integraciones de terceros en Clover y Commerce Hub, con el objetivo declarado de atender cadenas multi-sucursal más grandes. La lección económica: la relación de pago es el canal de distribución para software operativo completo.

### Indicadores clave reportados (Q1 2026)

| Indicador (Toast, autorreportado) | Valor |
|---|---|
| Locaciones activas | 171,000 |
| Crecimiento de locaciones YoY | 22% |
| Locaciones netas añadidas Q1 2026 | 7,000 |
| GPV trimestral (volumen procesado) | USD 51 mil millones |
| Crecimiento SaaS ARR | 27% |
| Crecimiento payments ARR | 24% |
| Locaciones activas semanales usando Toast IQ (IA) | 40,000 |

---

## 2. Arquitectura: nube, LAN-first y edge

El debate "nube vs. offline" quedó superado. La pregunta actual es **dónde es autoritativo cada hecho de negocio** y cómo se vuelve visible cada falla.

### Tres patrones de arquitectura en el mercado

| Patrón | Comportamiento local | Comportamiento en nube | Modo de falla principal |
|---|---|---|---|
| Nube autoritativa | Clientes ligeros requieren WAN para casi todo | Fuente única de verdad | Una caída de internet se convierte en caída operativa |
| LAN autoritativa | Base de datos y bus de eventos locales poseen el sitio activo | Subida posterior | Falla del gateway local o split-brain |
| Híbrido event-sourced | El sitio local confirma eventos; la nube reconcilia y distribuye | Proyecciones globales, políticas, analítica | Eventos duplicados, en conflicto o tardíos |

### La señal más importante: Toast adopta el "local hub"

Toast — el líder del segmento restaurante — documentó un modelo de **sincronización local**: un dispositivo designado actúa como *hub* con el que se comunican los demás dispositivos Toast sobre la **red local del restaurante, incluso cuando internet o el servicio en nube no están disponibles**. No es una página web cacheada: es un rol de coordinación local que posee descubrimiento de dispositivos, salud del sistema, secuenciación de eventos y entrega diferida hacia la nube (*outbox*).

### El modo offline no es un interruptor binario

La evidencia de Square y Stripe muestra que "offline" es una familia de capacidades:

- **Square**: los pagos offline se procesan tras reconexión dentro de 24 horas y como máximo 72; después fallan. La aceptación offline tiene fecha de vencimiento por política del procesador.
- **Stripe Terminal**: los pagos se almacenan en el dispositivo POS y el SDK los reenvía automáticamente al regresar la conectividad.
- **Adyen** documenta pagos offline para punto de venta con políticas propias por procesador y país.

Se distinguen cuatro modos operativos en la práctica de la industria: **en línea**, **LAN degradada** (gateway disponible, nube ausente), **WAN fuera de línea** (pedidos y caja continúan bajo política local) y **pago restringido** (la tarjeta solo se acepta dentro de un sobre de tiempo, monto y riesgo definido por el procesador).

---

## 3. Operación de restaurante: KDS, QR, handhelds y servicio multi-zona

### Superficies de pedido como clientes de un mismo modelo

| Superficie | Función principal | Estado compartido requerido | Comportamiento LAN | Fallback |
|---|---|---|---|---|
| POS de mostrador | Crear y cobrar cuentas | Menú, modificadores, descuentos, tender | Operación local completa | Efectivo y ticket impreso |
| Handheld | Captura en mesa y entrega de pago | Mesa, asiento, tiempo, cuenta, identidad del staff | Escrituras locales con ack rápido | Encolar localmente; estado de pago explícito |
| QR / web móvil | Auto-pedido y auto-pago del comensal | Versión de menú, mesa/zona, sesión de comensal, cuenta | Endpoint local o relay resiliente | Detener pedidos nuevos o reintento controlado, nunca duplicar |
| Kiosco | Pedido en mostrador dirigido por el comensal | Menú, disponibilidad, tender, número de entrega | Menú local y confirmación de pedido | Toma por cajero o modo mantenimiento |
| KDS e impresora | Preparar y acusar trabajo | Ticket, estación, tiempo, fire time, completado | Suscripción local y acks duraderos | Impresora o tablero de expo |

**Square for Restaurants** cubre explícitamente flujos en línea, offline, tableside, QR y cuentas abiertas con un solo producto; su **KDS es Android** y reemplaza tickets de papel o impresoras de cocina, con tarificación publicada por pantalla (desde USD $20/mes por pantalla en la página citada). **Square Handheld** añade cámara y lector de código de barras para pedido, pago e inventario portátil.

### Máquina de estados del pedido/check

La práctica consolidada es distinguir estados como `draft`, `submitted`, `accepted`, `routed`, `in_progress`, `ready`, `served`/`picked_up`, `voided`, `refunded`, `closed`. Un ticket puede dividirse por estación y por tiempo sin dividir la cuenta financiera. Los cambios de menú requieren una **referencia inmutable a la versión de menú** en cada línea de pedido. Los acks del KDS deben ser idempotentes (una pantalla que se reconecta puede reproducir el último mensaje). Fire times, tiempos prometidos y bump son eventos, no campos mutables de pantalla.

### El papel sigue vivo como ruta de resiliencia

Aunque el KDS digital reemplaza el papel en operación normal, la industria trata la **impresión como camino de resiliencia**, no como función obsoleta: el KDS debe mostrar la última secuencia de ticket confirmada, salud del reloj local, estado de conexión y el motivo por el que un ticket está ausente.

### Disciplina de QR

Una sesión QR referencia una mesa/zona local, una versión firmada de menú y un token de sesión corto. Cada alta, modificador, cancelación e intención de pago lleva una **llave de idempotencia**. Si el comensal está fuera de la red del local, el fallback seguro es detener pedidos nuevos o marcarlos claramente como pendientes — nunca duplicar pedidos remotos.

---

## 4. Pagos y softPOS: la terminal se vuelve software

### El auge de Tap to Phone

- **Visa** describe Tap to Phone como aceptación contactless por software en teléfonos o tablets Android actuales, sin hardware adicional.
- **Mastercard** posiciona Tap on Phone para pequeños y micro comercios que necesitan aceptación flexible y de bajo costo.
- **Adyen** y **Stripe** (Tap to Pay) ofrecen aceptación contactless en dispositivos compatibles integrada a sus plataformas.

### Los cuatro enfoques de aceptación

| Enfoque | Mejor uso | Fortaleza | Limitación |
|---|---|---|---|
| Terminal certificada dedicada | Mostrador, pago en mesa, PIN, alto volumen | EMV/contactless maduro y controles operativos | Inventario de hardware y dependencia del proveedor |
| Lector semi-integrado | POS móvil y tableside | El POS controla el monto; el lector maneja los datos de tarjeta | Bluetooth, USB, emparejamiento y firmware |
| Tap to Phone / softPOS | Aceptación móvil de bajo costo y staff itinerante | Sin lector adicional para contactless | Solo contactless; certificación por dispositivo/OS/país |
| Offline gestionado por el proveedor | Cortes breves de WAN | El servicio continúa dentro de la política del procesador | Autorización diferida, ventana de expiración, riesgo de duplicado y contracargo |

### Reglas de implementación que la industria está estandarizando

1. **Estado de pago separado del estado de orden**: `payment_intent_created`, `presented`, `approved_pending_upload`, `authorized`, `captured`, `declined`, `reversed`, `refunded`, `unknown` no son intercambiables.
2. **Estado de recibo visible**: el staff debe saber si un pago está aprobado, en cola o desconocido antes de retirarse de la mesa.
3. **Tokens y referencias del procesador**: nunca PAN ni datos de autenticación en logs, colas o respaldos.
4. **Elegibilidad offline por política**: procesador, país, dispositivo, método, monto máximo, exposición acumulada, edad de la cola, rol del staff y salud de conectividad.
5. **Prueba de reversiones y replay duplicado bajo pérdida de energía**: la falla de pago más peligrosa no es el rechazo visible, sino una orden que parece cobrada cuando el proveedor nunca recibió una autorización válida.

---

## 5. Jugadores principales, consolidación y modelos de precio

| Jugador | Posición (basada en evidencia) | Forma de integración y pago | Precio / modelo reportado |
|---|---|---|---|
| **Toast** | Plataforma restaurante: POS, operaciones, pagos, fintech, hardware, IA | Flujo vertical profundo; dirección de sincronización local (local hub) | Página de precios arranca en **$0/mes** con planes flexibles, kits de hardware, procesamiento y paquetes de nómina (EE.UU.) |
| **Square / Block** | Restaurante: en línea, offline, tableside, QR, cuentas abiertas; KDS y handheld propios | Superficie amplia de canales | Reino Unido: Restaurants Plus reportado en **GBP 69 por locación**; varia por país y plan — no generalizable |
| **Lightspeed** | POS y pagos unificados (O-Series / L-Series) | Comercio unificado software + pagos | Suscripción + ingresos por transacción; precio comparable de restaurante no establecido en la evidencia |
| **Clover / Fiserv** | Ecosistema POS liderado por procesador; adquirió CardFree (sept. 2025) para kiosco, drive-through, lealtad y multi-locación | Pagos + ordering + lealtad empaquetados | Comparativa actual: planes restaurante ~**USD 135–354/mes** y procesamiento ~**2.3%–3.5% + $0.10**, con variación por revendedor |
| **Adyen** | Plataforma que combina gateway, procesador y adquirente en un sistema | Infraestructura de pagos + Tap to Pay en dispositivo compatible | Economía transaccional empresarial; cotización por país |
| **Stripe** | Terminal y Tap to Pay integran pagos en línea y en persona | SDK / lector / móvil con cola offline gestionada por el proveedor | Económica transaccional y por dispositivo; varía por país y método |

### Precio como costo total de propiedad (TCO)

La tendencia de compra 2025–2026 es evaluar **TCO**, no solo la mensualidad SaaS: compra o arriendo de hardware, procesamiento de pagos, tarifas por pantalla de KDS, módulos de nómina, soporte, instalación, duración de contrato, términos de cancelación, exposición a contracargos, tarifas de proveedor fiscal, exportación de datos y controles de riesgo offline. Los términos del revendedor (caso Clover) pueden cambiar materialmente el precio de lista.

### Hardware 2025–2026: dispositivos distribuidos, no una terminal universal

| Capa | Elección de diseño en el mercado | Requisito típico | Reemplazo / fallback |
|---|---|---|---|
| Terminal POS | Fija, durable, sanitizable | Caché local, heartbeat, actualizaciones firmadas | Segunda terminal o procedimiento de cajero |
| Handheld | Tipo teléfono con batería o unidad integrada | Escrituras locales rápidas y estado de pago explícito | Base de carga, unidad de respaldo, flujo de efectivo |
| Lector de pago | EMV/contactless certificada o softPOS | Sin PAN en la base del POS; salud de emparejamiento y firmware | Lector certificado alterno |
| KDS | Pantalla Android o display calificado | Suscripción local durable y marca de agua de secuencia | Impresora de cocina y tablero de expo |
| Gateway | Appliance pequeño cableado con almacenamiento y UPS | Base de datos local, bus de eventos, respaldo, outbox cifrado a nube | Nodo secundario y recuperación controlada |

---

## 6. Inteligencia artificial: asesora antes que automatizadora

- **Toast IQ** (lanzado octubre 2025, incluido sin costo adicional): los operadores lo usan para preguntas de ventas, labor, menú, comensales y crecimiento. Reporte de Toast: **26% de las conversaciones sobre optimización de menú** y **13% sobre costos y eficiencia de labor**; 40,000 locaciones activas semanales.
- **Lightspeed** presenta IA para preguntar y obtener insights, con pronóstico de demanda de inventario y reportes de ventas en tiempo real.
- **Square** muestra ejemplos de recomendaciones generadas: pronóstico de ventas 15% por encima del promedio de día entre semana, un artículo que aportó 22.4% del ingreso en cuatro semanas, ahorro potencial de 14 horas de labor por semana. Son ejemplos de marketing, no resultados verificados de forma independiente.

**Consenso emergente**: la IA pertenece *encima* de un modelo de eventos confiable, con capa semántica gobernada (ventas por versión de menú, voids, comps, reembolsos, tiempos de preparación, checadas de labor, movimientos de stock, atribución por canal). Cada respuesta debe mostrar ventana de tiempo, filtros, registros fuente, frescura y confianza. La IA puede recomendar, pero no debe alterar silenciosamente tasas de impuesto, montos de pago, documentos fiscales ni inventario — las mutaciones críticas permanecen deterministas y con aprobación humana.

---

## 7. Seguridad y cumplimiento: PCI DSS 4.0.1

- El **PCI Security Standards Council** comunicó que PCI DSS v4.x introdujo **64 requisitos nuevos**, de los cuales **51 con fecha futura entraron en vigencia el 31 de marzo de 2025**.
- El estándar **P2PE** del PCI SSC define requisitos de seguridad para soluciones que protegen datos de cuenta mediante cifrado de extremo a extremo; reduce el alcance pero no exime automáticamente al comercio de sus responsabilidades — la validación exacta depende del adquirente y de un QSA.

### Áreas de control y pruebas esperadas en 2025–2026

| Área | Requisito mínimo observado | Prueba específica offline |
|---|---|---|
| Datos de tarjeta | Terminal/SDK certificado o P2PE; guardar tokens, nunca PAN | Inspeccionar logs, crashes, respaldos y bundles de soporte en busca de datos de tarjeta |
| Red | Separar redes de pago, gateway, cocina y comensal; autenticar cada dispositivo | Cortar WAN y probar escrituras no autorizadas peer-to-peer |
| Confianza de dispositivo | MDM, configuración segura, releases firmados, identidad única, rotación de llaves | Revocar un handheld robado y verificar que no reconecta |
| Almacenamiento local | Cifrar bases y colas operativas; retención mínima | Ciclo de energía durante una escritura; verificar que no hay evento corrupto ni duplicado |
| Acceso | Acciones por rol, aprobación para reembolsos/voids, mínimo privilegio, auditoría | Reproducir un reembolso offline y verificar actor, motivo e idempotencia |
| Monitoreo | Alertas por edad de cola, estado de pago desconocido, deriva de reloj, sync fallido | Recuperar tras una interrupción larga y reconciliar cada evento local |

**Patrón de la cola de pago offline**: límites de edad de cola, exposición acumulada y tope por dispositivo; referencias cifradas ligadas a sitio y dispositivo (no copiables a otro equipo); reconciliación por referencia de transacción del proveedor y llave de idempotencia; resultados `approved`, `declined`, `expired`, `duplicate`, `unknown` visibles al staff; bitácora de auditoría separada para voids, comps, descuentos, reembolsos, overrides de precio, reintentos fiscales y acciones de administrador.

---

## 8. LatAm y México: fiscalización y pagos locales

LatAm **no es un mercado fiscal único**. Cada país tiene su régimen de documentos electrónicos:

| Mercado | Señal de fuente oficial | Consecuencia observada en el mercado |
|---|---|---|
| **México** | Material del SAT incluye el código postal fiscal del receptor en datos de factura y refiere el Art. 29-A del CFF | Datos fiscales versionados, validación del perfil del receptor, ticket provisional separado de factura certificada (CFDI) |
| **Brasil** | Manual oficial NFC-e guía al contribuyente en elegir/desarrollar un sistema emisor | Conector con conciencia de estado/configuración y estados de contingencia explícitos |
| **Colombia** | DIAN admite un documento electrónico equivalente con requisitos técnicos comunes y específicos | Modelar el tipo de documento como capacidad, no como clase universal de factura |
| **Chile** | El SII provee sistema de inscripción y emisión de boletas electrónicas | Ciclo de vida de recibo local y transmisión/reintento específico del proveedor |

### México en detalle

- **Dos dependencias externas**: la autorización de tarjeta pasa por el banco/PSP elegido (p. ej. BBVA México describe su terminal TPV para pagos con débito y crédito) y la certificación fiscal por el proveedor autorizado (PAC). No comparten un mismo estado en línea y no deben asumirse como uno.
- **Separación ticket vs. factura**: el ticket de consumidor y la factura electrónica solicitada por el cliente tienen datos y recorridos distintos; el cobro de datos de facturación se hace por flujo controlado, no por edición libre después de certificar.
- **Ciclo del trabajo de fiscalización**: persistir solicitud, respuesta, UUID fiscal o equivalente, XML o documento estructurado, metadatos de representación, marcas de tiempo, estado de cancelación y códigos de error. El cierre local de la cuenta **no** implica certificación fiscal: la cuenta se cierra localmente y la fiscalización es un trabajo separado con sus propios estados (pendiente, rechazado, certificado, cancelado). Si el servicio externo no está disponible, el recibo impreso puede declarar que la factura está pendiente de certificación.

---

## 9. Tendencias transversales 2025–2026 (síntesis)

1. **La operación local es el plano primario; la nube es capa de control y analítica** — validado por el local hub de Toast y las colas offline acotadas de Square/Stripe/Adyen.
2. **El pago se separa de la orden** como máquina de estados propia, con cola offline por política y reconciliación por idempotencia.
3. **La terminal se vuelve software** (softPOS/Tap to Phone) pero no elimina a la terminal certificada.
4. **Consolidación vertical** (Fiserv-CardFree, suites de Toast): el proveedor que facilita el despliegue acumula más capas; la contramedida de mercado es portabilidad de datos y APIs neutrales al proveedor.
5. **IA de recomendación con gobernanza** (Toast IQ, Lightspeed): demanda real concentrada en menú y labor; respuestas explicables, mutaciones monetarias deterministas.
6. **PCI DSS 4.0.1 plenamente vigente** (desde marzo 2025): identidad de dispositivo, cifrado local, firmas y evidencia auditable dejan de ser opcionales.
7. **Fiscalización por adaptador nacional** (CFDI, NFC-e, DIAN, SII): el núcleo del POS no debe contener reglas de país.
8. **Precio evaluado como TCO** y competencia por confiabilidad local, no por conteo de funciones.

---

## Fuentes

1. Stripe Terminal — https://stripe.com/terminal
2. Stripe Tap to Pay — https://stripe.com/terminal/tap-to-pay
3. Square Kitchen Display System (KDS) — https://squareup.com/us/en/point-of-sale/restaurants/kitchen-display-system
4. Toast Restaurant POS — https://pos.toasttab.com/restaurant-pos
5. Oracle MICROS Simphony POS — https://www.oracle.com/hospitality/products/hotel-point-of-sale-system/
6. Toast — Offline mode overview (Platform guide) — https://doc.toasttab.com/doc/platformguide/adminOfflineModeOverview.html
7. Square for Restaurants — https://squareup.com/us/en/restaurants
8. Square — Process offline payments — https://squareup.com/help/us/en/article/7777/process-card-payments-with-offline-mode
9. Stripe Reader M2 — https://stripe.com/terminal/m2
10. Adyen — Accept offline payments — https://docs.adyen.com/point-of-sale/offline-payment
11. Adyen — Ecommerce payment processing — https://www.adyen.com/knowledge-hub/ecommerce-payment-processing
12. Adyen — Tap to Pay — https://www.adyen.com/en_GB/knowledge-hub/tap-to-pay
13. Lightspeed Restaurant POS (O-Series) — https://o-series-support.lightspeedhq.com/hc/en-us
14. Stripe — Operate offline overview — https://docs.stripe.com/terminal/features/operate-offline/overview
15. Visa — Tap — https://www.visa.com/en-us/solutions/tap
16. Lightspeed Restaurant (L-Series) — https://resto-support.lightspeedhq.com/hc/en-us
17. Stripe — Configure offline mode — https://docs.stripe.com/terminal/fleet/offline-mode
18. Stripe Reader M2 docs — https://docs.stripe.com/terminal/readers/stripe-m2
19. Visa — Tap to Phone press release — https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.17361.html
20. Mastercard — Tap on Phone — https://www.mastercard.com/gateway/payment-solutions/accept-payments/tap-on-phone.html
21. Square Retail pricing — https://squareup.com/us/en/point-of-sale/retail/pricing
22. SII Chile — Boleta de Honorarios Electrónica — https://www.sii.cl/servicios_online/1040-.html
23. Lightspeed corporate — https://www.lightspeedhq.com/
24. Square Restaurants pricing — https://squareup.com/us/en/point-of-sale/restaurants/pricing
25. SII Chile — Boleta electrónica — https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_6566.htm
26. Toast Q4/FY2024 results — https://pos.toasttab.com/news/toast-announces-fourth-quarter-and-full-year-2024-financial-results
27. Square Restaurants — https://squareup.com/us/en/point-of-sale/restaurants
28. PCI SSC — Standards — https://www.pcisecuritystandards.org/standards
29. Toast Investor Relations — https://investors.toasttab.com/overview/default.aspx
30. SII Chile — Guía inscripción boletas electrónicas — https://www.sii.cl/servicios_online/guia_inscripcion_be.pdf
31. Square UK pricing — https://squareup.com/gb/en/point-of-sale/restaurants/pricing
32. Square Handheld — https://squareup.com/us/en/hardware/handheld
33. Brasil — Manual NF-e — http://moc.sped.fazenda.pr.gov.br/
34. Colombia DIAN — Documento Equivalente Electrónico — https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/documento-equivalente-electronico
35. BBVA México — Ficha Terminal Punto deVenta — https://www.bbva.mx/content/dam/public-web/mexico/documents/empresas/cobros-y-pagos/TCR_21.5X28_FichaTerminalPuntodeVenta_V4.pdf
36. BBVA México — Terminal Punto de Venta — https://www.bbva.mx/empresas/productos/medios-de-cobro/terminal-punto-de-venta.html
37. Lightspeed — Why invest — https://investors.lightspeedhq.com/English/overview/why-invest/default.aspx
38. SAT — Guía CFDI global 3.3 — https://www.sat.gob.mx/
39. SAT — Requisitos de facturas — https://www.sat.gob.mx/minisitio/Factura/solicita_requisitos.htm
40. PCI SSC Blog — Future-dated requirements PCI DSS v4.x — https://blog.pcisecuritystandards.org/now-is-the-time-for-organizations-to-adopt-the-future-dated-requirements-of-pci-dss-v4-x
41. SII Chile — Sistema emisión boletas electrónicas — https://www.sii.cl/servicios_online/3532-3810.html
42. DIAN — ABC Factura Electrónica — https://www.dian.gov.co/impuestos/factura-electronica/Documents/Abece-FE-Facturador.pdf
43. Toast — Quarterly results — https://investors.toasttab.com/financials/quarterly-results/default.aspx
44. PCI SSC Blog — PCI DSS v4.0.1 — https://blog.pcisecuritystandards.org/just-published-pci-dss-v4-0-1
45. Toast — Hardware — https://pos.toasttab.com/hardware
46. Toast — Pricing — https://pos.toasttab.com/pricing
47. Fiserv — CardFree acquisition — https://investors.fiserv.com/news-releases/news-release-details/fiserv-expands-clover-offerings-hospitality-cardfree-acquisition
48. Brasil — Manual de Orientação NFC-e — https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=ndIjl+iEFdE=
49. Toast POS — Toast IQ — https://pos.toasttab.com/
50. Toast — Toast IQ restaurant trends report — https://pos.toasttab.com/news/toast-iq-restaurant-trends-report-ai-assistant
51. Toast — Q1 2026 Restaurant Trends Report — https://pos.toasttab.com/blog/data/q1-2026-restaurant-ai-pos-trends
52. Toast — Q1 2026 Prepared Remarks — https://investors.toasttab.com/files/doc_financials/2026/q1/TOST-1Q26-Prepared-Remarks.pdf
53. BBVA México — TPV PyME — https://www.bbva.mx/empresas/productos/medios-de-cobro/terminal-punto-de-venta-tpv.html
54. GoTab — Clover vs GoTab comparison — https://gotab.com/compare/clover-vs-gotab
