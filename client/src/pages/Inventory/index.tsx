import { BellRing, Boxes, WalletCards, X } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney, roundHalfUp, sumCents } from "@shared/money";
import { Metric, SectionIntro } from "@/components/pos/Primitives";
import { newCommandId } from "@/lib/commandId";
import { formatDateTime } from "@/lib/posFormat";
import { trpc } from "@/lib/trpc";

export default function InventoryView({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: false },
    { retry: false },
  );
  // Stock y kardex salen del ledger v2 de Inventario: es la misma fuente que
  // descuenta la comanda y donde escribe el ajuste manual. El snapshot legacy
  // ya no se actualiza con esos movimientos y mostraba stock viejo.
  const stockQuery = trpc.catalog.products.stockList.useQuery({}, { retry: false });
  const movementsQuery = trpc.catalog.products.movements.useQuery(
    { limit: 50 },
    { retry: false },
  );
  const adjustStock = trpc.catalog.products.adjustStock.useMutation();
  const utils = trpc.useUtils();

  const products = useMemo(() => productsQuery.data ?? [], [productsQuery.data]);
  const stockById = useMemo(
    () => new Map((stockQuery.data ?? []).map(row => [row.productId, row.stock])),
    [stockQuery.data],
  );
  const movements = useMemo(() => movementsQuery.data ?? [], [movementsQuery.data]);

  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const selectedProductId = productId || products[0]?.id || "";
  const lowStockCount = products.filter(product => {
    const stock = stockById.get(product.id) ?? 0;
    return product.trackStock && stock > 0 && stock <= product.minStock;
  }).length;
  const outOfStockCount = products.filter(product => {
    const stock = stockById.get(product.id) ?? 0;
    return product.trackStock && stock <= 0;
  }).length;
  const inventoryValueCents = sumCents(
    products.map(product => {
      const stock = Math.max(0, stockById.get(product.id) ?? 0);
      return roundHalfUp(product.costCents * stock);
    }),
  );

  async function submitAdjustment() {
    if (!selectedProductId) return notify("Selecciona un producto.");
    const delta = Number(qty);
    if (!Number.isFinite(delta) || delta === 0) return notify("Indica un ajuste distinto de cero.");
    if (!reason.trim()) return notify("El motivo del ajuste es obligatorio.");
    setBusy(true);
    try {
      await adjustStock.mutateAsync({
        commandId: newCommandId(),
        productId: selectedProductId,
        delta,
        reason: reason.trim(),
      });
      setQty("");
      setReason("");
      await utils.invalidate();
      notify("Inventario actualizado.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo actualizar el inventario.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="section-stack">
      <SectionIntro
        eyebrow="Existencias"
        title="Inventario y kardex"
        description="El stock se deriva del ledger append-only de movimientos; cada ajuste queda auditado con su motivo."
      />
      <div className="metric-grid">
        <Metric label="Ítems activos" value={String(products.length)} icon={<Boxes />} />
        <Metric label="Stock bajo" value={String(lowStockCount)} icon={<BellRing />} />
        <Metric label="Agotados" value={String(outOfStockCount)} icon={<X />} />
        <Metric
          label="Valor estimado"
          value={formatMoney(inventoryValueCents)}
          icon={<WalletCards />}
        />
      </div>
      <section className="panel-card">
        <h3>Ajuste de inventario</h3>
        <div className="inline-form">
          <select
            className="field-control"
            aria-label="Producto a ajustar"
            value={selectedProductId}
            onChange={event => setProductId(event.target.value)}
          >
            {products.map(product => (
              <option key={product.id} value={product.id}>
                {product.name} · stock {stockById.get(product.id) ?? 0}
              </option>
            ))}
          </select>
          <input
            className="field-control"
            value={qty}
            onChange={event => setQty(event.target.value)}
            placeholder="Cantidad (+/-)"
            inputMode="decimal"
          />
          <input
            className="field-control"
            value={reason}
            onChange={event => setReason(event.target.value)}
            placeholder="Motivo"
          />
          <button
            className="primary-button compact"
            disabled={busy}
            onClick={() => void submitAdjustment()}
          >
            Ajustar
          </button>
        </div>
      </section>
      <div className="inventory-layout">
        <section className="panel-card">
          <h3>Existencias actuales</h3>
          <div className="stock-list">
            {products.map(product => {
              const stock = stockById.get(product.id) ?? 0;
              const low = product.trackStock && stock <= product.minStock;
              return (
                <div key={product.id}>
                  <span>{product.emoji}</span>
                  <p>
                    <b>{product.name}</b>
                    <small>
                      {product.sku} · mín. {product.minStock}
                    </small>
                  </p>
                  <strong className={low ? "stock-warning" : ""}>{stock}</strong>
                </div>
              );
            })}
            {!products.length && <p className="muted-copy">No hay productos activos.</p>}
          </div>
        </section>
        <section className="panel-card">
          <h3>Kardex reciente</h3>
          <div className="movement-list">
            {movements.map(item => (
              <div key={item.id}>
                <span className={`movement-type ${item.qty >= 0 ? "in" : "out"}`}>{item.type}</span>
                <p>
                  {item.productName}
                  <small>
                    {item.reason} · {formatDateTime(item.createdAt)}
                  </small>
                </p>
                <b>
                  {item.qty > 0 ? "+" : ""}
                  {item.qty} · {item.resultingStock}
                </b>
              </div>
            ))}
            {!movements.length && <p className="muted-copy">Sin movimientos recientes.</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
