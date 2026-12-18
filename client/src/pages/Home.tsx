import { connectPosSocket, disconnectPosSocket, loginWithPin, requestPos, posSocket } from "@/lib/posSocket";
import SettingsPage from "./Settings";
import { createStubSettingsAdapters } from "./Settings/adapters";
import {
  Banknote, BarChart3, BellRing, Boxes, ChefHat, ChevronRight, ClipboardList, CookingPot,
  CreditCard, DoorOpen, LogOut, MapPinned, Menu, Minus, MonitorDot, PackagePlus,
  Plus, Printer, ReceiptText, Search, Settings2, ShoppingBag, Soup, Truck, UsersRound, WalletCards, Wifi, X,
} from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";

type Role = "admin" | "cashier" | "waiter" | "kitchen" | "courier";
type Station = "kitchen" | "bar";
type PaymentMethod = "cash" | "card" | "transfer" | "mixed";
type PaymentAllocation = { method: Exclude<PaymentMethod, "mixed">; amount: number; label?: string };
type PaymentDialogState = { target: "table" | "delivery"; id: string; total: number; title: string };
type OrderStatus = "pending" | "preparing" | "ready" | "delivered" | "cancelled";
type BusinessProfile = "taqueria" | "cafe" | "restaurant" | "bar";

type Employee = { id: string; name: string; role: Role; active: boolean; hourlyRate: number };
type Product = { id: string; sku: string; name: string; type: "sellable" | "ingredient"; category: string; price: number; cost: number; stock: number; minStock: number; station: Station; active: boolean; emoji: string; recipe: { ingredientId: string; qty: number }[] };
type RestaurantTable = { id: string; name: string; zone: string; capacity: number; openedAt: string | null; status: "free" | "occupied" };
type OrderItem = { productId: string; name: string; qty: number; price: number; cost: number; note?: string };
type Order = { id: string; code: string; groupId: string; origin: "direct" | "table" | "delivery" | "pickup"; station: Station; status: OrderStatus; tableId: string | null; tableName: string | null; deliveryId: string | null; customerName: string; note: string; items: OrderItem[]; createdAt: string; createdBy: string; paymentStatus: "unpaid" | "paid"; paymentMethod: PaymentMethod | null };
type Delivery = { id: string; code: string; type: "delivery" | "pickup"; customerName: string; phone: string; address: string; status: "received" | "preparing" | "ready" | "on_route" | "delivered" | "cancelled"; courierId: string | null; createdAt: string; fee: number; paymentStatus: "unpaid" | "paid"; paymentMethod: PaymentMethod | null };
type Sale = { id: string; code: string; orderIds: string[]; total: number; subtotal: number; tax: number; cost: number; paymentMethod: PaymentMethod; payments: PaymentAllocation[]; createdAt: string; employeeId: string };
type Shift = { id: string; code: string; openedBy: string; openedAt: string; openingFloat: number; status: "open" | "closed"; closedAt: string | null; countedCash: number | null; difference: number | null };
type CashMovement = { id: string; shiftId: string; type: "in" | "out"; amount: number; reason: string; createdAt: string; employeeId: string };
type Attendance = { id: string; employeeId: string; employeeName: string; checkIn: string; checkOut: string | null };
type InventoryMovement = { id: string; productId: string; productName: string; type: string; qty: number; reason: string; createdAt: string; employeeId: string; resultingStock: number };
type PosState = {
  settings: { businessName: string; taxRate: number; currency: string; deliveryFee: number; profile: BusinessProfile; features: { tables: boolean; delivery: boolean; pickup: boolean; kitchenStation: boolean; barStation: boolean }; setupCompleted: boolean; ticketDisclaimer: string; lanAddress: string };
  employees: Employee[]; permissions: Record<Role, string[]>; products: Product[]; tables: RestaurantTable[]; orders: Order[];
  deliveries: Delivery[]; sales: Sale[]; shifts: Shift[]; cashMovements: CashMovement[]; inventoryMovements: InventoryMovement[]; attendance: Attendance[];
  audit: { id: string; createdAt: string; actor: string; event: string; detail: string }[];
  reports: { revenue: number; cost: number; profit: number; orders: number; avgTicket: number; lowStock: number; labor: number };
  openShift: Shift | null; server: { startedAt: string; connectedStations: number; port: number; dataLocation: string; ticketDisclaimer: string; backups: { fileName: string; createdAt: string; size: number }[] }; generatedAt: string;
};
type Session = { token: string; employee: Employee };
type CartItem = { product: Product; qty: number };
type View = "pos" | "tables" | "kds" | "delivery" | "cash" | "products" | "inventory" | "personal" | "reports" | "settings" | "setup";

const roleLabel: Record<Role, string> = { admin: "Administrador", cashier: "Cajero", waiter: "Mesero", kitchen: "Cocina / Bar", courier: "Repartidor" };
const paymentLabel: Record<PaymentMethod, string> = { cash: "Efectivo", card: "Tarjeta", transfer: "Transferencia", mixed: "Pago mixto" };
const statusLabel: Record<OrderStatus, string> = { pending: "Pendiente", preparing: "En preparación", ready: "Listo", delivered: "Entregado", cancelled: "Anulada" };
const deliveryLabel: Record<Delivery["status"], string> = { received: "Recibido", preparing: "Preparando", ready: "Listo", on_route: "En ruta", delivered: "Entregado", cancelled: "Cancelado" };
const defaultViewByRole: Record<Role, View> = { admin: "pos", cashier: "pos", waiter: "pos", kitchen: "kds", courier: "delivery" };
const settingsAdapters = createStubSettingsAdapters();

function money(value: number, currency = "$") {
  return `${currency}${Number(value || 0).toFixed(2)}`;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" }).format(new Date(value));
}

function escapeHtml(value: string) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function printOperationalTicket(state: PosState, sale: Sale) {
  // Todo valor dinámico (negocio, productos, labels, disclaimer) se escapa antes de armar el HTML
  // del ticket: un nombre de producto con <script> debe imprimirse como texto, no ejecutarse.
  const orders = state.orders.filter(order => sale.orderIds.includes(order.id));
  const lines = orders.flatMap(order => order.items).map(item => `<tr><td>${item.qty}× ${escapeHtml(item.name)}</td><td style="text-align:right">${escapeHtml(money(item.price * item.qty, state.settings.currency))}</td></tr>`).join("");
  const paymentRows = sale.payments.map((payment, index) => `<tr><td>${escapeHtml(payment.label || `Aportación ${index + 1}`)} · ${paymentLabel[payment.method]}</td><td style="text-align:right">${escapeHtml(money(payment.amount, state.settings.currency))}</td></tr>`).join("");
  const popup = window.open("", "uastasi-ticket", "width=380,height=620");
  if (!popup) return;
  popup.document.documentElement.innerHTML = `<!doctype html><html><head><title>${escapeHtml(sale.code)}</title><style>@page{size:80mm auto;margin:4mm}body{font-family:Arial,sans-serif;padding:0;font-size:12px;color:#111;width:72mm}h1{font-size:18px;margin:0 0 4px}p{margin:4px 0;color:#444}table{width:100%;border-collapse:collapse;margin:14px 0}td{padding:5px 0;border-bottom:1px dashed #bbb}.total{font-size:16px;font-weight:bold}.note{border-top:1px solid #111;margin-top:16px;padding-top:8px;font-size:10px}.payment-title{font-weight:bold;padding-top:12px}</style></head><body><h1>${escapeHtml(state.settings.businessName)}</h1><p>Ticket ${escapeHtml(sale.code)} · ${formatDate(sale.createdAt)}</p><p>Pago: ${paymentLabel[sale.paymentMethod]}</p><table>${lines}</table><table><tr><td>Subtotal</td><td style="text-align:right">${escapeHtml(money(sale.subtotal, state.settings.currency))}</td></tr><tr><td>Impuesto</td><td style="text-align:right">${escapeHtml(money(sale.tax, state.settings.currency))}</td></tr><tr class="total"><td>Total</td><td style="text-align:right">${escapeHtml(money(sale.total, state.settings.currency))}</td></tr><tr><td class="payment-title" colspan="2">Desglose de pago</td></tr>${paymentRows}</table><p class="note">${escapeHtml(state.settings.ticketDisclaimer)}</p></body></html>`;
  popup.document.title = sale.code;
  const script = popup.document.createElement("script");
  script.textContent = "window.onload=()=>{window.print();window.close()}";
  popup.document.body.appendChild(script);
}

function minutesSince(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function getNextOrderStatus(status: OrderStatus) {
  return ({ pending: "preparing", preparing: "ready", ready: "delivered" } as Partial<Record<OrderStatus, OrderStatus>>)[status];
}

function getNextDeliveryStatus(status: Delivery["status"]) {
  return ({ received: "preparing", preparing: "ready", ready: "on_route", on_route: "delivered" } as Partial<Record<Delivery["status"], Delivery["status"]>>)[status];
}

function AccessDenied({ onBack }: { onBack: () => void }) {
  return <section className="panel-card" role="alert">
    <h2>Acceso restringido</h2>
    <p>La configuración del negocio sólo está disponible para una sesión con rol de administrador.</p>
    <button className="primary-button compact" onClick={onBack}>Volver al punto de venta</button>
  </section>;
}

function IconButton({ label, onClick, children, active = false }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return <button className={`nav-item ${active ? "active" : ""}`} onClick={onClick} aria-label={label} title={label}>{children}<span>{label}</span></button>;
}

export default function Home() {
  const [state, setState] = useState<PosState | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [connected, setConnected] = useState(posSocket.connected);
  const [pin, setPin] = useState("");
  const [loginError, setLoginError] = useState("");
  const [view, setView] = useState<View>("pos");
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("Todas");
  const [mode, setMode] = useState<"direct" | "table" | "delivery" | "pickup">("direct");
  const [selectedTable, setSelectedTable] = useState("");
  const [customer, setCustomer] = useState({ name: "", phone: "", address: "" });
  const [orderNote, setOrderNote] = useState("");
  const [payment, setPayment] = useState<PaymentMethod>("cash");
  const [stationFilter, setStationFilter] = useState<"all" | Station>("all");
  const [paymentDialog, setPaymentDialog] = useState<PaymentDialogState | null>(null);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(current => current === message ? "" : current), 3200);
  };

  const completeSplitPayment = async (payments: PaymentAllocation[]) => {
    if (!paymentDialog) return;
    try {
      const payload = paymentDialog.target === "table" ? { tableId: paymentDialog.id, paymentMethod: "mixed", payments } : { deliveryId: paymentDialog.id, paymentMethod: "mixed", payments };
      await requestPos(paymentDialog.target === "table" ? "table:checkout" : "delivery:checkout", payload);
      notify(paymentDialog.target === "table" ? "Mesa cobrada y cerrada." : "Pedido cobrado.");
      setPaymentDialog(null);
    } catch (error) { notify(error instanceof Error ? error.message : "No se pudo confirmar el pago."); }
  };

  useEffect(() => {
    const onState = (next: PosState) => setState(next);
    const readStoredToken = () => {
      try {
        const raw = sessionStorage.getItem("uastasi-local-session");
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<Session>;
        return typeof parsed.token === "string" && parsed.token ? parsed.token : null;
      } catch { sessionStorage.removeItem("uastasi-local-session"); return null; }
    };
    const clearLocalSession = (message?: string) => {
      sessionStorage.removeItem("uastasi-local-session");
      disconnectPosSocket();
      setSession(null); setCart([]); setView("pos");
      if (message) notify(message);
    };
    const resumeStoredSession = (selectView = false) => {
      const token = readStoredToken();
      if (!token) return;
      requestPos<Session>("auth:resume", { token }).then(active => {
        setSession(active);
        if (selectView) setView(defaultViewByRole[active.employee.role]);
      }).catch(() => clearLocalSession());
    };
    // Al reconectarse el servidor (caída, reinicio), socket.io reenvía `auth` y la estación
    // recupera su sesión sola; si el token ya no vale, vuelve a la pantalla de PIN.
    const onConnect = () => { setConnected(true); resumeStoredSession(); };
    const onDisconnect = () => setConnected(false);
    const onConnectError = (error: Error) => {
      setConnected(false);
      if (error.message.includes("AUTH_FAILED") || error.message.includes("ORIGIN_NOT_ALLOWED")) {
        clearLocalSession("La sesión expiró. Ingresa tu PIN nuevamente.");
      }
    };
    const onSessionExpired = () => clearLocalSession("El servidor restauró un respaldo. Ingresa tu PIN nuevamente.");
    posSocket.on("pos:state", onState);
    posSocket.on("connect", onConnect);
    posSocket.on("disconnect", onDisconnect);
    posSocket.on("connect_error", onConnectError);
    posSocket.on("auth:expired", onSessionExpired);
    const initialToken = readStoredToken();
    if (initialToken) connectPosSocket(initialToken);
    return () => {
      posSocket.off("pos:state", onState); posSocket.off("connect", onConnect); posSocket.off("disconnect", onDisconnect); posSocket.off("connect_error", onConnectError); posSocket.off("auth:expired", onSessionExpired);
    };
  }, []);

  const permissions = session && state ? state.permissions[session.employee.role] : [];
  const categories = useMemo(() => ["Todas", ...Array.from(new Set((state?.products || []).filter(product => product.active && product.type === "sellable").map(product => product.category)))], [state]);
  const filteredProducts = useMemo(() => (state?.products || []).filter(product => product.active && product.type === "sellable" && product.stock > 0 && (category === "Todas" || product.category === category) && product.name.toLowerCase().includes(search.toLowerCase())), [state, category, search]);
  const cartSubtotal = cart.reduce((total, line) => total + line.product.price * line.qty, 0) + (mode === "delivery" ? state?.settings.deliveryFee || 0 : 0);
  const cartTax = cartSubtotal * (state?.settings.taxRate ?? 0.16);
  const cartTotal = cartSubtotal + cartTax;

  async function login(event?: FormEvent) {
    event?.preventDefault();
    setLoginError("");
    try {
      const active = await loginWithPin<Session>(pin);
      sessionStorage.setItem("uastasi-local-session", JSON.stringify(active));
      connectPosSocket(active.token);
      setSession(active); setPin("");
      setView(state?.settings.setupCompleted ? defaultViewByRole[active.employee.role] : "setup");
      notify(`Turno iniciado para ${active.employee.name}.`);
    } catch (error) { setLoginError(error instanceof Error ? error.message : "No se pudo iniciar sesión."); setPin(""); }
  }

  async function logout() {
    try { await requestPos("auth:logout"); } catch { /* La interfaz siempre debe poder salir de una sesión local. */ }
    disconnectPosSocket();
    sessionStorage.removeItem("uastasi-local-session"); setSession(null); setCart([]); setMenuOpen(false); setView("pos");
  }

  function addToCart(product: Product) {
    if (product.stock < 1) return;
    setCart(current => {
      const existing = current.find(line => line.product.id === product.id);
      if (existing) return current.map(line => line.product.id === product.id ? { ...line, qty: Math.min(product.stock, line.qty + 1) } : line);
      return [...current, { product, qty: 1 }];
    });
  }

  function changeQty(productId: string, change: number) {
    setCart(current => current.flatMap(line => {
      if (line.product.id !== productId) return [line];
      const qty = Math.min(line.product.stock, line.qty + change);
      return qty > 0 ? [{ ...line, qty }] : [];
    }));
  }

  async function createOrder() {
    if (!cart.length) return notify("Agrega productos antes de enviar la orden.");
    if (mode === "table" && !selectedTable) return notify("Selecciona una mesa.");
    if ((mode === "delivery" || mode === "pickup") && !customer.name.trim()) return notify("Indica el nombre del cliente.");
    if (mode === "delivery" && !customer.address.trim()) return notify("Indica la dirección de entrega.");
    try {
      await requestPos("order:create", {
        origin: mode, tableId: mode === "table" ? selectedTable : undefined, customerName: customer.name, phone: customer.phone,
        address: customer.address, note: orderNote, items: cart.map(line => ({ productId: line.product.id, qty: line.qty })),
        paymentMethod: mode === "direct" ? payment : undefined,
      });
      setCart([]); setOrderNote(""); setCustomer({ name: "", phone: "", address: "" });
      notify(mode === "direct" ? "Venta cobrada y enviada a producción." : "Orden enviada a las estaciones correspondientes.");
    } catch (error) { notify(error instanceof Error ? error.message : "No se pudo crear la orden."); }
  }

  function go(nextView: View) { setView(nextView); setMenuOpen(false); }

  if (!session) return <LoginScreen pin={pin} setPin={setPin} login={login} error={loginError} connected={connected} />;

  const navItems: { key: View; permission: string; label: string; icon: React.ReactNode; feature?: keyof PosState["settings"]["features"] }[] = [
    { key: "pos", permission: "pos", label: "Punto de venta", icon: <ShoppingBag /> },
    { key: "tables", permission: "tables", label: "Mesas", icon: <MapPinned />, feature: "tables" },
    { key: "kds", permission: "kds", label: "Cocina y bar", icon: <ChefHat /> },
    { key: "delivery", permission: "delivery", label: "Delivery", icon: <Truck />, feature: "delivery" },
    { key: "cash", permission: "cash", label: "Caja", icon: <WalletCards /> },
    { key: "products", permission: "products", label: "Productos", icon: <PackagePlus /> },
    { key: "inventory", permission: "inventory", label: "Inventario", icon: <Boxes /> },
    { key: "personal", permission: "personal", label: "Personal", icon: <UsersRound /> },
    { key: "reports", permission: "reports", label: "Reportes", icon: <BarChart3 /> },
    { key: "settings", permission: "admin", label: "Configuración", icon: <Settings2 /> },
    { key: "setup", permission: "admin", label: "Negocio y servidor", icon: <MonitorDot /> },
  ];

  const renderView = () => {
    if (!state) return <LoadingPanel />;
    if (view === "pos") return <PosView state={state} categories={categories} category={category} setCategory={setCategory} search={search} setSearch={setSearch} cart={cart} addToCart={addToCart} changeQty={changeQty} clearCart={() => setCart([])} mode={mode} setMode={setMode} selectedTable={selectedTable} setSelectedTable={setSelectedTable} customer={customer} setCustomer={setCustomer} note={orderNote} setNote={setOrderNote} payment={payment} setPayment={setPayment} createOrder={createOrder} />;
    if (view === "tables") return <TablesView state={state} checkout={async (tableId, method, payments) => { try { await requestPos("table:checkout", { tableId, paymentMethod: method, payments }); notify("Mesa cobrada y cerrada."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo cobrar la mesa."); } }} openPayment={(id, total) => setPaymentDialog({ target: "table", id, total, title: "Cobro dividido de mesa" })} transfer={async (fromTableId, toTableId) => { try { await requestPos("table:transfer", { fromTableId, toTableId }); notify("Comandas transferidas a la mesa seleccionada."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo transferir la comanda."); } }} openTable={tableId => { setMode("table"); setSelectedTable(tableId); go("pos"); }} />;
    if (view === "kds") return <KdsView state={state} stationFilter={stationFilter} setStationFilter={setStationFilter} advance={async (orderId, next) => { try { await requestPos("order:status", { orderId, status: next }); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo actualizar la comanda."); } }} />;
    if (view === "delivery") return <DeliveryViewWithTickets state={state} session={session} update={async (deliveryId, update) => { try { await requestPos("delivery:update", { deliveryId, update }); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo actualizar el reparto."); } }} checkout={async (deliveryId, paymentMethod, payments) => { try { await requestPos("delivery:checkout", { deliveryId, paymentMethod, payments }); notify("Pedido cobrado."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo cobrar el pedido."); } }} openPayment={(id, total) => setPaymentDialog({ target: "delivery", id, total, title: "Cobro dividido de delivery" })} />;
    if (view === "cash") return <CashViewEnhanced state={state} notify={notify} />;
    if (view === "products") return <ProductsViewWithRecipes state={state} notify={notify} />;
    if (view === "inventory") return <InventoryView state={state} notify={notify} />;
    if (view === "personal") return <PersonalViewEnhanced state={state} notify={notify} />;
    if (view === "reports") return <ReportsView state={state} />;
    if (view === "setup") return <BusinessSetupView state={state} notify={notify} />;
    if (view === "settings") {
      // ESP-CFG-113: la vista administrativa sólo se monta con rol admin.
      if (session.employee.role !== "admin") return <AccessDenied onBack={() => go("pos")} />;
      return <SettingsPage sections={settingsAdapters} sessionLabel={`${session.employee.name} · Administrador`} onExit={() => go("pos")} />;
    }
    return <AdminView state={state} />;
  };

  return <div className="pos-shell">
    <aside className={`side-nav ${menuOpen ? "open" : ""}`}>
      <div className="brand-block"><div className="brand-mark"><Soup size={22} /></div><div><strong>Uastasi</strong><small>POS LOCAL</small></div></div>
      <div className="side-section-label">Operación</div>
      <nav>{navItems.filter(item => permissions.includes(item.permission) && (item.key !== "settings" || session.employee.role === "admin") && (!item.feature || state?.settings.features[item.feature])).map(item => <IconButton key={item.key} label={item.label} active={view === item.key} onClick={() => go(item.key)}>{item.icon}</IconButton>)}</nav>
      <div className="server-status"><span className={connected ? "signal on" : "signal"} /><div><b>{connected ? "Servidor local" : "Sin conexión"}</b><small>{connected ? "Sincronización activa" : "Revisa el servidor o la red"}</small></div></div>
      <button className="logout-button" onClick={logout}><LogOut size={17} /> Cerrar sesión</button>
    </aside>
    <div className="content-area">
      <header className="top-header"><button className="mobile-menu" onClick={() => setMenuOpen(open => !open)}><Menu size={22} /></button><div><p className="eyebrow">{roleLabel[session.employee.role]} · Estación local</p><h1>{navItems.find(item => item.key === view)?.label || "Operación"}</h1></div><div className="operator-block"><div className="operator-avatar">{session.employee.name.charAt(0)}</div><div><b>{session.employee.name}</b><small>{roleLabel[session.employee.role]}</small></div><span className={connected ? "live-dot" : "live-dot offline"} title={connected ? "Sincronizado" : "Desconectado"} /></div></header>
      <main className="page-content">{renderView()}</main>
    </div>
    {toast && <div className="toast-message"><BellRing size={17} />{toast}</div>}
    {paymentDialog && <SplitPaymentDialog state={paymentDialog} currency={state?.settings.currency || "$"} onClose={() => setPaymentDialog(null)} onConfirm={completeSplitPayment} />}
  </div>;
}

function LoginScreen({ pin, setPin, login, error, connected }: { pin: string; setPin: (pin: string) => void; login: (event?: FormEvent) => void; error: string; connected: boolean }) {
  const pad = (value: string) => setPin(value === "clear" ? "" : value === "back" ? pin.slice(0, -1) : `${pin}${value}`.slice(0, 4));
  useEffect(() => { if (pin.length === 4) login(); }, [pin]);
  return <div className="login-layout"><div className="login-art"><div className="soft-orb orb-a" /><div className="soft-orb orb-b" /><div className="login-copy"><div className="brand-mark large"><Soup size={30} /></div><p className="eyebrow light">UastasiProject POS</p><h1>El restaurante, conectado en una sola red.</h1><p>Operación local para caja, mesas, cocina, bar y delivery. Sin depender de Internet.</p><div className="login-connect"><span className={connected ? "signal on" : "signal"} />{connected ? "Servidor local disponible" : "Conectando al servidor local"}</div></div></div><section className="pin-card"><div className="pin-heading"><span>ACCESO DE PERSONAL</span><h2>Ingresa tu PIN</h2><p>Tu asistencia inicia automáticamente al acceder.</p></div><form onSubmit={login}><input className="pin-input" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, "").slice(0, 4))} aria-label="PIN de cuatro dígitos" autoFocus /><div className="pin-dots">{[0, 1, 2, 3].map(index => <i key={index} className={pin.length > index ? "filled" : ""} />)}</div><div className="pin-pad">{["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(number => <button type="button" key={number} onClick={() => pad(number)}>{number}</button>)}<button type="button" className="alt" onClick={() => pad("clear")}>C</button><button type="button" onClick={() => pad("0")}>0</button><button type="button" className="alt" onClick={() => pad("back")}>←</button></div><button type="submit" className="primary-button full">Entrar al sistema <ChevronRight size={18} /></button></form>{error && <p className="form-error">{error}</p>}<p className="login-help">Si es una instalación nueva, el administrador debe configurar y resguardar los PINes del personal antes de iniciar operación.</p></section></div>;
}

function LoadingPanel() { return <div className="loading-panel"><span className="loading-pulse" />Recuperando el estado del servidor local…</div>; }

function PosView(props: { state: PosState; categories: string[]; category: string; setCategory: (value: string) => void; search: string; setSearch: (value: string) => void; cart: CartItem[]; addToCart: (product: Product) => void; changeQty: (id: string, change: number) => void; clearCart: () => void; mode: "direct" | "table" | "delivery" | "pickup"; setMode: (mode: "direct" | "table" | "delivery" | "pickup") => void; selectedTable: string; setSelectedTable: (id: string) => void; customer: { name: string; phone: string; address: string }; setCustomer: (value: { name: string; phone: string; address: string }) => void; note: string; setNote: (value: string) => void; payment: PaymentMethod; setPayment: (value: PaymentMethod) => void; createOrder: () => void }) {
  const { state, categories, category, setCategory, search, setSearch, cart, addToCart, changeQty, clearCart, mode, setMode, selectedTable, setSelectedTable, customer, setCustomer, note, setNote, payment, setPayment, createOrder } = props;
  const subtotal = cart.reduce((total, line) => total + line.product.price * line.qty, 0) + (mode === "delivery" ? state.settings.deliveryFee : 0);
  const tax = subtotal * state.settings.taxRate;
  const total = subtotal + tax;
  const orderModes = ([ ["direct", "Mostrador"], ["table", "Mesa", state.settings.features.tables], ["delivery", "Delivery", state.settings.features.delivery], ["pickup", "Retiro", state.settings.features.pickup] ] as const).filter(([, , enabled]) => enabled !== false);
  return <div className="pos-workspace"><section className="catalog-pane"><div className="pos-toolbar"><div className="search-box"><Search size={18} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar producto o categoría" /></div><span className="soft-label">{state.products.filter(product => product.active && product.type === "sellable").length} productos</span></div><div className="category-row">{categories.map(item => <button key={item} className={`category-chip ${category === item ? "selected" : ""}`} onClick={() => setCategory(item)}>{item}</button>)}</div><div className="product-grid">{state.products.filter(product => product.active && product.type === "sellable" && product.stock > 0 && (category === "Todas" || product.category === category) && product.name.toLowerCase().includes(search.toLowerCase())).map(product => <button className="product-card" key={product.id} onClick={() => addToCart(product)}><span className="product-emoji">{product.emoji}</span><span className="product-category">{product.category}</span><b>{product.name}</b><div><strong>{money(product.price, state.settings.currency)}</strong><small>{product.stock} disponibles</small></div></button>)}{!state.products.some(product => product.active && product.type === "sellable" && product.stock > 0 && (category === "Todas" || product.category === category) && product.name.toLowerCase().includes(search.toLowerCase())) && <div className="empty-note">No hay productos disponibles con este filtro.</div>}</div></section><aside className="cart-pane"><div className="cart-header"><div><p className="eyebrow">Nueva orden</p><h2>Carrito de servicio</h2></div><button className="clear-cart" onClick={clearCart} disabled={!cart.length}><X size={17} /></button></div><div className="order-modes">{orderModes.map(([value, label]) => <button key={value} className={mode === value ? "selected" : ""} onClick={() => setMode(value)}>{label}</button>)}</div>{mode === "table" && <select className="field-control" value={selectedTable} onChange={event => setSelectedTable(event.target.value)}><option value="">Seleccionar mesa</option>{state.tables.map(table => <option key={table.id} value={table.id}>{table.name} · {table.zone} {table.status === "occupied" ? "· ocupada" : ""}</option>)}</select>}{(mode === "delivery" || mode === "pickup") && <div className="customer-fields"><input className="field-control" value={customer.name} onChange={event => setCustomer({ ...customer, name: event.target.value })} placeholder="Nombre del cliente" /><input className="field-control" value={customer.phone} onChange={event => setCustomer({ ...customer, phone: event.target.value })} placeholder="Teléfono" />{mode === "delivery" && <input className="field-control" value={customer.address} onChange={event => setCustomer({ ...customer, address: event.target.value })} placeholder="Dirección de entrega" />}</div>}<div className="cart-lines">{cart.length ? cart.map(line => <div className="cart-line" key={line.product.id}><span>{line.product.emoji}</span><div><b>{line.product.name}</b><small>{money(line.product.price, state.settings.currency)} c/u</small></div><div className="quantity-control"><button onClick={() => changeQty(line.product.id, -1)}><Minus size={14} /></button><b>{line.qty}</b><button onClick={() => changeQty(line.product.id, 1)}><Plus size={14} /></button></div><strong>{money(line.product.price * line.qty, state.settings.currency)}</strong></div>) : <div className="empty-cart"><ShoppingBag size={27} /><span>Añade productos para crear una orden.</span></div>}</div><textarea className="field-control order-note" value={note} onChange={event => setNote(event.target.value)} placeholder={state.settings.features.barStation ? "Nota general para cocina o bar" : "Nota general para cocina"} />{mode === "direct" && <div className="payment-strip">{(["cash", "card", "transfer"] as PaymentMethod[]).map(method => <button key={method} className={payment === method ? "selected" : ""} onClick={() => setPayment(method)}>{method === "cash" ? <Banknote size={16} /> : method === "card" ? <CreditCard size={16} /> : <ReceiptText size={16} />}{paymentLabel[method]}</button>)}</div>}<div className="cart-total"><div><span>Subtotal{mode === "delivery" ? " + envío" : ""}</span><b>{money(subtotal, state.settings.currency)}</b></div><div><span>Impuesto ({Math.round(state.settings.taxRate * 100)}%)</span><b>{money(tax, state.settings.currency)}</b></div><div className="total-line"><span>Total</span><strong>{money(total, state.settings.currency)}</strong></div></div><button className="primary-button full send-order" onClick={createOrder}>{mode === "direct" ? "Cobrar y enviar" : "Enviar a producción"}<ChevronRight size={18} /></button></aside></div>;
}

function SplitPaymentDialog({ state, currency, onClose, onConfirm }: { state: PaymentDialogState; currency: string; onClose: () => void; onConfirm: (payments: PaymentAllocation[]) => void }) {
  const [rows, setRows] = useState<PaymentAllocation[]>([{ method: "cash", amount: state.total, label: "Persona 1" }]);
  const paid = Number(rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0).toFixed(2));
  const remaining = Number((state.total - paid).toFixed(2));
  const change = (index: number, field: keyof PaymentAllocation, value: string) => setRows(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: field === "amount" ? Number(value) : value } : row));
  const addRow = () => setRows(current => [...current, { method: "card", amount: Math.max(0, remaining), label: `Persona ${current.length + 1}` }]);
  const removeRow = (index: number) => setRows(current => current.length > 1 ? current.filter((_, rowIndex) => rowIndex !== index) : current);
  const valid = rows.length > 0 && rows.every(row => row.label?.trim() && ["cash", "card", "transfer"].includes(row.method) && Number(row.amount) > 0) && remaining === 0;
  return <div className="payment-dialog-backdrop" role="dialog" aria-modal="true" aria-label={state.title}><section className="payment-dialog"><div className="payment-dialog-head"><div><p className="eyebrow">Cobro seguro</p><h2>{state.title}</h2><span>Total a cobrar <b>{money(state.total, currency)}</b></span></div><button className="clear-cart" onClick={onClose}><X size={18} /></button></div><div className="payment-rows">{rows.map((row, index) => <div className="payment-row" key={index}><input className="field-control" value={row.label || ""} onChange={event => change(index, "label", event.target.value)} placeholder={`Persona ${index + 1}`} /><select className="field-control" value={row.method} onChange={event => change(index, "method", event.target.value)}><option value="cash">Efectivo</option><option value="card">Tarjeta</option><option value="transfer">Transferencia</option></select><input className="field-control" value={String(row.amount)} onChange={event => change(index, "amount", event.target.value)} inputMode="decimal" /><button className="tiny-button danger" disabled={rows.length === 1} onClick={() => removeRow(index)}>Quitar</button></div>)}</div><div className="payment-balance"><span>Registrado <b>{money(paid, currency)}</b></span><strong className={remaining === 0 ? "balanced" : "pending"}>{remaining === 0 ? "Total cuadrado" : `Faltan ${money(remaining, currency)}`}</strong></div><div className="dialog-actions"><button className="outline-button" onClick={addRow}>Añadir aportación</button><button className="primary-button" disabled={!valid} onClick={() => onConfirm(rows.map(row => ({ ...row, amount: Number(Number(row.amount).toFixed(2)) })))}>Confirmar cobro</button></div></section></div>;
}

function TablesView({ state, checkout, openPayment, transfer, openTable }: { state: PosState; checkout: (tableId: string, method: PaymentMethod, payments?: PaymentAllocation[]) => void; openPayment: (id: string, total: number) => void; transfer: (fromTableId: string, toTableId: string) => void; openTable: (tableId: string) => void }) {
  const zones = Array.from(new Set(state.tables.map(table => table.zone)));
  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({});
  const activeOrders = (tableId: string) => state.orders.filter(order => order.tableId === tableId && order.status !== "cancelled" && order.paymentStatus === "unpaid");
  const settle = (tableId: string, total: number) => {
    const method = methods[tableId] || "cash";
    if (method !== "mixed") return checkout(tableId, method);
    openPayment(tableId, total);
  };
  return <div className="section-stack"><SectionIntro eyebrow="Mapa de planta" title="Mesas y comandas" description="Abre, transfiere y cobra mesas; el pago mixto conserva el desglose de efectivo y tarjeta." /><div className="table-zones">{zones.map(zone => <section key={zone} className="zone-block"><div className="zone-heading"><MapPinned size={18} /><h3>{zone}</h3></div><div className="table-grid">{state.tables.filter(table => table.zone === zone).map(table => { const orders = activeOrders(table.id); const consumption = orders.reduce((sum, order) => sum + order.items.reduce((total, item) => total + item.price * item.qty, 0), 0); const total = Number((consumption * (1 + state.settings.taxRate)).toFixed(2)); const freeTables = state.tables.filter(candidate => candidate.status === "free" && candidate.id !== table.id); return <article className={`table-card ${table.status}`} key={table.id}><div className="table-card-head"><span className="table-state" /><div><p>{table.status === "occupied" ? "En servicio" : "Disponible"}</p><h4>{table.name}</h4></div><span>{table.capacity} pax</span></div>{orders.length ? <><div className="table-orders">{orders.map(order => <span key={order.id}>{order.station === "bar" ? "Bar" : "Cocina"} · {statusLabel[order.status]}</span>)}</div><div className="table-consumption"><span>Consumo pendiente</span><b>{money(total, state.settings.currency)}</b></div><div className="table-actions"><select value={methods[table.id] || "cash"} onChange={event => setMethods({ ...methods, [table.id]: event.target.value as PaymentMethod })}>{(["cash", "card", "transfer", "mixed"] as PaymentMethod[]).map(method => <option key={method} value={method}>{paymentLabel[method]}</option>)}</select><button className="outline-button" onClick={() => settle(table.id, total)}>Cobrar</button></div>{freeTables.length > 0 && <div className="table-transfer"><select value={transferTargets[table.id] || ""} onChange={event => setTransferTargets({ ...transferTargets, [table.id]: event.target.value })}><option value="">Mover a mesa libre</option>{freeTables.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.zone}</option>)}</select><button className="tiny-button" disabled={!transferTargets[table.id]} onClick={() => transfer(table.id, transferTargets[table.id]!)}>Transferir</button></div>}</> : <div className="table-empty">Sin comandas activas</div>}<button className="table-open-button" onClick={() => openTable(table.id)}>{table.status === "occupied" ? "Añadir a comanda" : "Abrir mesa"}<ChevronRight size={16} /></button></article>; })}</div></section>)}</div></div>;
}

function KdsView({ state, stationFilter, setStationFilter, advance }: { state: PosState; stationFilter: "all" | Station; setStationFilter: (station: "all" | Station) => void; advance: (orderId: string, status: OrderStatus) => void }) {
  const [, setClockTick] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setClockTick(tick => tick + 1), 30_000); return () => window.clearInterval(timer); }, []);
  const stations = ([state.settings.features.kitchenStation ? "kitchen" : null, state.settings.features.barStation ? "bar" : null].filter(Boolean) as Station[]);
  const visible = state.orders.filter(order => stations.includes(order.station) && ["pending", "preparing", "ready"].includes(order.status) && (stationFilter === "all" || order.station === stationFilter));
  const columns: { status: OrderStatus; title: string; icon: string }[] = [{ status: "pending", title: "Pendientes", icon: "⌛" }, { status: "preparing", title: "En preparación", icon: "🔥" }, { status: "ready", title: "Listas", icon: "🛎" }];
  const stationTitle = state.settings.features.kitchenStation && state.settings.features.barStation ? "Cocina y bar" : state.settings.features.barStation ? "Bar" : "Cocina";
  return <div className="section-stack"><div className="kds-head"><SectionIntro eyebrow="Kitchen Display System" title={stationTitle} description="Cada cambio se comparte al instante con meseros, caja y reparto." /><div className="station-filter"><button className={stationFilter === "all" ? "selected" : ""} onClick={() => setStationFilter("all")}>Todo</button>{state.settings.features.kitchenStation && <button className={stationFilter === "kitchen" ? "selected" : ""} onClick={() => setStationFilter("kitchen")}>Cocina</button>}{state.settings.features.barStation && <button className={stationFilter === "bar" ? "selected" : ""} onClick={() => setStationFilter("bar")}>Bar</button>}</div></div><div className="kds-board">{columns.map(column => <section className="kds-column" key={column.status}><div className="kds-column-head"><span>{column.icon}</span><h3>{column.title}</h3><b>{visible.filter(order => order.status === column.status).length}</b></div><div className="kds-list">{visible.filter(order => order.status === column.status).map(order => <article className={`kds-ticket ${order.station}`} key={order.id}><div className="ticket-top"><div><span className="station-pill">{order.station === "bar" ? "BAR" : "COCINA"}</span><h4>{order.code}</h4></div><span className="timer">{minutesSince(order.createdAt)}</span></div><p className="ticket-context">{order.origin === "table" ? order.tableName : order.customerName} · {order.origin === "delivery" ? "Delivery" : order.origin === "pickup" ? "Retiro" : order.origin === "direct" ? "Mostrador" : "Mesa"}</p><ul>{order.items.map((item, index) => <li key={`${item.productId}-${index}`}><b>{item.qty}×</b>{item.name}{item.note && <small>{item.note}</small>}</li>)}</ul>{order.note && <p className="ticket-note">{order.note}</p>}{getNextOrderStatus(order.status) && <button className="primary-button ticket-action" onClick={() => advance(order.id, getNextOrderStatus(order.status)!)}>{getNextOrderStatus(order.status) === "preparing" ? "Iniciar preparación" : getNextOrderStatus(order.status) === "ready" ? "Marcar listo" : "Entregar"}<ChevronRight size={16} /></button>}</article>)}{!visible.some(order => order.status === column.status) && <div className="empty-column">No hay comandas en esta etapa.</div>}</div></section>)}</div></div>;
}

function DeliveryView({ state, session, update, checkout }: { state: PosState; session: Session; update: (id: string, update: { status?: Delivery["status"]; courierId?: string | null }) => void; checkout: (id: string, method: PaymentMethod, payments?: PaymentAllocation[]) => void }) {
  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const couriers = state.employees.filter(employee => employee.role === "courier" && employee.active);
  const deliveries = session.employee.role === "courier" ? state.deliveries.filter(delivery => delivery.courierId === session.employee.id) : state.deliveries;
  const active = deliveries.filter(delivery => !["delivered", "cancelled"].includes(delivery.status));
  return <div className="section-stack"><SectionIntro eyebrow="Despacho" title="Delivery y retiro" description="Monitorea desde la recepción del pedido hasta la entrega o el retiro en local." /><div className="metric-grid"><Metric label="Activos" value={String(active.length)} icon={<Truck />} /><Metric label="En ruta" value={String(deliveries.filter(delivery => delivery.status === "on_route").length)} icon={<MapPinned />} /><Metric label="Entregados" value={String(deliveries.filter(delivery => delivery.status === "delivered").length)} icon={<ChevronRight />} /><Metric label="Por cobrar" value={money(deliveries.filter(delivery => delivery.paymentStatus === "unpaid").reduce((total, delivery) => { const orders = state.orders.filter(order => order.deliveryId === delivery.id); return total + orders.reduce((sum, order) => sum + order.items.reduce((acc, item) => acc + item.price * item.qty, 0), 0) + delivery.fee; }, 0), state.settings.currency)} icon={<WalletCards />} /></div><div className="delivery-list">{deliveries.map(delivery => { const courier = state.employees.find(employee => employee.id === delivery.courierId); const next = getNextDeliveryStatus(delivery.status); return <article className="delivery-card" key={delivery.id}><div className="delivery-main"><div className="delivery-code"><span className={`delivery-status ${delivery.status}`}>{deliveryLabel[delivery.status]}</span><h3>{delivery.code}</h3></div><div><b>{delivery.customerName}</b><p>{delivery.type === "delivery" ? delivery.address : "Retiro en local"} · {delivery.phone}</p></div></div><div className="delivery-meta"><span>Creado {minutesSince(delivery.createdAt)}</span><span>Envío {money(delivery.fee, state.settings.currency)}</span><span>{delivery.paymentStatus === "paid" ? `Pagado · ${delivery.paymentMethod ? paymentLabel[delivery.paymentMethod] : ""}` : "Pendiente de cobro"}</span></div><div className="delivery-actions">{session.employee.role !== "courier" && <select value={delivery.courierId || ""} onChange={event => update(delivery.id, { courierId: event.target.value || null })}><option value="">Asignar repartidor</option>{couriers.map(courierOption => <option key={courierOption.id} value={courierOption.id}>{courierOption.name}</option>)}</select>}{courier && <span className="assigned-courier">Asignado: {courier.name}</span>}{next && <button className="outline-button" onClick={() => update(delivery.id, { status: next })}>{next === "on_route" ? "Despachar" : deliveryLabel[next]}</button>}{delivery.paymentStatus === "unpaid" && session.employee.role !== "courier" && <><select value={methods[delivery.id] || "cash"} onChange={event => setMethods({ ...methods, [delivery.id]: event.target.value as PaymentMethod })}>{(["cash", "card", "transfer"] as PaymentMethod[]).map(method => <option key={method} value={method}>{paymentLabel[method]}</option>)}</select><button className="primary-button compact" onClick={() => checkout(delivery.id, methods[delivery.id] || "cash")}>Cobrar</button></>}</div></article>; })}{!deliveries.length && <div className="empty-note">No existen pedidos de delivery o retiro para esta estación.</div>}</div></div>;
}

function DeliveryViewWithTickets(props: { state: PosState; session: Session; update: (id: string, update: { status?: Delivery["status"]; courierId?: string | null }) => void; checkout: (id: string, method: PaymentMethod, payments?: PaymentAllocation[]) => void; openPayment: (id: string, total: number) => void }) {
  const deliverySales = props.state.sales.filter(sale => sale.orderIds.some(orderId => props.state.orders.some(order => order.id === orderId && order.deliveryId)));
  const settleMixed = (delivery: Delivery) => { const total = Number((props.state.orders.filter(order => order.deliveryId === delivery.id).reduce((sum, order) => sum + order.items.reduce((itemTotal, item) => itemTotal + item.price * item.qty, 0), 0) + delivery.fee).toFixed(2)); props.openPayment(delivery.id, total); };
  return <><DeliveryView {...props} /><section className="panel-card delivery-tickets"><h3><WalletCards size={18} />Cobros y tickets de delivery</h3><div className="sales-list">{props.session.employee.role !== "courier" && props.state.deliveries.filter(delivery => delivery.paymentStatus === "unpaid").map(delivery => <div key={`mixed-${delivery.id}`}><p><b>{delivery.code}</b><small>Pago pendiente · {delivery.customerName}</small></p><button className="tiny-button" onClick={() => settleMixed(delivery)}>Pago mixto o dividido</button></div>)}{deliverySales.map(sale => <div key={sale.id}><p><b>{sale.code}</b><small>{formatDate(sale.createdAt)} · {paymentLabel[sale.paymentMethod]}</small></p><div className="sale-actions"><b>{money(sale.total, props.state.settings.currency)}</b><button className="tiny-button" onClick={() => printOperationalTicket(props.state, sale)}><Printer size={13} />Ticket</button></div></div>)}{!deliverySales.length && <p className="muted-copy">Los tickets aparecerán aquí después de cobrar un pedido de delivery o retiro.</p>}</div></section></>;
}

function CashView({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const [opening, setOpening] = useState("0"); const [move, setMove] = useState({ type: "out" as "in" | "out", amount: "", reason: "" }); const [counted, setCounted] = useState("");
  const run = async (event: string, payload: unknown, success: string) => { try { await requestPos(event, payload); notify(success); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo actualizar la caja."); } };
  const shift = state.openShift;
  const cashSales = shift ? state.sales.filter(sale => sale.createdAt >= shift.openedAt).reduce((total, sale) => total + sale.payments.filter(payment => payment.method === "cash").reduce((sum, payment) => sum + payment.amount, 0), 0) : 0;
  const movements = shift ? state.cashMovements.filter(item => item.shiftId === shift.id) : [];
  const expected = shift ? shift.openingFloat + cashSales + movements.filter(item => item.type === "in").reduce((sum, item) => sum + item.amount, 0) - movements.filter(item => item.type === "out").reduce((sum, item) => sum + item.amount, 0) : 0;
  return <div className="section-stack"><SectionIntro eyebrow="Control de efectivo" title="Caja y turnos" description="El corte se calcula con ventas en efectivo y movimientos registrados durante el turno." />{!shift ? <section className="cash-open-card"><DoorOpen size={30} /><div><h3>No hay una caja abierta</h3><p>Abre el turno con el fondo inicial para comenzar a cobrar.</p></div><div className="inline-form"><input className="field-control" value={opening} onChange={event => setOpening(event.target.value)} inputMode="decimal" /><button className="primary-button compact" onClick={() => run("cash:open", { openingFloat: Number(opening) }, "Caja abierta.")}>Abrir turno</button></div></section> : <><div className="cash-summary"><article><span>Turno</span><b>{shift.code}</b><small>Abierto {formatDate(shift.openedAt)}</small></article><article><span>Fondo inicial</span><b>{money(shift.openingFloat, state.settings.currency)}</b><small>Registrado al abrir</small></article><article><span>Ventas en efectivo</span><b>{money(cashSales, state.settings.currency)}</b><small>{state.sales.filter(sale => sale.paymentMethod === "cash").length} tickets</small></article><article className="highlight"><span>Efectivo esperado</span><b>{money(expected, state.settings.currency)}</b><small>Antes de contar caja</small></article></div><div className="cash-columns"><section className="panel-card"><h3><Banknote size={18} /> Movimiento de caja</h3><div className="movement-form"><select className="field-control" value={move.type} onChange={event => setMove({ ...move, type: event.target.value as "in" | "out" })}><option value="out">Salida de caja</option><option value="in">Entrada de caja</option></select><input className="field-control" value={move.amount} onChange={event => setMove({ ...move, amount: event.target.value })} placeholder="Monto" inputMode="decimal" /><input className="field-control" value={move.reason} onChange={event => setMove({ ...move, reason: event.target.value })} placeholder="Motivo" /><button className="outline-button" onClick={() => { run("cash:move", { type: move.type, amount: Number(move.amount), reason: move.reason }, "Movimiento registrado."); setMove({ type: "out", amount: "", reason: "" }); }}>Registrar</button></div><div className="movement-list">{movements.map(item => <div key={item.id}><span className={`movement-type ${item.type}`}>{item.type === "in" ? "Entrada" : "Salida"}</span><p>{item.reason}<small>{formatDate(item.createdAt)}</small></p><b>{item.type === "in" ? "+" : "−"}{money(item.amount, state.settings.currency)}</b></div>)}{!movements.length && <p className="muted-copy">Aún no hay movimientos en este turno.</p>}</div></section><section className="panel-card close-shift"><h3><ReceiptText size={18} /> Corte de caja</h3><p>El esperado es <b>{money(expected, state.settings.currency)}</b>. Cuenta el efectivo físico y registra el cierre.</p><input className="field-control" value={counted} onChange={event => setCounted(event.target.value)} placeholder="Efectivo contado" inputMode="decimal" /><button className="primary-button full" onClick={() => run("cash:close", { countedCash: Number(counted) }, "Turno cerrado y diferencia registrada.")}>Cerrar turno</button></section></div></>}</div>;
}

function ProductsView({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const empty = { sku: "", name: "", category: "", price: "", cost: "", stock: "", minStock: "", station: "kitchen" as Station, emoji: "🍽️" }; const [form, setForm] = useState(empty); const [showForm, setShowForm] = useState(false);
  const save = async () => { try { await requestPos("product:save", { ...form, price: Number(form.price), cost: Number(form.cost), stock: Number(form.stock), minStock: Number(form.minStock) }); setForm(empty); setShowForm(false); notify("Producto guardado."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo guardar el producto."); } };
  return <div className="section-stack"><div className="section-action-head"><SectionIntro eyebrow="Catálogo" title="Productos y menú" description="Gestiona los artículos que se venden y define a qué estación llega cada uno." /><button className="primary-button compact" onClick={() => setShowForm(open => !open)}><Plus size={16} />Nuevo producto</button></div>{showForm && <section className="product-form panel-card"><div className="form-grid">{([ ["sku", "SKU"], ["name", "Nombre"], ["category", "Categoría"], ["price", "Precio"], ["cost", "Costo"], ["stock", "Stock inicial"], ["minStock", "Stock mínimo"], ["emoji", "Icono" ]] as [keyof typeof form, string][]).map(([key, label]) => <label key={key}>{label}<input className="field-control" value={form[key]} onChange={event => setForm({ ...form, [key]: event.target.value })} /></label>)}<label>Estación<select className="field-control" value={form.station} onChange={event => setForm({ ...form, station: event.target.value as Station })}><option value="kitchen">Cocina</option><option value="bar">Bar</option></select></label></div><button className="primary-button compact" onClick={save}>Guardar producto</button></section>}<div className="products-table panel-card"><div className="data-table-head"><span>Producto</span><span>Estación</span><span>Precio</span><span>Stock</span><span>Estado</span></div>{state.products.map(product => <div className="data-table-row" key={product.id}><div className="product-name-cell"><span>{product.emoji}</span><div><b>{product.name}</b><small>{product.sku} · {product.category}</small></div></div><span>{product.station === "bar" ? "Bar" : "Cocina"}</span><b>{money(product.price, state.settings.currency)}</b><span>{product.stock} / mín. {product.minStock}</span><span className={`stock-badge ${product.stock === 0 ? "out" : product.stock <= product.minStock ? "low" : "ok"}`}>{product.stock === 0 ? "Agotado" : product.stock <= product.minStock ? "Bajo" : "Disponible"}</span></div>)}</div></div>;
}

function InventoryView({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const adjust = async (product: Product) => { const qty = window.prompt(`Ajuste de stock para ${product.name}. Usa positivo para entrada y negativo para salida.`); if (!qty) return; const reason = window.prompt("Motivo del movimiento:"); if (!reason) return; try { await requestPos("inventory:adjust", { productId: product.id, update: { qty: Number(qty), reason } }); notify("Inventario actualizado."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo actualizar el inventario."); } };
  return <div className="section-stack"><SectionIntro eyebrow="Existencias" title="Inventario y kardex" description="Control de unidades, alertas de mínimos y registro auditable de todos los movimientos." /><div className="metric-grid"><Metric label="Ítems activos" value={String(state.products.filter(product => product.active).length)} icon={<Boxes />} /><Metric label="Stock bajo" value={String(state.products.filter(product => product.stock <= product.minStock && product.stock > 0).length)} icon={<BellRing />} /><Metric label="Agotados" value={String(state.products.filter(product => product.stock === 0).length)} icon={<X />} /><Metric label="Valor de inventario" value={money(state.products.reduce((total, product) => total + product.cost * product.stock, 0), state.settings.currency)} icon={<WalletCards />} /></div><div className="inventory-layout"><section className="panel-card"><h3>Existencias actuales</h3><div className="stock-list">{state.products.map(product => <div key={product.id}><span>{product.emoji}</span><p><b>{product.name}</b><small>{product.sku} · mín. {product.minStock}</small></p><strong className={product.stock <= product.minStock ? "stock-warning" : ""}>{product.stock}</strong><button className="tiny-button" onClick={() => adjust(product)}>Ajustar</button></div>)}</div></section><section className="panel-card"><h3>Kardex reciente</h3><div className="movement-list">{state.inventoryMovements.map(item => <div key={item.id}><span className={`movement-type ${item.qty >= 0 ? "in" : "out"}`}>{item.type}</span><p>{item.productName}<small>{item.reason} · {formatDate(item.createdAt)}</small></p><b>{item.qty > 0 ? "+" : ""}{item.qty} · {item.resultingStock}</b></div>)}</div></section></div></div>;
}

function PersonalView({ state }: { state: PosState }) {
  const active = state.attendance.filter(item => !item.checkOut); const employeeHours = (employee: Employee) => state.attendance.filter(item => item.employeeId === employee.id).reduce((total, item) => { const end = item.checkOut ? new Date(item.checkOut).getTime() : Date.now(); return total + Math.max(0, end - new Date(item.checkIn).getTime()) / 3_600_000; }, 0);
  return <div className="section-stack"><SectionIntro eyebrow="Equipo" title="Personal y asistencia" description="Cada acceso por PIN abre un registro de asistencia y cerrarlo finaliza el turno de trabajo." /><div className="metric-grid"><Metric label="En turno ahora" value={String(active.length)} icon={<UsersRound />} /><Metric label="Costo laboral estimado" value={money(state.reports.labor, state.settings.currency)} icon={<WalletCards />} /><Metric label="Registros" value={String(state.attendance.length)} icon={<ClipboardList />} /><Metric label="Empleados activos" value={String(state.employees.filter(employee => employee.active).length)} icon={<ChefHat />} /></div><div className="personal-layout"><section className="panel-card"><h3>Resumen por empleado</h3><div className="staff-list">{state.employees.map(employee => { const hours = employeeHours(employee); return <div key={employee.id}><div className="staff-avatar">{employee.name.charAt(0)}</div><p><b>{employee.name}</b><small>{roleLabel[employee.role]} · ${employee.hourlyRate.toFixed(2)}/h</small></p><span>{hours.toFixed(1)} h</span><span className={active.some(item => item.employeeId === employee.id) ? "online-tag" : "offline-tag"}>{active.some(item => item.employeeId === employee.id) ? "En turno" : "Fuera"}</span></div>; })}</div></section><section className="panel-card"><h3>Últimas asistencias</h3><div className="attendance-list">{state.attendance.slice(0, 20).map(record => <div key={record.id}><p><b>{record.employeeName}</b><small>Entrada {formatDate(record.checkIn)}</small></p><span>{record.checkOut ? `Salida ${formatDate(record.checkOut)}` : `En curso · ${minutesSince(record.checkIn)}`}</span></div>)}</div></section></div></div>;
}

function ReportsView({ state }: { state: PosState }) { return <div className="section-stack"><SectionIntro eyebrow="Cierre operativo" title="Ventas y reportes" description="Indicadores calculados desde órdenes cobradas, costos de productos y asistencia registrada." /><div className="metric-grid report-metrics"><Metric label="Ingresos" value={money(state.reports.revenue, state.settings.currency)} icon={<WalletCards />} /><Metric label="Órdenes" value={String(state.reports.orders)} icon={<ShoppingBag />} /><Metric label="Ticket promedio" value={money(state.reports.avgTicket, state.settings.currency)} icon={<ReceiptText />} /><Metric label="Utilidad aproximada" value={money(state.reports.profit, state.settings.currency)} icon={<BarChart3 />} /></div><div className="report-layout"><section className="panel-card revenue-card"><h3>Composición de ingresos</h3><div className="report-bars"><Bar label="Ingresos" value={state.reports.revenue} max={Math.max(state.reports.revenue, 1)} color="var(--accent)" /><Bar label="Costo de productos" value={state.reports.cost} max={Math.max(state.reports.revenue, 1)} color="var(--sun)" /><Bar label="Costo laboral" value={state.reports.labor} max={Math.max(state.reports.revenue, 1)} color="var(--rose)" /><Bar label="Utilidad" value={Math.max(0, state.reports.profit)} max={Math.max(state.reports.revenue, 1)} color="var(--ink)" /></div></section><section className="panel-card"><h3>Últimas ventas</h3><div className="sales-list">{state.sales.slice(0, 12).map(sale => <div key={sale.id}><p><b>{sale.code}</b><small>{formatDate(sale.createdAt)} · {paymentLabel[sale.paymentMethod]}</small></p><div className="sale-actions"><b>{money(sale.total, state.settings.currency)}</b><button className="tiny-button" onClick={() => printOperationalTicket(state, sale)}><Printer size={13} />Ticket</button></div></div>)}{!state.sales.length && <p className="muted-copy">Aún no hay ventas cobradas.</p>}</div></section></div></div>; }

function AdminView({ state }: { state: PosState }) { return <div className="section-stack"><SectionIntro eyebrow="Supervisión" title="Administración local" description="Vista de control del servidor, roles establecidos y trazabilidad de acciones sensibles." /><div className="admin-grid"><section className="panel-card"><h3>Roles y permisos</h3><div className="role-grid">{Object.entries(state.permissions).map(([role, permissions]) => <div key={role}><b>{roleLabel[role as Role]}</b><p>{permissions.join(" · ")}</p></div>)}</div></section><section className="panel-card"><h3>Auditoría reciente</h3><div className="audit-list">{state.audit.map(entry => <div key={entry.id}><span>{formatDate(entry.createdAt)}</span><p><b>{entry.event}</b> · {entry.detail}<small>{entry.actor}</small></p></div>)}</div></section></div></div>; }

function BusinessSetupView({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const [businessName, setBusinessName] = useState(state.settings.businessName); const [profile, setProfile] = useState<BusinessProfile>(state.settings.profile); const [taxRate, setTaxRate] = useState(String(Math.round(state.settings.taxRate * 100))); const [deliveryFee, setDeliveryFee] = useState(String(state.settings.deliveryFee)); const [lanAddress, setLanAddress] = useState(state.settings.lanAddress); const [adminPin, setAdminPin] = useState(""); const [initialStaff, setInitialStaff] = useState([{ name: "", role: "cashier" as const, pin: "" }, { name: "", role: "kitchen" as const, pin: "" }]);
  const labels: Record<BusinessProfile, string> = { taqueria: "Taquería / comida rápida", cafe: "Cafetería", restaurant: "Restaurante con mesas", bar: "Bar" };
  const descriptions: Record<BusinessProfile, string> = { taqueria: "Mostrador, cocina, retiro y delivery; no muestra mapa de mesas.", cafe: "Mesas, cafetería/bar, retiro y delivery para operación ágil.", restaurant: "Mesas, meseros, cocina, bar, delivery y caja completa.", bar: "Barra, mesas, comandas hacia bar y cierre de cuentas." };
  const save = async () => { try { const payload = { businessName, profile, taxRate: Number(taxRate) / 100, deliveryFee: Number(deliveryFee), lanAddress, adminPin, staff: initialStaff }; await requestPos(state.settings.setupCompleted ? "business:configure" : "setup:complete", payload); setAdminPin(""); notify(state.settings.setupCompleted ? "Perfil de negocio aplicado a todas las estaciones." : "Instalación segura completada. Ya puedes crear el personal adicional."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo actualizar el negocio."); } };
  const backupNow = async () => { try { await requestPos("backup:create"); notify("Respaldo local creado correctamente."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo crear el respaldo."); } };
  const restore = async (fileName: string) => { if (!window.confirm(`¿Restaurar ${fileName}? Se reemplazarán los datos actuales y todas las sesiones deberán iniciar nuevamente.`)) return; try { await requestPos("backup:restore", { fileName }); sessionStorage.removeItem("uastasi-local-session"); notify("Respaldo restaurado. Inicia sesión nuevamente."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo restaurar el respaldo."); } };
  const stationUrl = state.settings.lanAddress ? `http://${state.settings.lanAddress}:${state.server.port}` : typeof window === "undefined" ? `http://IP-DEL-SERVIDOR:${state.server.port}` : window.location.origin;
  return <div className="section-stack">
    <SectionIntro eyebrow="Puesta en marcha" title="Negocio y servidor local" description={state.settings.setupCompleted ? "Selecciona el modelo de operación. El cambio de perfil actualiza zonas, flujos y estaciones en tiempo real." : "Completa esta configuración y define el administrador, caja y cocina antes de abrir la operación."} />
    <div className="setup-layout">
      <section className="panel-card setup-card">
        <div className="setup-card-heading"><Settings2 size={19} /><div><h3>{state.settings.setupCompleted ? "Perfil del negocio" : "Activación segura"}</h3><p>Selecciona el modelo operativo y protege los accesos iniciales del local.</p></div></div>
        <div className="profile-choice-grid">{(Object.keys(labels) as BusinessProfile[]).map(item => <button key={item} className={`profile-choice ${profile === item ? "selected" : ""}`} onClick={() => setProfile(item)}><b>{labels[item]}</b><span>{descriptions[item]}</span></button>)}</div>
        <div className="form-grid setup-form">
          <label>Nombre del negocio<input className="field-control" value={businessName} onChange={event => setBusinessName(event.target.value)} /></label>
          <label>Impuesto (%)<input className="field-control" value={taxRate} onChange={event => setTaxRate(event.target.value)} inputMode="decimal" /></label>
          <label>Tarifa de delivery<input className="field-control" value={deliveryFee} onChange={event => setDeliveryFee(event.target.value)} inputMode="decimal" /></label>
          <label>IP local de caja<input className="field-control" value={lanAddress} onChange={event => setLanAddress(event.target.value.replace(/^https?:\/\//, "").replace(/:\d+$/, ""))} placeholder="192.168.1.50" /></label>
          {!state.settings.setupCompleted && <>
            <label>Nuevo PIN de administrador<input className="field-control" type="password" value={adminPin} onChange={event => setAdminPin(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" maxLength={4} placeholder="4 dígitos" /></label>
            <label>Nombre de Caja<input className="field-control" value={initialStaff[0].name} onChange={event => setInitialStaff([{ ...initialStaff[0], name: event.target.value }, initialStaff[1]])} placeholder="Responsable de caja" /></label>
            <label>PIN de Caja<input className="field-control" type="password" value={initialStaff[0].pin} onChange={event => setInitialStaff([{ ...initialStaff[0], pin: event.target.value.replace(/\D/g, "").slice(0, 4) }, initialStaff[1]])} inputMode="numeric" maxLength={4} placeholder="4 dígitos" /></label>
            <label>Nombre de Cocina<input className="field-control" value={initialStaff[1].name} onChange={event => setInitialStaff([initialStaff[0], { ...initialStaff[1], name: event.target.value }])} placeholder="Responsable de cocina" /></label>
            <label>PIN de Cocina<input className="field-control" type="password" value={initialStaff[1].pin} onChange={event => setInitialStaff([initialStaff[0], { ...initialStaff[1], pin: event.target.value.replace(/\D/g, "").slice(0, 4) }])} inputMode="numeric" maxLength={4} placeholder="4 dígitos" /></label>
          </>}
        </div>
        <button className="primary-button compact" onClick={save}>{state.settings.setupCompleted ? "Guardar perfil" : "Activar instalación segura"}</button>
      </section>
      <section className="panel-card server-panel">
        <div className="setup-card-heading"><MonitorDot size={19} /><div><h3>Servidor de caja</h3><p>Esta computadora conserva las ventas y coordina las estaciones.</p></div></div>
        <div className="server-stat-grid"><div><span>Estado</span><b className="server-live"><Wifi size={14} />Activo</b></div><div><span>Estaciones conectadas</span><b>{state.server.connectedStations}</b></div><div><span>Iniciado</span><b>{formatDate(state.server.startedAt)}</b></div></div>
        <div className="station-link"><span>Dirección LAN para las estaciones</span><code>{stationUrl}</code></div>
        <ol className="server-steps"><li>Conecta caja, meseros, cocina y bar al mismo Wi‑Fi local.</li><li>Reserva una IP para la computadora de caja.</li><li>Abre la dirección mostrada desde cada estación.</li></ol>
        <div className="backup-guide"><div className="backup-head"><div><b>Respaldo local</b><code>{state.server.dataLocation}</code></div><button className="outline-button compact" onClick={backupNow}>Crear respaldo</button></div><p>Al terminar el turno, copia este archivo a una USB o disco externo. Restaurar una copia cerrará las sesiones activas.</p><div className="backup-list">{state.server.backups.slice(0, 4).map(backup => <div key={backup.fileName}><span><b>{formatDate(backup.createdAt)}</b><small>{(backup.size / 1024).toFixed(0)} KB</small></span><button className="tiny-button" onClick={() => restore(backup.fileName)}>Restaurar</button></div>)}{!state.server.backups.length && <small>Aún no hay respaldos creados desde esta caja.</small>}</div></div>
        <p className="ticket-note"><ReceiptText size={15} />{state.server.ticketDisclaimer}. CFDI se añadirá como módulo posterior.</p>
      </section>
    </div>
  </div>;
}

function ProductsViewEnhanced({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const blankForm = { sku: "", name: "", category: "", price: "", cost: "", stock: "", minStock: "", station: "kitchen" as Station, emoji: "🍽️" };
  const [form, setForm] = useState(blankForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const beginCreate = () => { setEditingId(null); setForm(blankForm); setShowForm(true); };
  const beginEdit = (product: Product) => { setEditingId(product.id); setForm({ sku: product.sku, name: product.name, category: product.category, price: String(product.price), cost: String(product.cost), stock: String(product.stock), minStock: String(product.minStock), station: product.station, emoji: product.emoji }); setShowForm(true); };
  const save = async () => {
    try {
      await requestPos("product:save", { ...form, id: editingId || undefined, price: Number(form.price), cost: Number(form.cost), stock: Number(form.stock), minStock: Number(form.minStock) });
      setShowForm(false); setEditingId(null); setForm(blankForm); notify(editingId ? "Producto actualizado y kardex registrado." : "Producto creado.");
    } catch (error) { notify(error instanceof Error ? error.message : "No se pudo guardar el producto."); }
  };
  const deactivate = async (product: Product) => {
    if (!window.confirm(`¿Dar de baja ${product.name} del catálogo?`)) return;
    try { await requestPos("product:save", { ...product, active: false }); notify("Producto dado de baja del catálogo."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo dar de baja el producto."); }
  };
  return <div className="section-stack"><div className="section-action-head"><SectionIntro eyebrow="Catálogo" title="Productos y menú" description="Da de alta, modifica o desactiva productos; los cambios de existencias quedan registrados en el kardex." /><button className="primary-button compact" onClick={beginCreate}><Plus size={16} />Nuevo producto</button></div>{showForm && <section className="product-form panel-card"><div className="form-grid"><label>SKU<input className="field-control" value={form.sku} onChange={event => setForm({ ...form, sku: event.target.value })} /></label><label>Nombre<input className="field-control" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label><label>Categoría<input className="field-control" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })} /></label><label>Precio<input className="field-control" value={form.price} onChange={event => setForm({ ...form, price: event.target.value })} inputMode="decimal" /></label><label>Costo<input className="field-control" value={form.cost} onChange={event => setForm({ ...form, cost: event.target.value })} inputMode="decimal" /></label><label>Stock<input className="field-control" value={form.stock} onChange={event => setForm({ ...form, stock: event.target.value })} inputMode="numeric" /></label><label>Stock mínimo<input className="field-control" value={form.minStock} onChange={event => setForm({ ...form, minStock: event.target.value })} inputMode="numeric" /></label><label>Icono<input className="field-control" value={form.emoji} onChange={event => setForm({ ...form, emoji: event.target.value })} /></label><label>Estación<select className="field-control" value={form.station} onChange={event => setForm({ ...form, station: event.target.value as Station })}><option value="kitchen">Cocina</option><option value="bar">Bar</option></select></label></div><div className="form-button-row"><button className="outline-button" onClick={() => setShowForm(false)}>Cancelar</button><button className="primary-button compact" onClick={save}>{editingId ? "Guardar cambios" : "Guardar producto"}</button></div></section>}<div className="products-table panel-card"><div className="data-table-head enhanced"><span>Producto</span><span>Estación</span><span>Precio</span><span>Stock</span><span>Estado</span><span>Acciones</span></div>{state.products.map(product => <div className="data-table-row enhanced" key={product.id}><div className="product-name-cell"><span>{product.emoji}</span><div><b>{product.name}</b><small>{product.sku} · {product.category}</small></div></div><span>{product.station === "bar" ? "Bar" : "Cocina"}</span><b>{money(product.price, state.settings.currency)}</b><span>{product.stock} / mín. {product.minStock}</span><span className={`stock-badge ${!product.active || product.stock === 0 ? "out" : product.stock <= product.minStock ? "low" : "ok"}`}>{!product.active ? "Inactivo" : product.stock === 0 ? "Agotado" : product.stock <= product.minStock ? "Bajo" : "Disponible"}</span><div className="product-actions"><button className="tiny-button" onClick={() => beginEdit(product)}>Editar</button>{product.active && <button className="tiny-button danger" onClick={() => deactivate(product)}>Baja</button>}</div></div>)}</div></div>;
}

function ProductsViewWithRecipes({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  return <div className="section-stack"><ProductsViewFinal state={state} notify={notify} /><RecipeManager state={state} notify={notify} /></div>;
}

function RecipeManager({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const sellables = state.products.filter(product => product.type === "sellable" && product.active);
  const ingredients = state.products.filter(product => product.type === "ingredient" && product.active);
  const [productId, setProductId] = useState(sellables[0]?.id || "");
  const selected = sellables.find(product => product.id === productId) || sellables[0];
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  useEffect(() => { if (selected) setQuantities(Object.fromEntries(selected.recipe.map(item => [item.ingredientId, String(item.qty)]))); }, [selected?.id, state.generatedAt]);
  const save = async () => { if (!selected) return; try { const recipe = ingredients.map(ingredient => ({ ingredientId: ingredient.id, qty: Number(quantities[ingredient.id] || 0) })).filter(line => Number.isFinite(line.qty) && line.qty > 0); await requestPos("recipe:save", { productId: selected.id, recipe }); notify(`Receta guardada para ${selected.name}.`); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo guardar la receta."); } };
  if (!sellables.length || !ingredients.length) return null;
  return <section className="panel-card recipe-panel"><div className="section-action-head"><div><p className="eyebrow">Control de insumos</p><h3>Recetas de producción</h3><p className="muted-copy">Indica cuántas unidades de cada insumo se consumen por una unidad vendida.</p></div><button className="primary-button compact" onClick={save}>Guardar receta</button></div><label className="recipe-product">Producto vendible<select className="field-control" value={selected?.id || ""} onChange={event => setProductId(event.target.value)}>{sellables.map(product => <option key={product.id} value={product.id}>{product.emoji} {product.name}</option>)}</select></label><div className="recipe-list">{ingredients.map(ingredient => <label key={ingredient.id}><span>{ingredient.emoji} <b>{ingredient.name}</b><small>Stock {ingredient.stock}</small></span><input className="field-control" value={quantities[ingredient.id] || ""} onChange={event => setQuantities({ ...quantities, [ingredient.id]: event.target.value })} inputMode="decimal" placeholder="0" /></label>)}</div></section>;
}

function ProductsViewFinal({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const blank = { sku: "", name: "", type: "sellable" as Product["type"], category: "", price: "", cost: "", stock: "", minStock: "", station: "kitchen" as Station, emoji: "🍽️" };
  const [form, setForm] = useState(blank); const [editing, setEditing] = useState<string | null>(null); const [showForm, setShowForm] = useState(false);
  const start = (product?: Product) => { setEditing(product?.id || null); setForm(product ? { sku: product.sku, name: product.name, type: product.type, category: product.category, price: String(product.price), cost: String(product.cost), stock: String(product.stock), minStock: String(product.minStock), station: product.station, emoji: product.emoji } : blank); setShowForm(true); };
  const save = async () => { try { await requestPos("product:save", { ...form, id: editing || undefined, price: Number(form.price), cost: Number(form.cost), stock: Number(form.stock), minStock: Number(form.minStock) }); setShowForm(false); notify(editing ? "Producto actualizado y kardex registrado." : "Producto o insumo creado."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo guardar el ítem."); } };
  const deactivate = async (product: Product) => { if (!window.confirm(`¿Dar de baja ${product.name}?`)) return; try { await requestPos("product:save", { ...product, active: false }); notify("Ítem dado de baja del catálogo."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo dar de baja el ítem."); } };
  return <div className="section-stack"><div className="section-action-head"><SectionIntro eyebrow="Catálogo e insumos" title="Productos e inventario base" description="Registra artículos vendibles e insumos por separado. Solo los artículos vendibles aparecen en el punto de venta." /><button className="primary-button compact" onClick={() => start()}><Plus size={16} />Nuevo ítem</button></div>{showForm && <section className="product-form panel-card"><div className="form-grid"><label>SKU<input className="field-control" value={form.sku} onChange={event => setForm({ ...form, sku: event.target.value })} /></label><label>Nombre<input className="field-control" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label><label>Tipo<select className="field-control" value={form.type} onChange={event => setForm({ ...form, type: event.target.value as Product["type"] })}><option value="sellable">Producto vendible</option><option value="ingredient">Insumo</option></select></label><label>Categoría<input className="field-control" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })} placeholder={form.type === "ingredient" ? "Insumos" : "Bebidas, postres..."} /></label><label>Precio de venta<input className="field-control" value={form.price} onChange={event => setForm({ ...form, price: event.target.value })} inputMode="decimal" /></label><label>Costo unitario<input className="field-control" value={form.cost} onChange={event => setForm({ ...form, cost: event.target.value })} inputMode="decimal" /></label><label>Stock<input className="field-control" value={form.stock} onChange={event => setForm({ ...form, stock: event.target.value })} inputMode="numeric" /></label><label>Stock mínimo<input className="field-control" value={form.minStock} onChange={event => setForm({ ...form, minStock: event.target.value })} inputMode="numeric" /></label><label>Icono<input className="field-control" value={form.emoji} onChange={event => setForm({ ...form, emoji: event.target.value })} /></label><label>Estación<select className="field-control" value={form.station} onChange={event => setForm({ ...form, station: event.target.value as Station })}><option value="kitchen">Cocina</option><option value="bar">Bar</option></select></label></div><div className="form-button-row"><button className="outline-button" onClick={() => setShowForm(false)}>Cancelar</button><button className="primary-button compact" onClick={save}>{editing ? "Guardar cambios" : "Guardar ítem"}</button></div></section>}<div className="products-table panel-card"><div className="data-table-head enhanced"><span>Ítem</span><span>Estación</span><span>Precio</span><span>Stock</span><span>Estado</span><span>Acciones</span></div>{state.products.map(product => <div className="data-table-row enhanced" key={product.id}><div className="product-name-cell"><span>{product.emoji}</span><div><b>{product.name}</b><small>{product.sku} · {product.type === "ingredient" ? "Insumo" : "Vendible"} · {product.category}</small></div></div><span>{product.station === "bar" ? "Bar" : "Cocina"}</span><b>{money(product.price, state.settings.currency)}</b><span>{product.stock} / mín. {product.minStock}</span><span className={`stock-badge ${!product.active || product.stock === 0 ? "out" : product.stock <= product.minStock ? "low" : "ok"}`}>{!product.active ? "Inactivo" : product.stock === 0 ? "Agotado" : product.stock <= product.minStock ? "Bajo" : "Disponible"}</span><div className="product-actions"><button className="tiny-button" onClick={() => start(product)}>Editar</button>{product.active && <button className="tiny-button danger" onClick={() => deactivate(product)}>Baja</button>}</div></div>)}</div></div>;
}

function CashViewEnhanced({ state, notify }: { state: PosState; notify: (message: string) => void }) {
const closedShifts = state.shifts.filter(shift => shift.status === "closed");
  return <div className="section-stack"><CashView state={state} notify={notify} /><section className="panel-card cash-history"><h3><Printer size={18} />Tickets de caja</h3><div className="sales-list">{state.sales.slice(0, 8).map(sale => <div key={sale.id}><p><b>{sale.code}</b><small>{formatDate(sale.createdAt)} · {paymentLabel[sale.paymentMethod]}</small></p><div className="sale-actions"><b>{money(sale.total, state.settings.currency)}</b><button className="tiny-button" onClick={() => printOperationalTicket(state, sale)}><Printer size={13} />Ticket</button></div></div>)}{!state.sales.length && <p className="muted-copy">Aún no hay tickets cobrados en esta caja.</p>}</div></section><section className="panel-card cash-history"><h3><ClipboardList size={18} />Historial de cortes</h3><div className="cut-list">{closedShifts.map(shift => { const sales = state.sales.filter(sale => sale.createdAt >= shift.openedAt && !!shift.closedAt && sale.createdAt <= shift.closedAt!).reduce((total, sale) => total + sale.total, 0); return <div key={shift.id}><p><b>{shift.code}</b><small>Apertura {formatDate(shift.openedAt)} · Cierre {shift.closedAt ? formatDate(shift.closedAt) : "—"}</small></p><span>Ventas {money(sales, state.settings.currency)}</span><strong className={shift.difference === 0 ? "cut-balanced" : "cut-difference"}>{shift.difference === 0 ? "Cuadrada" : `Diferencia ${money(shift.difference || 0, state.settings.currency)}`}</strong></div>; })}{!closedShifts.length && <p className="muted-copy">Aún no hay cortes cerrados. Al cerrar un turno aparecerá aquí.</p>}</div></section></div>;
}

function PersonalViewEnhanced({ state, notify }: { state: PosState; notify: (message: string) => void }) {
  const blank = { name: "", role: "waiter" as Role, hourlyRate: "0", pin: "" };
  const [form, setForm] = useState(blank); const [editing, setEditing] = useState<string | null>(null); const [showForm, setShowForm] = useState(false);
  const activeRecords = state.attendance.filter(record => !record.checkOut);
  const hoursFor = (employee: Employee) => state.attendance.filter(record => record.employeeId === employee.id).reduce((total, record) => total + Math.max(0, (record.checkOut ? new Date(record.checkOut).getTime() : Date.now()) - new Date(record.checkIn).getTime()) / 3_600_000, 0);
  const save = async () => { try { await requestPos("employee:save", { id: editing || undefined, name: form.name, role: form.role, hourlyRate: Number(form.hourlyRate), pin: form.pin || undefined }); setForm(blank); setEditing(null); setShowForm(false); notify("Personal actualizado. El PIN se conserva si se dejó vacío."); } catch (error) { notify(error instanceof Error ? error.message : "No se pudo guardar el empleado."); } };
  const edit = (employee: Employee) => { setEditing(employee.id); setForm({ name: employee.name, role: employee.role, hourlyRate: String(employee.hourlyRate), pin: "" }); setShowForm(true); };
  return <div className="section-stack"><div className="section-action-head"><SectionIntro eyebrow="Equipo" title="Personal y asistencia" description="Crea usuarios, reemplaza PINes y verifica la asistencia que se registra al iniciar y cerrar sesión." /><button className="primary-button compact" onClick={() => { setForm(blank); setEditing(null); setShowForm(true); }}><Plus size={16} />Nuevo empleado</button></div><div className="metric-grid"><Metric label="En turno ahora" value={String(activeRecords.length)} icon={<UsersRound />} /><Metric label="Costo laboral estimado" value={money(state.reports.labor, state.settings.currency)} icon={<WalletCards />} /><Metric label="Registros" value={String(state.attendance.length)} icon={<ClipboardList />} /><Metric label="Empleados activos" value={String(state.employees.filter(employee => employee.active).length)} icon={<ChefHat />} /></div>{showForm && <section className="product-form panel-card"><div className="form-grid"><label>Nombre<input className="field-control" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label><label>Rol<select className="field-control" value={form.role} onChange={event => setForm({ ...form, role: event.target.value as Role })}>{(["admin", "cashier", "waiter", "kitchen", "courier"] as Role[]).map(role => <option key={role} value={role}>{roleLabel[role]}</option>)}</select></label><label>Tarifa por hora<input className="field-control" value={form.hourlyRate} onChange={event => setForm({ ...form, hourlyRate: event.target.value })} inputMode="decimal" /></label><label>{editing ? "Nuevo PIN (opcional)" : "PIN de 4 dígitos"}<input className="field-control" value={form.pin} onChange={event => setForm({ ...form, pin: event.target.value.replace(/\D/g, "").slice(0, 4) })} inputMode="numeric" type="password" /></label></div><div className="form-button-row"><button className="outline-button" onClick={() => setShowForm(false)}>Cancelar</button><button className="primary-button compact" onClick={save}>{editing ? "Guardar empleado" : "Crear empleado"}</button></div></section>}<div className="personal-layout"><section className="panel-card"><h3>Resumen por empleado</h3><div className="staff-list">{state.employees.map(employee => <div key={employee.id}><div className="staff-avatar">{employee.name.charAt(0)}</div><p><b>{employee.name}</b><small>{roleLabel[employee.role]} · ${employee.hourlyRate.toFixed(2)}/h</small></p><span>{hoursFor(employee).toFixed(1)} h</span><span className={activeRecords.some(record => record.employeeId === employee.id) ? "online-tag" : "offline-tag"}>{activeRecords.some(record => record.employeeId === employee.id) ? "En turno" : "Fuera"}</span><button className="tiny-button" onClick={() => edit(employee)}>Editar</button></div>)}</div></section><section className="panel-card"><h3>Últimas asistencias</h3><div className="attendance-list">{state.attendance.slice(0, 20).map(record => <div key={record.id}><p><b>{record.employeeName}</b><small>Entrada {formatDate(record.checkIn)}</small></p><span>{record.checkOut ? `Salida ${formatDate(record.checkOut)}` : `En curso · ${minutesSince(record.checkIn)}`}</span></div>)}</div></section></div></div>;
}

function SectionIntro({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) { return <div className="section-intro"><p className="eyebrow">{eyebrow}</p><h2>{title}</h2><p>{description}</p></div>; }
function Metric({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) { return <article className="metric-card"><span>{icon}</span><div><p>{label}</p><b>{value}</b></div></article>; }
function Bar({ label, value, max, color }: { label: string; value: number; max: number; color: string }) { return <div className="bar-row"><div><span>{label}</span><b>{value.toFixed(2)}</b></div><i><em style={{ width: `${Math.max(3, Math.min(100, value / max * 100))}%`, background: color }} /></i></div>; }
