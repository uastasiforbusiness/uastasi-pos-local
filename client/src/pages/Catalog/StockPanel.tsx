import { ArrowRight, Boxes } from "lucide-react";
import { useMemo } from "react";
import type { Product, ProductStock } from "@shared/types";
import { trpc } from "@/lib/trpc";

export default function StockPanel({
  onOpenInventory,
}: {
  onOpenInventory?: () => void;
}) {
  const productsQuery = trpc.catalog.products.list.useQuery(
    { includeInactive: true },
    { retry: false },
  );
  const stockQuery = trpc.catalog.products.stockList.useQuery({}, { retry: false });

  const products = useMemo<Product[]>(
    () => productsQuery.data ?? [],
    [productsQuery.data],
  );
  const stockById = useMemo(
    () => new Map((stockQuery.data ?? []).map((row: ProductStock) => [row.productId, row.stock])),
    [stockQuery.data],
  );

  return (
    <section className="panel-card">
      <div className="section-action-head">
        <div>
          <p className="eyebrow">Existencias</p>
          <h3>Stock actual (solo lectura)</h3>
          <p className="muted-copy">
            El stock se deriva del kardex de Inventario. Los ajustes se registran con motivo en la vista
            Inventario; aquí solo se consulta.
          </p>
        </div>
        {onOpenInventory && (
          <button className="primary-button compact" onClick={onOpenInventory}>
            <Boxes size={16} /> Ir a Inventario <ArrowRight size={14} />
          </button>
        )}
      </div>
      <div className="stock-list">
        {products.map(product => {
          const stock = stockById.get(product.id) ?? 0;
          return (
            <div key={product.id}>
              <span>{product.emoji}</span>
              <p>
                <b>{product.name}</b>
                <small>
                  SKU {product.sku} · mín. {product.minStock}
                  {product.active ? "" : " · Inactivo"}
                </small>
              </p>
              <strong>{stock}</strong>
            </div>
          );
        })}
        {!products.length && <p className="muted-copy">No hay productos activos.</p>}
      </div>
      <p className="muted-copy">
        Para ajustar existencias, abre Inventario y registra el movimiento con su motivo.
      </p>
    </section>
  );
}
