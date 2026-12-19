import {
  Banknote,
  ChevronRight,
  CreditCard,
  Minus,
  Plus,
  ReceiptText,
  Search,
  ShoppingBag,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatMoney, sumCents, taxCents } from "@shared/money";
import type { OrderOrigin, PaymentMethod } from "@shared/types";
import { newCommandId } from "@/lib/commandId";
import { PAYMENT_LABELS } from "@/lib/posFormat";
import type { PosProductView } from "@/lib/posSnapshot";
import { trpc } from "@/lib/trpc";

type CartLine = { product: PosProductView; qty: number };

export default function PosView({
  notify,
  initialTableId,
  onTableChange,
}: {
  notify: (message: string) => void;
  initialTableId?: string | null;
  onTableChange?: (tableId: string | null) => void;
}) {
  const operational = trpc.pos.operational.useQuery(undefined, {
    retry: false,
    // El catálogo/stock/settings se leen de v2; se refresca para que un producto
    // nuevo en Catálogo aparezca en la estación sin recargar (LAN: 30 s).
    refetchInterval: 30_000,
  });
  const settings =
    operational.data?.features ?? {
      tables: false,
      delivery: false,
      pickup: false,
      kitchenStation: false,
      barStation: false,
    };
  const taxRatePct = operational.data?.taxRatePct ?? 0;
  const deliveryFeeCents = operational.data?.deliveryFeeCents ?? 0;
  const products = useMemo(
    () =>
      (operational.data?.products ?? []).filter(
        product =>
          product.active &&
          product.sellable &&
          (!product.trackStock || product.stock > 0),
      ),
    [operational.data],
  );
  const tablesQuery = trpc.tables.tables.list.useQuery({ activeOnly: true }, { retry: false });
  const tables = tablesQuery.data ?? [];
  const createOrder = trpc.orders.create.useMutation();
  const utils = trpc.useUtils();

  const [category, setCategory] = useState("Todas");
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [mode, setMode] = useState<OrderOrigin>("direct");
  const [selectedTable, setSelectedTable] = useState("");
  const [customer, setCustomer] = useState({ name: "", phone: "", address: "" });
  const [note, setNote] = useState("");
  const [payment, setPayment] = useState<PaymentMethod>("cash");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!initialTableId) return;
    setMode("table");
    setSelectedTable(initialTableId);
  }, [initialTableId]);

  const categories = useMemo(
    () => ["Todas", ...Array.from(new Set(products.map(product => product.category)))],
    [products],
  );
  const filteredProducts = products.filter(
    product =>
      (category === "Todas" || product.category === category) &&
      product.name.toLowerCase().includes(search.toLowerCase()),
  );

  if (operational.isLoading) {
    return (
      <div className="pos-workspace">
        <div className="empty-note">Cargando catálogo...</div>
      </div>
    );
  }
  if (operational.isError) {
    return (
      <div className="pos-workspace">
        <div className="empty-note">
          No se pudo cargar el catálogo. Recarga la página.
        </div>
      </div>
    );
  }

  const subtotalCents = sumCents([
    ...cart.map(line => line.product.priceCents * line.qty),
    ...(mode === "delivery" ? [deliveryFeeCents] : []),
  ]);
  const taxCentsValue = taxCents(subtotalCents, taxRatePct);
  const totalCents = subtotalCents + taxCentsValue;

  const orderModes = (
    [
      ["direct", "Mostrador", true],
      ["table", "Mesa", settings.tables],
      ["delivery", "Delivery", settings.delivery],
      ["pickup", "Retiro", settings.pickup],
    ] as const
  ).filter(([, , enabled]) => enabled);

  function addToCart(product: PosProductView) {
    if (product.trackStock && product.stock < 1) return;
    setCart(current => {
      const existing = current.find(line => line.product.id === product.id);
      if (existing) {
        const nextQty = product.trackStock
          ? Math.min(product.stock, existing.qty + 1)
          : existing.qty + 1;
        return current.map(line =>
          line.product.id === product.id ? { ...line, qty: nextQty } : line,
        );
      }
      return [...current, { product, qty: 1 }];
    });
  }

  function changeQty(productId: string, change: number) {
    setCart(current =>
      current.flatMap(line => {
        if (line.product.id !== productId) return [line];
        const rawQty = line.qty + change;
        const qty = line.product.trackStock ? Math.min(line.product.stock, rawQty) : rawQty;
        return qty > 0 ? [{ ...line, qty }] : [];
      }),
    );
  }

  async function submitOrder() {
    if (!cart.length) return notify("Agrega productos antes de enviar la orden.");
    if (mode === "table" && !selectedTable) return notify("Selecciona una mesa.");
    if ((mode === "delivery" || mode === "pickup") && !customer.name.trim()) {
      return notify("Indica el nombre del cliente.");
    }
    if (mode === "delivery" && !customer.address.trim()) {
      return notify("Indica la dirección de entrega.");
    }
    setBusy(true);
    try {
      await createOrder.mutateAsync({
        commandId: newCommandId(),
        origin: mode,
        tableId: mode === "table" ? selectedTable : null,
        customerName: customer.name.trim() || undefined,
        phone: customer.phone.trim() || undefined,
        address: customer.address.trim() || undefined,
        note: note.trim() || undefined,
        items: cart.map(line => ({ productId: line.product.id, qty: line.qty })),
        paymentMethod: mode === "direct" ? payment : undefined,
      });
      setCart([]);
      setNote("");
      setCustomer({ name: "", phone: "", address: "" });
      if (mode === "table") {
        setSelectedTable("");
        onTableChange?.(null);
      }
      await utils.invalidate();
      notify(
        mode === "direct"
          ? "Venta cobrada y enviada a producción."
          : "Orden enviada a las estaciones correspondientes.",
      );
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo crear la orden.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pos-workspace">
      <section className="catalog-pane">
        <div className="pos-toolbar">
          <div className="search-box">
            <Search size={18} />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Buscar producto o categoría"
            />
          </div>
          <span className="soft-label">{products.length} productos</span>
        </div>
        <div className="category-row">
          {categories.map(item => (
            <button
              key={item}
              className={`category-chip ${category === item ? "selected" : ""}`}
              onClick={() => setCategory(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <div className="product-grid">
          {filteredProducts.map(product => (
            <button className="product-card" key={product.id} onClick={() => addToCart(product)}>
              <span className="product-emoji">{product.emoji}</span>
              <span className="product-category">{product.category}</span>
              <b>{product.name}</b>
              <div>
                <strong>{formatMoney(product.priceCents)}</strong>
                <small>{product.trackStock ? `${product.stock} disponibles` : "Sin control"}</small>
              </div>
            </button>
          ))}
          {!filteredProducts.length && (
            <div className="empty-note">No hay productos disponibles con este filtro.</div>
          )}
        </div>
      </section>

      <aside className="cart-pane">
        <div className="cart-header">
          <div>
            <p className="eyebrow">Nueva orden</p>
            <h2>Carrito de servicio</h2>
          </div>
          <button
            className="clear-cart"
            onClick={() => setCart([])}
            disabled={!cart.length}
            aria-label="Vaciar carrito"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        <div className="order-modes">
          {orderModes.map(([value, label]) => (
            <button
              key={value}
              className={mode === value ? "selected" : ""}
              onClick={() => setMode(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "table" && (
          <select
            className="field-control"
            value={selectedTable}
            onChange={event => {
              setSelectedTable(event.target.value);
              onTableChange?.(event.target.value || null);
            }}
          >
            <option value="">Seleccionar mesa</option>
            {tables.map(table => (
              <option key={table.id} value={table.id}>
                {table.name ?? `Mesa ${table.number}`}
                {table.status === "occupied" ? " · ocupada" : ""}
              </option>
            ))}
          </select>
        )}
        {(mode === "delivery" || mode === "pickup") && (
          <div className="customer-fields">
            <input
              className="field-control"
              value={customer.name}
              onChange={event => setCustomer({ ...customer, name: event.target.value })}
              placeholder="Nombre del cliente"
            />
            <input
              className="field-control"
              value={customer.phone}
              onChange={event => setCustomer({ ...customer, phone: event.target.value })}
              placeholder="Teléfono"
            />
            {mode === "delivery" && (
              <input
                className="field-control"
                value={customer.address}
                onChange={event => setCustomer({ ...customer, address: event.target.value })}
                placeholder="Dirección de entrega"
              />
            )}
          </div>
        )}
        <div className="cart-lines">
          {cart.length ? (
            cart.map(line => (
              <div className="cart-line" key={line.product.id}>
                <span>{line.product.emoji}</span>
                <div>
                  <b>{line.product.name}</b>
                  <small>{formatMoney(line.product.priceCents)} c/u</small>
                </div>
                <div className="quantity-control">
                  <button onClick={() => changeQty(line.product.id, -1)}>
                    <Minus size={14} />
                  </button>
                  <b>{line.qty}</b>
                  <button onClick={() => changeQty(line.product.id, 1)}>
                    <Plus size={14} />
                  </button>
                </div>
                <strong>{formatMoney(line.product.priceCents * line.qty)}</strong>
              </div>
            ))
          ) : (
            <div className="empty-cart">
              <ShoppingBag size={27} />
              <span>Añade productos para crear una orden.</span>
            </div>
          )}
        </div>
        <textarea
          className="field-control order-note"
          value={note}
          onChange={event => setNote(event.target.value)}
          placeholder={
            settings.barStation ? "Nota general para cocina o bar" : "Nota general para cocina"
          }
        />
        {mode === "direct" && (
          <div className="payment-strip">
            {(["cash", "card", "transfer"] as PaymentMethod[]).map(method => (
              <button
                key={method}
                className={payment === method ? "selected" : ""}
                onClick={() => setPayment(method)}
              >
                {method === "cash" ? (
                  <Banknote size={16} />
                ) : method === "card" ? (
                  <CreditCard size={16} />
                ) : (
                  <ReceiptText size={16} />
                )}
                {PAYMENT_LABELS[method]}
              </button>
            ))}
          </div>
        )}
        <div className="cart-total">
          <div>
            <span>Subtotal{mode === "delivery" ? " + envío" : ""}</span>
            <b>{formatMoney(subtotalCents)}</b>
          </div>
          <div>
            <span>Impuesto ({taxRatePct}%)</span>
            <b>{formatMoney(taxCentsValue)}</b>
          </div>
          <div className="total-line">
            <span>Total</span>
            <strong>{formatMoney(totalCents)}</strong>
          </div>
        </div>
        <button className="primary-button full send-order" onClick={submitOrder} disabled={busy}>
          {mode === "direct" ? "Cobrar y enviar" : "Enviar a producción"}
          <ChevronRight size={18} />
        </button>
      </aside>
    </div>
  );
}
