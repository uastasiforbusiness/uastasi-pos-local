# The LAN-First Restaurant POS Blueprint for 2025-2026

## Executive Summary

- **Local Resilience**: Toast is moving toward local synchronization in which a designated local hub connects devices on the restaurant LAN, including when the internet or cloud service is unavailable [6] -> make a site-local operational plane the product's primary runtime, with cloud synchronization as an asynchronous control and analytics layer.
- **Offline Is Two Problems**: Square says offline payments process after reconnection within 24 hours and no later than 72 hours [8], while Stripe stores payments on the POS device and forwards them when connectivity returns [17] -> implement separate order-sync and payment-risk policies; never equate "the order saved" with "the card was authorized."
- **One Restaurant State Machine**: Square supports online, offline, tableside, QR and open-tab flows [7], while Toast's suite spans POS, online ordering, inventory, food cost, reporting, reservations, payroll and scheduling [4] -> build one canonical check/order/event model and expose channels as clients of it.
- **Kitchen Orchestration**: Square KDS is Android-operated and replaces paper tickets or kitchen printers with digital tickets [3] -> make station routing, ticket state, prep timing, printer fallback and idempotent acknowledgements core capabilities, not add-ons.
- **Payments Are Becoming Software**: Visa describes Tap to Phone as turning current-generation Android phones or tablets into contactless software POS devices [19]; Mastercard positions Tap on Phone for flexible, low-cost acceptance without extra hardware [15], and Adyen describes contactless acceptance on a compatible device [12] -> support softPOS as an adapter, but retain certified readers and dedicated terminals for PIN, fallback and high-volume service.
- **Vertical Integration Is Winning Enterprise Attention**: Toast reported **171,000 live locations**, **22%** year-over-year location growth, **$51 billion** GPV and **40,000** weekly active Toast IQ locations in Q1 2026 [52] -> compete on reliability and extensibility rather than attempting to copy every suite module on day one.
- **Consolidation Extends the Workflow**: Fiserv acquired CardFree on September 4, 2025 and planned to integrate drive-through, kiosk, sub-inventory and third-party integration capabilities into Clover and Commerce Hub [47] -> expect POS vendors to absorb ordering, loyalty, payments and financial services; protect customers with portable data and provider-neutral APIs.
- **AI Should Advise Before It Automates**: Toast reports that operators used Toast IQ for sales, labor, menus, guests and growth questions, with **26%** of conversations about menu optimization and **13%** about labor costs and efficiencies [50] -> ship explainable recommendations with source data, confidence and human approval; keep payment, fiscal and inventory mutations deterministic.
- **Compliance Must Shape the Architecture**: PCI SSC reported **64** new PCI DSS requirements, of which **51** were future-dated to become effective on **March 31, 2025** [40], and describes P2PE as protecting account data through encryption [28] -> minimize card-data scope through certified payment components, segmentation, strong device identity, signed updates and audit-ready evidence.
- **Localization Is a Product Boundary**: SAT evidence explicitly identifies the recipient's fiscal postal code in the invoice data [39], while official material for Brazil, Colombia and Chile points to distinct NFC-e, electronic-equivalent and electronic-boleta regimes [48][34][30] -> use versioned fiscal adapters and never bury country rules inside the global order model.

## Cloud, LAN-First and Edge Architecture for Restaurant Reliability

A restaurant POS has two different consistency domains. The first is the site: an order must reach the right kitchen station, remain visible to staff, and close a check even when the WAN fails. The second is the enterprise: configuration, reporting, menus, loyalty, remote support and multi-site analytics benefit from a cloud service. A cloud-only design optimizes central visibility but makes service quality depend on the WAN. A local-only design preserves service but weakens centralized control and creates difficult multi-site reporting.

| Architecture pattern | Local behavior | Cloud behavior | Main failure mode | Roadmap judgment |
|---|---|---|---|---|
| Cloud authoritative | Thin clients require WAN for most state | Single source of truth | WAN outage becomes an operating outage | Reject for the transaction and kitchen path |
| LAN authoritative | Local database and event bus own the active site | Uploads after the fact | Local gateway failure or split-brain | Strong base for one site, with redundancy required |
| Hybrid event-sourced | Local site commits events; cloud reconciles and distributes | Global projections, policy and analytics | Duplicate, conflicting or late events | Recommended: explicit ownership per aggregate |

Toast's local-sync documentation is a useful market signal: the local hub is a designated device through which other Toast devices communicate on the local network [6]. That is more than a cached web page. It is a local coordination role. The implication is that a serious restaurant product needs a gateway or elected leader that owns service discovery, local state, device health, event sequencing and cloud outbox delivery.

The recommended architecture is a site gateway with an embedded transactional database and append-only operational event log. POS terminals, handhelds, QR sessions, kiosks, KDS screens and printers connect to it over an authenticated LAN protocol. Each command carries a globally unique command ID, device ID, site ID, local sequence, actor and wall-clock timestamp. The gateway applies a deterministic transition, emits one or more events, and returns an idempotent result. Cloud sync consumes the outbox and builds read models for reporting, configuration and AI.

Use aggregate ownership to avoid ambiguous conflict resolution. The active site owns an open check, its payments, kitchen tickets and local inventory reservations. The cloud owns centrally distributed menu versions, user policy and cross-site reporting. Configuration changes need an effective version and activation time; operational events need immutable IDs. On reconnection, replay must be safe, ordered where order matters, and observable when a conflict is quarantined instead of silently overwritten.

### Case study: Toast, Square and Stripe separate different kinds of offline

Toast demonstrates local operational coordination. Square demonstrates a bounded payment queue: offline payments are not simply permanent local transactions, because the device must reconnect within a stated window for processing [8]. Stripe demonstrates a similar provider-managed model: the POS stores payments locally and the SDK forwards them automatically after connectivity is restored [17]. These examples reveal that "offline mode" is a family of capabilities, not a binary switch.

For the roadmap, define four modes explicitly: online, LAN-degraded, WAN-offline, and payment-restricted. In LAN-degraded mode, the gateway remains available and remote cloud functions disappear. In WAN-offline mode, orders, checks, kitchen routing and cash can continue under local policy. Card acceptance is enabled only when the selected processor supports it and only within a time, value and device-risk envelope. If the gateway itself fails, a second local node or controlled recovery mode is necessary; otherwise the product has only moved the single point of failure from the cloud to one appliance.

## Restaurant Operations: KDS, QR, Handhelds and Multi-Zone Service

Restaurant service is not a collection of independent screens. It is a flow from menu availability to order capture, pricing, routing, preparation, fulfillment, payment, receipt and reconciliation. QR ordering, handhelds and kiosks change who initiates the order, but they should not create different tax, modifier, discount or kitchen semantics.

| Surface | Primary job | Required shared state | LAN-first behavior | Failure fallback |
|---|---|---|---|---|
| Counter POS | Create and settle checks | Menu, modifiers, discounts, tenders | Full local operation | Cash and printed receipt |
| Handheld | Tableside capture and payment handoff | Table, seat, course, check and staff identity | Local writes with fast acknowledgement | Queue locally; show payment status clearly |
| QR/mobile web | Guest self-order and pay | Menu version, table/zone, guest session and check | Local endpoint or resilient relay | Stop new orders or show controlled retry, never duplicate |
| Kiosk | Guest-directed counter ordering | Menu, availability, tender and fulfillment number | Local menu and order commit | Cashier takeover or maintenance mode |
| KDS and printer | Prepare and acknowledge work | Ticket, station, course, fire time and completion | Local subscription and durable acknowledgements | Printer or expo fallback |

Square's restaurant product explicitly combines online, offline, tableside, QR and open-tab use cases [7]. Its KDS is Android-operated and presents digital tickets for viewing, tracking and fulfillment [3]. Toast's restaurant modules similarly connect sales and operational functions rather than stopping at the cash drawer [4]. The design lesson is to use one order graph with channel metadata, not one order table per channel.

The core state machine should distinguish `draft`, `submitted`, `accepted`, `routed`, `in_progress`, `ready`, `served` or `picked_up`, `voided`, `refunded` and `closed`. A ticket can be split by station and course without splitting the financial check. Menu changes need an immutable menu-version reference on every line item. KDS acknowledgements must be idempotent because reconnecting a screen can replay the last message. Fire times, promised times and bump actions should be events, not mutable display fields.

### Case study: digital KDS versus paper fallback

Square's KDS replaces traditional paper tickets and kitchen printers in its digital workflow [3]. That can reduce transcription and provide better station visibility, but it also creates a concentrated dependency on power, network, screen availability and correct routing. The product should therefore treat paper printing as a resilience path, not as an obsolete feature. The KDS must show the last confirmed ticket sequence, local clock health, connection state and the reason a ticket is absent.

QR deserves the same discipline. A QR session should reference a site-local table or zone, a signed menu version and a short-lived session token. The guest can add items to a persistent check, but every add, modifier, void and payment intent needs an idempotency key. If the WAN is unavailable, a LAN-served QR page may continue for guests on the venue network. If the guest is outside that network, the safe fallback is to stop new orders or accept them into a clearly marked pending state, not to create duplicate remote orders.

## Payments and SoftPOS: The Terminal Is Becoming Software

The payment architecture should be provider-neutral even if the initial launch uses one processor. The order service should create a payable amount and a payment intent; a payment adapter should handle terminal discovery, card collection, authorization, reversal, capture, refund, token, receipt and settlement status. The POS should never need to understand an acquirer's proprietary message format.

| Payment approach | Best fit | Strength | Limitation to design around |
|---|---|---|---|
| Dedicated certified terminal | Counter, table payment, PIN and high throughput | Mature EMV/contactless and operational controls | Hardware inventory and vendor dependency |
| Semi-integrated reader | Mobile POS and tableside | POS controls amount while reader handles card data | Bluetooth, USB, pairing and firmware failures |
| Tap to Phone / softPOS | Low-cost mobile acceptance and roaming staff | No separate reader for contactless acceptance | Device, OS, NFC, certification and contactless-only constraints |
| Provider-managed offline | Short WAN interruptions | Service can continue within processor policy | Delayed authorization, expiry window, duplicate and chargeback risk |

Visa describes Tap to Phone as software-based contactless acceptance on current Android phones or tablets [19]. Mastercard positions Tap on Phone for small and micro merchants that need flexible and scalable acceptance [20], and Adyen describes accepting contactless payments on a compatible device [12]. These are valuable for a waiter carrying a phone or for a pop-up, but they do not eliminate the need for a dedicated terminal. A restaurant still needs a path for PIN, device loss, battery depletion, network failure, contactless limits and guests whose cards or wallets cannot use the softPOS path.

Stripe's evidence illustrates a provider adapter boundary. Tap to Pay is a Stripe Terminal feature that connects online and in-person payment management [2]. Stripe's offline documentation says payments can be stored locally and automatically forwarded after the network returns [17], while its Reader M2 connects to mobile applications over Bluetooth LE or USB on Android [18]. Adyen combines gateway, processor and acquirer functions in one system [11]. Those are different commercial and technical boundaries, so the POS should model capabilities rather than assume every provider supports the same offline, refund or terminal behavior.

### Payment implementation rules

First, keep payment status separate from order status: `payment_intent_created`, `presented`, `approved_pending_upload`, `authorized`, `captured`, `declined`, `reversed`, `refunded` and `unknown` are not interchangeable. Second, expose a visible receipt state. A waiter must know whether a payment is approved, queued or unknown before walking away. Third, use processor-issued tokens and references; do not put PAN or sensitive authentication data into the LAN event log.

Fourth, make offline eligibility policy-driven. The policy should include processor, country, device, payment method, maximum amount, cumulative exposure, queue age, staff role and connectivity health. When the policy is exceeded, fall back to cash, a dedicated online terminal or a clearly disclosed retry. Finally, test reversals and duplicate replay under power loss. The most dangerous payment bug is not a visible decline; it is an order that looks settled while the provider never receives a valid authorization.

## Major Platforms, Consolidation and Pricing Models

The market is converging on three models: a vertical restaurant suite, a processor-led commerce ecosystem, and an API-first payment infrastructure layer. They overlap in hardware and software, but they create different switching costs and different roadmap risks.

| Player | Evidence-based position | Integration and payment shape | Pricing evidence or model | Implication for a LAN-first product |
|---|---|---|---|---|
| Toast | Restaurant-focused platform spanning POS, operations, payments, fintech and hardware [29] | Deep vertical workflow and local-sync direction [6] | Pricing page starts at **$0/month** and offers flexible plans, hardware kits, processing and payroll bundles [46] | Benchmark restaurant depth and local reliability; preserve portability |
| Square / Block | Restaurant product supports online, offline, tableside, QR and open tabs [7] | Broad channel surface with KDS and handheld options | A UK Square page reports Restaurants Plus at **GBP 69 per location**; geography and plan must not be generalized [31] | Win on site-local control and transparent provider choices |
| Lightspeed | Investor material describes a unified POS and payments platform with subscription and transaction-based revenue [37] | Unified commerce across software and payments | Exact comparable restaurant price was not established in the evidence; expect plan and payment components | Make integrations and migration easier than a closed suite |
| Clover / Fiserv | Processor-led POS ecosystem; Fiserv acquired CardFree for hospitality expansion [47] | Payments, ordering, loyalty, kiosks and multi-location capabilities can be bundled | A current comparison reports Clover restaurant plans around **$135-$354/month** and processing around **2.3%-3.5% + $0.10**, with reseller variation [54] | Treat reseller contracts, terminal ownership and data export as product risks |
| Adyen | Payment platform combining gateway, processor and acquirer [11] | Payment infrastructure plus compatible-device Tap to Pay [12] | Transaction-oriented enterprise economics; quote and country rules require validation | Use as an acquiring/terminal adapter, not as the restaurant domain model |
| Stripe | Terminal and Tap to Pay integrate online and in-person payments [2] | SDK/reader/mobile model with provider-managed offline queue [17] | Transaction and device economics vary by country and method; do not hardcode a single rate | Keep the payment SDK behind a replaceable boundary |

Toast reported 7,000 net locations added in Q1 2026, 171,000 live locations, 27% SaaS ARR growth, 24% payments ARR and fintech gross-profit growth, and $51 billion GPV [52]. These are company-reported indicators, not an independent market-share estimate. They show why a new entrant should avoid a feature-count race. The opportunity is a narrower promise: the most dependable local transaction and kitchen plane, with clean APIs into payments, fiscalization and analytics.

### Case study: Fiserv and CardFree

Fiserv's September 2025 CardFree acquisition is a concrete example of consolidation extending beyond payment acceptance. Fiserv said CardFree would be integrated into Clover and Commerce Hub, adding drive-through, kiosk, sub-inventory and third-party integration support [47]. The stated rationale was to help Clover serve larger, multi-location merchants with more complex technical needs [47].

The decision reveals the economic logic of the market: a payment relationship creates a distribution channel for ordering, loyalty and operational software. It also reveals the counter-risk for customers. When one vendor owns the terminal, processor, POS, loyalty and data, deployment may be simpler but switching and independent benchmarking become harder. A roadmap should therefore export immutable orders, checks, tax documents, payment references, menu versions and audit history in documented formats.

Pricing should be modeled as total cost of ownership, not monthly SaaS alone. Include hardware purchase or lease, payment processing, per-screen KDS fees, payroll and labor modules, support, installation, contract length, cancellation terms, chargeback exposure, fiscal-provider fees, data export and offline-risk controls. Toast's public page illustrates the bundled model [46], while the Clover comparison illustrates how reseller terms can materially change the headline [54].

## Hardware and AI: Distributed Devices, Centralized Intelligence

The hardware trend is not one universal POS terminal. It is a distributed set of role-specific devices: a fixed cashier terminal, handhelds for tableside service, payment readers, KDS screens, printers, kiosks and a local gateway. Toast describes both a POS terminal and a fully integrated handheld for restaurants and retailers [45]. Square Handheld adds a camera and barcode scanner for portable ordering, payments and inventory work [32]. Square KDS pricing is published per screen, starting at $20 per month in the cited page [3].

| Hardware layer | Design choice | LAN-first requirement | Replacement/fallback |
|---|---|---|---|
| POS terminal | Fixed, durable and easy to sanitize | Local cache, heartbeat and signed app updates | Second terminal or cashier procedure |
| Handheld | Battery-backed phone-like device or integrated unit | Fast local writes and explicit payment state | Charge dock, spare unit and cash workflow |
| Payment reader | Dedicated EMV/contactless reader or softPOS device | No PAN in POS database; pairing and firmware health | Alternate certified reader |
| KDS | Android screen or qualified display | Durable local ticket subscription and sequence watermark | Kitchen printer and expo board |
| Gateway | Small wired appliance with storage and UPS | Local database, event bus, backup and secure cloud outbox | Secondary node and controlled recovery |

AI belongs above a reliable event model. Toast launched Toast IQ in October 2025, and its report says operators used it to ask about sales, labor, menus, guests and growth opportunities [50]. Lightspeed presents AI as a way to ask questions and get insights, with inventory demand forecasting and real-time sales reports [23]. Square-style AI evidence gives examples such as a sales forecast **15%** above a weekday average, a menu item contributing **22.4%** of revenue over four weeks, and a potential saving of **14 labor hours** in a week [49]. These are examples of generated recommendations, not independently verified outcomes.

### Case study: Toast IQ turns analytics into an operating surface

Toast reports that 26% of Toast IQ conversations concerned menu optimization and 13% concerned labor costs and efficiencies [50]. That indicates operator demand for margin and labor answers rather than novelty chat. Toast also describes the assistant as connecting data and workflows and being included at no additional cost [49].

The roadmap implication is to start with a governed semantic layer: sales by menu version, voids, comps, refunds, prep time, labor punches, stock movements and channel attribution. Every AI answer should show its time window, filters, source records, freshness and confidence. Recommendations can be cloud-generated after synchronization; critical local functions should remain deterministic. An AI assistant may suggest a closing crew or menu change, but it should not silently alter a tax rate, payment amount, fiscal document or inventory count.

## Security, PCI DSS 4.0.1 and Offline Risk Controls

PCI compliance is a system boundary problem. The more card-data handling the POS owns, the more software, devices, networks, logs, backups and support paths enter scope. PCI SSC's own communication states that PCI DSS introduced 64 new requirements and that 51 future-dated requirements became effective on March 31, 2025 [40]. PCI SSC describes the P2PE Standard as security requirements for solutions, components and applications that protect payment account data through encryption [28].

| Control area | Minimum roadmap requirement | Offline-specific test |
|---|---|---|
| Card data | Use certified terminal/P2PE or provider SDK; store tokens and references, not PAN | Inspect event logs, crash dumps, backups and support bundles for card data |
| Network | Separate payment devices, gateway, kitchen and guest networks; authenticate every device | Kill WAN and attempt unauthorized peer-to-peer writes |
| Device trust | MDM, secure configuration, signed releases, unique identity and key rotation | Revoke a stolen handheld and verify it cannot reconnect |
| Local storage | Encrypt operational databases and queues; minimize retention | Power-cycle during a write and verify no duplicate or corrupt event |
| Access | Role-based actions, approval for refunds/voids, least privilege and audit trail | Replay an offline refund and verify actor, reason and idempotency |
| Monitoring | Alert on queue age, unknown payment state, clock drift, tamper and failed sync | Recover after a long outage and reconcile every local event |

P2PE can reduce exposure, but it should not be treated as an automatic exemption from the merchant's responsibilities. Confirm the exact validated solution, integration mode, device list and assessment path with the acquirer and a qualified security assessor. A local gateway should not become a convenient place to collect raw card data.

### Case study: the offline payment queue

Square's documented requirement to reconnect within 24 hours and no later than 72 hours [8] is a useful product pattern: offline acceptance has a deadline. Stripe's automatic forwarding of locally stored payments after reconnection [17] is a useful implementation pattern: the provider can own the payment queue while the POS owns the customer-facing status. Together they show why a POS must show `queued`, not `paid`, when authorization is not yet confirmed.

Implement queue age, cumulative exposure and per-device limits. Encrypt queued payment references, bind them to a site and device, and prevent copying a queue to another device. On recovery, reconcile by provider transaction reference and idempotency key, then surface `approved`, `declined`, `expired`, `duplicate` and `unknown` outcomes to staff. Keep a separate operational audit log for voids, comps, discounts, refunds, price overrides, fiscal retries and administrator actions.

## LatAm and Mexico: CFDI 4.0, Fiscalization and Local Payments

LatAm is not one fiscal market. The common architecture should handle a sale, tax calculation, receipt and correction, but each country adapter should own document type, schema, authorization, contingency, cancellation, numbering, certificate/provider interaction and local reporting. Brazil's official NFC-e manual explicitly guides contributors in choosing or developing a system for issuing NFC-e [48]. Colombia's DIAN material describes an electronic equivalent document that must meet common and operation-specific technical requirements or use an electronic sales invoice [34]. Chile's SII provides a system for registering and issuing electronic sales and service receipts [30].

| Market | Source-grounded signal | POS design consequence |
|---|---|---|
| Mexico | SAT invoice material includes the recipient's fiscal postal code [39] and refers to the legal requirements of CFF Article 29-A [38] | Version fiscal data, validate receiver profile, and separate provisional ticket from certified invoice |
| Brazil | Official NFC-e material addresses the selection/development of an issuance solution [48] | Build a country connector with state/configuration awareness and explicit contingency states |
| Colombia | DIAN supports an electronic equivalent document with common and specific technical requirements [34] | Model document type as a capability, not a universal invoice class |
| Chile | SII provides electronic-boleta registration and issuance flows [30] | Support a local receipt lifecycle and provider-specific transmission/retry behavior |

### Mexico CFDI design

For a Mexico deployment, the order engine should close a check locally and create a fiscalization job separately. The customer-facing receipt can state that an invoice is pending certification when the external service is unavailable. A fiscal adapter should validate the current CFDI version and receiver profile, including the recipient's fiscal postal code identified in SAT material [39], then submit through the selected authorized provider workflow. Persist the request, response, fiscal UUID or equivalent identifier, XML or structured document, representation metadata, timestamps, cancellation status and error code. Do not mark the sale as fiscally complete merely because the local check closed.

The POS should collect invoice data through a controlled customer flow rather than allowing free-form edits after certification. Cache non-sensitive reference data only as permitted, validate tax identifiers and postal data before submission, and make corrections explicit through cancellation or replacement workflows. Fiscal changes must be versioned and feature-flagged by legal entity and location. A Mexico module must also distinguish a consumer ticket from a customer-requested electronic invoice, because their data and delivery journeys differ.

### Case study: SAT requirements plus a BBVA-connected deployment

SAT supplies the regulatory data boundary, while a local acquirer supplies the physical payment boundary. BBVA Mexico describes its point-of-sale terminal as accepting debit and credit card payments [36]. A practical restaurant deployment therefore has at least two external dependencies: card authorization through the chosen bank or PSP and fiscal certification through the chosen tax provider. They must not share a single assumed online state.

The correct failure behavior is composable. A restaurant can accept cash and continue local order service while fiscalization is queued. It can accept a card only when the terminal or provider policy permits it. It can print a provisional receipt without claiming that CFDI certification succeeded. This separation makes Mexico support safer and makes later Brazil, Colombia or Chile support an adapter exercise rather than a rewrite of the kitchen and check engine.

## Recommended LAN-First Roadmap and Acceptance Gates

The product should launch as a dependable site operating system, not as a cloud dashboard with an offline checkbox.

| Phase | Deliverables | Exit gate |
|---|---|---|
| 0. Domain foundation | Canonical menu, item, modifier, order, check, ticket, tender, tax and audit schemas; event IDs and versioning | Same command replay produces the same result and no duplicated financial line |
| 1. Local transaction plane | Wired gateway, encrypted local database, authenticated device sessions, LAN event bus, outbox and recovery backup | WAN outage does not stop order, cash, kitchen routing or local receipt workflows |
| 2. Kitchen and service | KDS, station routing, course/fire times, handhelds, QR sessions, printer fallback and offline-safe acknowledgements | Every order reaches the intended station once and can be reconciled after reconnection |
| 3. Payment adapters | Dedicated terminal, reader SDK, softPOS where supported, refunds, reversals, tokens and provider capability registry | Power loss and duplicate callbacks do not create an incorrect settled state |
| 4. Cloud control plane | Multi-site configuration, roles, support, reporting, backups, data export and controlled software updates | Local operation continues during cloud outage and all events converge afterward |
| 5. Fiscal and intelligence | Mexico CFDI adapter, LatAm connector framework, semantic analytics layer and AI recommendations | Fiscal jobs are auditable and AI cannot mutate money, tax or inventory without approval |

The first release should prioritize local orders, checks, cash, menu versioning, KDS and printer fallback. QR and handhelds should arrive with the same event model, not as separate projects. Payments should begin with online certified terminals and visible status; provider-managed offline payments should be enabled only after exposure controls and reconciliation are proven. SoftPOS should be an optional channel for contactless use, not the only payment path.

### Acceptance tests that matter more than feature count

1. Disconnect the WAN during a busy service and continue opening checks, modifying items, routing tickets, bumping KDS work, taking cash and printing receipts.
2. Reconnect after duplicate delivery, clock drift and device restart. Verify exactly-once business effects even if transport delivery is at-least-once.
3. Kill the gateway during an order write. Verify transaction atomicity, backup recovery and a clear device mode rather than silent data loss.
4. Start an eligible offline payment, exceed its policy limit, reconnect late and receive an authorization failure. Verify the check and payment ledgers expose the difference.
5. Rotate a menu while QR, handheld and counter orders are active. Verify each line keeps the menu version used for pricing and tax.
6. Reprint a kitchen ticket and restart a KDS. Verify no duplicate preparation and no lost ticket sequence.
7. Submit a Mexico fiscal job with invalid receiver data, unavailable provider connectivity and a later cancellation. Verify pending, rejected, certified and cancelled states are distinct.
8. Inspect logs, support exports and crash recovery artifacts for PAN, sensitive authentication data and unapproved secrets.

The operating metrics should be local commit latency, KDS acknowledgement latency, queue age, payment unknown rate, reconciliation exceptions, fiscalization success and time to recover. Cloud uptime alone is not a restaurant reliability metric. A useful service-level promise is that local operations continue within a defined capability envelope, and that every restricted capability explains why it is restricted.

## Synthesis

The core strategic choice is not cloud versus offline. It is where each business fact is authoritative and how a failure becomes visible.

| Dimension | Integrated vertical suite | Processor-led commerce platform | API-first payment infrastructure | Recommended product stance |
|---|---|---|---|---|
| Workflow | Toast connects restaurant operations, payments, fintech, hardware and AI [29] | Square spans restaurant channels and KDS [7][3] | Adyen and Stripe expose payment and device capabilities [11][2] | Own the restaurant domain model; integrate the rest |
| Local operation | Toast's local hub pattern supports device coordination [6] | Square and Stripe document provider-specific offline payment behavior [8][17] | Capability varies by SDK, reader, country and processor | Make LAN operation universal; make offline payment conditional |
| Monetization | SaaS, payments, fintech and hardware bundles [46] | Plan, hardware, processing and reseller economics can combine [31][54] | Transaction, device and acquiring economics | Publish a TCO model and preserve data portability |
| Expansion | Toast IQ and connected modules extend the suite [50] | Clover expands through acquisitions such as CardFree [47] | SoftPOS and mobile readers widen acceptance surfaces [19][18] | Add modules around stable events, not around vendor-specific screens |
| Risk | Deep integration can increase switching cost | Bundled acquiring can obscure who owns the customer relationship | SDK convenience can hide offline and certification constraints | Keep providers replaceable and expose status, evidence and export |

Several non-obvious tensions follow. First, the vendors that make deployment easiest often combine the most layers. That helps a restaurant buy one solution, but it makes payment, data and fiscal portability more important, not less. Second, local-first improves uptime but creates a new security perimeter. The gateway needs stronger identity, backup and update controls than a thin client. Third, AI becomes more useful as the POS captures more operational data, but that same concentration raises privacy, governance and explainability requirements.

The recommendation is a hybrid operating architecture with LAN authority for active site transactions, cloud authority for global configuration and projections, and provider-managed payment boundaries. Use a canonical event model, explicit capability registry, idempotent replay, certified payment components, fiscal adapters and an explainable analytics layer. The differentiator should be simple: when the restaurant's WAN fails, staff can still run service safely; when connectivity returns, every order, payment, tax document and audit event converges without guesswork.

## References

1. *Stripe Terminal | Unified Commerce Platform Stripe https://stripe.com › terminal*. https://stripe.com/terminal
2. *Tap to Pay | Stripe Terminal*. https://stripe.com/terminal/tap-to-pay
3. *Kitchen Display System | KDS | Square*. https://squareup.com/us/en/point-of-sale/restaurants/kitchen-display-system
4. *http://pos.toasttab.com/restaurant-pos*. http://pos.toasttab.com/restaurant-pos
5. *Hotel Point of Sale System | Oracle MICROS Simphony POS*. http://oracle.com/hospitality/products/hotel-point-of-sale-system
6. *Offline mode overview - - Platform guide - Toast Tab*. https://doc.toasttab.com/doc/platformguide/adminOfflineModeOverview.html
7. *Square for Restaurants*. https://squareup.com/us/en/restaurants
8. *Process offline payments | Square Support Center*. https://squareup.com/help/us/en/article/7777-process-card-payments-with-offline-mode
9. *Stripe Reader M2 | Stripe Terminal*. https://stripe.com/terminal/m2
10. *Offline payments Adyen Docs https://docs.adyen.com › point-of-sale › offline-payment*. https://docs.adyen.com/point-of-sale/offline-payment
11. *Ecommerce payment processing: What to look for in ...*. http://adyen.com/knowledge-hub/ecommerce-payment-processing
12. *Tap to Pay: Accept in-person payments with any ...*. https://www.adyen.com/en_GB/knowledge-hub/tap-to-pay
13. *Lightspeed Restaurant POS (O-Series)*. http://o-series-support.lightspeedhq.com/hc/en-us
14. *Accept offline payments*. https://docs.stripe.com/terminal/features/operate-offline/overview
15. *Visa tap opens a new world of cardholder convenience*. https://www.visa.com/en-us/solutions/tap
16. *Lightspeed Restaurant (L-Series)*. http://resto-support.lightspeedhq.com/hc/en-us
17. *Configure offline mode | Stripe Documentation*. https://docs.stripe.com/terminal/fleet/offline-mode
18. *Stripe Reader M2*. https://docs.stripe.com/terminal/readers/stripe-m2
19. *Visa Tap to Phone Transforms Payment Acceptance for ...*. https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.17361.html
20. *Tap on Phone - Small business contactless payment ...*. https://www.mastercard.com/gateway/payment-solutions/accept-payments/tap-on-phone.html
21. *Retail POS Pricing & Plans | Square*. https://squareup.com/us/en/point-of-sale/retail/pricing
22. *Boleta de Honorarios Electrónica*. https://www.sii.cl/servicios_online/1040-.html
23. *Lightspeed: Leading Point of Sale (POS) & Commerce Platform - Lightspeed*. http://lightspeedhq.com/
24. *Restaurant POS Pricing & Plans Square https://squareup.com › point-of-sale › restaurants › pricing*. https://squareup.com/us/en/point-of-sale/restaurants/pricing
25. *Boleta electrónica de ventas y servicios*. https://www.sii.cl/preguntas_frecuentes/factura_electronica/001_003_6566.htm
26. *Toast Announces Fourth Quarter and Full Year 2024 Financial Results | Toast POS*. http://pos.toasttab.com/news/toast-announces-fourth-quarter-and-full-year-2024-financial-results
27. *Restaurant POS System and Software Square https://squareup.com › restaurants*. https://squareup.com/us/en/point-of-sale/restaurants
28. *PCI Security Standards Council – Protect Payment Data ...*. https://www.pcisecuritystandards.org/standards
29. *Toast - Investor Relations*. https://investors.toasttab.com/overview/default.aspx
30. *SII.CL PARA EMITIR BOLETAS ELECTRÓNICAS ...*. https://www.sii.cl/servicios_online/guia_inscripcion_be.pdf
31. *Restaurant POS System Pricing*. https://squareup.com/gb/en/point-of-sale/restaurants/pricing
32. *Handheld POS Device & System - Square*. https://squareup.com/us/en/hardware/handheld
33. *Manual da NF-e - Secretaria da Fazenda*. http://moc.sped.fazenda.pr.gov.br/
34. *Documento Equivalente Electrónico - Sistema de Facturación ...*. https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/documento-equivalente-electronico
35. *BBVA Terminal Punto de Venta (TPV)*. https://www.bbva.mx/content/dam/public-web/mexico/documents/empresas/cobros-y-pagos/TCR_21.5X28_FichaTerminalPuntodeVenta_V4.pdf
36. *Terminal Punto de Venta | Empresas*. https://www.bbva.mx/empresas/productos/medios-de-cobro/terminal-punto-de-venta.html
37. *Lightspeed - Overview - Why invest*. https://investors.lightspeedhq.com/English/overview/why-invest/default.aspx
38. *Guía de llenado del CFDI global Versión 3.3 del CFDI*. https://www.sat.gob.mx/cs/Satellite?blobcol=urldata&blobkey=id&blobtable=MungoBlobs&blobwhere=1461173536679&ssbinary=true
39. *Requisitos que deben reunir las facturas que recibas*. https://www.sat.gob.mx/minisitio/Factura/solicita_requisitos.htm
40. *Now is the Time for Organizations to Adopt the Future-Dated ...*. https://blog.pcisecuritystandards.org/now-is-the-time-for-organizations-to-adopt-the-future-dated-requirements-of-pci-dss-v4-x
41. *Sistema de emisión de Boletas Electrónicas SII*. https://www.sii.cl/servicios_online/3532-3810.html
42. *FACTURA ELECTRÓNICA*. https://www.dian.gov.co/impuestos/factura-electronica/Documents/Abece-FE-Facturador.pdf
43. *Toast - Financials - Quarterly Results*. https://investors.toasttab.com/financials/quarterly-results/default.aspx
44. *Just Published: PCI DSS v4.0.1*. https://blog.pcisecuritystandards.org/just-published-pci-dss-v4-0-1
45. *POS Hardware Solutions for Restaurants | Toast POS*. https://pos.toasttab.com/hardware
46. *Restaurant POS Pricing & Plans | Toast*. https://pos.toasttab.com/pricing
47. *Fiserv Expands Clover Offerings for Hospitality with CardFree Acquisition - Fiserv, Inc.*. http://investors.fiserv.com/news-releases/news-release-details/fiserv-expands-clover-offerings-hospitality-cardfree-acquisition
48. *Manual de Orientação do Contribuinte da NF-e*. https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=ndIjl+iEFdE=
49. *Toast POS*. http://pos.toasttab.com/
50. *Restaurant Trends: Protecting Margins & Growing with Toast IQ AI*. http://pos.toasttab.com/news/toast-iq-restaurant-trends-report-ai-assistant
51. *Q1 2026 Restaurant Trends Report: AI POS Features & Operations | Toast*. http://pos.toasttab.com/blog/data/q1-2026-restaurant-ai-pos-trends
52. *Fetched web page*. http://investors.toasttab.com/files/doc_financials/2026/q1/TOST-1Q26-Prepared-Remarks.pdf
53. *Terminal Punto de Venta para tu PyMe | Empresas*. https://www.bbva.mx/empresas/productos/medios-de-cobro/terminal-punto-de-venta-tpv.html
54. *http://gotab.com/compare/clover-vs-gotab*. http://gotab.com/compare/clover-vs-gotab
