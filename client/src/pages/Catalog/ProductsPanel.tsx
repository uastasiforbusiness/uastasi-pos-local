import { Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { formatMoney } from "@shared/money";
import { STATIONS, type Product, type Station } from "@shared/types";
import { newCommandId } from "@/lib/commandId";
import { centsToPesosInput, parsePesosToCents } from "@/lib/posFormat";
import type { PosSnapshot } from "@/lib/posSnapshot";
import type { CategoryView } from "@/lib/posViewModels";
import { trpc } from "@/lib/trpc";

type ProductFormState = {
  id: string | null;
  sku: string;
  name: string;
  categoryId: string;
  sellable: boolean;
  ingredient: boolean;
  trackStock: boolean;
  stationOverride: "" | Station;
  price: string;
  cost: string;
  minStock: string;
  emoji: string;
  active: boolean;
};

const EMPTY_PRODUCT_FORM: ProductFormState = {
  id: null,
  sku: "",
  name: "",
  categoryId: "",
  sellable: true,
  ingredient: false,
  trackStock: true,
  stationOverride: "",
  price: "0",
  cost: "0",
  minStock: "0",
  emoji: "🍽️",
  active: true,
};

const STATION_LABEL: Record<Station, string> = {
  kitchen: "Cocina",
  bar: "Barra",
};

export default function ProductsPanel({
  notify,
  refreshSnapshot,
  snapshot,
}: {
  notify: (message: string) => void;
  refreshSnapshot: () => void;
  snapshot: PosSnapshot | null;
}) {
  const utils = trpc.useUtils();
  const categoriesQuery = trpc.catalog.categories.list.useQuery({}, { retry: false });
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const createProduct = trpc.catalog.products.create.useMutation();
  const updateProduct = trpc.catalog.products.update.useMutation();
  const deactivateProduct = trpc.catalog.products.deactivate.useMutation();

  const categories = useMemo<CategoryView[]>(
    () => categoriesQuery.data ?? [],
    [categoriesQuery.data],
  );
  const products = useMemo<Product[]>(
    () => productsQuery.data ?? [],
    [productsQuery.data],
  );
  const categoryNames = useMemo(
    () => new Map(categories.map(category => [category.id, category.name])),
    [categories],
  );
  const openOrdersByProduct = useMemo(() => {
    const counts = new Map<string, number>();
    for (const order of snapshot?.orders ?? []) {
      const status = order.status ?? "pending";
      if (status !== "pending" && status !== "preparing" && status !== "ready") continue;
      for (const item of order.items ?? []) {
        counts.set(item.productId, (counts.get(item.productId) ?? 0) + 1);
      }
    }
    return counts;
  }, [snapshot]);

  const [form, setForm] = useState<ProductFormState>(EMPTY_PRODUCT_FORM);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editingProduct = form.id ? products.find(product => product.id === form.id) ?? null : null;
  const trackStockChanged = Boolean(
    editingProduct && editingProduct.trackStock !== form.trackStock,
  );
  const editingOpenOrders = editingProduct
    ? openOrdersByProduct.get(editingProduct.id) ?? 0
    : 0;
  const priceCentsPreview = parsePesosToCents(form.price);
  const freeProduct = form.sellable && priceCentsPreview === 0;

  function beginCreate() {
    const firstCategory =
      categories.find(category => category.active)?.id ?? categories[0]?.id ?? "";
    setForm({ ...EMPTY_PRODUCT_FORM, categoryId: firstCategory });
    setError(null);
    setShowForm(true);
  }

  function beginEdit(product: Product) {
    setForm({
      id: product.id,
      sku: product.sku,
      name: product.name,
      categoryId: product.categoryId,
      sellable: product.sellable,
      ingredient: product.ingredient,
      trackStock: product.trackStock,
      stationOverride: product.stationOverride ?? "",
      price: centsToPesosInput(product.priceCents),
      cost: centsToPesosInput(product.costCents),
      minStock: String(product.minStock),
      emoji: product.emoji,
      active: product.active,
    });
    setError(null);
    setShowForm(true);
  }

  async function saveProduct() {
    setError(null);
    if (!form.sku.trim() || !form.name.trim()) {
      setError("Completa SKU y nombre del producto.");
      return notify("Completa SKU y nombre del producto.");
    }
    if (!form.categoryId) {
      setError("Selecciona una categoría.");
      return notify("Selecciona una categoría.");
    }
    if (!form.sellable && !form.ingredient) {
      setError("El producto debe ser vendible, insumo o ambos.");
      return notify("El producto debe ser vendible, insumo o ambos.");
    }
    const priceCents = parsePesosToCents(form.price);
    const costCents = parsePesosToCents(form.cost);
    if (priceCents === null || costCents === null) {
      setError("Revisa precio y costo: deben ser montos válidos en pesos.");
      return notify("Revisa precio y costo.");
    }
    const minStock = Number(form.minStock || 0);
    if (!Number.isInteger(minStock) || minStock < 0) {
      setError("El stock mínimo debe ser un entero mayor o igual a cero.");
      return notify("El stock mínimo debe ser un entero mayor o igual a cero.");
    }
    if (trackStockChanged && editingOpenOrders > 0) {
      const ok = window.confirm(
        `Este producto está en ${editingOpenOrders} comanda(s) abierta(s). Cambiar "Controlar stock" puede afectar su disponibilidad en esas comandas. ¿Continuar?`,
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      const payload = {
        commandId: newCommandId(),
        sku: form.sku.trim(),
        name: form.name.trim(),
        categoryId: form.categoryId,
        sellable: form.sellable,
        ingredient: form.ingredient,
        trackStock: form.trackStock,
        stationOverride: form.stationOverride || null,
        priceCents,
        costCents,
        minStock,
        emoji: form.emoji.trim() || "🍽️",
        active: form.active,
      };
      if (form.id) {
        await updateProduct.mutateAsync({ ...payload, id: form.id });
      } else {
        await createProduct.mutateAsync(payload);
      }
      setShowForm(false);
      setForm(EMPTY_PRODUCT_FORM);
      await utils.invalidate();
      refreshSnapshot();
      notify(form.id ? "Producto actualizado." : "Producto creado.");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "No se pudo guardar el producto.";
      setError(message);
      notify(message);
    } finally {
      setBusy(false);
    }
  }

  async function removeProduct(product: Product) {
    if (!window.confirm(`¿Dar de baja ${product.name} del catálogo?`)) return;
    setBusy(true);
    setError(null);
    try {
      await deactivateProduct.mutateAsync({ commandId: newCommandId(), id: product.id });
      if (form.id === product.id) {
        setShowForm(false);
        setForm(EMPTY_PRODUCT_FORM);
      }
      await utils.invalidate();
      refreshSnapshot();
      notify("Producto dado de baja del catálogo.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "No se pudo dar de baja el producto.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="section-action-head">
        <div>
          <p className="eyebrow">Productos</p>
          <h3>Vendibles, insumos y combinados</h3>
          <p className="muted-copy">
            Un producto puede ser vendible e insumo a la vez. Precio y costo se capturan en pesos y se
            guardan en centavos.
          </p>
        </div>
        <button className="primary-button compact" onClick={beginCreate}>
          <Plus size={16} /> Nuevo producto
        </button>
      </div>

      {showForm && (
        <section className="product-form panel-card">
          {error && (
            <p className="muted-copy" role="alert" style={{ color: "var(--rose, #b42318)" }}>
              {error}
            </p>
          )}
          <div className="form-grid">
            <label>
              SKU
              <input
                className="field-control"
                value={form.sku}
                onChange={event => setForm({ ...form, sku: event.target.value })}
                placeholder="SKU único"
              />
            </label>
            <label>
              Nombre
              <input
                className="field-control"
                value={form.name}
                onChange={event => setForm({ ...form, name: event.target.value })}
                placeholder="Nombre del producto"
              />
            </label>
            <label>
              Categoría
              <select
                className="field-control"
                value={form.categoryId}
                onChange={event => setForm({ ...form, categoryId: event.target.value })}
              >
                <option value="">Seleccionar categoría</option>
                {categories.map(category => (
                  <option key={category.id} value={category.id}>
                    {category.name} · {STATION_LABEL[category.station]}
                    {category.active ? "" : " (inactiva)"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Precio de venta (MXN)
              <input
                className="field-control"
                value={form.price}
                onChange={event => setForm({ ...form, price: event.target.value })}
                inputMode="decimal"
                placeholder="0.00"
              />
            </label>
            <label>
              Costo (MXN)
              <input
                className="field-control"
                value={form.cost}
                onChange={event => setForm({ ...form, cost: event.target.value })}
                inputMode="decimal"
                placeholder="0.00"
              />
            </label>
            <label>
              Stock mínimo
              <input
                className="field-control"
                value={form.minStock}
                onChange={event => setForm({ ...form, minStock: event.target.value })}
                inputMode="numeric"
              />
            </label>
            <label>
              Emoji
              <input
                className="field-control"
                value={form.emoji}
                onChange={event => setForm({ ...form, emoji: event.target.value })}
                maxLength={8}
              />
            </label>
            <label>
              Estación override
              <select
                className="field-control"
                value={form.stationOverride}
                onChange={event =>
                  setForm({ ...form, stationOverride: event.target.value as "" | Station })
                }
              >
                <option value="">Usar estación de la categoría</option>
                {STATIONS.map(station => (
                  <option key={station} value={station}>
                    {STATION_LABEL[station]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="form-grid">
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={form.sellable}
                  onChange={event => setForm({ ...form, sellable: event.target.checked })}
                />{" "}
                Vendible (POS)
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={form.ingredient}
                  onChange={event => setForm({ ...form, ingredient: event.target.checked })}
                />{" "}
                Insumo (recetas)
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={form.trackStock}
                  onChange={event => setForm({ ...form, trackStock: event.target.checked })}
                />{" "}
                Controlar stock
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={event => setForm({ ...form, active: event.target.checked })}
                />{" "}
                Activo
              </span>
            </label>
          </div>

          {form.sellable && form.ingredient && (
            <p className="muted-copy">
              Producto combinado: aparece en el POS y sus insumos se descuentan según su receta (P-22).
            </p>
          )}
          {freeProduct && (
            <p className="stock-warning" role="status">
              Producto gratuito: el precio es $0.00. Se permite guardar y vender, pero aparecerá sin
              importe en el POS.
            </p>
          )}
          {trackStockChanged && editingOpenOrders > 0 && (
            <p className="stock-warning" role="status">
              Advertencia: hay comandas abiertas con este producto. Cambiar el control de stock puede
              afectar su disponibilidad.
            </p>
          )}

          <div className="form-button-row">
            {showForm && form.id && (
              <button
                className="outline-button compact"
                disabled={busy}
                onClick={() => {
                  setShowForm(false);
                  setForm(EMPTY_PRODUCT_FORM);
                  setError(null);
                }}
              >
                Cancelar edición
              </button>
            )}
            <button className="primary-button compact" disabled={busy} onClick={() => void saveProduct()}>
              {form.id ? "Guardar cambios" : "Guardar producto"}
            </button>
          </div>
        </section>
      )}

      <div className="product-list">
        {products.map(product => {
          const stationLabel = product.stationOverride
            ? STATION_LABEL[product.stationOverride]
            : `${categoryNames.get(product.categoryId) ?? "Categoría"}`;
          return (
            <div key={product.id}>
              <span>{product.emoji}</span>
              <div>
                <b>{product.name}</b>
                <small>
                  SKU {product.sku} · {stationLabel}
                  {product.sellable ? " · Vendible" : ""}
                  {product.ingredient ? " · Insumo" : ""}
                  {product.sellable && product.ingredient ? " (combinado)" : ""}
                  {product.trackStock ? " · Controla stock" : " · Sin control de stock"}
                </small>
              </div>
              <span>
                {product.stationOverride
                  ? `${STATION_LABEL[product.stationOverride]} (override)`
                  : "Estación de categoría"}
              </span>
              <b>
                {formatMoney(product.priceCents)}
                <small> · costo {formatMoney(product.costCents)}</small>
              </b>
              <span>{product.minStock}</span>
              <span className={`stock-badge ${product.active ? "ok" : "out"}`}>
                {product.active ? "Activo" : "Inactivo"}
              </span>
              <div className="product-actions">
                <button className="tiny-button" onClick={() => beginEdit(product)}>
                  <Pencil size={14} /> Editar
                </button>
                {product.active && (
                  <button
                    className="tiny-button danger"
                    disabled={busy}
                    onClick={() => void removeProduct(product)}
                  >
                    Baja
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {!products.length && <p className="muted-copy">Aún no hay productos registrados.</p>}
      </div>
    </>
  );
}
